// Package provenance separates observations from inferences so a caller
// can show uncertainty independently for each part of an element.
package provenance

import (
	_ "embed"
	"errors"
	"fmt"
)

//go:embed markup.schema.json
var MarkupSchema []byte

type Status string

const (
	Mapped     Status = "mapped"
	Inferred   Status = "inferred"
	Candidates Status = "candidates"
	NotFound   Status = "not_found"
)

const maxCandidates = 5

type Candidate struct {
	Path  string `json:"path"`
	Line  int    `json:"line,omitempty"`
	Score int    `json:"score"`
}

// Search distinguishes an unknown total (enumeration stopped) from a
// known file count with only a subset examined.
type Search struct {
	cause      string
	unreadable int
	Complete   bool `json:"complete"`
	Searched   int  `json:"searched"`
	Total      *int `json:"total"`
}
type Claim struct {
	Status Status         `json:"status"`
	Method string         `json:"method"`
	Reason string         `json:"reason,omitempty"`
	Path   string         `json:"path,omitempty"`
	Chain  []string       `json:"chain,omitempty"`
	Name   string         `json:"name,omitempty"`
	Source *ContentSource `json:"source,omitempty"`
	Lines  []int          `json:"-"`
	Items  []Candidate    `json:"items,omitempty"`
	Count  int            `json:"count,omitempty"`
	Search *Search        `json:"search,omitempty"`
	// Rule and token locations are outside the markup record.
	Line       int         `json:"line,omitempty"`
	Column     int         `json:"column,omitempty"`
	Pointer    string      `json:"pointer,omitempty"`
	Notes      []string    `json:"notes,omitempty"`
	Variations []Variation `json:"variations,omitempty"`
}
type ContentSource struct {
	Kind string `json:"kind"`
	ID   int    `json:"id,omitempty"`
}
type Hint struct {
	Setting string `json:"setting"`
	File    string `json:"file"`
	Why     string `json:"why,omitempty"`
}
type Markup struct {
	Enclosing     *Claim   `json:"enclosing,omitempty"`
	File          *Claim   `json:"file,omitempty"`
	Line          *Claim   `json:"line,omitempty"`
	Component     *Claim   `json:"component,omitempty"`
	ComponentFile *Claim   `json:"componentFile,omitempty"`
	Content       *Claim   `json:"content,omitempty"`
	Theme         *Claim   `json:"theme,omitempty"`
	Notes         []string `json:"notes,omitempty"`
	Hint          *Hint    `json:"hint,omitempty"`
}

// Validate checks the target for each slot as well as the claim union.
// The browser moves hierarchy notes to the record when assembling it.
func (m Markup) Validate() error {
	if m.Hint != nil && (m.Hint.Setting == "" || m.Hint.File == "") {
		return errors.New("hint needs setting and file")
	}
	for key, c := range map[string]*Claim{"enclosing": m.Enclosing, "file": m.File, "line": m.Line, "component": m.Component, "componentFile": m.ComponentFile, "content": m.Content, "theme": m.Theme} {
		if c == nil {
			continue
		}
		if c.Line != 0 || c.Column != 0 || c.Pointer != "" || len(c.Notes) > 0 || len(c.Variations) > 0 {
			return fmt.Errorf("%s: move notes to markup and keep CSS and token locations separate", key)
		}
		if err := c.Validate(); err != nil {
			return fmt.Errorf("%s: %w", key, err)
		}
		if c.Status == Mapped || c.Status == Inferred {
			field := map[string]string{"enclosing": "chain", "component": "name", "content": "source"}[key]
			if field == "" {
				field = "path"
			}
			if c.target() != field {
				return fmt.Errorf("%s needs %s", key, field)
			}
		}
	}
	return nil
}
func (c Claim) target() string {
	var target string
	for key, set := range map[string]bool{"path": c.Path != "", "name": c.Name != "", "source": c.Source != nil, "chain": len(c.Chain) > 0} {
		if set {
			if target != "" {
				return "multiple"
			}
			target = key
		}
	}
	return target
}

// Validate checks the union without assuming which markup slot owns it.
func (c Claim) Validate() error {
	if c.Method == "" || c.Status != Mapped && c.Reason == "" {
		return errors.New("missing method or reason")
	}
	if s := c.Search; s != nil && (s.Searched < 0 || s.Total != nil && *s.Total < 0 || !s.Complete && c.Status == Mapped) {
		return errors.New("invalid or partial mapped search")
	}
	if c.Status != Candidates && (len(c.Items) > 0 || c.Count != 0) {
		return errors.New("unexpected candidates")
	}
	switch c.Status {
	case Mapped, Inferred:
		if k := c.target(); k == "" || k == "multiple" {
			return errors.New("expected one target")
		}
		for _, v := range c.Chain {
			if v == "" {
				return errors.New("empty chain path")
			}
		}
		if c.Source != nil && (c.Source.Kind == "" || c.Source.ID < 0) {
			return errors.New("invalid content source")
		}
	case Candidates, NotFound:
		if c.target() != "" {
			return errors.New("unexpected target")
		}
		if c.Status == Candidates {
			if len(c.Items) == 0 || len(c.Items) > maxCandidates || c.Count < len(c.Items) {
				return errors.New("invalid candidate count")
			}
			for _, v := range c.Items {
				if v.Path == "" || v.Line < 0 {
					return errors.New("invalid candidate")
				}
			}
		}
	default:
		return errors.New("unknown status")
	}
	return nil
}

func miss(method, reason string) Claim {
	return Claim{Status: NotFound, Method: method, Reason: reason}
}
func choices(method, reason string, items []Candidate) Claim {
	if len(items) == 0 {
		return miss(method, reason)
	}
	return Claim{Status: Candidates, Method: method, Reason: reason, Count: len(items), Items: items[:min(maxCandidates, len(items))]}
}

func (s *Search) stop(cause string) {
	s.Complete = false
	if s.cause == "" {
		s.cause = cause
	}
}

func (s *Search) readFailure() {
	s.Complete = false
	s.unreadable++
}

func partialClaim(method string, items []Candidate, s Search) Claim {
	reason := s.cause
	if reason == "" {
		switch s.unreadable {
		case 0:
			reason = "project inventory unavailable"
		case 1:
			reason = "1 file unreadable"
		default:
			reason = fmt.Sprintf("%d files unreadable", s.unreadable)
		}
	}
	c := choices(method, reason, items)
	c.Search = &s
	return c
}
