package pathutil

import (
	"errors"
	"os"
	"path/filepath"
)

// WriteFileAtomic replaces path with data so a crash leaves either the old
// file or the complete new one, never an empty or truncated file. The temp file
// is fsynced before the rename and the directory is synced after it (best
// effort: not every platform or filesystem can sync a directory handle). mode
// is applied to the temp file, so the result is private whenever mode is.
func WriteFileAtomic(path string, data []byte, mode os.FileMode) error {
	if err := ReplaceFile(path, filepath.Base(path)+".*.tmp", data, mode, SyncFile); err != nil {
		return err
	}
	if d, err := os.Open(filepath.Dir(path)); err == nil {
		_ = d.Sync()
		d.Close()
	}
	return nil
}

const (
	NoSync   = false
	SyncFile = true
)

// ReplaceFile writes a temporary file (os.CreateTemp pattern) in path's
// existing directory and renames it into place. NoSync skips fsync; SyncFile
// syncs the file before rename. Use WriteFileAtomic to sync the directory too.
func ReplaceFile(path, pattern string, data []byte, mode os.FileMode, syncFile bool) error {
	tmp, err := stage(filepath.Dir(path), pattern, data, mode, syncFile)
	if err != nil {
		return err
	}
	defer os.Remove(tmp) // no-op after a successful rename
	return os.Rename(tmp, path)
}

// ReplaceFileKeeping is ReplaceFile that keeps the file it replaces as prev, and
// reports whether there was one. Both files are written before either is renamed,
// so a full disk costs neither path nor what prev held.
func ReplaceFileKeeping(path, prev, pattern string, data []byte, mode os.FileMode, syncFile bool) (bool, error) {
	old, err := os.ReadFile(path)
	if errors.Is(err, os.ErrNotExist) {
		return false, ReplaceFile(path, pattern, data, mode, syncFile)
	}
	if err != nil {
		return false, err
	}
	dir := filepath.Dir(path)
	next, err := stage(dir, pattern, data, mode, syncFile)
	if err != nil {
		return false, err
	}
	defer os.Remove(next)
	kept, err := stage(dir, pattern, old, mode, syncFile)
	if err != nil {
		return false, err
	}
	defer os.Remove(kept)
	if err := os.Rename(kept, prev); err != nil {
		return false, err
	}
	return true, os.Rename(next, path)
}

// stage writes data to a new temporary file in dir and returns its name.
func stage(dir, pattern string, data []byte, mode os.FileMode, syncFile bool) (string, error) {
	tmp, err := os.CreateTemp(dir, pattern)
	if err != nil {
		return "", err
	}
	err = tmp.Chmod(mode)
	if err == nil {
		_, err = tmp.Write(data)
	}
	if err == nil && syncFile {
		err = tmp.Sync()
	}
	if err := errors.Join(err, tmp.Close()); err != nil {
		os.Remove(tmp.Name())
		return "", err
	}
	return tmp.Name(), nil
}
