package designlib

import (
	"errors"
	"fmt"
	"io/fs"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"time"
)

// A saved library is a design library under a name, recorded by walking the
// app. It is a measurement: it never changes, and another never overwrites it.

var savedNameRe = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$`)

// CurrentLibrary is what a comparison calls the library a crawl keeps.
const CurrentLibrary = "current"

var errSavedTaken = errors.New("a saved library of this name already exists")

// deviceNameRe matches the names Windows keeps for devices, with any extension.
var deviceNameRe = regexp.MustCompile(`(?i)^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)`)

func validSavedName(name string) bool {
	return !deviceNameRe.MatchString(name) && savedNameRe.MatchString(name) && !strings.Contains(name, "..") && !strings.HasSuffix(name, ".") && !strings.EqualFold(name, CurrentLibrary)
}

func savedRoot(project string) string { return filepath.Join(Dir(project), "saved") }

// ownDir refuses a link in the way of the saved libraries: a cloned project
// must not choose where on this computer agnt reads and writes.
func ownDir(project string) error {
	for _, dir := range []string{filepath.Dir(Dir(project)), Dir(project), savedRoot(project)} {
		st, err := os.Lstat(dir)
		if errors.Is(err, fs.ErrNotExist) {
			return nil
		}
		if err != nil {
			return err
		}
		if !st.IsDir() {
			return fmt.Errorf("%s is not a directory: agnt does not follow a link for its saved libraries", dir)
		}
	}
	return nil
}

// CheckSavedName refuses a name that is unusable or taken.
func CheckSavedName(project, name string) error {
	if !validSavedName(name) {
		return fmt.Errorf("a saved library's name is letters, digits, dot, dash or underscore, at most 64, and not %q or a Windows device name such as con", CurrentLibrary)
	}
	if err := ownDir(project); err != nil {
		return err
	}
	if _, err := os.Lstat(filepath.Join(savedRoot(project), name)); err == nil {
		return fmt.Errorf("%w: %q; choose another name", errSavedTaken, name)
	} else if !errors.Is(err, fs.ErrNotExist) {
		return err
	}
	return nil
}

// freeSavedName is name, or name-2, name-3 when another recording took it since
// this one started: a stop must neither overwrite that one nor strand its own.
func freeSavedName(project, name string) (string, error) {
	err := CheckSavedName(project, name)
	for i := 2; errors.Is(err, errSavedTaken) && i < 100; i++ {
		suffix := fmt.Sprintf("-%d", i)
		next := name[:min(len(name), 64-len(suffix))] + suffix
		if err = CheckSavedName(project, next); err == nil {
			return next, nil
		}
	}
	return name, err
}

// SaveWalk stores a walk's readings as a saved library, all or nothing, and
// returns the name used and the library.
func SaveWalk(project, name string, started time.Time, readings []WalkReading, walk Walk) (string, *Store, error) {
	name, err := freeSavedName(project, name)
	if err != nil {
		return "", nil, err
	}
	walk.Readings = len(readings)
	pages := mergeWalk(readings, &walk)
	if len(pages) == 0 {
		return "", nil, ErrWalkUnreadable
	}
	root := savedRoot(project)
	if err := os.MkdirAll(root, 0o700); err != nil {
		return "", nil, err
	}
	tmp, err := os.MkdirTemp(root, ".tmp-")
	if err != nil {
		return "", nil, err
	}
	defer os.RemoveAll(tmp)
	s, err := openDir(tmp)
	if err != nil {
		return "", nil, err
	}
	for i := range pages {
		s.data.Pages[pages[i].Route] = &pages[i]
	}
	s.data.Crawl = &Crawl{StartedAt: started, EndedAt: time.Now(), Visited: len(pages), Stopped: "done", Walk: &walk}
	if err := s.saveLocked(saveWhole); err != nil {
		return "", nil, err
	}
	s.saved = name
	// A copy to open without agnt running.
	onDisk := *s.Summary()
	onDisk.onDisk = true
	page, err := RenderView(&onDisk, filepath.Base(project), NewNonce())
	if err != nil {
		return "", nil, err
	}
	if err := os.WriteFile(filepath.Join(tmp, "index.html"), page, 0o600); err != nil {
		return "", nil, err
	}
	dir := filepath.Join(root, name)
	if err := os.Rename(tmp, dir); err != nil {
		return "", nil, err
	}
	s.dir = dir
	return name, s, nil
}

// OpenSaved loads the saved library called name.
func OpenSaved(project, name string) (*Store, error) {
	if !validSavedName(name) {
		return nil, fmt.Errorf("%q is not a saved library's name", name)
	}
	if err := ownDir(project); err != nil {
		return nil, err
	}
	dir := filepath.Join(savedRoot(project), name)
	for _, p := range []string{dir, filepath.Join(dir, "library.json")} {
		st, err := os.Lstat(p)
		if errors.Is(err, fs.ErrNotExist) {
			return nil, fmt.Errorf("no saved library named %q: %w", name, fs.ErrNotExist)
		}
		if err != nil {
			return nil, err
		}
		if st.Mode()&fs.ModeSymlink != 0 {
			return nil, fmt.Errorf("saved library %q is a link, which agnt does not follow", name)
		}
	}
	s, err := openDir(dir)
	if err != nil {
		return nil, err
	}
	// The project's own library starts over when its file cannot be read. A
	// saved one has nothing to rebuild it from, so it says so.
	if len(s.data.Pages) == 0 {
		return nil, fmt.Errorf("saved library %q cannot be read by this agnt", name)
	}
	s.saved = name
	return s, nil
}

// SavedURL is a saved library's page.
func SavedURL(name string) string { return ViewPath + "?library=" + url.QueryEscape(name) }

// SavedLibrary is one entry of ListSaved.
type SavedLibrary struct {
	Name    string    `json:"name"`
	SavedAt time.Time `json:"saved_at"`
}

// ListSaved lists the saved libraries, newest first.
func ListSaved(project string) ([]SavedLibrary, error) {
	out := []SavedLibrary{}
	if err := ownDir(project); err != nil {
		return nil, err
	}
	ents, err := os.ReadDir(savedRoot(project))
	if errors.Is(err, fs.ErrNotExist) {
		return out, nil
	}
	if err != nil {
		return nil, err
	}
	for _, e := range ents {
		if !e.IsDir() || !validSavedName(e.Name()) {
			continue
		}
		if st, err := os.Lstat(filepath.Join(savedRoot(project), e.Name(), "library.json")); err == nil && st.Mode().IsRegular() {
			out = append(out, SavedLibrary{Name: e.Name(), SavedAt: st.ModTime()})
		}
	}
	sort.Slice(out, func(i, j int) bool {
		if !out[i].SavedAt.Equal(out[j].SavedAt) {
			return out[i].SavedAt.After(out[j].SavedAt)
		}
		return out[i].Name > out[j].Name
	})
	return out, nil
}
