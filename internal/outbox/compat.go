package outbox

//go:generate sh -c "go run ./gencaniemail > caniemail.json"

import (
	"bytes"
	_ "embed"
	"encoding/json"
	"fmt"
	"regexp"
	"slices"
	"strings"
	"sync"

	xhtml "golang.org/x/net/html"
	"golang.org/x/net/html/atom"
)

// caniemailJSON is a pinned snapshot of caniemail.com's support data (MIT,
// © Rémi Parmentier and contributors; caniemail-LICENSE). gencaniemail
// refreshes it; agnt never fetches it at run time.
//
//go:embed caniemail.json
var caniemailJSON []byte

type ceVersion struct {
	Version string `json:"version"`
	Value   string `json:"value"`
}

// CaniemailVersions keeps one platform's results in publication order.
// A client can switch from years (2016) to release numbers (16.80).
type CaniemailVersions []ceVersion

// UnmarshalJSON reads the snapshot's array or the version object used by
// the API and older snapshots. Only the API still has the original key order.
func (v *CaniemailVersions) UnmarshalJSON(data []byte) error {
	if len(data) == 0 || data[0] != '{' {
		return json.Unmarshal(data, (*[]ceVersion)(v))
	}
	dec := json.NewDecoder(bytes.NewReader(data))
	if _, err := dec.Token(); err != nil {
		return err
	}
	results := CaniemailVersions{}
	for dec.More() {
		key, err := dec.Token()
		if err != nil {
			return err
		}
		var value string
		if err := dec.Decode(&value); err != nil {
			return err
		}
		results = append(results, ceVersion{key.(string), strings.TrimSpace(value)})
	}
	*v = results
	return nil
}

type ceFeature struct {
	Slug     string                                  `json:"slug"`
	Title    string                                  `json:"title"`
	URL      string                                  `json:"url"`
	Category string                                  `json:"category"`
	Notes    map[string]string                       `json:"notes"`
	Support  map[string]map[string]CaniemailVersions `json:"support"`
}

type ceData struct {
	Licence  string      `json:"licence"`
	Updated  string      `json:"updated"`
	Features []ceFeature `json:"features"`
	bySlug   map[string]*ceFeature
}

var (
	ceOnce sync.Once
	ce     *ceData
	ceErr  error
)

func caniemail() (*ceData, error) {
	ceOnce.Do(func() {
		var d ceData
		if ceErr = json.Unmarshal(caniemailJSON, &d); ceErr != nil {
			return
		}
		d.bySlug = map[string]*ceFeature{}
		for i := range d.Features {
			d.bySlug[d.Features[i].Slug] = &d.Features[i]
		}
		ce = &d
	})
	return ce, ceErr
}

// CompatClient is one mail client the compatibility report covers.
type CompatClient struct {
	Name           string `json:"name"`
	family, plat   string
	Unsupported    int      `json:"unsupported"`
	Partial        int      `json:"partial"`
	Unknown        int      `json:"unknown"`
	UnsupportedUse []string `json:"unsupported_features,omitempty"`
	PartialUse     []string `json:"partial_features,omitempty"`
	UnknownUse     []string `json:"unknown_features,omitempty"`
}

// compatClients are the clients reported, in the order shown.
var compatClients = []CompatClient{
	{Name: "Gmail (web)", family: "gmail", plat: "desktop-webmail"},
	{Name: "Gmail (iOS app)", family: "gmail", plat: "ios"},
	{Name: "Gmail (Android app)", family: "gmail", plat: "android"},
	{Name: "Outlook (Windows)", family: "outlook", plat: "windows"},
	{Name: "Outlook (Mac)", family: "outlook", plat: "macos"},
	{Name: "Outlook.com", family: "outlook", plat: "outlook-com"},
	{Name: "Apple Mail (Mac)", family: "apple-mail", plat: "macos"},
	{Name: "Apple Mail (iOS)", family: "apple-mail", plat: "ios"},
	{Name: "Yahoo! Mail (web)", family: "yahoo", plat: "desktop-webmail"},
	{Name: "Samsung Email", family: "samsung-email", plat: "android"},
}

// FeatureUse is one caniemail feature the message uses.
type FeatureUse struct {
	Slug     string   `json:"slug"`
	Title    string   `json:"title"`
	URL      string   `json:"url"`
	Count    int      `json:"count"`
	Examples []string `json:"examples,omitempty"`
	// Support is client name -> what caniemail.com reports.
	Support map[string]string `json:"support"`
}

