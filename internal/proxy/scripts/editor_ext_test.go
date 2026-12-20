package scripts

import (
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"testing"
)

func TestEmbeddedEditorExtensions(t *testing.T) {
	files, err := filepath.Glob("style-editor-ext-*.js")
	// The board importer and the Figma export share Inspect's lazy transport.
	files = append(files, "board-snapshot.js", "figma-capture.js", "figma-export.js", "figma-plan.js")
	sort.Slice(files, func(i, j int) bool {
		return strings.TrimPrefix(files[i], "style-editor-ext-") < strings.TrimPrefix(files[j], "style-editor-ext-")
	})
	if err != nil || len(files) == 0 || len(files) != len(StyleEditorExtNames()) {
		t.Fatalf("extensions: %v %v", files, err)
	}
	paths := map[string]string{}
	// The source hints arrive with the source map reader they share.
	composed := map[string]string{"source": "source-map.js"}
	for i, file := range files {
		name := strings.TrimSuffix(strings.TrimPrefix(file, "style-editor-ext-"), ".js")
		data, err := os.ReadFile(file)
		if prefix, ok := composed[name]; ok && err == nil {
			var head []byte
			head, err = os.ReadFile(prefix)
			data = append(append(head, '\n'), data...)
		}
		body, ok := GetStyleEditorExt(name)
		if err != nil || !ok || body != string(data) || StyleEditorExtNames()[i] != name {
			t.Fatalf("missing or stale %s: %v", file, err)
		}
		sum := sha256.Sum256(data)
		paths[name] = fmt.Sprintf("/__devtool/style-editor-ext.%s.%x.js", name, sum[:8])
		if StyleEditorExtAssetPath(name) != paths[name] {
			t.Fatal(name)
		}
		for _, role := range []Role{RoleFull, RoleChrome, RoleContent, RolePublic} {
			if strings.Contains(GetCombinedScriptForRole(role), body) || strings.Contains(GetStyleEditor(), body) {
				t.Fatalf("%s in initial load", name)
			}
		}
	}
	encoded, _ := json.Marshal(paths)
	for _, role := range []Role{RoleFull, RoleChrome, RoleContent} {
		if !strings.Contains(GetCombinedScriptForRole(role), "window.__devtool_style_editor_ext_src = "+string(encoded)+";") {
			t.Errorf("missing extension map for %v", role)
		}
	}
}
