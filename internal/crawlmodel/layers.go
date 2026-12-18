package crawlmodel

import (
	"fmt"
	"regexp"
	"slices"
	"strings"

	"github.com/gorilla/css/scanner"
)

func (v *validator) adapters(path string, redux, xstate *Adapter, state bool) {
	for name, a := range map[string]*Adapter{"redux": redux, "xstate": xstate} {
		if a == nil {
			continue
		}
		p := path + "." + name
		if !slices.Contains(v.env.Crawl.Adapters, name) {
			v.add(p, "%s is not enabled in crawl.adapters", name)
		}
		if name == "redux" && a.Actor != "" {
			v.add(p+".actor", "actor requires xstate")
		}
		if name == "xstate" && a.Store != "" {
			v.add(p+".store", "store requires redux")
		}
		if name == "xstate" && state && a.Value != nil && a.Path == "" && a.Eq == nil {
			a.Path = "$.value"
			a.Eq = a.Value
			a.Value = nil
		}
		if a.Value != nil {
			v.add(p+".value", "value requires an xstate state without a path")
		}
		if _, _, err := JSONPath(a.Path, nil, nil); err != nil {
			v.add(p+".path", "%v", err)
		}
		n := count(a.Eq != nil, a.Ne != nil, a.In != nil, a.Exists != nil)
		if state && n != 1 {
			v.add(p, "expected one of eq, ne, in or exists")
		}
		if !state && n != 0 {
			v.add(p, "a locator or field takes a path without comparisons")
		}
	}
}

func (v *validator) field(p string, f Field) {
	v.adapters(p, f.Redux, f.XState, false)
	if f.DOM == nil {
		if f.Redux == nil && f.XState == nil {
			v.add(p, "missing field source")
		}
		return
	}
	v.selector(p+".dom.text", f.DOM.Text)
	switch f.DOM.Parse {
	case "int", "minutes", "money-minor", "string":
	default:
		v.add(p+".dom.parse", "unknown parser %q", f.DOM.Parse)
	}
}

func (v *validator) predicate(p string, d *Predicate) {
	if d == nil || d.Route == "" && len(d.Present)+len(d.Absent)+len(d.Text) == 0 {
		v.add(p, "expected a nonempty DOM predicate")
		return
	}
	if d.Route != "" && (!localPath(d.Route) || strings.ContainsAny(d.Route, "?#")) {
		v.add(p+".route", "expected route template starting with /")
	}
	for name, list := range map[string][]string{"present": d.Present, "absent": d.Absent} {
		for i, sel := range list {
			v.selector(fmt.Sprintf("%s.%s[%d]", p, name, i), sel)
		}
	}
	for sel, expr := range d.Text {
		v.selector(p+".text."+sel, sel)
		if _, err := regexp.Compile(expr); err != nil {
			v.add(p+".text."+sel, "invalid regex: %v", err)
		}
	}
}

// Catch malformed CSS before the first snapshot. The browser retains the
// final say on supported selector features, including new pseudo-classes.
func (v *validator) selector(path, sel string) {
	if !selectorSyntax(sel) {
		v.add(path, "invalid CSS selector %q", sel)
	}
}

func selectorSyntax(sel string) bool {
	s := scanner.New(sel)
	var closing []string
	haveTarget := false
	for {
		t := s.Next()
		switch t.Type {
		case scanner.TokenError, scanner.TokenAtKeyword:
			return false
		case scanner.TokenEOF:
			return haveTarget && len(closing) == 0
		case scanner.TokenS, scanner.TokenComment:
			continue
		case scanner.TokenFunction:
			closing = append(closing, ")")
		case scanner.TokenChar:
			switch t.Value {
			case "[":
				closing = append(closing, "]")
			case "]", ")":
				if len(closing) == 0 || closing[len(closing)-1] != t.Value {
					return false
				}
				closing = closing[:len(closing)-1]
			case "{", "}", ";", "?", "(":
				return false
			case ",", ">", "+", "~":
				if len(closing) == 0 {
					if !haveTarget {
						return false
					}
					haveTarget = false
					continue
				}
			}
		}
		haveTarget = true
	}
}