// CompatReport is the compatibility of one message's HTML.
type CompatReport struct {
	Data     string         `json:"data"`
	Clients  []CompatClient `json:"clients"`
	Features []FeatureUse   `json:"features"`
	// NotChecked names what this check cannot see, so a clean report is not
	// read as more than it is.
	NotChecked string `json:"not_checked"`
	Error      string `json:"error,omitempty"`
}

// support words.
const (
	supYes     = "supported"
	supNo      = "not supported"
	supPartial = "partly supported"
	supUnknown = "unknown"
	supUntest  = "not tested"
)

// supportFor takes the last published result and names earlier versions
// whose verdict differs.
func supportFor(f *ceFeature, family, plat string) (word, detail string) {
	vers := f.Support[family][plat]
	if len(vers) == 0 {
		return supUntest, ""
	}
	newest := vers[len(vers)-1]
	word, detail = supportWord(f, newest.Value)
	var older []string
	for _, v := range vers[:len(vers)-1] {
		if w, _ := supportWord(f, v.Value); w != word {
			older = append(older, v.Version+": "+w)
		}
	}
	if len(older) > 0 {
		detail = strings.TrimSpace(detail + " (earlier versions differ: " + strings.Join(older, ", ") + ")")
	}
	if len(vers) > 1 {
		detail = strings.TrimSpace("as of " + newest.Version + "; " + detail)
	}
	return word, strings.TrimSuffix(detail, "; ")
}

func supportWord(f *ceFeature, raw string) (string, string) {
	fields := strings.Fields(raw)
	if len(fields) == 0 {
		return supUnknown, ""
	}
	var notes []string
	for _, x := range fields[1:] {
		if n, ok := f.Notes[strings.TrimPrefix(x, "#")]; ok {
			notes = append(notes, n)
		}
	}
	detail := strings.Join(notes, " ")
	switch fields[0] {
	case "y":
		if len(notes) > 0 {
			return supYes, detail
		}
		return supYes, ""
	case "n":
		return supNo, detail
	case "a":
		return supPartial, detail
	}
	return supUnknown, detail
}

// CheckCompat lists the caniemail features m's HTML uses and how the major
// mail clients support each.
func CheckCompat(m *Message) CompatReport {
	rep := CompatReport{Clients: []CompatClient{}, Features: []FeatureUse{},
		NotChecked: "features that depend on how a client is set up (dark mode, images off), AMP and BIMI, and anything a client does that caniemail.com has not tested"}
	d, err := caniemail()
	if err != nil {
		rep.Error = "the compatibility data did not load: " + err.Error()
		return rep
	}
	rep.Data = fmt.Sprintf("caniemail.com data of %s (%s)", strings.Fields(d.Updated + " ")[0], d.Licence)
	if m.HTML == "" {
		rep.Error = "the message has no HTML part"
		return rep
	}
	return d.report(rep, detectFeatures(m.HTML, m.CIDImages))
}

func (d *ceData) report(rep CompatReport, uses map[string]*featureUse) CompatReport {
	clients := slices.Clone(compatClients)
	for _, slug := range slices.Sorted(func(yield func(string) bool) {
		for s := range uses {
			if !yield(s) {
				return
			}
		}
	}) {
		f := d.bySlug[slug]
		if f == nil {
			continue
		}
		u := uses[slug]
		fu := FeatureUse{Slug: slug, Title: f.Title, URL: f.URL, Count: u.count, Examples: u.examples, Support: map[string]string{}}
		for i := range clients {
			word, detail := supportFor(f, clients[i].family, clients[i].plat)
			s := word
			if detail != "" {
				s += ": " + detail
			}
			fu.Support[clients[i].Name] = s
			switch word {
			case supNo:
				clients[i].Unsupported++
				clients[i].UnsupportedUse = append(clients[i].UnsupportedUse, f.Title)
			case supPartial:
				clients[i].Partial++
				clients[i].PartialUse = append(clients[i].PartialUse, f.Title)
			case supUnknown, supUntest:
				clients[i].Unknown++
				clients[i].UnknownUse = append(clients[i].UnknownUse, f.Title)
			}
		}
		rep.Features = append(rep.Features, fu)
	}
	rep.Clients = clients
	return rep
}

