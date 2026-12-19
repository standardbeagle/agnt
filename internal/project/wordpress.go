package project

import (
	"context"
	"encoding/json"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"time"

	"gopkg.in/yaml.v3"
)

// WordPressHeader follows get_file_data's header boundary. A declaration
// further down a stylesheet or PHP file is not installation evidence.
func WordPressHeader(data []byte, key string) string {
	for _, line := range strings.Split(strings.ReplaceAll(string(data[:min(len(data), 8192)]), "\r", "\n"), "\n") {
		k, v, ok := strings.Cut(strings.TrimLeft(line, " \t/*#@"), ":")
		if ok && strings.EqualFold(k, key) {
			v, _, _ = strings.Cut(v, "*/")
			v, _, _ = strings.Cut(v, "?>")
			return strings.TrimSpace(v)
		}
	}
	return ""
}

func wpFile(ctx context.Context, root *os.Root, name string) bool {
	if ctx.Err() != nil {
		return false
	}
	st, err := root.Stat(name)
	return err == nil && st.Mode().IsRegular()
}

// WordPressPrivatePath applies to project-relative names, including resolved
// symlink targets. Installation markers may be statted but never read.
func WordPressPrivatePath(name string) bool {
	rel := "/" + strings.ToLower(filepath.ToSlash(name)) + "/"
	return strings.Contains(rel, "/wp-config.php/") || strings.Contains(rel, "/config/application.php/") ||
		strings.Contains(rel, "/.env") || strings.Contains(rel, "/wp-content/uploads/")
}

func wpRead(ctx context.Context, root *os.Root, name string, n int64) []byte {
	if WordPressPrivatePath(name) || ctx.Err() != nil {
		return nil
	}
	// A marker or its parent directory may alias a private file or tree.
	for p := name; p != "."; p = filepath.Dir(p) {
		st, err := root.Lstat(p)
		if err != nil || st.Mode()&os.ModeSymlink != 0 || p == name && !st.Mode().IsRegular() {
			return nil
		}
	}
	if ctx.Err() != nil {
		return nil
	}
	f, err := root.Open(name)
	if err != nil {
		return nil
	}
	defer f.Close()
	if ctx.Err() != nil {
		return nil
	}
	b, err := io.ReadAll(io.LimitReader(f, n))
	if err != nil {
		return nil
	}
	return b
}

// WordPressKind is shared with provenance so a package.json or composer.json
// cannot change which WordPress directory layout the two detectors see.
func WordPressKind(root *os.Root) string {
	ctx, cancel := context.WithTimeout(context.Background(), time.Second)
	defer cancel()
	return WordPressKindContext(ctx, root)
}
func WordPressKindContext(ctx context.Context, root *os.Root) string {
	if wpFile(ctx, root, "wp-config.php") || wpFile(ctx, root, "wp-load.php") && wpFile(ctx, root, "wp-includes/version.php") {
		return "full"
	}
	if ctx.Err() != nil {
		return ""
	}
	if st, err := root.Stat("web/wp"); err == nil && st.IsDir() && wpFile(ctx, root, "config/application.php") {
		return "bedrock"
	}
	if WordPressHeader(wpRead(ctx, root, "style.css", 8192), "Theme Name") != "" {
		return "theme"
	}
	if ctx.Err() != nil {
		return ""
	}
	dir, err := root.Open(".")
	if err != nil {
		return ""
	}
	defer dir.Close()
	if ctx.Err() != nil {
		return ""
	}
	entries, _ := dir.ReadDir(20000)
	for _, e := range entries {
		if ctx.Err() != nil {
			return ""
		}
		if strings.HasSuffix(e.Name(), ".php") && WordPressHeader(wpRead(ctx, root, e.Name(), 8192), "Plugin Name") != "" {
			return "plugin"
		}
	}
	return ""
}

