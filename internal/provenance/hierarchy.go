package provenance

import (
	"context"
	"errors"
	"fmt"
	"io/fs"
	"path"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/standardbeagle/agnt/internal/project"
)

type HierarchyInput struct {
	BodyClasses   []string `json:"body_classes"`
	MimeType      string   `json:"mime_type"`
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
		if !ok || v == "" || prefix == "single-" && strings.HasPrefix(v, "format-") {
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
			if major, sub, ok := strings.Cut(i.MimeType, "/"); ok && major != "" && sub != "" && !strings.Contains(sub, "/") {
				add(major+"-"+sub, sub, major)
			} else {
				sub := i.attachmentSubtype()
				if sub != "" {
					steps = append(steps, step{name: "-" + sub, unknown: "MIME major type"})
					add(sub)
				} else {
					steps = append(steps, step{unknown: "MIME type"})
				}
				steps = append(steps, step{unknown: "MIME major type"})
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

// get_body_class strips these prefixes. The remaining subtype cannot
// establish which major-specific template, if any, would win.
var attachmentMajors = []string{"application", "image", "text", "audio", "video", "font", "model"}

func (i HierarchyInput) attachmentSubtype() string {
	for _, c := range i.BodyClasses {
		sub, ok := strings.CutPrefix(c, "attachment-")
		if ok && sub != "" && sub != "template" && !strings.HasPrefix(sub, "template-") {
			return sub
		}
	}
	return ""
}

func (s step) matches(name, ext string) bool {
	switch s.unknown {
	case "":
		return s.name == name
	case "MIME type":
		major, sub, ok := strings.Cut(name, "-")
		return ok && sub != "" && slices.Contains(attachmentMajors, major)
	case "MIME major type":
		major, ok := strings.CutSuffix(name, s.name)
		return ok && slices.Contains(attachmentMajors, major)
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
	if t.partial {
		l.Notes = []string{t.partialCause}
	}
	for _, d := range dirs {
		l.Themes = append(l.Themes, ThemeRef{Dir: d})
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	reader := l.reader()
	op := Template
	for _, s := range steps {
		if !t.Block && s.assigned && s.unknown != "" {
			op = hierarchyPHP
		}
	}
	files, search := reader.list(ctx, dirs, op)
	items, reasons := hierarchyMatches(ctx, in, t, l, files, &search)
	var notes []string
	blockHit := t.Block
	blockUnknown := t.BlockStatus() == "unknown"
	if blockUnknown {
		// The two modes share the same enumeration. Their extensions are
		// disjoint and each mode already deduplicates by template name.
		t.Block = true
		block, _ := hierarchyMatches(ctx, in, t, l, files, &search)
		blockHit = len(block) > 0
		items = append(items, block...)
		reasons = []string{fmt.Sprintf("parent theme %s is not in this project; block or classic unknown", t.Parent)}
	}
	if blockHit {
		notes = append(notes, "a Site Editor customisation, if any, overrides this file")
	}
	if in.SlugInferred {
		notes = append(notes, "slug inferred from the canonical URL")
	}
	if ctx.Err() != nil {
		search.stop("timed out after 5 s")
	}
	var c Claim
	switch {
	case !search.Complete:
		c = partialClaim(method, items, search)
	case blockUnknown:
		c = choices(method, reasons[0], items)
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

func hierarchyMatches(ctx context.Context, in HierarchyInput, t ThemeRef, l ProjectLayout, files []file, search *Search) ([]Candidate, []string) {
	reader := l.reader()
	dirs := l.roots()
	steps := in.steps(t.Block)
	ext := ".php"
	if t.Block {
		ext = ".html"
	}
	names := map[string]string{}
	var order []string
	for _, dir := range dirs {
		folder := ""
		if t.Block {
			folder = "templates"
			if dir == t.Dir && t.legacy || dir == t.parentDir && t.parentLegacy {
				folder = "block-templates"
			}
		}
		// An assigned classic file can live outside the text-search roots.
		// Probe the same name in each theme without reading its contents.
		if !t.Block && valid(in.Template) && strings.HasSuffix(in.Template, ".php") {
			rel := path.Join(dir, in.Template)
			name := strings.TrimSuffix(in.Template, ".php")
			if names[name] == "" && !l.eligible(rel, Template) {
				if _, err := reader.stat(ctx, rel, assignedPHP); err == nil {
					names[name] = rel
					order = append(order, name)
					search.Searched++
					if search.Total != nil {
						(*search.Total)++
					}
				} else if !errors.Is(err, fs.ErrNotExist) {
					search.readFailure()
					search.Total = nil
				}
			}
		}
		for _, f := range files {
			file := f.path
			if dir == "." && t.parentDir != "" && under(file, t.parentDir) != "" {
				continue
			}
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
	var reasons []string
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
			if ctx.Err() != nil {
				return items, reasons
			}
			if !s.assigned && strings.Contains(name, "/") || !s.matches(name, ext) {
				continue
			}
			if s.assigned && s.unknown != "" && !t.Block {
				if !assignablePHP(name + ext) {
					continue
				}
				header, err := reader.read(ctx, names[name], templateHeader, 8192)
				if err != nil {
					search.readFailure()
					continue
				}
				if project.WordPressHeader(header, "Template Name") == "" {
					continue
				}
			}
			matched = true
			if !seen[name] {
				items = append(items, Candidate{Path: names[name]})
				seen[name] = true
			}
		}
		if !matched && s.assigned && s.unknown != "" && s.name != "" {
			reasons = append(reasons, "body template class did not match a project template")
		}
		if matched && s.unknown != "" {
			reasons = append(reasons, "missing "+s.unknown)
		}
		if matched && s.unknown == "" {
			break
		}
	}
	return items, reasons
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
