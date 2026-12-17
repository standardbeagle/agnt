package outbox

import (
	"strings"
	"testing"
)

func featureSlugs(rep CompatReport) map[string]FeatureUse {
	out := map[string]FeatureUse{}
	for _, f := range rep.Features {
		out[f.Slug] = f
	}
	return out
}

func client(t *testing.T, rep CompatReport, name string) CompatClient {
	t.Helper()
	for _, c := range rep.Clients {
		if c.Name == name {
			return c
		}
	}
	t.Fatalf("no client %q in %+v", name, rep.Clients)
	return CompatClient{}
}

func TestCompat_DataLoadsWithItsLicence(t *testing.T) {
	d, err := caniemail()
	if err != nil {
		t.Fatal(err)
	}
	if len(d.Features) < 300 || d.bySlug["css-display-flex"] == nil {
		t.Fatalf("the bundled caniemail data looks wrong: %d features", len(d.Features))
	}
	if !strings.Contains(d.Licence, "MIT") || !strings.Contains(d.Licence, "Parmentier") {
		t.Errorf("the licence and attribution travel with the data: %q", d.Licence)
	}
	rep := CheckCompat(&Message{HTML: "<p>x</p>"})
	if !strings.Contains(rep.Data, "caniemail.com") || !strings.Contains(rep.Data, "MIT") {
		t.Errorf("the report credits its data: %q", rep.Data)
	}
}

func TestCompat_DetectsKnownFeatures(t *testing.T) {
	html := `<!DOCTYPE html><html><head><meta name="color-scheme" content="light dark">
<style>
/* layout */
@media (prefers-color-scheme: dark) { .card { background: #111 } }
@font-face { font-family: Brand; src: url(brand.woff2) }
.card > p, .card + .note { display: flex; gap: 8px; border-radius: 6px }
a:hover { color: rgba(0,0,0,.5) !important }
div p { margin-top: 1.5rem; width: calc(100% - 2em) }
td.cell#main[data-x] ~ span::before { content: "" }
.wrap { color: red; .inner { color: blue } }
</style></head>
<body>
<table cellpadding="0" align="center" width="600"><tr><td valign="top" style="padding-left:12px; background-image: linear-gradient(#fff, #000); position: absolute; top: 0">
<h2>Hi</h2><ul><li>one</li></ul>
<a href="#footer">jump</a> <a href="mailto:a@example.com">mail</a>
<img src="https://cdn.example.com/logo.webp" srcset="a.png 2x" loading="lazy">
<img src="data:image/png;base64,iVBORw0KGgo=">
<svg></svg>
</td></tr></table></body></html>`
	rep := CheckCompat(&Message{HTML: html})
	got := featureSlugs(rep)
	for _, slug := range []string{
		"html-doctype", "html-meta-color-scheme", "html-style", "css-comments", "css-at-media", "css-at-media-prefers-color-scheme",
		"css-at-font-face", "css-selector-class", "css-selector-child", "css-selector-adjacent-sibling", "css-selector-grouping",
		"css-display-flex", "css-gap", "css-border-radius", "css-pseudo-class-hover", "css-rgba", "css-important",
		"css-selector-descendant", "css-selector-type", "css-margin", "css-unit-rem", "css-width", "css-unit-calc", "css-unit-percent",
		"css-selector-id", "css-selector-attribute", "css-selector-general-sibling", "css-selector-chaining", "css-pseudo-element-before",
		"css-nesting", "html-cellpadding", "html-align", "html-width", "html-valign", "css-padding", "css-background-image",
		"css-linear-gradient", "css-position", "css-left-right-top-bottom", "html-h1-h6", "html-lists", "html-anchor-links",
		"html-mailto-links", "image-webp", "html-srcset", "html-loading-attribute", "image-base64", "image-png", "html-svg", "html-table", "css-unit-px",
	} {
		if _, ok := got[slug]; !ok {
			t.Errorf("did not detect %s", slug)
		}
	}
	// Things the message does not use are not reported.
	for _, slug := range []string{"css-display-grid", "html-video", "css-at-keyframes", "css-pseudo-class-focus", "image-gif"} {
		if _, ok := got[slug]; ok {
			t.Errorf("reported %s, which the message does not use", slug)
		}
	}
	if f := got["css-display-flex"]; f.Count != 1 || len(f.Examples) == 0 || !strings.Contains(f.Examples[0], "display: flex") {
		t.Errorf("a feature carries its count and an example: %+v", f)
	}
}

