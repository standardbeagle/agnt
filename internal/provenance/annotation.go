package provenance

import (
	"context"
	"errors"
	"path"
	"strings"
	"time"
)

func pluginHint(kind string, env bool) *Hint {
	dir := "the site's wp-content/mu-plugins"
	target := "<mu-plugins dir>"
	why := "Only active when WP_ENVIRONMENT_TYPE is local or development."
	switch kind {
	case "full":
		dir, target = "wp-content/mu-plugins", "wp-content/mu-plugins"
	case "bedrock":
		dir, target = "web/app/mu-plugins", "web/app/mu-plugins"
	default:
		if env {
			target = "."
			why += ` In .wp-env.json add "mappings": {"wp-content/mu-plugins/agnt-provenance.php":"./agnt-provenance.php"}.`
		}
	}
	return &Hint{Setting: "agnt wordpress plugin > " + target + "/agnt-provenance.php", File: dir, Why: why}
}

type Annotation struct {
	Path   string `json:"path"`
	Reason string `json:"reason,omitempty"`
	Status string `json:"status"`
}

// Annotations returns one result per input in order. The browser supplies
// evidence, never a root. Only successful results contain a project path.
func (l ProjectLayout) Annotations(themeDir string, paths []string) []Annotation {
	ctx, cancel := context.WithTimeout(context.Background(), time.Second)
	defer cancel()
	return l.annotations(ctx, themeDir, paths)
}

func (l ProjectLayout) annotations(ctx context.Context, themeDir string, paths []string) []Annotation {
	theme, ok := l.Theme(themeDir)
	if themeDir == "" && (l.Kind == "theme" || len(l.Themes) == 1) && len(l.Themes) > 0 {
		theme, ok = l.Themes[0], true
	}
	out := make([]Annotation, len(paths))
	for i, logical := range paths {
		if ctx.Err() != nil {
			out[i] = Annotation{Status: "unchecked", Reason: "timed out after 1 s"}
			continue
		}
		out[i].Status = "outside_project"
		kind, rel, _ := strings.Cut(logical, ":")
		var dir string
		switch kind {
		case "theme", "parent-theme":
			if !ok {
				continue
			}
			dir = theme.Dir
			if kind == "parent-theme" {
				dir = theme.parentDir
			}
		case "plugin":
			slug, file, found := strings.Cut(rel, "/")
			if !found || !valid(slug) || slug == "." {
				continue
			}
			dir, rel = l.assetDir("plugins", slug), file
		default:
			continue // Includes core: (display only) and db: (no file).
		}
		if dir == "" || !valid(rel) || rel == "." {
			continue
		}
		p := path.Join(dir, rel)
		_, err := l.reader().stat(ctx, p, annotation)
		if errors.Is(err, ErrCap) {
			out[i] = Annotation{Status: "unchecked", Reason: "timed out after 1 s"}
		} else if err == nil {
			out[i] = Annotation{Path: p, Status: "ok"}
		} else if !errors.Is(err, ErrOutsideProject) && !errors.Is(err, ErrNotEligible) {
			out[i].Status = "not_found"
		}
	}
	return out
}
