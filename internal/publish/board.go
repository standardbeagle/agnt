package publish

import (
	"bytes"
	"errors"
	"regexp"
	"strings"

	"golang.org/x/net/html"
	"golang.org/x/net/html/atom"
)

// Board is a wireframe or hi-fi design drawn in agnt's board editor
// (internal/proxy/scripts/board.js), published read-only: the board's static
// markup and its stylesheet, taken from the .agnt/designs/<slug>.html the
// editor exports. A walkthrough carrying a board is self-contained: no
// upstream and no variant set, and its steps (optional) point into the board.
//
// Security posture. Both fields are publisher-authored and so hostile to the
// viewer (the same threat model as setHTML/addStyle, spec §6a). The served
// CSP is unchanged by a board: script-src is the bundle hash alone, so no
// markup can run script, and the CSS rides in the shell's one nonced <style>.
// On top of that the board is closed at the validator (lessons §3, §12):
//
//   - HTML must already be in SanitizeBoardHTML's output form (a fixed point).
//     The sanitizer rebuilds the tree from an allowlist: no script, style,
//     link, meta, base, iframe, object, form, template, no event handler, no
//     inline style attribute (the shell authorises none), no id, and links only
//     to http(s), mailto, in-page anchors and same-origin paths. NormalizeBoard
//     puts an exported board into that form before validation.
//   - CSS may not contain '<' (nothing can close the <style> it is served in)
//     nor @import, nor image-set(), cross-fade() or src() (they load from a
//     bare string); url() is limited to data:image (img-src permits only
//     'self' and data: anyway).
//
// The serve path re-runs the sanitizer at the sink, so a stored record that
// somehow skipped validation still renders only allowlisted markup.
type Board struct {
	HTML string `json:"html"`
	CSS  string `json:"css"`
}

const (
	// MaxBoardHTMLBytes and MaxBoardCSSBytes keep a board inside the 1 MiB
	// whole-artifact cap with room for steps (canonical JSON does not escape
	// HTML, but quotes and backslashes still grow).
	MaxBoardHTMLBytes = 512 << 10
	MaxBoardCSSBytes  = 192 << 10
)

var (
	errBoardWithUpstream   = errors.New("board: a board is self-contained and cannot name an upstream")
	errBoardWithVariantSet = errors.New("board: a board cannot carry a variant set (not implemented)")
	boardCSSImport         = regexp.MustCompile(`(?i)@\s*import`)
	boardCSSURL            = regexp.MustCompile(`(?i)url\s*\(\s*(['"]?)\s*([^)'"]*)`)
	boardCSSEscape         = regexp.MustCompile(`\\`)
	// image-set(), cross-fade() and src() take a bare string as a URL, so
	// the url() check alone does not cover loads (lessons §3).
	boardCSSStringLoad = regexp.MustCompile(`(?i)(image-set|cross-fade|src)\s*\(`)
)

// Validate checks a board's bounds and that its markup is in sanitized form.
func (b *Board) Validate() error {
	if b == nil {
		return nil
	}
	if strings.TrimSpace(b.HTML) == "" {
		return errors.New("board: html is required")
	}
	if len(b.HTML) > MaxBoardHTMLBytes {
		return errf("board: html %d bytes exceeds max %d", len(b.HTML), MaxBoardHTMLBytes)
	}
	if len(b.CSS) > MaxBoardCSSBytes {
		return errf("board: css %d bytes exceeds max %d", len(b.CSS), MaxBoardCSSBytes)
	}
	if err := checkBoardCSS(b.CSS); err != nil {
		return err
	}
	clean, err := SanitizeBoardHTML(b.HTML)
	if err != nil {
		return err
	}
	if clean != b.HTML {
		return errors.New("board: html is not in sanitized form (publish it with publish {board: \"<slug>\"}, which sanitizes it)")
	}
	return nil
}

// checkBoardCSS refuses what could leave the <style> element or load
// anything. Backslash escapes are refused too: they are the equivalent
// spelling of every literal checked here (lessons §3), and the board editor
// never emits one.
func checkBoardCSS(css string) error {
	if strings.ContainsRune(css, '<') {
		return errors.New("board: css may not contain '<'")
	}
	if boardCSSEscape.MatchString(css) {
		return errors.New("board: css may not contain backslash escapes")
	}
	if boardCSSImport.MatchString(css) {
		return errors.New("board: css may not use @import")
	}
	if m := boardCSSStringLoad.FindString(css); m != "" {
		return errf("board: css may not use %s: it loads from a string URL", strings.ToLower(strings.TrimSpace(strings.TrimSuffix(m, "("))))
	}
	for _, m := range boardCSSURL.FindAllStringSubmatch(css, -1) {
		if !strings.HasPrefix(strings.ToLower(strings.TrimSpace(m[2])), "data:image/") {
			return errf("board: css url() may only be a data:image URL, got %q", truncate(m[2], 60))
		}
	}
	return nil
}

