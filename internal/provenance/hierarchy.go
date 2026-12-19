package provenance

import (
	"errors"
	"fmt"
	"io/fs"
	"path"
	"slices"
	"strconv"
	"strings"
)

type HierarchyInput struct {
	BodyClasses   []string `json:"body_classes"`
	PostType      string   `json:"post_type"`
	Slug          string   `json:"slug"`
	SlugInferred  bool     `json:"slug_inferred"`
	Template      string   `json:"template"`
	TemplateKnown bool     `json:"template_known"`
	IsFrontPage   bool     `json:"is_front_page"`
	IsPostsPage   bool     `json:"is_posts_page"`
}

func (i HierarchyInput) has(c string) bool { return slices.Contains(i.BodyClasses, c) }
func (i HierarchyInput) part(prefix string, numeric bool) string {
	for _, c := range i.BodyClasses {
		v, ok := strings.CutPrefix(c, prefix)
		if !ok || v == "" {
			continue
		}
		_, err := strconv.ParseUint(v, 10, 64)
		if numeric == (err == nil) {
			return v
		}
	}
	return ""
}

type step struct {
	name     string
	unknown  string
	assigned bool
}

func (i HierarchyInput) steps(block bool) []step {
	var steps []step
	add := func(names ...string) {
		for _, n := range names {
			steps = append(steps, step{name: n})
		}
	}
	input := func(prefix, value, key string) {
		if value != "" {
			add(prefix + value)
		} else {
			steps = append(steps, step{name: prefix, unknown: key})
		}
	}
	assigned := func(typ string) {
		name := i.Template
		if i.TemplateKnown || name != "" {
			if name != "" && name != "default" {
				if !valid(name) || !block && !strings.HasSuffix(name, ".php") || block && strings.Contains(name, "/") {
					steps = append(steps, step{unknown: "invalid template"})
					return
				}
				if !block {
					name = strings.TrimSuffix(name, ".php")
				}
				steps = append(steps, step{name: name, assigned: true})
			}
			return
		}
		if !i.has(typ + "-template-default") {
			// WordPress emits directory components as well as the full sanitized path.
			var longest string
			for _, c := range i.BodyClasses {
				if v, ok := strings.CutPrefix(c, typ+"-template-"); ok && len(v) > len(longest) {
					longest = v
				}
			}
			steps = append(steps, step{name: longest, unknown: "assigned template", assigned: true})
		}
	}
	front := i.IsFrontPage || i.has("home")
	if front {
		add("front-page")
	}
	switch {
	case i.IsPostsPage || i.has("blog"):
		add("home")
	case i.has("error404") || i.has("404"):
		add("404")
	case i.has("search"):
		add("search")
	case i.has("page") || i.part("page-id-", true) != "" || front && i.PostType == "page":
		assigned("page")
		input("page-", i.Slug, "slug")
		input("page-", i.part("page-id-", true), "page ID")
		add("page", "singular")
	case i.has("attachment") || i.part("postid-", true) != "" || i.has("single") || i.part("single-", false) != "":
		typ := i.PostType
		if typ == "" {
			typ = i.part("single-", false)
		}
		if i.has("attachment") || typ == "attachment" {
			typ = "attachment"
			if mime := i.part("attachment-", false); mime != "" {
				major, sub, _ := strings.Cut(mime, "-")
				add(major)
				if sub != "" {
					add(sub, mime)
				}
			}
			add("attachment")
		}
		assigned(typ)
		if typ == "" {
			input("single-", "", "post type")
		} else {
			input("single-"+typ+"-", i.Slug, "slug")
			add("single-" + typ)
		}
		add("single", "singular")
	case i.has("category") || i.has("tag") || i.has("author") || i.part("category-", false) != "" || i.part("tag-", false) != "" || i.part("author-", false) != "":
		kind := "category"
		if i.has("tag") || i.part("tag-", false) != "" {
			kind = "tag"
		} else if i.has("author") || i.part("author-", false) != "" {
			kind = "author"
		}
		slug := i.Slug
		if slug == "" {
			slug = i.part(kind+"-", false)
		}
		input(kind+"-", slug, "slug")
		input(kind+"-", i.part(kind+"-", true), kind+" ID")
		add(kind, "archive")
	case i.has("tax") || i.part("tax-", false) != "":
		tax := i.part("tax-", false)
		slug := i.Slug
		if slug == "" {
			slug = i.part("term-", false)
		}
		if tax != "" {
			input("taxonomy-"+tax+"-", slug, "term")
			add("taxonomy-" + tax)
		} else {
			input("taxonomy-", "", "taxonomy")
		}
		add("taxonomy", "archive")
	case i.has("date"):
		add("date", "archive")
	case i.has("post-type-archive") || i.part("post-type-archive-", false) != "" || i.has("archive") && i.PostType != "":
		typ := i.PostType
		if typ == "" {
			typ = i.part("post-type-archive-", false)
		}
		input("archive-", typ, "post type")
		add("archive")
	case i.has("archive"):
		add("archive")
	case i.has("singular"):
		add("singular")
	case front:
		// home without a page or blog signal cannot distinguish these fallbacks.
		steps = append(steps, step{name: "home", unknown: "front page type"}, step{name: "page", unknown: "front page type"})
		add("singular")
	case i.has("index"):
	default:
		return nil
	}
	add("index")
	return steps
}

