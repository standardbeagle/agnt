package project

import (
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

func wpFile(root *os.Root, name string) bool {
	st, err := root.Stat(name)
	return err == nil && st.Mode().IsRegular()
}

func wpRead(root *os.Root, name string, n int64) []byte {
	if !wpFile(root, name) {
		return nil
	}
	f, err := root.Open(name)
	if err != nil {
		return nil
	}
	defer f.Close()
	b, err := io.ReadAll(io.LimitReader(f, n))
	if err != nil {
		return nil
	}
	return b
}

// WordPressKind is shared with provenance so a package.json or composer.json
// cannot change which WordPress directory layout the two detectors see.
func WordPressKind(root *os.Root) string {
	if wpFile(root, "wp-config.php") || wpFile(root, "wp-load.php") && wpFile(root, "wp-includes/version.php") {
		return "full"
	}
	if st, err := root.Stat("web/wp"); err == nil && st.IsDir() && wpFile(root, "config/application.php") {
		return "bedrock"
	}
	if WordPressHeader(wpRead(root, "style.css", 8192), "Theme Name") != "" {
		return "theme"
	}
	dir, err := root.Open(".")
	if err != nil {
		return ""
	}
	defer dir.Close()
	deadline := time.Now().Add(time.Second)
	entries, _ := dir.ReadDir(20000)
	for _, e := range entries {
		if time.Now().After(deadline) {
			return ""
		}
		if strings.HasSuffix(e.Name(), ".php") && WordPressHeader(wpRead(root, e.Name(), 8192), "Plugin Name") != "" {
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
	kind := WordPressKind(root)
	stack, px := wpStack(root, filepath.Base(p.Path))
	if kind == "" && stack.Name == "" && !wpFile(root, ".wp-env.json") {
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
		parent := WordPressHeader(wpRead(root, "style.css", 8192), "Template")
		hasIndex := func(dir string) bool {
			return wpFile(root, filepath.Join(dir, "templates/index.html")) || wpFile(root, filepath.Join(dir, "block-templates/index.html"))
		}
		block := hasIndex(".")
		m["wp_block_theme"] = strconv.FormatBool(block)
		if parent != "" {
			m["wp_parent_theme"] = parent
			if !block {
				m["wp_block_theme"] = "unknown"
				if filepath.IsLocal(parent) && filepath.Base(parent) == parent && parent != "." && WordPressHeader(wpRead(root, filepath.Join(parent, "style.css"), 8192), "Theme Name") != "" {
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
	case kind == "full" || kind == "bedrock" || wpFile(root, ".wp-env.json"):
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
	if wpFile(root, ".wp-env.json") {
		return true
	}
	stack, _ := wpStack(root, base)
	return stack.Name != ""
}

func wpStack(root *os.Root, base string) (Server, PortProxy) {
	if wpFile(root, ".wp-env.json") {
		var env struct{ Port *int }
		if json.Unmarshal(wpRead(root, ".wp-env.json", 1<<20), &env) == nil {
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
		if yaml.Unmarshal(wpRead(root, stack.file, 1<<20), &cfg) != nil || cfg[stack.key] != "wordpress" {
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