func truncate(s string, n int) string {
	if len(s) <= n {
		return s
	}
	return s[:n] + "…"
}

// NormalizeBoard puts an exported board into the form Validate accepts: the
// markup sanitized. CSS is left as it is; Validate refuses unsafe CSS rather
// than rewriting it, so a publisher sees why.
func (b *Board) Normalize() error {
	if b == nil {
		return nil
	}
	clean, err := SanitizeBoardHTML(b.HTML)
	if err != nil {
		return err
	}
	b.HTML = clean
	return nil
}

// boardTags are the elements a board may contain: what board.js renders
// (frames, stencils, the SVG placeholder cross) plus the HTML-block
// allowlist. Structural tags outside it that the editor can emit as a frame
// tag are renamed to div so their data-b styling survives (boardRename).
var boardTags = atomSet(
	"div span p a strong em b i u s small mark sub sup br hr ul ol li dl dt dd h1 h2 h3 h4 h5 h6 " +
		"blockquote q cite code pre kbd img figure figcaption picture table caption thead tbody tfoot tr th td " +
		"section header footer nav article aside main address time abbr button label input select option textarea " +
		"details summary progress meter")

var boardSVGTags = map[string]bool{"svg": true, "line": true}

var boardRename = map[string]string{"form": "div"}

// boardDrop are removed with everything inside them.
var boardDrop = atomSet("script style iframe frame frameset object embed link meta base template noscript title head " +
	"audio video source track canvas math portal noembed noframes xmp plaintext")

var boardAttrs = map[string]bool{
	"class": true, "alt": true, "title": true, "href": true, "src": true, "width": true, "height": true,
	"colspan": true, "rowspan": true, "scope": true, "type": true, "placeholder": true, "value": true,
	"checked": true, "disabled": true, "selected": true, "readonly": true, "name": true, "for": true,
	"role": true, "open": true, "max": true, "min": true, "datetime": true, "lang": true, "dir": true,
	"target": true, "data-b": true, "data-k": true, "data-m": true, "id": true,
}

var boardSVGAttrs = map[string]bool{
	"class": true, "viewbox": true, "preserveaspectratio": true, "x1": true, "y1": true, "x2": true, "y2": true,
	"vector-effect": true,
}

var (
	boardHref   = regexp.MustCompile(`(?i)^(https?:|mailto:|#|/[^/\\])`)
	boardSrc    = regexp.MustCompile(`(?i)^(https:|data:image/(png|jpeg|gif|webp);base64,)`)
	boardAria   = regexp.MustCompile(`^aria-[a-z]+$`)
	boardNodeID = regexp.MustCompile(`^[A-Za-z0-9_-]{1,40}$`)
	// boardPageID is the one id a board may carry: a page's anchor, which
	// prototype links (href="#page-…") target with CSS :target. The prefix
	// keeps it off every id agnt's own page furniture uses (__agnt_…).
	boardPageID    = regexp.MustCompile(`^page-[a-z0-9][a-z0-9-]{0,39}$`)
	boardSVGNumber = regexp.MustCompile(`^[0-9. -]{1,40}$`)
	inputTypes     = map[string]bool{"text": true, "email": true, "password": true, "search": true, "number": true,
		"tel": true, "url": true, "checkbox": true, "radio": true, "range": true, "date": true, "button": true}
)

func atomSet(list string) map[string]bool {
	m := map[string]bool{}
	for _, t := range strings.Fields(list) {
		m[t] = true
	}
	return m
}

// SanitizeBoardHTML parses markup as a body fragment and re-serializes only
// allowlisted elements and attributes. Its output is a fixed point:
// SanitizeBoardHTML(SanitizeBoardHTML(x)) == SanitizeBoardHTML(x).
func SanitizeBoardHTML(markup string) (string, error) {
	if len(markup) > MaxBoardHTMLBytes {
		return "", errf("board: html %d bytes exceeds max %d", len(markup), MaxBoardHTMLBytes)
	}
	ctx := &html.Node{Type: html.ElementNode, Data: "body", DataAtom: atom.Body}
	nodes, err := html.ParseFragment(strings.NewReader(markup), ctx)
	if err != nil {
		return "", errf("board: html does not parse: %v", err)
	}
	var buf bytes.Buffer
	for _, n := range nodes {
		for _, c := range cleanBoardNode(n, false) {
			if err := html.Render(&buf, c); err != nil {
				return "", errf("board: html render: %v", err)
			}
		}
	}
	return buf.String(), nil
}

