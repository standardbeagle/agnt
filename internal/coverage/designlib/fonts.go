package designlib

import (
	"fmt"
	"sort"
	"strings"
)

// MaxFonts is how many different font readings one page keeps.
const MaxFonts = 60

// FontUse is one font a page asks for and what the browser drew. The computed
// style only says what was asked.
type FontUse struct {
	Asked string `json:"asked"`           // the first family declared
	Drawn string `json:"drawn,omitempty"` // the family drawn; empty for how "default" and "unknown"
	// How is "measured", "generic" (the list ran down to a generic family),
	// "default" (it ran out) or "unknown" (it could not be measured).
	How     string   `json:"how"`
	Missing []string `json:"missing,omitempty"` // families asked for before Drawn that the browser does not have
	N       int      `json:"n"`
	Sel     string   `json:"sel"`
}

func (o *PageObs) validateFonts() {
	var out []FontUse
	for _, f := range o.Fonts {
		if len(out) >= MaxFonts {
			o.Truncated = appendOnce(o.Truncated, "fonts")
			break
		}
		f.Asked, f.Drawn, f.Sel = clean(f.Asked, 60), clean(f.Drawn, 60), o.cleanSelector(f.Sel)
		switch f.How {
		case "measured", "generic", "default", "unknown":
		default:
			continue
		}
		if f.Asked == "" || f.N <= 0 {
			continue
		}
		f.N = min(f.N, 1_000_000)
		var missing []string
		for _, m := range f.Missing {
			if m = clean(m, 60); m != "" && len(missing) < 8 {
				missing = append(missing, m)
			}
		}
		f.Missing = missing
		out = append(out, f)
	}
	o.Fonts = out
}

// Font is one asked-for family and what was drawn, across the library.
type Font struct {
	Asked   string   `json:"asked"`
	Drawn   string   `json:"drawn,omitempty"`
	How     string   `json:"how"`
	Missing []string `json:"missing,omitempty"`
	// Fallback names the family that should have been drawn and was not.
	Fallback string    `json:"fallback,omitempty"`
	Fix      string    `json:"fix,omitempty"`
	Uses     int       `json:"uses"`
	Pages    int       `json:"pages"`
	Routes   []string  `json:"routes"`
	Examples []Example `json:"examples,omitempty"`
}

// DrawnText names what was drawn, for a person.
func (f Font) DrawnText() string {
	switch f.How {
	case "unknown":
		return "not measured"
	case "default":
		return "the browser's default font"
	}
	return f.Drawn
}

// systemFonts are names in a "use the system's own font" list. Their absence on
// another operating system is what such a list is for, not a fallback.
var systemFonts = map[string]bool{
	"-apple-system": true, "blinkmacsystemfont": true, "segoe ui": true, "segoe ui emoji": true, "segoe ui symbol": true,
	"segoe ui variable": true, "sf pro": true, "sf pro text": true, "sf pro display": true, "sf mono": true,
	"sfmono-regular": true, "helvetica neue": true, "apple color emoji": true, "noto color emoji": true, "menlo": true,
	"monaco": true, "consolas": true, "cascadia code": true, "cascadia mono": true, "lucida console": true,
	"lucida grande": true, "roboto": true, "ubuntu": true, "cantarell": true, "oxygen": true,
}

// fallback is the first family missing from f that is no system font.
func (f FontUse) fallback() string {
	if f.How == "unknown" {
		return ""
	}
	for _, m := range f.Missing {
		if !systemFonts[strings.ToLower(m)] {
			return m
		}
	}
	return ""
}

func fonts(pages []Page) []Font {
	at := map[string]*Font{}
	routes := map[string]map[string]bool{}
	for _, p := range pages {
		for _, u := range p.Obs.Fonts {
			k := strings.Join(append([]string{u.Asked, u.Drawn, u.How}, u.Missing...), "\x00")
			f := at[k]
			if f == nil {
				f = &Font{Asked: u.Asked, Drawn: u.Drawn, How: u.How, Missing: u.Missing, Fallback: u.fallback()}
				if f.Fallback != "" {
					f.Fix = fmt.Sprintf("load %s (an @font-face rule or a font link), or remove it from font-family", f.Fallback)
				}
				at[k], routes[k] = f, map[string]bool{}
			}
			f.Uses += u.N
			routes[k][p.Route] = true
			if len(f.Examples) < maxExamplesKept && u.Sel != "" {
				f.Examples = append(f.Examples, Example{Route: p.Route, Path: p.Path, Sel: u.Sel})
			}
		}
	}
	keys := make([]string, 0, len(at))
	for k, f := range at {
		f.Pages, f.Routes = len(routes[k]), sortedRoutes(routes[k])
		keys = append(keys, k)
	}
	sort.Slice(keys, func(i, j int) bool {
		a, b := at[keys[i]], at[keys[j]]
		if (a.Fallback != "") != (b.Fallback != "") {
			return a.Fallback != ""
		}
		if a.Uses != b.Uses {
			return a.Uses > b.Uses
		}
		return keys[i] < keys[j]
	})
	out := make([]Font, len(keys))
	for i, k := range keys {
		out[i] = *at[k]
	}
	return out
}

// FontFallbacks counts the fonts that were asked for and not drawn.
func (s *Summary) FontFallbacks() int {
	n := 0
	for _, f := range s.Fonts {
		if f.Fallback != "" {
			n++
		}
	}
	return n
}