type featureUse struct {
	count    int
	examples []string
}

type detector struct {
	uses map[string]*featureUse
}

func (d *detector) add(slug, example string) {
	u := d.uses[slug]
	if u == nil {
		u = &featureUse{}
		d.uses[slug] = u
	}
	u.count++
	example = oneLineText(example, 60)
	if example != "" && len(u.examples) < 3 && !slices.Contains(u.examples, example) {
		u.examples = append(u.examples, example)
	}
}

// detectFeatures finds the caniemail features an HTML document uses. It is
// static: it sees markup and CSS, not what a client does with them.
// cidImages is how many data: images were cid: attachments in the email
// (the outbox inlines them), which are not base64 images to a client.
func detectFeatures(doc string, cidImages int) map[string]*featureUse {
	d := &detector{uses: map[string]*featureUse{}}
	lower := strings.ToLower(doc)
	if strings.Contains(lower, "<!doctype") {
		d.add("html-doctype", "<!DOCTYPE>")
	}
	if n := strings.Count(doc, "<!--"); n > 0 {
		for i := 0; i < n; i++ {
			d.add("html-comments", "<!-- -->")
		}
	}
	root, err := xhtml.Parse(strings.NewReader(doc))
	if err != nil {
		return d.uses
	}
	// Parse inserts html, head and body even for a fragment. Only count
	// start tags the sender wrote, ignoring comments and text in scripts.
	implicit := map[atom.Atom]bool{atom.Html: true, atom.Head: true, atom.Body: true}
	z := xhtml.NewTokenizer(strings.NewReader(doc))
	for tt := z.Next(); tt != xhtml.ErrorToken; tt = z.Next() {
		if tt == xhtml.StartTagToken || tt == xhtml.SelfClosingTagToken {
			name, _ := z.TagName()
			delete(implicit, atom.Lookup(name))
			if len(implicit) == 0 {
				break
			}
		}
	}
	dataImages := 0
	var walk func(*xhtml.Node)
	walk = func(n *xhtml.Node) {
		if n.Type == xhtml.ElementNode && !implicit[n.DataAtom] {
			d.element(n, &dataImages)
		}
		for c := n.FirstChild; c != nil; c = c.NextSibling {
			walk(c)
		}
	}
	walk(root)
	if dataImages > cidImages {
		for i := 0; i < dataImages-cidImages; i++ {
			d.add("image-base64", "data:image/…;base64")
		}
	}
	return d.uses
}

var semantic = map[atom.Atom]bool{atom.Article: true, atom.Aside: true, atom.Details: true, atom.Figcaption: true, atom.Figure: true,
	atom.Footer: true, atom.Header: true, atom.Main: true, atom.Mark: true, atom.Nav: true, atom.Section: true, atom.Summary: true, atom.Time: true}

var directElements = []string{"abbr", "acronym", "address", "audio", "base", "bdi", "blockquote", "body", "code", "del", "dfn", "dialog", "div",
	"form", "hr", "img", "marquee", "meter", "object", "p", "picture", "pre", "progress", "rp", "rt", "ruby", "select", "small", "span", "strike",
	"strong", "style", "svg", "table", "textarea", "video", "wbr", "link"}

var directAttrs = map[string]string{"align": "html-align", "valign": "html-valign", "width": "html-width", "height": "html-height",
	"background": "html-background", "cellpadding": "html-cellpadding", "cellspacing": "html-cellspacing", "lang": "html-lang", "dir": "html-dir",
	"role": "html-role", "aria-describedby": "html-aria-describedby", "aria-hidden": "html-aria-hidden", "aria-label": "html-aria-label",
	"aria-labelledby": "html-aria-labelledby", "aria-live": "html-aria-live", "hidden": "html-hidden", "loading": "html-loading-attribute",
	"srcset": "html-srcset", "required": "html-required", "popover": "html-popover", "command": "html-command-attribute",
	"commandfor": "html-command-attribute", "inert": "css-inert-attribute"}

