package secaudit

import (
	"regexp"
	"strings"
)

// Initiator is what the page reported about who sent an observed request:
// the control the user last acted on before it (a selector and its visible
// label) and the app code that made the call (file:line[:col]). Either may be
// empty. It came from a trusted page connection and was length-capped there.
type Initiator struct {
	Control  string `json:"control,omitempty"`
	Label    string `json:"label,omitempty"`
	CallSite string `json:"call_site,omitempty"`
}

// maxSourceRefs bounds the source references kept per finding.
const maxSourceRefs = 5

// sourceRefRes find file:line references in server output: JS/TS and Go,
// Ruby, PHP, Rust, Elixir, C# frames as path:line, Python as File "x", line N,
// and JVM frames as (File.java:N).
var sourceRefRes = []*regexp.Regexp{
	regexp.MustCompile(`File "([^"\s]+\.py)", line (\d+)`),
	regexp.MustCompile(`\(([\w$]+\.(?:java|kt|scala)):(\d+)\)`),
	regexp.MustCompile(`((?:[A-Za-z]:)?[\w./\\@+-]*[\w-]+\.(?:js|mjs|cjs|ts|tsx|jsx|go|rb|php|rs|ex|exs|cs)):(\d+)`),
}

// librarySource marks frames in dependencies or the runtime, which are not
// where an app's fix goes.
func librarySource(path string) bool {
	p := strings.ReplaceAll(path, `\`, "/")
	for _, s := range []string{"node_modules/", "site-packages/", "dist-packages/", "/usr/lib/", "/usr/local/go/", "/go/pkg/mod/", "internal/process/", "node:internal", "/vendor/", "gems/"} {
		if strings.Contains(p, s) {
			return true
		}
	}
	return strings.HasPrefix(p, "runtime/") || strings.HasPrefix(p, "net/http/")
}

// sourceRefs returns the app source locations named in a finding's server
// output, in order of appearance, deduplicated, library frames dropped.
func sourceRefs(out []ServerOutput) []string {
	var refs []string
	seen := map[string]bool{}
	for _, so := range out {
		for _, re := range sourceRefRes {
			for _, m := range re.FindAllStringSubmatch(so.Line, -1) {
				if librarySource(m[1]) {
					continue
				}
				ref := m[1] + ":" + m[2]
				if seen[ref] {
					continue
				}
				seen[ref] = true
				refs = append(refs, ref)
				if len(refs) == maxSourceRefs {
					return refs
				}
			}
		}
	}
	return refs
}

// linkInitiators sets each API finding's control and call site from the
// endpoint it is about, when the page reported them.
func linkInitiators(findings []Finding, endpoints []Endpoint) {
	by := map[string]*Initiator{}
	for _, ep := range endpoints {
		if ep.Initiator == nil {
			continue
		}
		m := strings.ToUpper(strings.TrimSpace(ep.Method))
		if m == "" {
			m = "GET"
		}
		by[m+" "+stripQuery(ep.Path)] = ep.Initiator
		if _, ok := by["* "+stripQuery(ep.Path)]; !ok {
			by["* "+stripQuery(ep.Path)] = ep.Initiator
		}
	}
	if len(by) == 0 {
		return
	}
	for i := range findings {
		f := &findings[i]
		if f.Side != "api" || f.Status == StatusNotTested {
			continue
		}
		in := by[strings.ToUpper(f.Method)+" "+f.Where]
		if in == nil {
			in = by["* "+f.Where]
		}
		if in == nil {
			continue
		}
		f.Control = redactString(in.Control)
		if in.Label != "" {
			f.Control = strings.TrimSpace(f.Control + " (" + redactString(in.Label) + ")")
		}
		f.CallSite = redactString(in.CallSite)
	}
}
