package outbox

import (
	"html"
	"net/url"
	"slices"
	"strings"

	xhtml "golang.org/x/net/html"
	"golang.org/x/net/html/atom"
)

// ViewMarker is the meta name the panel looks for to know the frame holds the
// outbox's own document and not something a service worker answered with.
const ViewMarker = "agnt-outbox"

// RenderOptions says what a view may load.
type RenderOptions struct {
	// Part is "html" (default) or "text".
	Part string
	// AppOrigins are the app's own origins; images from them load.
	AppOrigins []string
	// Remote also allows images from any http(s) host. The user asks for it
	// per message: loading one tells its host the message was opened.
	Remote bool
	// ImageProxy, when set, is a same-origin path that fetches an app image
	// without the user's cookies; the image's URL is appended, escaped. An
	// image straight from the app's origin would carry the user's session to
	// whatever URL the message names.
	ImageProxy string
}

// ViewCSP is the policy of a rendered message. The document is hostile
// content: no script from any source, no forms, no frames, no connections, no
// base URL change, and images only inline or from the app. sandbox carries no
// allow-scripts, so even an engine that missed a directive runs nothing;
// allow-same-origin is what lets the panel read the rendered text to mark it.
func ViewCSP(opts RenderOptions) string {
	img := "data:"
	if opts.ImageProxy != "" {
		img += " 'self'"
	} else {
		for _, o := range opts.AppOrigins {
			if u, err := url.Parse(o); err == nil && u.Host != "" && (u.Scheme == "http" || u.Scheme == "https") && !strings.ContainsAny(u.Host, " ;,'\"") {
				img += " " + u.Scheme + "://" + u.Host
			}
		}
	}
	if opts.Remote {
		img += " http: https:"
	}
	return "default-src 'none'; img-src " + img + "; style-src 'unsafe-inline'; font-src data:; " +
		"form-action 'none'; base-uri 'none'; frame-ancestors 'self'; sandbox allow-same-origin"
}

// dropped elements never reach the view. The policy already stops them from
// doing anything; removing them also stops what a policy does not cover
// (a dns-prefetch link, a meta refresh).
var dropped = map[atom.Atom]bool{
	atom.Script: true, atom.Iframe: true, atom.Frame: true, atom.Frameset: true, atom.Object: true, atom.Embed: true,
	atom.Applet: true, atom.Link: true, atom.Meta: true, atom.Base: true, atom.Template: true, atom.Noscript: true,
	atom.Audio: true, atom.Video: true, atom.Title: true,
}

// navAttrs are attributes that lead somewhere or run something.
var navAttrs = map[string]bool{
	"href": true, "xlink:href": true, "action": true, "formaction": true, "ping": true, "srcdoc": true, "target": true,
	"autofocus": true, "http-equiv": true, "accesskey": true, "download": true, "popovertarget": true,
}

// ViewNotes says what the view left out of a message's images.
type ViewNotes struct {
	// Blocked counts images on other hosts that opts does not let load.
	Blocked int `json:"blocked,omitempty"`
	// Relative counts images with no host in their address. They are left
	// out: a mail app has no page to resolve them against either.
	Relative int `json:"relative,omitempty"`
}

// RenderView returns the document the panel's frame shows for m.
func RenderView(m *Message, opts RenderOptions) (doc []byte, notes ViewNotes) {
	var b strings.Builder
	b.WriteString(`<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="` + ViewMarker + `" content="` + html.EscapeString(m.ID) + `"><meta name="referrer" content="no-referrer">`)
	if m.HTML != "" && opts.Part != "text" {
		root, err := xhtml.Parse(strings.NewReader(m.HTML))
		if err == nil {
			s := &sanitizer{opts: opts}
			s.clean(root)
			b.WriteString(`<style>html{background:#fff}body{margin:8px;overflow-wrap:anywhere}img{max-width:100%}</style>`)
			head, body := find(root, atom.Head), find(root, atom.Body)
			renderChildren(&b, head)
			b.WriteString("</head>")
			if body != nil {
				// The body element itself carries styles in most templates.
				if err := xhtml.Render(&b, body); err != nil {
					b.WriteString("<body>")
				}
			}
			b.WriteString("</html>")
			return []byte(b.String()), s.notes
		}
	}
	b.WriteString(`<style>html{background:#fff;color:#1a1a1a}body{margin:16px;font:14px/1.55 system-ui,sans-serif;overflow-wrap:anywhere}` +
		`.l{white-space:pre-wrap;min-height:1.55em}.mono .l{font:13px/1.55 ui-monospace,monospace}` +
		`.card{max-width:360px;border:1px solid #d9dce1;border-radius:12px;padding:14px 16px;box-shadow:0 2px 10px rgba(0,0,0,.08)}` +
		`.card h1{font-size:15px;margin:0 0 4px}.u{color:#5b6270;font-size:12px;margin:8px 0 0}</style></head>`)
	if m.Kind == KindEmail {
		b.WriteString(`<body class="mono">`)
		writeLines(&b, m.Text)
	} else {
		b.WriteString(`<body><div class="card">`)
		if m.Subject != "" {
			b.WriteString("<h1>" + html.EscapeString(m.Subject) + "</h1>")
		}
		writeLines(&b, m.Text)
		if m.URL != "" {
			b.WriteString(`<p class="u">` + html.EscapeString(m.URL) + "</p>")
		}
		b.WriteString("</div>")
	}
	b.WriteString("</body></html>")
	return []byte(b.String()), ViewNotes{}
}