func (d *detector) element(n *xhtml.Node, dataImages *int) {
	tag := n.Data
	if slices.Contains(directElements, tag) {
		d.add("html-"+tag, "<"+tag+">")
	}
	switch {
	case n.DataAtom == atom.H1 || n.DataAtom == atom.H2 || n.DataAtom == atom.H3 || n.DataAtom == atom.H4 || n.DataAtom == atom.H5 || n.DataAtom == atom.H6:
		d.add("html-h1-h6", "<"+tag+">")
	case n.DataAtom == atom.Ul || n.DataAtom == atom.Ol || n.DataAtom == atom.Dl:
		d.add("html-lists", "<"+tag+">")
	case semantic[n.DataAtom]:
		d.add("html-semantics", "<"+tag+">")
	case n.DataAtom == atom.Map || n.DataAtom == atom.Area:
		d.add("html-image-maps", "<"+tag+">")
	case n.DataAtom == atom.Input:
		t, _ := attr(n, "type")
		t = strings.ToLower(orText(t, "text"))
		switch t {
		case "checkbox", "hidden", "radio", "reset", "submit", "text":
			d.add("html-input-"+t, `<input type="`+t+`">`)
		}
	case n.DataAtom == atom.Button:
		t, _ := attr(n, "type")
		switch t = strings.ToLower(orText(t, "submit")); t {
		case "submit", "reset":
			d.add("html-button-"+t, `<button type="`+t+`">`)
		}
	case n.DataAtom == atom.Meta:
		if name, _ := attr(n, "name"); strings.EqualFold(name, "color-scheme") || strings.EqualFold(name, "supported-color-schemes") {
			d.add("html-meta-color-scheme", `<meta name="`+name+`">`)
		}
	case n.DataAtom == atom.Style:
		if n.FirstChild != nil {
			d.stylesheet(n.FirstChild.Data)
		}
	}
	for _, a := range n.Attr {
		key := strings.ToLower(a.Key)
		if slug, ok := directAttrs[key]; ok {
			d.add(slug, key+`="`+oneLineText(a.Val, 20)+`"`)
		}
		switch key {
		case "style":
			d.declarations(a.Val, false)
		case "target":
			if n.DataAtom == atom.A {
				d.add("html-target", `target="`+a.Val+`"`)
			}
		case "href":
			v := strings.TrimSpace(a.Val)
			if strings.HasPrefix(v, "#") && len(v) > 1 {
				d.add("html-anchor-links", v)
			}
			if strings.HasPrefix(strings.ToLower(v), "mailto:") {
				d.add("html-mailto-links", "mailto:")
			}
		case "src":
			if n.DataAtom == atom.Img {
				if strings.HasPrefix(strings.ToLower(strings.TrimSpace(a.Val)), "data:image/") {
					*dataImages++
				}
				d.image(a.Val)
			}
		}
	}
}

func orText(s, def string) string {
	if strings.TrimSpace(s) == "" {
		return def
	}
	return s
}

var imageExt = map[string]string{"png": "image-png", "jpg": "image-jpg", "jpeg": "image-jpg", "gif": "image-gif", "webp": "image-webp",
	"avif": "image-avif", "svg": "image-svg", "bmp": "image-bmp", "ico": "image-ico", "tif": "image-tiff", "tiff": "image-tiff",
	"heic": "image-heif", "heif": "image-heif", "apng": "image-apng", "hdr": "image-hdr", "mp4": "image-mp4"}

var dataMime = regexp.MustCompile(`(?i)^data:image/([a-z0-9.+-]+)`)

func (d *detector) image(src string) {
	src = strings.TrimSpace(src)
	if m := dataMime.FindStringSubmatch(src); m != nil {
		t := strings.TrimSuffix(strings.ToLower(m[1]), "+xml")
		if slug, ok := imageExt[t]; ok {
			d.add(slug, "data:image/"+m[1])
		}
		return
	}
	p := src
	if i := strings.IndexAny(p, "?#"); i >= 0 {
		p = p[:i]
	}
	if i := strings.LastIndex(p, "."); i >= 0 && i > strings.LastIndex(p, "/") {
		if slug, ok := imageExt[strings.ToLower(p[i+1:])]; ok {
			d.add(slug, p[i:])
		}
	}
}

var cssComment = regexp.MustCompile(`(?s)/\*.*?\*/`)

// stylesheet reads a <style> block: at-rules, selectors and declarations.
func (d *detector) stylesheet(css string) {
	for range cssComment.FindAllStringIndex(css, -1) {
		d.add("css-comments", "/* */")
	}
	d.rules(cssComment.ReplaceAllString(css, " "), 0)
}

