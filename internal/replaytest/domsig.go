package replaytest

import (
	"fmt"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"unicode/utf8"

	"golang.org/x/net/html"
)

// A step's DOM check compares the page's structural skeleton, not a hash of
// its markup. An exact hash failed every run of a page whose DOM varies
// between loads (a list in another order or of another length, a relative
// timestamp, a client-only widget): on a Next.js app the page after sign-in
// hashed differently on most loads, in the replay lane too, with the same
// responses served.
//
// The skeleton is a multiset of tokens, each in the context of its enclosing
// landmarks (header, nav, main, form, dialog, ...), never of wrapper divs:
//
//	L header>nav                     a landmark (with its aria-label)
//	H2 main "your worlds"            a heading and its text
//	C main>form input[email][email]  a form control (type, name)
//	B header>nav "build"             a button and its text
//	A header>nav "home"              a link and its text
//	T main home-page                 a test id
//
// Text is lowercased, whitespace collapsed, digit runs folded to "#" (so
// "3 minutes ago" and "5 minutes ago" are one token) and cut at 48
// characters. Script, style, template, SVG and hidden subtrees are skipped.
//
// Repeated content is collapsed: under an element with two or more children
// of the same shape (tag and classes), the items are data (cards, rows, list
// entries), so their tokens are kept once each and without text (context
// marked "*"). A list of 3 and a list of 30 have the same skeleton; so do two
// orders of one list.
//
// Comparison (CompareSkeleton) fails when a landmark or form control outside
// repeated content is missing, or when the Dice similarity of the two
// multisets is below the threshold (DefaultDOMSimilarity, or the scenario's
// dom_similarity) and more than one token changed.
//
// What it no longer catches: a change inside repeated items beyond their
// shape, the text of items in a list (and of nav entries rendered as a list),
// digits in any text, markup inside wrappers that keeps the same landmarks,
// headings, controls and test ids, a single changed button, link, heading
// or test id on any page, and a small change below the threshold on a large
// one. The step's own
// assertions stay exact; put what must not change there.

// DefaultDOMSimilarity is the skeleton similarity a step needs when the
// scenario sets none.
const DefaultDOMSimilarity = 0.9

// skeletonTextMax bounds the text kept in one token.
const skeletonTextMax = 48

var (
	skelDigits = regexp.MustCompile(`[0-9]+`)
	skelSpace  = regexp.MustCompile(`\s+`)
)

// landmarkTags are elements that are landmarks (or structure a regression
// moves) by tag; landmarkRoles the same by ARIA role.
var landmarkTags = map[string]bool{
	"header": true, "nav": true, "main": true, "footer": true, "aside": true,
	"form": true, "dialog": true, "table": true, "search": true,
}

var landmarkRoles = map[string]bool{
	"banner": true, "navigation": true, "main": true, "contentinfo": true,
	"complementary": true, "search": true, "form": true, "dialog": true,
	"alertdialog": true, "region": true, "table": true, "grid": true,
}

// formField are elements never collapsed as list items.
var formField = map[string]bool{"input": true, "textarea": true, "select": true}

// skippedTags are subtrees that are not part of the visible structure.
var skippedTags = map[string]bool{
	"script": true, "style": true, "noscript": true, "template": true,
	"svg": true, "math": true, "head": true, "link": true, "meta": true,
	// Next.js dev-mode overlay and its route announcer.
	"nextjs-portal": true, "next-route-announcer": true,
}

// DOMSkeleton returns the sorted skeleton tokens of an HTML document or
// fragment (the page's body outerHTML).
func DOMSkeleton(doc string) []string {
	root, err := html.Parse(strings.NewReader(doc))
	if err != nil {
		return nil
	}
	counts := map[string]int{}
	walkSkeleton(root, "", false, counts)
	out := make([]string, 0, len(counts))
	for tok, n := range counts {
		for i := 0; i < n; i++ {
			out = append(out, tok)
		}
	}
	sort.Strings(out)
	return out
}

func attr(n *html.Node, name string) (string, bool) {
	for _, a := range n.Attr {
		if a.Key == name {
			return a.Val, true
		}
	}
	return "", false
}

func attrVal(n *html.Node, name string) string { v, _ := attr(n, name); return v }

func skeletonHidden(n *html.Node) bool {
	if _, ok := attr(n, "hidden"); ok {
		return true
	}
	if attrVal(n, "aria-hidden") == "true" {
		return true
	}
	style := strings.ReplaceAll(strings.ToLower(attrVal(n, "style")), " ", "")
	return strings.Contains(style, "display:none") || strings.Contains(style, "visibility:hidden")
}

// skeletonText is n's visible text, normalized for a token.
func skeletonText(n *html.Node) string {
	var b strings.Builder
	var rec func(*html.Node)
	rec = func(c *html.Node) {
		switch c.Type {
		case html.TextNode:
			b.WriteString(c.Data)
			b.WriteByte(' ')
		case html.ElementNode:
			if skippedTags[c.Data] || skeletonHidden(c) {
				return
			}
		}
		for k := c.FirstChild; k != nil; k = k.NextSibling {
			rec(k)
		}
	}
	rec(n)
	return normalizeSkeletonText(b.String())
}