// writeLines puts each line in its own element, so one line can be marked.
func writeLines(b *strings.Builder, text string) {
	for i, line := range strings.Split(text, "\n") {
		if i == 20000 {
			b.WriteString(`<div class="l">… (the rest is not shown)</div>`)
			return
		}
		b.WriteString(`<div class="l">` + html.EscapeString(line) + "</div>")
	}
}

type sanitizer struct {
	opts  RenderOptions
	notes ViewNotes
}

func (s *sanitizer) clean(n *xhtml.Node) {
	var next *xhtml.Node
	for c := n.FirstChild; c != nil; c = next {
		next = c.NextSibling
		if c.Type == xhtml.CommentNode || (c.Type == xhtml.ElementNode && dropped[c.DataAtom]) {
			n.RemoveChild(c)
			continue
		}
		if c.Type == xhtml.ElementNode {
			s.attrs(c)
		}
		s.clean(c)
	}
}

func (s *sanitizer) attrs(n *xhtml.Node) {
	kept := n.Attr[:0]
	for _, a := range n.Attr {
		key := strings.ToLower(a.Key)
		if a.Namespace != "" {
			key = strings.ToLower(a.Namespace) + ":" + key
		}
		if strings.HasPrefix(key, "on") || navAttrs[key] {
			// Where a link goes is part of what the user checks.
			if n.DataAtom == atom.A && key == "href" {
				kept = append(kept, xhtml.Attribute{Key: "title", Val: a.Val})
			}
			continue
		}
		if n.DataAtom == atom.Img && key == "srcset" {
			continue
		}
		if n.DataAtom == atom.Img && key == "src" {
			switch ok, relative := s.loads(a.Val); {
			case relative:
				s.notes.Relative++
				continue
			case !ok:
				s.notes.Blocked++
			case s.opts.ImageProxy != "" && s.fromApp(a.Val):
				a.Val = s.opts.ImageProxy + url.QueryEscape(strings.TrimSpace(a.Val))
			}
		}
		kept = append(kept, a)
	}
	n.Attr = kept
}

// loads reports whether the view's policy lets an image URL load, and whether
// the URL is relative.
func (s *sanitizer) loads(raw string) (ok, relative bool) {
	u, err := url.Parse(strings.TrimSpace(raw))
	switch {
	case err != nil:
		return false, false
	case u.Scheme == "data":
		return true, false
	case u.Scheme == "":
		return false, true
	case u.Scheme != "http" && u.Scheme != "https":
		return false, false
	case s.opts.Remote:
		return true, false
	}
	for _, o := range s.opts.AppOrigins {
		if strings.EqualFold(o, u.Scheme+"://"+u.Host) {
			return true, false
		}
	}
	return false, false
}

// fromApp reports whether an image URL is on one of the app's origins.
func (s *sanitizer) fromApp(raw string) bool {
	u, err := url.Parse(strings.TrimSpace(raw))
	return err == nil && slices.ContainsFunc(s.opts.AppOrigins, func(o string) bool { return strings.EqualFold(o, u.Scheme+"://"+u.Host) })
}

func find(n *xhtml.Node, a atom.Atom) *xhtml.Node {
	if n.Type == xhtml.ElementNode && n.DataAtom == a {
		return n
	}
	for c := n.FirstChild; c != nil; c = c.NextSibling {
		if f := find(c, a); f != nil {
			return f
		}
	}
	return nil
}

func renderChildren(b *strings.Builder, n *xhtml.Node) {
	if n == nil {
		return
	}
	for c := n.FirstChild; c != nil; c = c.NextSibling {
		if err := xhtml.Render(b, c); err != nil {
			return
		}
	}
}

// htmlText returns the visible text of doc, stopping after max bytes.
func htmlText(doc string, max int) string {
	z := xhtml.NewTokenizer(strings.NewReader(doc))
	var b strings.Builder
	skip := 0
	for b.Len() < max {
		switch z.Next() {
		case xhtml.ErrorToken:
			return b.String()
		case xhtml.StartTagToken:
			if name, _ := z.TagName(); hiddenText(string(name)) {
				skip++
			}
		case xhtml.EndTagToken:
			if name, _ := z.TagName(); hiddenText(string(name)) && skip > 0 {
				skip--
			}
			b.WriteByte(' ')
		case xhtml.TextToken:
			if skip == 0 {
				b.Write(z.Text())
			}
		}
	}
	return b.String()
}

func hiddenText(tag string) bool {
	return tag == "style" || tag == "script" || tag == "title" || tag == "template"
}
