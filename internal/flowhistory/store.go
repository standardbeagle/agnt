package flowhistory

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"

	"github.com/standardbeagle/agnt/internal/proxy"
)

// Saved is the on-disk form of one recording: the raw recording plus the
// render storms reported during it. The report is recomputed on load, so a
// rule change re-analyses old recordings.
type Saved struct {
	Recording *proxy.FlowRecording `json:"recording"`
	Storms    []RenderStorm        `json:"storms,omitempty"`
}

var validName = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$`)

// ValidName reports whether name is usable as a recording file name.
func ValidName(name string) bool {
	return validName.MatchString(name) && !strings.Contains(name, "..")
}

// Dir is the recordings directory under a project.
func Dir(project string) string { return filepath.Join(project, ".agnt", "flows") }

// Save writes s under project/.agnt/flows/<name>.json and returns the path.
func Save(project string, s *Saved) (string, error) {
	if project == "" {
		return "", errors.New("no project directory")
	}
	if s.Recording == nil || !ValidName(s.Recording.Name) {
		return "", fmt.Errorf("invalid recording name")
	}
	dir := Dir(project)
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return "", err
	}
	data, err := json.Marshal(s)
	if err != nil {
		return "", err
	}
	path := filepath.Join(dir, s.Recording.Name+".json")
	tmp := path + ".tmp"
	if err := os.WriteFile(tmp, data, 0o644); err != nil {
		return "", err
	}
	return path, os.Rename(tmp, path)
}

// Load reads a saved recording.
func Load(project, name string) (*Saved, error) {
	if !ValidName(name) {
		return nil, fmt.Errorf("invalid recording name %q", name)
	}
	data, err := os.ReadFile(filepath.Join(Dir(project), name+".json"))
	if err != nil {
		return nil, err
	}
	var s Saved
	if err := json.Unmarshal(data, &s); err != nil {
		return nil, fmt.Errorf("recording %s is unreadable: %w", name, err)
	}
	if s.Recording == nil {
		return nil, fmt.Errorf("recording %s has no calls section", name)
	}
	return &s, nil
}

// List returns the saved recording names, sorted.
func List(project string) ([]string, error) {
	ents, err := os.ReadDir(Dir(project))
	if errors.Is(err, os.ErrNotExist) {
		return []string{}, nil
	}
	if err != nil {
		return nil, err
	}
	names := []string{}
	for _, e := range ents {
		if n, ok := strings.CutSuffix(e.Name(), ".json"); ok && !e.IsDir() {
			names = append(names, n)
		}
	}
	sort.Strings(names)
	return names, nil
}
