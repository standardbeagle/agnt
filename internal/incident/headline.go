package incident

import (
	"encoding/json"
	"fmt"
	"path"
	"regexp"
	"strconv"
	"strings"
	"unicode/utf8"
)

// Headline is the human-readable form of one inbox entry: what failed, and the
// real cause when the evidence names one. It leads every digest line and every
// in-page incident card, so a person (or an agent) reads "POST /api/customers
// → 500 · TypeError … at api.mjs:4" instead of a severity counter.
type Headline struct {
	// Title names the failed operation: "POST /api/customers → 500", a JS
	// error's first line, or "Page swallowed 3 injected 500s on /api/report".
	Title string `json:"title,omitempty"`
	// Detail is the cause the evidence names, one line: the error the response
	// body carried, plus the source position when one is known.
	Detail string `json:"detail,omitempty"`
	// Method, Path and Status are set for HTTP incidents so a consumer can
	// match a later response to the same operation (the page's "verified
	// fixed" check) without re-parsing Title.
	Method string `json:"method,omitempty"`
	Path   string `json:"path,omitempty"`
	Status int    `json:"status,omitempty"`
}

const (
	maxHeadlineTitle  = 90
	maxHeadlineDetail = 140
)

var (
	httpTitleRe   = regexp.MustCompile(`^([A-Z]+) (\S+) → (\d{3})$`)
	swallowRe     = regexp.MustCompile(`^chaos injected (\d{3}) on (\S+) but the app produced no error within (\S+)`)
	jsonStringRe  = regexp.MustCompile(`"(error|message|detail|title)"\s*:\s*"((?:[^"\\]|\\.)*)`)
	jsonAtRe      = regexp.MustCompile(`"(at|location|where)"\s*:\s*"((?:[^"\\]|\\.)*)"`)
	stackFrameRe  = regexp.MustCompile(`\(?([^\s()]+?):(\d+)(?::\d+)?\)?\s*$`)
	stackAtLineRe = regexp.MustCompile(`^\s*at\s+`)
	// classify.StructuredError.Compact: "[kind] message (file:line:col)".
	buildCompactRe = regexp.MustCompile(`^\[([\w-]+)\] (.+?)(?: \(([^()\s]+)\))?$`)
)

// HeadlineFor renders the headline of an inbox entry from its sample. An entry
// without a sample (or a source with no special form) falls back to the first
// line of whatever summary there is.
func HeadlineFor(e InboxEntry) Headline {
	if e.Sample == nil {
		return Headline{}
	}
	return headlineForEvent(e.Sample, e.Count)
}

func headlineForEvent(ev *IncidentEvent, count int) Headline {
	summary := ev.Summary
	// Visitor-authored text keeps its label in the headline: the headline
	// leads the digest line typed to the agent and the channel event, and
	// AGENTS.md requires untrusted text to arrive labelled. The label is
	// stripped here only so the parsing below sees the text itself, and is put
	// back in front of the title after clipping (so it is never cut).
	untrusted := strings.HasPrefix(summary, UntrustedLabel) ||
		ev.Source == SourceBrowserJSUntrusted || ev.Source == SourceHTTP5xxUntrusted
	summary = strings.TrimPrefix(summary, UntrustedLabel)
	first, rest, _ := strings.Cut(summary, "\n")
	first = strings.TrimSpace(first)

	var h Headline
	switch ev.Source {
	case SourceHTTP5xx, SourceHTTP4xx, SourceHTTP5xxUntrusted:
		h.Title = first
		if m := httpTitleRe.FindStringSubmatch(first); m != nil {
			h.Method = m[1]
			h.Path = pathOnly(m[2])
			h.Status, _ = strconv.Atoi(m[3])
			h.Title = fmt.Sprintf("%s %s → %d", h.Method, h.Path, h.Status)
		}
		h.Detail = causeFromBody(rest)
	case SourceChaosSwallow:
		if m := swallowRe.FindStringSubmatch(summary); m != nil {
			where := pathOnly(m[2])
			if count > 1 {
				h.Title = fmt.Sprintf("Page swallowed %d injected %ss on %s", count, m[1], where)
			} else {
				h.Title = fmt.Sprintf("Page swallowed an injected %s on %s", m[1], where)
			}
			h.Path = where
			h.Status, _ = strconv.Atoi(m[1])
			h.Detail = "no error shown to the user within " + m[3]
		} else {
			h.Title = first
		}
	case SourceChaosReported:
		// The app error answered an injected fault: lead with that, keep the
		// app's own words as the detail. Only the console is known to have
		// reported it; whether the user saw it is not claimed.
		where := pathOnly(ev.Ctx.ChaosURL)
		if count > 1 {
			h.Title = fmt.Sprintf("Page reported %d injected %ds on %s", count, ev.Ctx.ChaosStatus, where)
		} else {
			h.Title = fmt.Sprintf("Page reported the injected %d on %s", ev.Ctx.ChaosStatus, where)
		}
		h.Path = where
		h.Status = ev.Ctx.ChaosStatus
		if _, app, found := strings.Cut(first, ": "); found {
			app = strings.TrimSpace(app)
			// The page's console capture prefixes its own label; say it once.
			app = strings.TrimSpace(strings.TrimPrefix(app, "Console Error:"))
			h.Detail = "Console: " + app
		}
	case SourceBrowserJS, SourceBrowserJSUntrusted:
		h.Title = first
		loc := shortLocation(ev.Ctx.Location)
		if loc == "" {
			loc = firstFrame(rest)
		}
		if loc != "" {
			h.Detail = "at " + loc
		}
	case SourceBuildFail:
		// A structured build error, "[vite] Expected ")" but found ";"
		// (/app/src/price.ts:2:34)": the message leads, the tool and the
		// source position (project-relative when the daemon knows it) follow.
		if m := buildCompactRe.FindStringSubmatch(first); m != nil {
			loc := m[3]
			if ev.Ctx.Location != "" {
				loc = ev.Ctx.Location
			}
			h.Title = "Build failed: " + m[2]
			h.Detail = m[1] + " build"
			if loc != "" {
				h.Detail += " at " + loc
			}
			break
		}
		h.Title = first
		if r := firstNonEmptyLine(rest); r != "" {
			h.Detail = r
		}
	default:
		h.Title = first
		if r := firstNonEmptyLine(rest); r != "" {
			h.Detail = r
		}
	}
	h.Title = clipRunes(h.Title, maxHeadlineTitle)
	h.Detail = clipRunes(h.Detail, maxHeadlineDetail)
	if untrusted && h.Title != "" {
		h.Title = UntrustedLabel + h.Title
	}
	return h
}