func (s step) matches(name, ext string) bool {
	switch s.unknown {
	case "":
		return s.name == name
	case "assigned template":
		if s.name == "" {
			return true
		}
		v := sanitizeHTMLClass(strings.ReplaceAll(name+ext, ".", "-"))
		return s.name == v || s.name == strings.TrimSuffix(v, "-"+strings.TrimPrefix(ext, "."))
	case "front page type":
		return name == s.name || strings.HasPrefix(name, s.name+"-")
	}
	v, ok := strings.CutPrefix(name, s.name)
	if !ok || v == "" {
		return false
	}
	if strings.HasSuffix(s.unknown, " ID") {
		_, err := strconv.ParseUint(v, 10, 64)
		return err == nil
	}
	return true
}

// Hierarchy resolves each name across both themes before considering a
// fallback. Unknown steps contribute possible winners only up to the first
// certain hit. The browser never gets to choose a path to open.
func Hierarchy(in HierarchyInput, t ThemeRef) Claim {
	const method = "wp-hierarchy"
	steps := in.steps(t.Block)
	if len(steps) == 0 {
		return miss(method, fmt.Sprintf("query type not recognised (%s)", strings.Join(in.BodyClasses, " ")))
	}
	if t.root == "" {
		return miss(method, "no project theme available for hierarchy")
	}
	dirs := []string{t.Dir}
	if t.parentDir != "" {
		dirs = append(dirs, t.parentDir)
	}
	l := ProjectLayout{root: t.root, partial: t.partial}
	for _, d := range dirs {
		l.Themes = append(l.Themes, ThemeRef{Dir: d})
	}
	files, search := l.reader().ListTemplates(dirs)
	ext := ".php"
	folder := ""
	if t.Block {
		ext = ".html"
		folder = "templates"
		if t.legacy {
			folder = "block-templates"
		}
	}
	names := map[string]string{}
	var order []string
	for _, dir := range dirs {
		// An assigned classic file can live outside the text-search roots.
		// Probe the same name in each theme without reading its contents.
		if !t.Block && valid(in.Template) && strings.HasSuffix(in.Template, ".php") {
			rel := path.Join(dir, in.Template)
			name := strings.TrimSuffix(in.Template, ".php")
			if names[name] == "" && !l.reader().eligible(rel, Template) {
				if _, err := l.reader().Stat(rel, assignedPHP); err == nil {
					names[name] = rel
					order = append(order, name)
					search.Searched++
					if search.Total != nil {
						(*search.Total)++
					}
				} else if !errors.Is(err, fs.ErrNotExist) {
					search.Complete = false
					search.Total = nil
				}
			}
		}
		for _, file := range files {
			rel := under(file, path.Join(dir, folder))
			if !strings.HasSuffix(rel, ext) {
				continue
			}
			name := strings.TrimSuffix(rel, ext)
			if names[name] == "" {
				names[name] = file
				order = append(order, name)
			}
		}
	}
	var items []Candidate
	seen := map[string]bool{}
	var reasons, notes []string
	if t.Block {
		notes = append(notes, "a Site Editor customisation, if any, overrides this file")
	}
	if in.SlugInferred {
		notes = append(notes, "slug inferred from the canonical URL")
	}
	if t.Parent != "" && t.parentDir == "" {
		reasons = append(reasons, fmt.Sprintf("parent theme %q is not in this project", t.Parent))
	}
	for _, s := range steps {
		if s.unknown == "invalid template" {
			reasons = append(reasons, "invalid assigned template path")
			continue
		}
		matched := false
		for _, name := range order {
			if !s.assigned && strings.Contains(name, "/") || !s.matches(name, ext) {
				continue
			}
			matched = true
			if !seen[name] {
				items = append(items, Candidate{Path: names[name]})
				seen[name] = true
			}
		}
		if !matched && s.assigned && s.unknown != "" {
			reasons = append(reasons, "body template class did not match a project template")
		}
		if matched && s.unknown != "" {
			reasons = append(reasons, "missing "+s.unknown)
		}
		if matched && s.unknown == "" {
			break
		}
	}
	var c Claim
	switch {
	case !search.Complete:
		c = partialClaim(method, items, search, "template hierarchy")
	case len(items) == 0:
		c = miss(method, "no template hierarchy match under "+strings.Join(append([]string{strings.Join(dirs, ", ")}, reasons...), "; "))
	case len(reasons) > 0:
		c = choices(method, "template hierarchy; "+strings.Join(reasons, "; "), items)
	default:
		c = Claim{Status: Inferred, Method: method, Reason: "template hierarchy; template_include can change it", Chain: []string{items[0].Path}}
	}
	c.Notes = notes
	c.Search = &search
	return c
}

// sanitizeHTMLClass mirrors WordPress's sanitize_html_class: every character
// outside A-Z, a-z, 0-9, "_" and "-" is removed. get_body_class replaces only
// "." with "-" before it, so templates/full-width.php becomes
// page-template-templatesfull-width-php (checked against WordPress 7.2 output
// in testdata/stacks/wordpress/golden).
func sanitizeHTMLClass(s string) string {
	return strings.Map(func(r rune) rune {
		if r == '_' || r == '-' || r >= '0' && r <= '9' || r >= 'a' && r <= 'z' || r >= 'A' && r <= 'Z' {
			return r
		}
		return -1
	}, s)
}