func normalizeSkeletonText(s string) string {
	s = strings.ToLower(strings.TrimSpace(skelSpace.ReplaceAllString(s, " ")))
	s = skelDigits.ReplaceAllString(s, "#")
	if utf8.RuneCountInString(s) > skeletonTextMax {
		s = string([]rune(s)[:skeletonTextMax])
	}
	return s
}

// shapeKey is what makes siblings "the same kind of item": tag and classes.
func shapeKey(n *html.Node) string {
	cls := strings.Fields(attrVal(n, "class"))
	sort.Strings(cls)
	return n.Data + "." + strings.Join(cls, ".")
}

func repeatedShapes(n *html.Node) map[string]bool {
	seen := map[string]int{}
	for c := n.FirstChild; c != nil; c = c.NextSibling {
		// Sibling form fields are a form, not a list: each keeps its name
		// and stays required.
		if c.Type == html.ElementNode && !formField[c.Data] {
			seen[shapeKey(c)]++
		}
	}
	var out map[string]bool
	for k, v := range seen {
		if v >= 2 {
			if out == nil {
				out = map[string]bool{}
			}
			out[k] = true
		}
	}
	return out
}

func walkSkeleton(n *html.Node, ctx string, repeated bool, counts map[string]int) {
	if n.Type == html.ElementNode {
		if skippedTags[n.Data] || skeletonHidden(n) {
			return
		}
		ctx = addSkeletonTokens(n, ctx, repeated, counts)
	}
	shapes := repeatedShapes(n)
	for c := n.FirstChild; c != nil; c = c.NextSibling {
		childCtx, childRep := ctx, repeated
		if c.Type == html.ElementNode && shapes[shapeKey(c)] && !repeated {
			childRep = true
			childCtx = ctx + "*"
		}
		walkSkeleton(c, childCtx, childRep, counts)
	}
}

// addSkeletonTokens records n's tokens and returns the context its children
// are in.
func addSkeletonTokens(n *html.Node, ctx string, repeated bool, counts map[string]int) string {
	add := func(tok string) {
		if repeated {
			if counts[tok] == 0 {
				counts[tok] = 1
			}
			return
		}
		counts[tok]++
	}
	where := ctx
	if where == "" {
		where = "-"
	}
	text := func() string {
		if repeated {
			return "*"
		}
		return fmt.Sprintf("%q", skeletonText(n))
	}
	tag := n.Data
	role := strings.ToLower(attrVal(n, "role"))

	// A test id is in the context of its element: a landmark's own test id
	// is inside the landmark.
	testID := func(where string) {
		for _, ta := range []string{"data-testid", "data-test", "data-cy", "data-test-id", "data-qa"} {
			if v, ok := attr(n, ta); ok && v != "" {
				add("T " + where + " " + normalizeSkeletonText(normalizeTestID(v)))
				return
			}
		}
	}

	switch {
	case landmarkTags[tag] || landmarkRoles[role]:
		name := tag
		if role != "" && landmarkRoles[role] {
			name = role
		}
		if l := attrVal(n, "aria-label"); l != "" {
			// No spaces in a context: a token's context is its first field.
			name += "[" + strings.ReplaceAll(normalizeSkeletonText(l), " ", "_") + "]"
		}
		if ctx == "" {
			ctx = name
		} else {
			ctx += ">" + name
		}
		add("L " + ctx)
		testID(ctx)
		return ctx
	}
	testID(where)
	switch {
	case len(tag) == 2 && tag[0] == 'h' && tag[1] >= '1' && tag[1] <= '6':
		add("H" + tag[1:] + " " + where + " " + text())
	case role == "heading":
		add("H " + where + " " + text())
	case tag == "input":
		typ := strings.ToLower(attrVal(n, "type"))
		if typ == "" {
			typ = "text"
		}
		switch typ {
		case "hidden":
		case "submit", "button", "reset":
			add("B " + where + " " + typ)
		default:
			add(fmt.Sprintf("C %s input[%s][%s]", where, typ, attrVal(n, "name")))
		}
	case tag == "textarea" || tag == "select":
		add(fmt.Sprintf("C %s %s[%s]", where, tag, attrVal(n, "name")))
	case tag == "button" || role == "button" || role == "tab" || role == "menuitem":
		add("B " + where + " " + text())
	case tag == "a" || role == "link":
		if _, ok := attr(n, "href"); ok || role == "link" {
			add("A " + where + " " + text())
		}
	}
	return ctx
}

// testIDUUID finds a UUID anywhere in a test id.
var testIDUUID = regexp.MustCompile(`[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}`)

// testIDSep splits a test id into segments.
var testIDSep = regexp.MustCompile(`[-_:./]`)

