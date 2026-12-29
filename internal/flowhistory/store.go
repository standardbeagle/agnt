package flowhistory

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"

	"github.com/standardbeagle/agnt/internal/pathutil"
	"github.com/standardbeagle/agnt/internal/proxy"
	"github.com/standardbeagle/agnt/internal/replaytest"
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

// PrevSuffix ends the name of the recording a newer one of the same name
// replaced. It is listed and read like any other.
const PrevSuffix = ".prev"

// ValidNewName reports whether a recording can be started under name: its
// replaced version needs a valid name too, and that name is not for others.
func ValidNewName(name string) bool {
	return ValidName(name+PrevSuffix) && !strings.HasSuffix(name, PrevSuffix)
}

// Save writes s under project/.agnt/flows/<name>.json and returns the path. A
// recording already there is kept as <name>.prev, and replaced says so.
func Save(project string, s *Saved) (path string, replaced bool, err error) {
	if project == "" {
		return "", false, errors.New("no project directory")
	}
	if s.Recording == nil || !ValidName(s.Recording.Name) {
		return "", false, fmt.Errorf("invalid recording name")
	}
	dir := Dir(project)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return "", false, err
	}
	// Redact the whole recording together so repeated values across calls
	// are covered. Location and Referer use replaytest's URL rules.
	sc := replaytest.Scenario{Blobs: map[string]string{}}
	for i, c := range s.Recording.Calls {
		body, ok := decodeBody([]byte(c.Body), c.ContentEncoding)
		if !ok { // an undecodable body cannot be redacted, so it is not kept
			body, s.Recording.Calls[i].BodyDropped = nil, c.Body != ""
		}
		sc.Blobs[strconv.Itoa(i)] = string(body)
		sc.Recordings = append(sc.Recordings, replaytest.Recording{RequestBody: c.RequestBody, Headers: map[string]string{"Location": c.URL, "Referer": c.Page}})
	}
	for _, storm := range s.Storms {
		sc.Steps = append(sc.Steps, replaytest.Step{Navigation: &replaytest.StepNavigation{Path: storm.Page}})
	}
	replaytest.Redact(&sc, replaytest.RedactRules{})
	for i, rec := range sc.Recordings {
		c := &s.Recording.Calls[i]
		c.URL, c.Page = rec.Headers["Location"], rec.Headers["Referer"]
		c.RequestBody, c.Body, c.ContentEncoding = rec.RequestBody, sc.Blobs[strconv.Itoa(i)], ""
	}
	for i := range s.Storms {
		s.Storms[i].Page = sc.Steps[i].Navigation.Path
	}
	data, err := json.Marshal(s)
	if err != nil {
		return "", false, err
	}
	path = filepath.Join(dir, s.Recording.Name+".json")
	prev := filepath.Join(dir, s.Recording.Name+PrevSuffix+".json")
	replaced, err = pathutil.ReplaceFileKeeping(path, prev, ".tmp-*", data, 0o600, pathutil.NoSync)
	return path, replaced, err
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
