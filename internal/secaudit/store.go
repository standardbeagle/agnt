package secaudit

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"sync"
	"time"
)

// MutationStoreFile is where a project's accepted mutation tests live,
// relative to the project directory.
const MutationStoreFile = ".agnt/security/mutation-tests.json"

// StoredMutation is an accepted recommended test, with what happened the
// last time it ran. Regression marks a test that has passed at least once:
// it is part of the project's regression set, and a later failure of it is
// a regression.
type StoredMutation struct {
	MutationTest
	AcceptedAt time.Time        `json:"accepted_at"`
	LastRun    *MutationRunMark `json:"last_run,omitempty"`
	Regression bool             `json:"regression"`
}

// MutationRunMark is the outcome of a stored test's latest run.
type MutationRunMark struct {
	At      time.Time `json:"at"`
	Outcome string    `json:"outcome"`
	Status  int       `json:"status,omitempty"`
	Reason  string    `json:"reason,omitempty"`
}

type mutationFile struct {
	Version int              `json:"version"`
	Note    string           `json:"note"`
	Tests   []StoredMutation `json:"tests"`
}

const mutationFileNote = "Accepted security mutation tests for this project, managed by agnt security_audit (actions validate, tests, run-test, regress). Tests marked regression passed once; re-run them with action regress."

// MutationStore persists a project's accepted mutation tests. It holds no
// secrets: tests carry methods, paths, parameter names and wording only.
type MutationStore struct {
	path string
}

// storeLocks serialises writers to the same file within this process.
var storeLocks sync.Map // path -> *sync.Mutex

// NewMutationStore opens the store under projectDir. projectDir must be an
// absolute directory; a relative one would resolve against the process cwd.
func NewMutationStore(projectDir string) (*MutationStore, error) {
	if projectDir == "" || !filepath.IsAbs(projectDir) {
		return nil, fmt.Errorf("mutation tests need an absolute project directory, got %q", projectDir)
	}
	return &MutationStore{path: filepath.Join(projectDir, filepath.FromSlash(MutationStoreFile))}, nil
}

// Path is the store file's location.
func (s *MutationStore) Path() string { return s.path }

func (s *MutationStore) lock() func() {
	v, _ := storeLocks.LoadOrStore(s.path, &sync.Mutex{})
	m := v.(*sync.Mutex)
	m.Lock()
	return m.Unlock
}

// Load returns the stored tests; a missing file is an empty store.
func (s *MutationStore) Load() ([]StoredMutation, error) {
	defer s.lock()()
	return s.load()
}

func (s *MutationStore) load() ([]StoredMutation, error) {
	raw, err := os.ReadFile(s.path)
	if errors.Is(err, os.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	var f mutationFile
	if err := json.Unmarshal(raw, &f); err != nil {
		return nil, fmt.Errorf("%s is not a mutation-test file: %w", s.path, err)
	}
	return f.Tests, nil
}

func (s *MutationStore) save(tests []StoredMutation) error {
	if err := os.MkdirAll(filepath.Dir(s.path), 0o755); err != nil {
		return err
	}
	raw, err := json.MarshalIndent(mutationFile{Version: 1, Note: mutationFileNote, Tests: tests}, "", "  ")
	if err != nil {
		return err
	}
	tmp, err := os.CreateTemp(filepath.Dir(s.path), ".mutation-tests-*.json")
	if err != nil {
		return err
	}
	if _, err := tmp.Write(append(raw, '\n')); err != nil {
		tmp.Close()
		os.Remove(tmp.Name())
		return err
	}
	if err := tmp.Close(); err != nil {
		os.Remove(tmp.Name())
		return err
	}
	return os.Rename(tmp.Name(), s.path)
}

// Accept adds tests not already stored (by ID) and returns how many were new.
func (s *MutationStore) Accept(tests []MutationTest, now time.Time) (int, error) {
	defer s.lock()()
	cur, err := s.load()
	if err != nil {
		return 0, err
	}
	have := map[string]bool{}
	for _, t := range cur {
		have[t.ID] = true
	}
	added := 0
	for _, t := range tests {
		if have[t.ID] {
			continue
		}
		have[t.ID] = true
		t.Status = "not_run"
		cur = append(cur, StoredMutation{MutationTest: t, AcceptedAt: now})
		added++
	}
	if added == 0 {
		return 0, nil
	}
	return added, s.save(cur)
}

// Record stores each result on its test. A pass puts the test in the
// regression set; it stays there through later failures.
func (s *MutationStore) Record(results []MutationResult, now time.Time) error {
	defer s.lock()()
	cur, err := s.load()
	if err != nil {
		return err
	}
	byID := map[string]MutationResult{}
	for _, r := range results {
		byID[r.TestID] = r
	}
	for i := range cur {
		r, ok := byID[cur[i].ID]
		if !ok {
			continue
		}
		cur[i].LastRun = &MutationRunMark{At: now, Outcome: r.Outcome, Status: r.Status, Reason: r.Reason}
		cur[i].Status = "run"
		cur[i].AgntRan = true
		if r.Outcome == MutationPassed {
			cur[i].Regression = true
		}
	}
	return s.save(cur)
}

// Select returns the stored tests with the given IDs, in that order, and the
// IDs that are not stored.
func (s *MutationStore) Select(ids []string) ([]MutationTest, []string, error) {
	cur, err := s.Load()
	if err != nil {
		return nil, nil, err
	}
	byID := map[string]MutationTest{}
	for _, t := range cur {
		byID[t.ID] = t.MutationTest
	}
	var out []MutationTest
	var missing []string
	for _, id := range ids {
		if t, ok := byID[id]; ok {
			out = append(out, t)
		} else {
			missing = append(missing, id)
		}
	}
	return out, missing, nil
}

// RegressionSet returns every stored test that has passed at least once.
func (s *MutationStore) RegressionSet() ([]MutationTest, error) {
	cur, err := s.Load()
	if err != nil {
		return nil, err
	}
	var out []MutationTest
	for _, t := range cur {
		if t.Regression {
			out = append(out, t.MutationTest)
		}
	}
	return out, nil
}
