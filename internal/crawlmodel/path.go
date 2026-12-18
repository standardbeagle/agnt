package crawlmodel

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"
)

// ModelPath validates both inputs at use time. A symlink under the configured
// models directory must not select a file outside the approved project.
func ModelPath(project, models, name string) (string, error) {
	if name == "" || name == "." || !filepath.IsLocal(name) || filepath.Base(name) != name || strings.ContainsAny(name, "/\\") {
		return "", fmt.Errorf("invalid model name %q", name)
	}
	root, err := os.OpenRoot(project)
	if err != nil {
		return "", err
	}
	defer root.Close()
	base := filepath.Join(models, name)
	for _, suffix := range []string{".kdl", ".agnt.json"} {
		info, err := root.Stat(base + suffix)
		if err != nil {
			return "", err
		}
		if !info.Mode().IsRegular() {
			return "", fmt.Errorf("expected regular file %s", base+suffix)
		}
	}
	return filepath.Join(project, base), nil
}