func augmentWordPress(p *Project) {
	root, err := os.OpenRoot(p.Path)
	if err != nil {
		return
	}
	defer root.Close()
	ctx := context.Background()
	kind := WordPressKind(root)
	stack, px := wpStack(ctx, root, filepath.Base(p.Path))
	if kind == "" && stack.Name == "" && !wpFile(ctx, root, ".wp-env.json") {
		return
	}
	m := p.Metadata
	m["cms"] = "wordpress"
	m["wp_layout"] = kind
	if m["framework"] == "" {
		m["framework"] = "wordpress"
	}
	if kind == "theme" {
		m["wp_theme"] = filepath.Base(p.Path)
		parent := WordPressHeader(wpRead(ctx, root, "style.css", 8192), "Template")
		hasIndex := func(dir string) bool {
			return wpFile(ctx, root, filepath.Join(dir, "templates/index.html")) || wpFile(ctx, root, filepath.Join(dir, "block-templates/index.html"))
		}
		block := hasIndex(".")
		m["wp_block_theme"] = strconv.FormatBool(block)
		if parent != "" {
			m["wp_parent_theme"] = parent
			if !block {
				m["wp_block_theme"] = "unknown"
				if filepath.IsLocal(parent) && filepath.Base(parent) == parent && parent != "." && WordPressHeader(wpRead(ctx, root, filepath.Join(parent, "style.css"), 8192), "Theme Name") != "" {
					m["wp_block_theme"] = strconv.FormatBool(hasIndex(parent))
				}
			}
		}
	}
	if m["compose"] != "" {
		return
	}
	switch {
	case stack.Name != "":
		p.Servers = append(p.Servers, stack)
		p.Proxies = append(p.Proxies, px)
	case kind == "full" || kind == "bedrock" || wpFile(ctx, root, ".wp-env.json"):
		// An invalid wp-env file is not permission to start Playground.
		m["wp_attach"] = "true"
	case !p.hasServer():
		p.Servers = append(p.Servers, Server{Name: "wordpress", Run: "npx @wp-playground/cli@latest start", Port: 9400, Proxy: true})
	}
}

var wpHostLabel = regexp.MustCompile(`^[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?$`)

// HasWordPressStack lets provenance recognise stack-only projects using
// the same markers and YAML parsing as the project augmenter.
func HasWordPressStack(root *os.Root, base string) bool {
	return HasWordPressStackContext(context.Background(), root, base)
}
func HasWordPressStackContext(ctx context.Context, root *os.Root, base string) bool {
	if wpFile(ctx, root, ".wp-env.json") {
		return true
	}
	stack, _ := wpStack(ctx, root, base)
	return stack.Name != ""
}

func wpStack(ctx context.Context, root *os.Root, base string) (Server, PortProxy) {
	if wpFile(ctx, root, ".wp-env.json") {
		var env struct{ Port *int }
		if json.Unmarshal(wpRead(ctx, root, ".wp-env.json", 1<<20), &env) == nil {
			port := 8888
			if env.Port != nil {
				port = *env.Port
			}
			if port > 0 && port <= 65535 {
				return Server{Name: "wp-env", Run: "npx wp-env start"}, PortProxy{Name: "wordpress", Port: port}
			}
		}
	}
	for _, stack := range []struct{ file, key, name, suffix string }{
		{".ddev/config.yaml", "type", "ddev", ".ddev.site"}, {".lando.yml", "recipe", "lando", ".lndo.site"},
	} {
		var cfg map[string]any
		if yaml.Unmarshal(wpRead(ctx, root, stack.file, 1<<20), &cfg) != nil || cfg[stack.key] != "wordpress" {
			continue
		}
		name, _ := cfg["name"].(string)
		if name == "" && stack.name == "ddev" {
			name = base
		}
		if wpHostLabel.MatchString(name) {
			return Server{Name: stack.name, Run: stack.name + " start"}, PortProxy{Name: "wordpress", Target: "https://" + name + stack.suffix}
		}
	}
	return Server{}, PortProxy{}
}