// rules reads a list of rules, recursing into at-rule and nested blocks.
func (d *detector) rules(css string, depth int) {
	if depth > 8 {
		return
	}
	i := 0
	for i < len(css) {
		open := strings.IndexAny(css[i:], "{;")
		if open < 0 {
			return
		}
		open += i
		prelude := strings.TrimSpace(css[i:open])
		if css[open] == ';' {
			if strings.HasPrefix(prelude, "@") {
				d.atRule(prelude)
			}
			i = open + 1
			continue
		}
		end := matchBrace(css, open)
		body := css[open+1 : end]
		switch {
		case strings.HasPrefix(prelude, "@"):
			name := d.atRule(prelude)
			switch name {
			case "media", "supports", "container", "layer", "document":
				d.rules(body, depth+1)
			case "font-face":
				d.declarations(body, true)
			}
		default:
			if prelude != "" {
				d.selectors(prelude)
			}
			if depth > 0 && strings.ContainsAny(prelude, "&") {
				d.add("css-nesting", prelude)
			}
			if strings.Contains(body, "{") {
				d.add("css-nesting", prelude)
				decls, nested := splitNested(body)
				d.declarations(decls, false)
				d.rules(nested, depth+1)
			} else {
				d.declarations(body, false)
			}
		}
		i = end + 1
	}
}

// matchBrace returns the index of the brace closing the one at open, or the
// end of the text.
func matchBrace(s string, open int) int {
	depth := 0
	for i := open; i < len(s); i++ {
		switch s[i] {
		case '{':
			depth++
		case '}':
			depth--
			if depth == 0 {
				return i
			}
		}
	}
	return len(s)
}

// splitNested separates a block's own declarations from its nested rules.
func splitNested(body string) (decls, nested string) {
	var db, nb strings.Builder
	i := 0
	for i < len(body) {
		open := strings.IndexAny(body[i:], "{;")
		if open < 0 {
			db.WriteString(body[i:])
			break
		}
		open += i
		if body[open] == ';' {
			db.WriteString(body[i : open+1])
			i = open + 1
			continue
		}
		end := matchBrace(body, open)
		nb.WriteString(body[i:min(end+1, len(body))])
		i = end + 1
	}
	return db.String(), nb.String()
}

var mediaFeatures = map[string]string{"prefers-color-scheme": "css-at-media-prefers-color-scheme", "prefers-reduced-motion": "css-at-media-prefers-reduced-motion",
	"orientation": "css-at-media-orientation", "hover": "css-at-media-hover", "device-pixel-ratio": "css-at-media-device-pixel-ratio", "resolution": "css-at-media-device-pixel-ratio"}

func (d *detector) atRule(prelude string) string {
	// A condition can start right after the name, as in @media(...).
	name := strings.ToLower(strings.TrimPrefix(prelude, "@"))
	for i, r := range name {
		if !(r >= 'a' && r <= 'z' || r >= '0' && r <= '9' || r == '-') {
			name = name[:i]
			break
		}
	}
	switch name {
	case "media":
		d.add("css-at-media", oneLineText(prelude, 60))
		lp := strings.ToLower(prelude)
		for feat, slug := range mediaFeatures {
			if strings.Contains(lp, feat) {
				d.add(slug, oneLineText(prelude, 60))
			}
		}
	case "font-face", "import", "keyframes", "supports":
		d.add("css-at-"+name, "@"+name)
	case "-webkit-keyframes":
		d.add("css-at-keyframes", "@"+name)
	}
	return name
}

var (
	pseudoRe     = regexp.MustCompile(`::?([a-zA-Z-]+)`)
	parenRe      = regexp.MustCompile(`\([^)]*\)`)
	combinatorRe = regexp.MustCompile(`\s*[>+~]\s*`)
	rgbRe        = regexp.MustCompile(`(^|[^a-z])rgb\(`)
	minRe        = regexp.MustCompile(`(^|[^a-z-])min\(`)
	maxRe        = regexp.MustCompile(`(^|[^a-z-])max\(`)
	initialRe    = regexp.MustCompile(`(^|[\s,])initial($|[\s,;!])`)
	cssURLRe     = regexp.MustCompile(`(?i)\burl\(\s*(?:"([^"]*)"|'([^']*)'|([^'"()\s]+))\s*\)`)
)

// Quoted URLs may contain parentheses. Only one of the three forms matches.
func cssURL(match []string) string {
	return match[1] + match[2] + match[3]
}

