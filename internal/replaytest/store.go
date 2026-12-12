package replaytest

import (
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
)

// Store persists Scenarios and reports under <projectDir>/.agnt/replaytests/.
// A scenario holds the app's responses and request bodies (redacted, but
// still the app's data), so files are written owner-only (0600) in an
// owner-only directory (0700, when the store creates it).
type Store struct{ dir string }

// scenarioFileMode is the mode of every file the store writes.
const scenarioFileMode = 0o600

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
	return writeAtomic(path, data, scenarioFileMode)
}

// writeAtomic writes data to a temp file in the target's directory, then renames
// it into place. A crash mid-write leaves the stale-but-intact file (never a
// truncated one), and concurrent writers to the same path resolve last-wins
// without corruption.
func writeAtomic(path string, data []byte, perm os.FileMode) error {
	tmp, err := os.CreateTemp(filepath.Dir(path), ".tmp-*")
	if err != nil {
		return err
	}
	tmpName := tmp.Name()
	if _, err := tmp.Write(data); err != nil {
		tmp.Close()
		os.Remove(tmpName)
		return err
	}
	if err := tmp.Close(); err != nil {
		os.Remove(tmpName)
		return err
	}
	if err := os.Chmod(tmpName, perm); err != nil {
		os.Remove(tmpName)
		return err
	}
	if err := os.Rename(tmpName, path); err != nil {
		os.Remove(tmpName)
		return err
	}
	return nil
}

func (s *Store) LoadScenario(name string) (*Scenario, error) {
	path, err := s.file(name, ".json")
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
	if sc.Version < 0 || sc.Version > ScenarioVersion {
		return nil, fmt.Errorf("unsupported scenario version %d", sc.Version)
	}
	if err := validateBodies(sc); err != nil {
		return nil, err
	}
	return sc, nil
}

func (s *Store) SaveReport(name string, data []byte) error {
	path, err := s.file(name, ".report.json")
	if err != nil {
		return err
	}
	if err := s.mkdir(); err != nil {
		return err
	}
	return writeAtomic(path, data, scenarioFileMode)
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
	return writeAtomic(path, data, scenarioFileMode)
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
	return writeAtomic(path, data, scenarioFileMode)
}

// LoadPrevious reads <name>.prev.json, the version the last edit replaced.
func (s *Store) LoadPrevious(name string) (*Scenario, error) {
	path, err := s.file(name, ".prev.json")
	if err != nil {
		return nil, err
	}
	data, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	return UnmarshalScenario(data)
}
