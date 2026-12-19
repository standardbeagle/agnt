// Package boardpath checks board storage paths shared by the editor and publisher.
package boardpath

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
)

// Check inspects parents first, including dangling links. Names are validated
// board filenames or assets/<filename>. Absent components may be created.
func Check(root string, names ...string) error {
	dir := filepath.Join(root, ".agnt", "designs")
	paths := []string{filepath.Join(root, ".agnt"), dir, filepath.Join(dir, "assets")}
	for _, name := range names {
		paths = append(paths, filepath.Join(dir, name))
	}
	for _, path := range paths {
		info, err := os.Lstat(path)
		if errors.Is(err, os.ErrNotExist) {
			continue
		}
		if err != nil {
			return err
		}
		if info.Mode()&os.ModeSymlink != 0 {
			return fmt.Errorf("refusing board storage through symlink %q", path)
		}
	}
	return nil
}
