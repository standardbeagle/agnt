package pathutil

import (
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
	tmp, err := os.CreateTemp(filepath.Dir(path), pattern)
	if err != nil {
		return err
	}
	tmpName := tmp.Name()
	defer os.Remove(tmpName) // no-op after a successful rename
	if err := tmp.Chmod(mode); err != nil {
		tmp.Close()
		return err
	}
	if _, err := tmp.Write(data); err != nil {
		tmp.Close()
		return err
	}
	if syncFile {
		if err := tmp.Sync(); err != nil {
			tmp.Close()
			return err
		}
	}
	if err := tmp.Close(); err != nil {
		return err
	}
	return os.Rename(tmpName, path)
}