// selectors reads a rule's selector list.
func (d *detector) selectors(list string) {
	parts := splitTop(list, ',')
	if len(parts) > 1 {
		d.add("css-selector-grouping", oneLineText(list, 60))
	}
	data, _ := caniemail()
	for _, sel := range parts {
		sel = strings.TrimSpace(sel)
		if sel == "" {
			continue
		}
		ex := oneLineText(sel, 60)
		for _, m := range pseudoRe.FindAllStringSubmatch(sel, -1) {
			name := strings.ToLower(m[1])
			elem := strings.HasPrefix(m[0], "::") || name == "before" || name == "after" || name == "first-letter" || name == "first-line"
			slug := "css-pseudo-class-" + name
			if elem {
				slug = "css-pseudo-element-" + name
			}
			if data != nil && data.bySlug[slug] != nil {
				d.add(slug, ex)
			}
		}
		stripped := pseudoRe.ReplaceAllString(parenRe.ReplaceAllString(sel, ""), "")
		if strings.Contains(stripped, "#") {
			d.add("css-selector-id", ex)
		}
		if strings.Contains(stripped, ".") {
			d.add("css-selector-class", ex)
		}
		if strings.Contains(stripped, "[") {
			d.add("css-selector-attribute", ex)
		}
		if strings.Contains(stripped, "*") {
			d.add("css-selector-universal", ex)
		}
		if strings.Contains(stripped, ">") {
			d.add("css-selector-child", ex)
		}
		if strings.Contains(stripped, "+") {
			d.add("css-selector-adjacent-sibling", ex)
		}
		if strings.Contains(stripped, "~") {
			d.add("css-selector-general-sibling", ex)
		}
		compounds := strings.Fields(combinatorRe.ReplaceAllString(stripped, " "))
		if len(strings.Fields(combinatorRe.ReplaceAllString(stripped, ">"))) > 1 {
			d.add("css-selector-descendant", ex)
		}
		for _, c := range compounds {
			if c != "" && (c[0] >= 'a' && c[0] <= 'z' || c[0] >= 'A' && c[0] <= 'Z') {
				d.add("css-selector-type", ex)
			}
			if simpleCount(c) > 1 {
				d.add("css-selector-chaining", ex)
			}
		}
	}
}

// simpleCount counts the simple selectors in a compound (a.b#c is three).
func simpleCount(c string) int {
	n := 0
	if c != "" && c[0] != '.' && c[0] != '#' && c[0] != '[' {
		n++
	}
	n += strings.Count(c, ".") + strings.Count(c, "#") + strings.Count(c, "[")
	return n
}

// splitTop splits on sep outside parentheses and brackets.
func splitTop(s string, sep byte) []string {
	var out []string
	depth, last := 0, 0
	for i := 0; i < len(s); i++ {
		switch s[i] {
		case '(', '[':
			depth++
		case ')', ']':
			depth--
		case sep:
			if depth == 0 {
				out = append(out, s[last:i])
				last = i + 1
			}
		}
	}
	return append(out, s[last:])
}

var (
	unitRe   = regexp.MustCompile(`(?i)(?:^|[\s(,/])[-+]?(?:\d+\.?\d*|\.\d+)(px|em|rem|ex|ch|vw|vh|vmin|vmax|cm|mm|in|pt|pc|%)\b?`)
	modernRe = regexp.MustCompile(`(?i)\b(oklch|oklab|lab|lch|hwb|color)\(`)
)