func TestCompat_ClientSupportComesFromTheData(t *testing.T) {
	// caniemail.com: display:flex is not supported in Outlook for Windows and
	// is in Apple Mail; <svg> is not supported in Gmail.
	rep := CheckCompat(&Message{HTML: `<div style="display:flex"><svg></svg></div>`})
	f := featureSlugs(rep)["css-display-flex"]
	if !strings.HasPrefix(f.Support["Outlook (Windows)"], supNo) {
		t.Errorf("flex in Outlook for Windows: %q", f.Support["Outlook (Windows)"])
	}
	if !strings.HasPrefix(f.Support["Apple Mail (Mac)"], supYes) {
		t.Errorf("flex in Apple Mail: %q", f.Support["Apple Mail (Mac)"])
	}
	ow := client(t, rep, "Outlook (Windows)")
	if ow.Unsupported == 0 || !containsStr(ow.UnsupportedUse, "display:flex") {
		t.Errorf("Outlook for Windows lists flex as unsupported: %+v", ow)
	}
	if am := client(t, rep, "Apple Mail (Mac)"); containsStr(am.UnsupportedUse, "display:flex") {
		t.Errorf("Apple Mail does not list flex: %+v", am)
	}
	if gm := client(t, rep, "Gmail (web)"); !containsStr(gm.UnsupportedUse, "svg") {
		t.Errorf("Gmail lists svg as unsupported: %+v", gm)
	}
}

func containsStr(list []string, sub string) bool {
	for _, s := range list {
		if strings.Contains(strings.ToLower(s), strings.ToLower(sub)) {
			return true
		}
	}
	return false
}

func TestCompat_CIDImagesAreNotBase64Images(t *testing.T) {
	raw := "From: a@example.com\r\nTo: b@example.com\r\nSubject: x\r\nMIME-Version: 1.0\r\nContent-Type: multipart/related; boundary=B\r\n\r\n" +
		"--B\r\nContent-Type: text/html\r\n\r\n<img src=\"cid:logo\">\r\n" +
		"--B\r\nContent-Type: image/png\r\nContent-ID: <logo>\r\nContent-Transfer-Encoding: base64\r\n\r\niVBORw0KGgo=\r\n--B--\r\n"
	m := ParseEmail([]byte(raw), "", nil)
	if m.CIDImages != 1 || !strings.Contains(m.HTML, "data:image/png") {
		t.Fatalf("premise: the cid image is inlined and counted: cid=%d html=%q", m.CIDImages, m.HTML)
	}
	if _, ok := featureSlugs(CheckCompat(&m))["image-base64"]; ok {
		t.Error("a cid: attachment was reported as a base64 image")
	}
	m.CIDImages = 0
	if _, ok := featureSlugs(CheckCompat(&m))["image-base64"]; !ok {
		t.Error("a data: image the sender wrote is a base64 image")
	}
}

func TestCompat_NoHTMLSaysSo(t *testing.T) {
	rep := CheckCompat(&Message{Text: "plain"})
	if rep.Error == "" || len(rep.Features) != 0 {
		t.Errorf("a text-only message: %+v", rep)
	}
	if rep.NotChecked == "" {
		t.Error("the report must say what it cannot see")
	}
}

func TestCompat_VersionOrder(t *testing.T) {
	for _, c := range []struct{ a, b string }{{"2016", "2019"}, {"2019-02", "2020-11"}, {"16.9", "16.80"}, {"2007", "2019-02"}} {
		if !versionLess(c.a, c.b) || versionLess(c.b, c.a) {
			t.Errorf("%s should come before %s", c.a, c.b)
		}
	}
}

// An unfinished template must not crash the check.
func TestCompat_EmptyDeclarationsDoNotPanic(t *testing.T) {
	rep := CheckCompat(&Message{HTML: `<div style="display:; color:; :red; ;">x</div><style>p{display:}</style>`})
	if rep.Error != "" {
		t.Fatalf("an empty declaration: %+v", rep)
	}
}
