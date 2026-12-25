package daemon

import (
	"context"
	"encoding/json"
	"fmt"
	"regexp"
	"slices"
	"strings"

	cdp "github.com/chromedp/chromedp"
	"github.com/standardbeagle/agnt/internal/coverage"
	"github.com/standardbeagle/agnt/internal/coverage/designlib"
)

// Keep this inventory only during the crawl. A selector may first appear
// on a later route, so count simple contexts even on component-free pages.
// Only aggregate counts for a reported prerequisite leave the visitor.
type contextInventory map[string]contextPage

type contextPage struct {
	Counts  map[string]int
	Partial bool
}

const contextCountJS = `(selectors=>{
	const counts=new Map();
	let partial=false;
	function add(key) {
		if (key.length>200 || counts.size>=1024 && !counts.has(key)) { partial=true; return; }
		counts.set(key,(counts.get(key)||0)+1);
	}
	const nodes=document.getElementsByTagName('*');
	for (let i=0;i<nodes.length;i++) {
		if (i>=15000) {partial=true; break;}
		const el=nodes[i];
		add(el.localName);
		if (el.id) add('#'+CSS.escape(el.id));
		for (const name of el.classList) add('.'+CSS.escape(name));
		const css=getComputedStyle(el);
		if (/(^| )(inline-size|size)( |$)/.test(css.containerType)) {
			add('container:*');
			if (css.containerName!=='none') for (const name of new Set(css.containerName.split(/\s+/))) add('container:'+name);
		}
	}
	if (nodes.length<=15000) for (const sel of selectors) {
		try {counts.set(sel,document.querySelectorAll(sel).length)} catch {}
	}
	return {counts:Object.fromEntries(counts),partial};
})`

var simpleContext = regexp.MustCompile(`^[.#]?[a-zA-Z_][a-zA-Z0-9_-]*$`)

func (v *designVisitor) countContexts(ctx context.Context, world stateWorld, path string, page *designlib.StatesPage) {
	selectors := []string{}
	for _, variant := range page.Variants {
		for _, record := range variant.Records {
			_, sel, ok := strings.Cut(strings.TrimPrefix(record.Requires, "needs "), " ")
			if ok && !simpleContext.MatchString(sel) && len(selectors) < 64 && !slices.Contains(selectors, sel) {
				selectors = append(selectors, sel)
			}
		}
	}
	data, _ := json.Marshal(selectors)
	var counts contextPage
	if err := cdp.Run(ctx, world.evaluate(contextCountJS+"("+string(data)+")", &counts)); err != nil {
		v.stateNote(path, fmt.Errorf("context inventory: %w", err))
		return
	}
	v.contexts[coverage.Template(path)] = counts
}

func (pages contextInventory) describe(relation, selector string) string {
	key := selector
	if simpleContext.MatchString(selector) && !strings.HasPrefix(selector, ".") && !strings.HasPrefix(selector, "#") {
		key = strings.ToLower(selector)
	}
	if relation == "container" {
		key = "container:" + selector
	}
	total, matched, checked := 0, 0, 0
	for _, page := range pages {
		n, explicit := page.Counts[key]
		if page.Partial || (!explicit && relation != "container" && !simpleContext.MatchString(selector)) {
			continue
		}
		checked++
		total += n
		if n > 0 {
			matched++
		}
	}
	where := "inside"
	if relation == "sibling" {
		where = "next to"
	}
	if relation == "container" {
		selector += " container"
	}
	if checked == 0 {
		return "None of the tested examples is " + where + " " + selector + ". Context count unavailable."
	}
	unit, route := "elements", "routes"
	if total == 1 {
		unit = "element"
	}
	if matched == 1 {
		route = "route"
	}
	s := fmt.Sprintf("%d %s %s on %d %s; none of the tested examples is %s one.", total, selector, unit, matched, route, where)
	if total == 0 {
		s = fmt.Sprintf("No %s elements found across %d checked routes.", selector, checked)
	}
	if checked < len(pages) {
		s += fmt.Sprintf(" Count unavailable on %d additional routes.", len(pages)-checked)
	}
	return s
}

func indefinite(noun string) string {
	if noun == "" {
		return "a control"
	}
	if strings.ContainsRune("aeiouAEIOU", rune(noun[0])) {
		return "an " + noun
	}
	return "a " + noun
}

func contextNext(v designlib.Variant, rule, relation, selector string) string {
	role := v.Role
	if role == "" {
		switch v.Tag {
		case "a":
			role = "link"
		case "button":
			role = "button"
			if slices.ContainsFunc(v.Classes, func(class string) bool { return strings.HasSuffix(class, "--link") }) {
				role = "link-style button"
			}
		case "input", "select", "textarea":
			role = "field"
		default:
			role = "control"
		}
	}
	location := "inside a " + selector
	switch relation {
	case "sibling":
		location = "next to a " + selector
	case "container":
		location = "in a " + selector + " container"
	}
	subject := "this selector"
	if rule != "" {
		subject = rule
	}
	return "Is " + subject + " meant to apply? If so, render " + indefinite(role) + " " + location + " in a test page or story, then crawl this component again with start set to that page. If not, correct or remove the selector."
}