// cleanBoardNode returns the allowlisted replacement for n: itself cleaned,
// its cleaned children (an unknown element is unwrapped), or nothing.
func cleanBoardNode(n *html.Node, inSVG bool) []*html.Node {
	switch n.Type {
	case html.TextNode:
		return []*html.Node{{Type: html.TextNode, Data: n.Data}}
	case html.ElementNode:
	default:
		return nil // comments, doctypes, processing instructions
	}
	tag := strings.ToLower(n.Data)
	svg := n.Namespace == "svg"
	if svg {
		if !boardSVGTags[tag] || (tag == "line" && !inSVG) {
			return nil
		}
	} else if n.Namespace != "" || boardDrop[tag] {
		return nil
	}
	var kids []*html.Node
	for c := n.FirstChild; c != nil; c = c.NextSibling {
		kids = append(kids, cleanBoardNode(c, inSVG || (svg && tag == "svg"))...)
	}
	if !svg {
		if r, ok := boardRename[tag]; ok {
			tag = r
		}
		if !boardTags[tag] {
			return kids
		}
	}
	out := &html.Node{Type: html.ElementNode, Data: tag, Namespace: n.Namespace}
	if !svg {
		out.DataAtom = atom.Lookup([]byte(tag))
	}
	isInput := tag == "input"
	hasTarget := false
	for _, a := range n.Attr {
		if a.Namespace != "" {
			continue
		}
		name := strings.ToLower(a.Key)
		val := a.Val
		ok := false
		if svg {
			ok = boardSVGAttrs[name] && (name == "class" || name == "vector-effect" || name == "preserveaspectratio" || boardSVGNumber.MatchString(val))
		} else {
			ok = boardAttrs[name] || boardAria.MatchString(name)
			switch name {
			case "href":
				ok = boardHref.MatchString(strings.TrimSpace(val))
			case "src":
				ok = boardSrc.MatchString(strings.TrimSpace(val))
			case "type":
				ok = !isInput || inputTypes[strings.ToLower(val)]
			case "target":
				ok = val == "_blank"
				hasTarget = ok
			case "data-b", "data-m":
				ok = boardNodeID.MatchString(val)
			case "id":
				ok = boardPageID.MatchString(val)
			case "data-k":
				ok = val == "frame" || val == "stencil" || val == "text" || val == "image" || val == "html" || val == "instance"
			}
		}
		if ok {
			out.Attr = append(out.Attr, html.Attribute{Key: name, Val: val})
		}
	}
	if hasTarget {
		out.Attr = append(out.Attr, html.Attribute{Key: "rel", Val: "noopener noreferrer"})
	}
	for _, k := range kids {
		out.AppendChild(k)
	}
	return []*html.Node{out}
}

// ExtractBoardExport splits the static page board.js exports (toHTML) into
// the board's stylesheet and body markup, and returns its title. It reads
// only the first <style> and the body; everything else in the page (meta,
// title, comments) is dropped.
func ExtractBoardExport(page string) (title, css, body string, err error) {
	doc, err := html.Parse(strings.NewReader(page))
	if err != nil {
		return "", "", "", errf("board: export does not parse: %v", err)
	}
	var bodyNode *html.Node
	var walk func(*html.Node)
	walk = func(n *html.Node) {
		if n.Type == html.ElementNode {
			switch n.DataAtom {
			case atom.Title:
				if title == "" && n.FirstChild != nil {
					title = strings.TrimSpace(n.FirstChild.Data)
				}
			case atom.Style:
				if css == "" && n.FirstChild != nil {
					css = n.FirstChild.Data
				}
			case atom.Body:
				bodyNode = n
				return
			}
		}
		for c := n.FirstChild; c != nil; c = c.NextSibling {
			walk(c)
		}
	}
	walk(doc)
	if bodyNode == nil {
		return "", "", "", errors.New("board: export has no body")
	}
	var buf bytes.Buffer
	for c := bodyNode.FirstChild; c != nil; c = c.NextSibling {
		if err := html.Render(&buf, c); err != nil {
			return "", "", "", errf("board: export render: %v", err)
		}
	}
	// The export's stylesheet starts with body{margin:0}; it is the shell's
	// business, not the board's.
	css = strings.TrimSpace(strings.TrimPrefix(strings.TrimSpace(css), "body{margin:0}"))
	return title, css, strings.TrimSpace(buf.String()), nil
}
