package designlib

import (
	"encoding/json"
	"io/fs"
	"slices"
	"strconv"
	"strings"
)

// SourceLocation is where a style is written in the project's own source,
// checked against the source map, the served text and the file on disk.
// Without a line, Reason says why. File may still name the file.
type SourceLocation struct {
	File   string `json:"file,omitempty"`
	Line   int64  `json:"line,omitempty"`
	Scope  string `json:"scope,omitempty"`
	Reason string `json:"reason,omitempty"`
}

const (
	maxSourceFile   = 512
	maxSourceReason = 300
)

// SourceRelative accepts only a project-relative path with forward
// slashes: no scheme, no drive, no "." or ".." element.
func SourceRelative(p string) bool {
	return fs.ValidPath(p) && p != "." && !strings.ContainsAny(p, "\\:") && boundedText(p, maxSourceFile)
}

func (l *SourceLocation) valid(scopes ...string) bool {
	if l == nil {
		return true
	}
	if !boundedText(l.File, maxSourceFile) || !boundedText(l.Reason, maxSourceReason) || l.Line < 0 || l.File != "" && !SourceRelative(l.File) {
		return false
	}
	if l.Line > 0 {
		for _, s := range scopes {
			if l.Scope == s {
				return l.File != "" && l.Reason == ""
			}
		}
		return false
	}
	return l.Scope == "" && l.Reason != ""
}

// Path is the verified file:line, or "".
func (l *SourceLocation) Path() string {
	if l == nil || l.Line <= 0 {
		return ""
	}
	return l.File + ":" + strconv.FormatInt(l.Line, 10)
}

// Label says when only the rule's line is known.
func (l *SourceLocation) Label() string {
	p := l.Path()
	if p != "" && l.Scope == "rule" {
		p += " (rule)"
	}
	return p
}

// Unavailable explains a missing line, naming the file when it is known.
func (l *SourceLocation) Unavailable() string {
	if l == nil || l.Line > 0 {
		return ""
	}
	if l.File != "" {
		return l.File + ": " + l.Reason
	}
	return l.Reason
}

// NoSourceMap starts the reason for a stylesheet without a map.
const NoSourceMap = "no source map"

// maxSourceHint bounds the stored sentence on how to turn maps on.
const maxSourceHint = 200

// SourceHint says how to turn source maps on, when a finding lacks a
// source line only because its stylesheet has no map.
func (g *StateGraph) SourceHint(families ...string) string {
	for family, list := range g.Findings {
		if len(families) > 0 && !slices.Contains(families, family) {
			continue
		}
		for _, f := range list {
			if f.Edit != nil && f.Edit.Line == 0 && strings.HasPrefix(f.Edit.Reason, NoSourceMap) {
				return g.SourceMapHint
			}
		}
	}
	return ""
}

// SourceEdit is the verified location in MCP results.
type SourceEdit struct {
	File  string `json:"file"`
	Line  int64  `json:"line"`
	Scope string `json:"scope"`
}

// Fields returns the MCP form: an edit location or the reason there is none.
func (l *SourceLocation) Fields() (*SourceEdit, string) {
	if l == nil {
		return nil, ""
	}
	if l.Line > 0 {
		return &SourceEdit{File: l.File, Line: l.Line, Scope: l.Scope}, ""
	}
	return nil, l.Unavailable()
}

// ServedRule is where Chrome parsed a matched rule: zero-based positions
// relative to the stylesheet. It lives only until the crawl resolves
// sources, and is never stored.
type ServedRule struct {
	URL, MapURL, Selector string
	Line, Column          int64
	Declarations          [][2]int64
	// Inline marks a <style> element. Text is its content when that names
	// a source map, and Unread says why the content is unknown.
	Inline       bool
	Text, Unread string
}

// Where is what a reader needs to find a style: the source to edit when it
// is verified, else the served location and why there is no source line.
// URL is the full served stylesheet address, for a tooltip.
type Where struct {
	Edit, Served, Unavailable, URL string
}

func where(edit *SourceLocation, url string, line int64) Where {
	return Where{Edit: edit.Label(), Served: location(url, line), Unavailable: edit.Unavailable(), URL: url}
}

// FitSources drops source locations until the record fits its budget,
// declarations first. Attribution never displaces a measurement.
func (e *Evidence) FitSources() {
	fits := func() bool {
		raw, err := json.Marshal(e)
		return err == nil && len(raw) <= MaxEvidenceBytes
	}
	if fits() {
		return
	}
	for i := range e.MatchedRules {
		for j := range e.MatchedRules[i].Declarations {
			e.MatchedRules[i].Declarations[j].Edit = nil
		}
	}
	if fits() {
		return
	}
	for i := range e.MatchedRules {
		e.MatchedRules[i].Edit = nil
	}
}