// propSlug maps a property to its caniemail feature, beyond the ones whose
// slug is css-<property>.
func propSlug(prop string) string {
	switch {
	case strings.HasPrefix(prop, "--"):
		return "css-variables"
	case prop == "top" || prop == "left" || prop == "right" || prop == "bottom":
		return "css-left-right-top-bottom"
	case prop == "row-gap" || prop == "column-gap":
		return "css-gap"
	case strings.HasPrefix(prop, "grid-template"):
		return "css-grid-template"
	case strings.HasPrefix(prop, "scroll-snap"):
		return "css-scroll-snap"
	case strings.HasPrefix(prop, "transition"):
		return "css-transition"
	case strings.HasPrefix(prop, "animation"):
		return "css-animation"
	case prop == "column-width" || prop == "column-rule" || strings.HasPrefix(prop, "column-rule-") || prop == "column-span" || prop == "column-fill" || prop == "columns":
		return "css-column-layout-properties"
	case prop == "overflow-x" || prop == "overflow-y":
		return "css-overflow"
	case prop == "inline-size" || prop == "block-size":
		return "css-block-inline-size"
	case strings.HasPrefix(prop, "border-") && strings.HasSuffix(prop, "-radius"):
		if strings.Contains(prop, "start") || strings.Contains(prop, "end") {
			return "css-border-radius-logical"
		}
		return "css-border-radius"
	case prop == "border-inline" || prop == "border-block":
		return "css-border-inline-block"
	case strings.HasPrefix(prop, "border-inline-") || strings.HasPrefix(prop, "border-block-"):
		if strings.HasSuffix(prop, "-start") || strings.HasSuffix(prop, "-end") {
			return "css-border-inline-block-individual"
		}
		return "css-border-inline-block-longhand"
	case strings.HasPrefix(prop, "border-") && prop != "border-collapse" && prop != "border-spacing" && !strings.HasPrefix(prop, "border-image"):
		return "css-border"
	case strings.HasPrefix(prop, "border-image"):
		return "css-border-image"
	}
	for _, box := range []string{"margin", "padding"} {
		switch prop {
		case box + "-top", box + "-right", box + "-bottom", box + "-left":
			return "css-" + box
		case box + "-inline", box + "-block":
			return "css-" + box + "-inline-block"
		case box + "-inline-start", box + "-inline-end":
			return "css-" + box + "-inline-start-end"
		case box + "-block-start", box + "-block-end":
			return "css-" + box + "-block-start-end"
		}
	}
	return ""
}

// declarations reads a declaration block (a style attribute or a rule body).
func (d *detector) declarations(block string, fontFace bool) {
	data, _ := caniemail()
	for _, decl := range splitTop(block, ';') {
		prop, value, ok := strings.Cut(decl, ":")
		if !ok {
			continue
		}
		prop = strings.ToLower(strings.TrimSpace(prop))
		value = strings.TrimSpace(value)
		if prop == "" || fontFace {
			continue
		}
		ex := oneLineText(prop+": "+value, 60)
		lv := strings.ToLower(value)
		// A property and its value can name the same feature, and a
		// shorthand can use the same unit several times.
		seen := map[string]bool{}
		add := func(slug string) {
			if !seen[slug] {
				seen[slug] = true
				d.add(slug, ex)
			}
		}
		if data != nil && data.bySlug["css-"+prop] != nil {
			add("css-" + prop)
		}
		if s := propSlug(prop); s != "" {
			add(s)
		}
		if strings.Contains(lv, "!important") {
			add("css-important")
		}
		if strings.Contains(lv, "var(") {
			add("css-variables")
		}
		if prop == "display" {
			switch strings.TrimSpace(strings.ReplaceAll(lv, "!important", "")) {
			case "flex", "inline-flex":
				add("css-display-flex")
			case "grid", "inline-grid":
				add("css-display-grid")
			case "none":
				add("css-display-none")
			}
		}
		for fn, slug := range map[string]string{"linear-gradient(": "css-linear-gradient", "radial-gradient(": "css-radial-gradient",
			"conic-gradient(": "css-conic-gradient", "rgb(": "css-rgb", "rgba(": "css-rgba", "calc(": "css-unit-calc", "min(": "css-function-min",
			"max(": "css-function-max", "clamp(": "css-function-clamp", "light-dark(": "css-function-light-dark"} {
			if strings.Contains(lv, fn) && !(fn == "rgb(" && !rgbRe.MatchString(lv)) &&
				!(fn == "min(" && !minRe.MatchString(lv)) && !(fn == "max(" && !maxRe.MatchString(lv)) {
				add(slug)
			}
		}
		if modernRe.MatchString(lv) {
			add("css-modern-color")
		}
		if strings.Contains(lv, "system-ui") {
			add("css-sytem-ui")
		}
		if initialRe.MatchString(lv) {
			add("css-unit-initial")
		}
		for _, m := range unitRe.FindAllStringSubmatch(lv, -1) {
			unit := strings.ToLower(m[1])
			if unit == "%" {
				unit = "percent"
			}
			add("css-unit-" + unit)
		}
		if strings.Contains(lv, "url(") && (prop == "background" || prop == "background-image") {
			if m := cssURLRe.FindStringSubmatch(value); m != nil {
				d.image(cssURL(m))
			}
		}
	}
}
