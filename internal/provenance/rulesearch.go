package provenance

import (
	"context"
	"fmt"
	"net/url"
	"path"
	"slices"
	"strings"
	"time"
)

type RuleRequest struct {
	ContentBase   string   `json:"content_base"`
	AssetURLs     []string `json:"asset_urls"`
	StylesheetURL string   `json:"stylesheet_url"`
	PageOrigin    string   `json:"page_origin"`
	Selector      string   `json:"selector"`
	// AtRules includes enclosing style selectors in source order for nested CSS.
	AtRules      []string `json:"at_rules"`
	Declarations string   `json:"declarations"`
}

func (l ProjectLayout) sheetURL(file string, served *url.URL, asset assetPath, dir string) *url.URL {
	if dir != "" && file == path.Join(dir, asset.rel) {
		return served
	}
	// A theme repository can also contain its parent. Resolve siblings
	// under the most specific mount, even if "." matches every file.
	root := ""
	for _, candidate := range l.roots() {
		if under(file, candidate) != "" && (root == "" || root == "." || len(candidate) > len(root)) {
			root = candidate
		}
	}
	if root == "" {
		return nil
	}
	rel := under(file, root)
	if root == dir {
		return &url.URL{Scheme: served.Scheme, Host: served.Host, Path: path.Join(asset.base, asset.group, asset.slug, rel)}
	}
	base := asset.base
	if base == "" {
		base = "/wp-content"
		if l.Kind == "bedrock" {
			base = "/app"
		}
	}
	group := "themes"
	if slices.Contains(l.Plugins, root) {
		group = "plugins"
	}
	mount := ""
	for key, d := range l.aliases {
		if d == root && (mount == "" || key < mount) {
			mount = key
		}
	}
	if mount == "" {
		mount = group + "/" + l.slug(root)
	}
	return &url.URL{Scheme: served.Scheme, Host: served.Host, Path: path.Join(base, mount, rel)}
}

func urlsEqual(a, b []string, left, right *url.URL) bool {
	if len(a) != len(b) || right == nil {
		return false
	}
	for i, v := range a {
		u, err := left.Parse(v)
		if err != nil {
			return false
		}
		other, err := right.Parse(b[i])
		if err != nil || u.String() != other.String() {
			return false
		}
	}
	return true
}

// RuleSearch never fetches a page URL. A direct URL only earns a mapping
// after comparing the served rule with every eligible authoring occurrence.
func (l ProjectLayout) RuleSearch(req RuleRequest) Claim {
	const method = "static-root"
	origin, err := url.Parse(req.PageOrigin)
	if err != nil || origin.Host == "" || origin.Scheme != "http" && origin.Scheme != "https" {
		return miss(method, "missing or invalid page origin for stylesheet")
	}
	u, err := origin.Parse(req.StylesheetURL)
	if err != nil || req.StylesheetURL == "" || u.Host != origin.Host || u.Scheme != origin.Scheme || u.User != nil {
		return miss(method, "stylesheet URL missing or outside page origin")
	}
	if len(l.roots()) == 0 && l.Stack == "" {
		return miss(method, "no WordPress theme or plugin CSS roots found in this project")
	}
	if strings.TrimSpace(req.Selector) == "" {
		return miss(method, "no served selector to compare with project CSS")
	}
	if strings.Contains(u.Path, "/wp-includes/") || strings.Contains(u.Path, "/wp-admin/") {
		reason := "not in this project (WordPress core)"
		if strings.HasSuffix(u.Path, ".min.css") {
			reason += "; SCRIPT_DEBUG requests development stylesheets"
		}
		return miss(method, reason)
	}
	base := l.acceptedContentBase(req.ContentBase, req.AssetURLs)
	asset := assetParts(u, base)
	group, slug, rel := asset.group, asset.slug, asset.rel
	dir := l.assetDir(group, slug)
	if group == "plugins" && dir == "" && !l.partial {
		return miss(method, "not in this project (plugin "+slug+")")
	}
	preferred := ""
	if dir != "" {
		preferred = path.Join(dir, rel)
	}
	body := strings.TrimSpace(req.Declarations)
	if strings.HasPrefix(body, "{") && strings.HasSuffix(body, "}") {
		body = body[1 : len(body)-1]
	}
	if strings.TrimSpace(body) == "" {
		return miss(method, "no served declarations to compare with project CSS")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	wanted := ruleKey(ctx, req.AtRules, req.Selector, body)
	idx := l.index(ctx, CSS)
	search := idx.search
	var authors, generated []Candidate
	columns := map[string]int{}
	for _, hit := range idx.rules[wanted.key] {
		if ctx.Err() != nil {
			search.Complete = false
			break
		}
		file := idx.docs[hit.file].path
		if !urlsEqual(wanted.urls, hit.rule.urls, u, l.sheetURL(file, u, asset, dir)) {
			continue
		}
		item := Candidate{Path: file, Line: hit.rule.line}
		columns[file] = hit.rule.column
		if strings.Contains("/"+file, "/build/") {
			generated = append(generated, item)
		} else {
			authors = append(authors, item)
		}
	}
	items := authors
	if len(items) == 0 {
		items = generated
	}
	result := func(c Claim) Claim {
		c.Search = &search
		if idx.preprocessors > 0 {
			c.Notes = append(c.Notes, fmt.Sprintf("not compared (preprocessor source): %d", idx.preprocessors))
		}
		if idx.skippedNested > 0 {
			c.Notes = append(c.Notes, fmt.Sprintf("nested rules skipped before CSS locator stopped: %d", idx.skippedNested))
		}
		if idx.unparsed > 0 {
			c.Notes = append(c.Notes, fmt.Sprintf("not compared (CSS locator failed): %d", idx.unparsed))
		}
		return c
	}
	if ctx.Err() != nil {
		search.stop("timed out after 5 s")
	}
	if !search.Complete {
		return result(partialClaim(method, items, search))
	}
	if len(l.roots()) == 0 {
		return result(miss(method, "no WordPress theme or plugin CSS roots found in this project"))
	}
	if len(items) > 1 {
		reason := "several authoring occurrences of the served CSS rule"
		if len(authors) == 0 {
			reason = "several generated CSS occurrences; edit the source and enable WP_DEVTOOL"
		}
		return result(choices(method, reason, items))
	}
	// A minified copy alone does not identify its authoring source. A
	// distinct occurrence (or several competing ones) takes precedence.
	if strings.HasSuffix(preferred, ".min.css") && (len(items) == 0 || items[0].Path == preferred) {
		sibling := strings.TrimSuffix(preferred, ".min.css") + ".css"
		for _, doc := range idx.docs {
			if doc.path == sibling {
				return result(choices(method, "the served file is minified; its source is probably "+sibling, []Candidate{{Path: sibling}}))
			}
		}
	}
	if len(items) == 0 {
		return result(miss(method, "no compared CSS file under "+strings.Join(l.roots(), ", ")+" contains this rule"))
	}
	hit := items[0]
	c := Claim{Status: Inferred, Method: method, Path: hit.Path, Line: hit.Line, Column: columns[hit.Path]}
	switch {
	case len(authors) == 0:
		c.Reason = "generated: edit its source; enable WP_DEVTOOL for source maps"
	case preferred == hit.Path:
		c.Status = Mapped
	case preferred != "":
		c.Reason = "served CSS rule found outside preferred file " + preferred
	default:
		c.Reason = "served CSS rule found without a direct WordPress URL match"
	}
	return result(c)
}