// causeFromBody pulls the error a response body names. A JSON body (the
// common shape: {"error": "...", "at": "api.mjs:4"}) is read by key — the
// summary is byte-capped, so a body cut mid-string is still matched by the
// tolerant pattern below. Any other body contributes its first line, or the
// first line of a stack plus its first frame.
func causeFromBody(body string) string {
	body = strings.TrimSpace(body)
	if body == "" {
		return ""
	}
	if strings.HasPrefix(body, "{") {
		var obj map[string]any
		if json.Unmarshal([]byte(body), &obj) == nil {
			msg := firstString(obj, "error", "message", "detail", "title")
			at := firstString(obj, "at", "location", "where")
			return joinCause(firstLine(msg), shortLocation(at))
		}
		var msg, at string
		if m := jsonStringRe.FindStringSubmatch(body); m != nil {
			msg = unescapeJSONFragment(m[2])
		}
		if m := jsonAtRe.FindStringSubmatch(body); m != nil {
			at = unescapeJSONFragment(m[2])
		}
		if msg != "" || at != "" {
			return joinCause(firstLine(msg), shortLocation(at))
		}
	}
	if strings.HasPrefix(body, "<") {
		// An HTML error page: its text is markup, not a cause worth a line.
		return ""
	}
	first, rest, _ := strings.Cut(body, "\n")
	return joinCause(strings.TrimSpace(first), firstFrame(rest))
}

func joinCause(msg, at string) string {
	switch {
	case msg != "" && at != "":
		return msg + " at " + at
	case msg != "":
		return msg
	case at != "":
		return "at " + at
	}
	return ""
}

func firstString(obj map[string]any, keys ...string) string {
	for _, k := range keys {
		if v, ok := obj[k].(string); ok && strings.TrimSpace(v) != "" {
			return v
		}
	}
	return ""
}

// unescapeJSONFragment decodes a JSON string body that may have been cut off
// (no closing quote). Undecodable input is returned as-is.
func unescapeJSONFragment(s string) string {
	var out string
	if json.Unmarshal([]byte(`"`+strings.TrimSuffix(s, `\`)+`"`), &out) == nil {
		return out
	}
	return s
}

// firstFrame returns "file:line" for the first stack frame in a "    at …"
// stack, or "" when the text carries none.
func firstFrame(stack string) string {
	for _, line := range strings.Split(stack, "\n") {
		if !stackAtLineRe.MatchString(line) {
			continue
		}
		if m := stackFrameRe.FindStringSubmatch(strings.TrimSpace(line)); m != nil {
			return shortLocation(m[1] + ":" + m[2])
		}
	}
	return ""
}

// shortLocation trims a source position to "file:line": the directory and
// origin carry no signal at a glance, and the column is noise.
func shortLocation(loc string) string {
	loc = strings.TrimSpace(loc)
	if loc == "" {
		return ""
	}
	if i := strings.Index(loc, "://"); i >= 0 {
		if j := strings.Index(loc[i+3:], "/"); j >= 0 {
			loc = loc[i+3+j:]
		}
	}
	loc = strings.TrimPrefix(loc, "webpack-internal:///")
	file, line, col := loc, "", ""
	if i := strings.LastIndex(file, ":"); i > 0 && isDigits(file[i+1:]) {
		file, col = file[:i], file[i+1:]
		if j := strings.LastIndex(file, ":"); j > 0 && isDigits(file[j+1:]) {
			file, line = file[:j], file[j+1:]
		} else {
			line, col = col, ""
		}
	}
	_ = col
	if q := strings.IndexAny(file, "?#"); q >= 0 {
		file = file[:q]
	}
	file = path.Base(file)
	if line != "" {
		return file + ":" + line
	}
	return file
}

func pathOnly(u string) string {
	if i := strings.Index(u, "://"); i >= 0 {
		if j := strings.Index(u[i+3:], "/"); j >= 0 {
			u = u[i+3+j:]
		} else {
			u = "/"
		}
	}
	if q := strings.IndexAny(u, "?#"); q >= 0 {
		u = u[:q]
	}
	return u
}

func isDigits(s string) bool {
	if s == "" {
		return false
	}
	for _, r := range s {
		if r < '0' || r > '9' {
			return false
		}
	}
	return true
}

func firstLine(s string) string {
	f, _, _ := strings.Cut(s, "\n")
	return strings.TrimSpace(f)
}

func firstNonEmptyLine(s string) string {
	for _, l := range strings.Split(s, "\n") {
		if t := strings.TrimSpace(l); t != "" {
			return t
		}
	}
	return ""
}

// clipRunes caps s at max runes, marking a cut with an ellipsis.
func clipRunes(s string, max int) string {
	if utf8.RuneCountInString(s) <= max {
		return s
	}
	r := []rune(s)
	return strings.TrimSpace(string(r[:max-1])) + "…"
}
