package uiinventory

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

var validName = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$`)

// ValidName reports whether name can be an inventory's directory name.
func ValidName(name string) bool {
	return validName.MatchString(name) && !strings.Contains(name, "..") && !strings.HasSuffix(name, ".")
}

// Dir is the inventory store of a project.
func Dir(project string) string { return filepath.Join(project, ".agnt", "inventory") }

const dataFile = "inventory.json"

var errNameTaken = errors.New("an inventory of this name already exists")

// CheckName refuses a name that is unusable or taken: an inventory is a
// measurement, so a second one never overwrites the first.
func CheckName(project, name string) error {
	if !ValidName(name) {
		return errors.New("an inventory name is letters, digits, dot, dash or underscore, at most 64")
	}
	if project == "" {
		return errors.New("this proxy belongs to no project directory, so an inventory has nowhere to be saved")
	}
	// A cloned project must not choose where on this computer agnt writes.
	if st, err := os.Lstat(Dir(project)); err == nil && !st.IsDir() {
		return fmt.Errorf("%s is not a directory: agnt does not follow a link for its inventories", Dir(project))
	}
	if _, err := os.Lstat(filepath.Join(Dir(project), name)); err == nil {
		return fmt.Errorf("%w: %q; choose another name", errNameTaken, name)
	} else if !errors.Is(err, os.ErrNotExist) {
		return err
	}
	return nil
}

// freeName returns name, or the first free name-2, name-3 when another
// recording was saved as name since this one started: a stop must neither
// overwrite that one nor strand its own.
func freeName(project, name string) (string, error) {
	err := CheckName(project, name)
	for i := 2; errors.Is(err, errNameTaken) && i < 100; i++ {
		suffix := fmt.Sprintf("-%d", i)
		next := name[:min(len(name), 64-len(suffix))] + suffix
		if err = CheckName(project, next); err == nil {
			return next, nil
		}
	}
	return name, err
}

// Save analyses rec and writes its data and static catalogue under
// project/.agnt/inventory/<name>/, all or nothing. It returns the directory;
// inv.Name is the name used.
func Save(project string, rec *proxy.InventoryRecording) (inv *Inventory, dir string, err error) {
	name, err := freeName(project, rec.Name)
	if err != nil {
		return nil, "", err
	}
	named := *rec
	named.Name = name
	rec = &named
	if inv, err = Analyze(rec); err != nil {
		return nil, "", err
	}
	root := Dir(project)
	if err := os.MkdirAll(root, 0o700); err != nil {
		return nil, "", err
	}
	// An inventory is one machine's fonts at one moment: not committed unless
	// the developer removes this file.
	ignore, err := os.OpenFile(filepath.Join(root, ".gitignore"), os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
	if err == nil {
		_, werr := ignore.WriteString("# agnt UI inventories. Delete this file to commit them.\n*\n")
		err = errors.Join(werr, ignore.Close())
	} else if errors.Is(err, os.ErrExist) {
		err = nil
	}
	if err != nil {
		return nil, "", err
	}
	tmp, err := os.MkdirTemp(root, ".tmp-")
	if err != nil {
		return nil, "", err
	}
	defer os.RemoveAll(tmp)
	data, err := json.Marshal(inv)
	if err != nil {
		return nil, "", err
	}
	if err := os.WriteFile(filepath.Join(tmp, dataFile), data, 0o600); err != nil {
		return nil, "", err
	}
	cat, err := Render(inv, OnDisk)
	if err != nil {
		return nil, "", err
	}
	for name, page := range cat {
		if err := os.WriteFile(filepath.Join(tmp, name), page.Body, 0o600); err != nil {
			return nil, "", err
		}
	}
	dir = filepath.Join(root, rec.Name)
	return inv, dir, os.Rename(tmp, dir)
}

// Load reads a stored inventory.
func Load(project, name string) (*Inventory, error) {
	if !ValidName(name) {
		return nil, fmt.Errorf("invalid inventory name %q", name)
	}
	inv, err := LoadDir(filepath.Join(Dir(project), name))
	if errors.Is(err, os.ErrNotExist) {
		return nil, fmt.Errorf("no inventory named %q: %w", name, os.ErrNotExist)
	}
	return inv, err
}

// LoadDir reads the inventory stored in dir.
func LoadDir(dir string) (*Inventory, error) {
	data, err := os.ReadFile(filepath.Join(dir, dataFile))
	if err != nil {
		return nil, err
	}
	name := filepath.Base(dir)
	var inv Inventory
	if err := json.Unmarshal(data, &inv); err != nil {
		return nil, fmt.Errorf("inventory %s is unreadable: %w", name, err)
	}
	if inv.Version != Version {
		return nil, fmt.Errorf("inventory %s has version %d, this agnt reads %d", name, inv.Version, Version)
	}
	return &inv, nil
}

// List returns the stored inventory names, newest first.
func List(project string) ([]string, error) {
	ents, err := os.ReadDir(Dir(project))
	if errors.Is(err, os.ErrNotExist) {
		return []string{}, nil
	}
	if err != nil {
		return nil, err
	}
	type item struct {
		name string
		at   int64
	}
	var items []item
	for _, e := range ents {
		if !e.IsDir() || !ValidName(e.Name()) {
			continue
		}
		if st, err := os.Stat(filepath.Join(Dir(project), e.Name(), dataFile)); err == nil {
			items = append(items, item{e.Name(), st.ModTime().UnixNano()})
		}
	}
	sort.Slice(items, func(i, j int) bool {
		if items[i].at != items[j].at {
			return items[i].at > items[j].at
		}
		return items[i].name > items[j].name
	})
	names := make([]string, len(items))
	for i, it := range items {
		names[i] = it.name
	}
	return names, nil
}
