package mocks

import (
	"embed"
	"encoding/json"
	"fmt"
	"regexp"
	"sort"
	"strings"
)

//go:embed specdata/*.json
var specFS embed.FS

// Spec is what a provider publishes about its own API. The files are extracts
// (operation and parameter names only), rebuilt by specdata/gen.py.
type Spec struct {
	Source     string              `json:"source"`
	Version    string              `json:"version"`
	Scope      string              `json:"scope"`
	Operations []string            `json:"operations"`
	Params     map[string][]string `json:"params"`
}

func loadSpec(name string) *Spec {
	b, err := specFS.ReadFile("specdata/" + name + ".json")
	if err != nil {
		return nil
	}
	s := &Spec{}
	if json.Unmarshal(b, s) != nil {
		return nil
	}
	return s
}

// CoverageRow is one operation of the provider's API.
type CoverageRow struct {
	Operation string `json:"operation"`
	Supported bool   `json:"supported"`
	// Pro is true when the operation needs the advanced_testing capability
	// (Stripe depth, or any operation of a Pro provider).
	Pro  bool   `json:"pro,omitempty"`
	Note string `json:"note,omitempty"`
}

// Coverage is a service's table.
type Coverage struct {
	Service   string `json:"service"`
	Title     string `json:"title"`
	Source    string `json:"source,omitempty"`
	Version   string `json:"version,omitempty"`
	Scope     string `json:"scope,omitempty"`
	Supported int    `json:"supported"`
	Total     int    `json:"total"`
	// Pro is true when the whole provider needs advanced_testing (every
	// prebuilt gateway but the basic happy-path Stripe mock).
	Pro  bool          `json:"pro,omitempty"`
	Rows []CoverageRow `json:"rows"`
	Info Info          `json:"info"`
}

var paramRe = regexp.MustCompile(`\{[^}]*\}`)

// opKey ignores what path parameters are called.
func opKey(op string) string { return paramRe.ReplaceAllString(strings.TrimSuffix(op, "/"), "{}") }

// CoverageOf builds the table for a service agnt ships, from the operations
// the mock runs and the list the provider publishes.
func CoverageOf(name string) (Coverage, error) {
	build := builders[name]
	if build == nil {
		return Coverage{}, fmt.Errorf("agnt has no mock called %q. It ships: %s", name, strings.Join(Names(), ", "))
	}
	srv := &Server{set: &Set{servers: map[string]*Server{}, ids: newIDs(1)}, cfg: ServiceConfig{Name: name}}
	p := build(srv)
	c := Coverage{Service: name, Title: p.Info().Title, Info: p.Info(), Pro: p.Info().Pro}
	have := map[string]Op{}
	for _, op := range p.Ops() {
		if !op.Own {
			have[opKey(op.Method+" "+op.Path)] = op
		}
	}
	if spec := loadSpec(name); spec != nil {
		c.Source, c.Version, c.Scope = spec.Source, spec.Version, spec.Scope
		for _, op := range spec.Operations {
			mine, ok := have[opKey(op)]
			c.Rows = append(c.Rows, CoverageRow{Operation: op, Supported: ok, Pro: ok && (c.Pro || mine.Pro), Note: mine.Note})
			delete(have, opKey(op))
		}
	}
	for _, op := range have {
		c.Rows = append(c.Rows, CoverageRow{Operation: op.Method + " " + op.Path, Supported: true, Pro: c.Pro || op.Pro, Note: strings.TrimSpace(op.Note + " Not in the published list.")})
	}
	sort.SliceStable(c.Rows, func(i, j int) bool {
		a, b := c.Rows[i], c.Rows[j]
		if a.Supported != b.Supported {
			return a.Supported
		}
		ma, pa, _ := strings.Cut(a.Operation, " ")
		mb, pb, _ := strings.Cut(b.Operation, " ")
		return pa < pb || pa == pb && ma < mb
	})
	for _, r := range c.Rows {
		c.Total++
		if r.Supported {
			c.Supported++
		}
	}
	return c, nil
}