// normalizeTestID replaces the ids a test id embeds ("row-3f2a…-…",
// "widget_cmxhn5oh7001xh9c7h5c2xz4b", "item-42") with ":id", so a row's test
// id is one token whichever row it is: a UUID anywhere, and any segment that
// is all digits or an opaque id (isOpaqueID: a cuid, nanoid, ObjectId or
// ULID).
func normalizeTestID(v string) string {
	v = testIDUUID.ReplaceAllString(v, ":id")
	seps := testIDSep.FindAllString(v, -1)
	segs := testIDSep.Split(v, -1)
	var b strings.Builder
	for i, seg := range segs {
		if digitsSegment.MatchString(seg) || isOpaqueID(seg) {
			seg = ":id"
		}
		b.WriteString(seg)
		if i < len(seps) {
			b.WriteString(seps[i])
		}
	}
	return b.String()
}

// SkeletonDiff is the outcome of comparing a page's skeleton with a step's
// baseline.
type SkeletonDiff struct {
	Similarity float64
	// Required lists baseline landmarks and form controls (outside repeated
	// content) the page no longer has: each fails the check on its own.
	Required []string
	Missing  []string // baseline tokens the page lacks (distinct)
	Added    []string // page tokens the baseline lacks (distinct)
	// MissingCount and AddedCount count the multiset differences.
	MissingCount, AddedCount int
}

// OK reports whether the page passes at the given similarity threshold.
// One token changed (one missing, one added, or one replaced: a heading
// with other text) is tolerated on any page, so a small page is not failed
// by one client-only element its size makes weigh more than 1-threshold.
func (d SkeletonDiff) OK(threshold float64) bool {
	if len(d.Required) > 0 {
		return false
	}
	return d.Similarity >= threshold || (d.MissingCount <= 1 && d.AddedCount <= 1)
}

// String explains a failed comparison.
func (d SkeletonDiff) String(threshold float64) string {
	got, need := similarityPair(d.Similarity, threshold)
	msg := fmt.Sprintf("similarity %s (needs %s)", got, need)
	if len(d.Required) > 0 {
		msg += "; gone: " + joinFew(d.Required, 5)
	}
	if len(d.Missing) > 0 {
		msg += "; missing: " + joinFew(d.Missing, 5)
	}
	if len(d.Added) > 0 {
		msg += "; added: " + joinFew(d.Added, 5)
	}
	return msg
}

// similarityPair formats a similarity and its threshold with two decimals,
// or as many more (up to six) as it takes for a similarity below the
// threshold not to print as equal to it: 0.8996 against 0.90 is "0.8996
// (needs 0.9000)", never "0.90 (needs 0.90)".
func similarityPair(sim, threshold float64) (string, string) {
	prec := 2
	for sim < threshold && prec < 6 && strconv.FormatFloat(sim, 'f', prec, 64) == strconv.FormatFloat(threshold, 'f', prec, 64) {
		prec++
	}
	return strconv.FormatFloat(sim, 'f', prec, 64), strconv.FormatFloat(threshold, 'f', prec, 64)
}

func joinFew(xs []string, n int) string {
	if len(xs) <= n {
		return strings.Join(xs, ", ")
	}
	return strings.Join(xs[:n], ", ") + fmt.Sprintf(", and %d more", len(xs)-n)
}

// CompareSkeleton compares a page's skeleton (got) with a baseline (want).
// Similarity is the Dice coefficient of the two token multisets.
func CompareSkeleton(want, got []string) SkeletonDiff {
	wc, gc := map[string]int{}, map[string]int{}
	for _, t := range want {
		wc[t]++
	}
	for _, t := range got {
		gc[t]++
	}
	var d SkeletonDiff
	common := 0
	for t, n := range wc {
		g := gc[t]
		common += min(n, g)
		if g < n {
			d.MissingCount += n - g
			d.Missing = append(d.Missing, t)
			if g == 0 && isRequiredToken(t) {
				d.Required = append(d.Required, t)
			}
		}
	}
	for t, n := range gc {
		if wc[t] < n {
			d.AddedCount += n - wc[t]
			d.Added = append(d.Added, t)
		}
	}
	sort.Strings(d.Required)
	sort.Strings(d.Missing)
	sort.Strings(d.Added)
	if len(want)+len(got) == 0 {
		d.Similarity = 1
	} else {
		d.Similarity = 2 * float64(common) / float64(len(want)+len(got))
	}
	return d
}

// isRequiredToken: a landmark or a form control outside repeated content.
func isRequiredToken(t string) bool {
	if len(t) < 2 || (t[0] != 'L' && t[0] != 'C') || t[1] != ' ' {
		return false
	}
	ctx := strings.Fields(t[2:])
	return len(ctx) > 0 && !strings.Contains(ctx[0], "*")
}

// stableSkeleton is the part of two consecutive reads both have: what a page
// still settling (a list arriving, a widget mounting) has kept across them.
func stableSkeleton(a, b []string) []string {
	bc := map[string]int{}
	for _, t := range b {
		bc[t]++
	}
	var out []string
	for _, t := range a {
		if bc[t] > 0 {
			bc[t]--
			out = append(out, t)
		}
	}
	return out
}

func equalSkeleton(a, b []string) bool {
	if len(a) != len(b) {
		return false
	}
	for i := range a {
		if a[i] != b[i] {
			return false
		}
	}
	return true
}
