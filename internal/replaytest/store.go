package replaytest

import (
	"crypto/sha256"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"sort"
	"strings"

	"github.com/standardbeagle/agnt/internal/pathutil"
)

// Store persists Scenarios and reports under <projectDir>/.agnt/replaytests/.
// A scenario holds the app's responses and request bodies (redacted, but
// still the app's data), so files are written owner-only (0600) in an
// owner-only directory (0700, when the store creates it).
type Store struct{ dir string }

func NewStore(projectDir string) *Store {
	return &Store{dir: filepath.Join(projectDir, ".agnt", "replaytests")}
}

// scenarioName is the whole grammar of a scenario name. It admits no path
// separator and no leading dot, so a name can only ever address a file directly
// inside the store directory.
var scenarioName = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$`)

// ValidateName rejects a scenario name that could address anything other than
// its own file in the store: the name is caller-supplied and becomes a file
// name, so "../../victim" would otherwise read and overwrite project files.
// The ".report", ".compare" and ".prev" suffixes are refused because
// <name>.report.json, <name>.compare.json and <name>.prev.json are the
// scenario's report, comparison and pre-edit copy.
func ValidateName(name string) error {
	if !scenarioName.MatchString(name) || strings.HasSuffix(name, ".report") || strings.HasSuffix(name, ".compare") || strings.HasSuffix(name, ".prev") {
		return fmt.Errorf("invalid scenario name %q: use letters, digits, '.', '_' and '-' (max 128), starting with a letter or digit, not ending in .report, .compare or .prev", name)
	}
	return nil
}

// mkdir creates the store directory owner-only. The project's .agnt above
// it, shared with other features, is created as an ordinary directory.
func (s *Store) mkdir() error {
	if err := os.MkdirAll(filepath.Dir(s.dir), 0o755); err != nil {
		return err
	}
	if err := os.Mkdir(s.dir, 0o700); err != nil && !os.IsExist(err) {
		return err
	}
	return nil
}

// file returns the store path for name with the given extension, refusing any
// name ValidateName rejects.
func (s *Store) file(name, ext string) (string, error) {
	if err := ValidateName(name); err != nil {
		return "", err
	}
	return filepath.Join(s.dir, name+ext), nil
}

func (s *Store) SaveScenario(sc *Scenario) error {
	path, err := s.file(sc.Name, ".json")
	if err != nil {
		return err
	}
	if err := s.mkdir(); err != nil {
		return err
	}
	data, err := sc.MarshalJSON()
	if err != nil {
		return err
	}
	return writeAtomic(path, data)
}

func writeAtomic(path string, data []byte) error {
	return pathutil.ReplaceFile(path, ".tmp-*", data, 0o600, pathutil.NoSync)
}

func (s *Store) LoadScenario(name string) (*Scenario, error) {
	sc, _, err := s.LoadScenarioContent(name)
	return sc, err
}

// Content identifies what a scenario file held when it was read.
type Content struct {
	file sha256Sum
	// recorded is the file without its DOM baselines, which replay fills in.
	recorded sha256Sum
}

type sha256Sum = [sha256.Size]byte

// Change is how a scenario file differs from what a caller loaded.
type Change int

const (
	Unchanged Change = iota
	// BaselinesChanged is the same recording with other DOM baselines: another
	// replay captured them, or they were restored.
	BaselinesChanged
	// Replaced is another version, or no file.
	Replaced
)

// LoadScenarioContent is LoadScenario for a caller that works on the scenario
// for a while and then saves it: before saving, ChangeSince tells whether that
// would overwrite someone else's version.
func (s *Store) LoadScenarioContent(name string) (*Scenario, Content, error) {
	path, err := s.file(name, ".json")
	if err != nil {
		return nil, Content{}, err
	}
	data, err := os.ReadFile(path)
	if err != nil {
		return nil, Content{}, err
	}
	sc, err := UnmarshalScenario(data)
	if err != nil {
		return nil, Content{}, err
	}
	if sc.Version < 0 || sc.Version > ScenarioVersion {
		return nil, Content{}, fmt.Errorf("unsupported scenario version %d", sc.Version)
	}
	if err := validateBodies(sc); err != nil {
		return nil, Content{}, err
	}
	// The file's name is the scenario's: a file copied by hand still carries
	// the name of the one it came from, and would be saved over it.
	sc.Name = name
	recorded, err := withoutBaselines(sc)
	if err != nil {
		return nil, Content{}, err
	}
	return sc, Content{file: sha256.Sum256(data), recorded: recorded}, nil
}

func withoutBaselines(sc *Scenario) (sha256Sum, error) {
	bare := *sc
	bare.Steps = slices.Clone(sc.Steps)
	for i := range bare.Steps {
		bare.Steps[i].DOMSkeleton, bare.Steps[i].DOMSignature = nil, ""
	}
	data, err := bare.MarshalJSON()
	return sha256.Sum256(data), err
}

// ChangeSince compares the named scenario's file with what the caller loaded.
// The caller keeps other writers out until it has saved.
func (s *Store) ChangeSince(name string, loaded Content) (Change, error) {
	_, now, err := s.LoadScenarioContent(name)
	switch {
	case errors.Is(err, os.ErrNotExist):
		return Replaced, nil
	case err != nil:
		return Replaced, err
	case now.file == loaded.file:
		return Unchanged, nil
	case now.recorded == loaded.recorded:
		return BaselinesChanged, nil
	}
	return Replaced, nil
}

func (s *Store) SaveReport(name string, data []byte) error {
	path, err := s.file(name, ".report.json")
	if err != nil {
		return err
	}
	if err := s.mkdir(); err != nil {
		return err
	}
	return writeAtomic(path, data)
}

// ClearReport removes <name>.report.json, so a replay that could not even
// start never leaves an older run's report behind. A missing file is fine.
func (s *Store) ClearReport(name string) error {
	path, err := s.file(name, ".report.json")
	if err != nil {
		return err
	}
	if err := os.Remove(path); err != nil && !os.IsNotExist(err) {
		return err
	}
	return nil
}

// SaveComparison writes a compare result to <name>.compare.json.
func (s *Store) SaveComparison(name string, data []byte) error {
	path, err := s.file(name, ".compare.json")
	if err != nil {
		return err
	}
	if err := s.mkdir(); err != nil {
		return err
	}
	return writeAtomic(path, data)
}

func (s *Store) List() ([]string, error) {
	entries, err := os.ReadDir(s.dir)
	if os.IsNotExist(err) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	var names []string
	for _, e := range entries {
		n := e.Name()
		if strings.HasSuffix(n, ".json") && !strings.HasSuffix(n, ".report.json") && !strings.HasSuffix(n, ".compare.json") && !strings.HasSuffix(n, ".prev.json") {
			names = append(names, strings.TrimSuffix(n, ".json"))
		}
	}
	sort.Strings(names)
	return names, nil
}

// SavePrevious keeps sc as <name>.prev.json: the version an edit replaced.
func (s *Store) SavePrevious(sc *Scenario) error {
	path, err := s.file(sc.Name, ".prev.json")
	if err != nil {
		return err
	}
	if err := s.mkdir(); err != nil {
		return err
	}
	data, err := sc.MarshalJSON()
	if err != nil {
		return err
	}
	return writeAtomic(path, data)
}

// SaveKeepingPrevious saves sc and keeps the scenario it replaces, if any, as
// <name>.prev.json. A failed write changes neither file.
func (s *Store) SaveKeepingPrevious(sc *Scenario) error {
	path, err := s.file(sc.Name, ".json")
	if err != nil {
		return err
	}
	prev, err := s.file(sc.Name, ".prev.json")
	if err != nil {
		return err
	}
	if err := s.mkdir(); err != nil {
		return err
	}
	data, err := sc.MarshalJSON()
	if err != nil {
		return err
	}
	_, err = pathutil.ReplaceFileKeeping(path, prev, ".tmp-*", data, 0o600, pathutil.NoSync)
	return err
}

// LoadPrevious reads <name>.prev.json, the version the last edit or stop replaced.
func (s *Store) LoadPrevious(name string) (*Scenario, error) {
	path, err := s.file(name, ".prev.json")
	if err != nil {
		return nil, err
	}
	data, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	sc, err := UnmarshalScenario(data)
	if err != nil {
		return nil, err
	}
	sc.Name = name // as LoadScenarioContent does
	return sc, nil
}
