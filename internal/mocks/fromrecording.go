package mocks

import (
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/standardbeagle/agnt/internal/flowhistory"
	"github.com/standardbeagle/agnt/internal/replaytest"
)

// Record -> mock: a replaytest scenario or a saved flow recording becomes a
// project mock file (.agnt/mocks/<name>.json) in the custom mock format.
//
// It runs on files the project already has, in the MCP process; nothing is
// sent anywhere. Every value is redacted again before it is written, with the
// built-in rules on whatever the project set (a mock file is meant to be
// committed), and email addresses become synthetic ones. What could not be
// carried over is listed in the file's source section and in the result,
// never dropped silently.

// FromRecordingInput says what to convert.
type FromRecordingInput struct {
	// Dir is the project directory.
	Dir string
	// Scenario or Flow names the recording (exactly one).
	Scenario, Flow string
	// Origin picks the API to stand in for: "https://api.example.com" for a
	// third-party API the page called, "app" for the app's own calls. Empty
	// picks the only other origin there is, else the app's own calls.
	Origin string
	// Name is the mock's name: the file is .agnt/mocks/<name>.json.
	Name string
	// Overwrite replaces an existing file.
	Overwrite bool
	// Rules are the project's own redaction rules, added to the built-in ones.
	Rules replaytest.RedactRules
}

// FromRecordingResult says what was written and what was not.
type FromRecordingResult struct {
	File     string         `json:"file"`
	Origin   string         `json:"origin"`
	Routes   int            `json:"routes"`
	Calls    int            `json:"calls"`
	Origins  []string       `json:"origins_in_recording"`
	Redacted map[string]int `json:"redacted,omitempty"`
	// Left lists calls that are not in the mock, each with why.
	Left []string `json:"left_out,omitempty"`
	// Headers lists response header names that were not carried over.
	Headers []string `json:"headers_dropped,omitempty"`
	// Guesses lists inferred conditions, placeholders and fallback behavior.
	Guesses []string `json:"guesses,omitempty"`
	// Incomplete is set when the recording itself says it is missing calls
	// or bodies: the mock cannot answer what was never recorded.
	Incomplete []string `json:"incomplete,omitempty"`
	Activate   string   `json:"activate"`
}

// customSource is the file's own account of where it came from. The mock
// does not read it; it is there for the person reading the file.
type customSource struct {
	From       string   `json:"from"`
	Origin     string   `json:"origin"`
	Recorded   string   `json:"recorded,omitempty"`
	Generated  string   `json:"generated"`
	Incomplete []string `json:"incomplete,omitempty"`
	LeftOut    []string `json:"left_out,omitempty"`
	Headers    []string `json:"headers_dropped,omitempty"`
	Guesses    []string `json:"guesses,omitempty"`
	Note       string   `json:"note"`
}

var mockFileName = regexp.MustCompile(`^[a-z][a-z0-9_-]{0,39}$`)

// exchange is one recorded call, whatever recorded it.
type exchange struct {
	origin, method, path, ctype, reqBody, body string
	// rawPath is the path with its ids (flow recordings keep it; a
	// replaytest scenario keeps only the templated path).
	rawPath     string
	query       map[string][]string
	status      int
	headers     map[string]string
	binary, cut bool
	broken      string
	hits        int
}

// keptHeaders are response headers a generated mock answers with. Others are
// listed as dropped: transport headers mean nothing from a mock, and cookies
// and security policies are refused for a project's own mock (customHeaderOK).
var keptHeaders = map[string]bool{"Content-Type": true, "Location": true, "Cache-Control": true, "Retry-After": true,
	"Link": true, "Www-Authenticate": true, "Etag": true, "Last-Modified": true, "Content-Language": true}

// FromRecording writes a project mock from a recording.
func FromRecording(in FromRecordingInput) (*FromRecordingResult, error) {
	if in.Dir == "" {
		return nil, errors.New("no project directory: pass directory, or run under agnt run")
	}
	if !mockFileName.MatchString(in.Name) || in.Name == "app" {
		return nil, fmt.Errorf("name %q: use lower-case letters, digits, - and _ (up to 40), starting with a letter; \"app\" is the playbooks' file", in.Name)
	}
	if (in.Scenario == "") == (in.Flow == "") {
		return nil, errors.New("give scenario (a replaytest recording) or flow (a flow recording), one of them")
	}
	res := &FromRecordingResult{Redacted: map[string]int{}}
	var all []exchange
	var from, recorded string
	if in.Scenario != "" {
		sc, err := replaytest.NewStore(in.Dir).LoadScenario(in.Scenario)
		if err != nil {
			return nil, fmt.Errorf("scenario %s: %w", in.Scenario, err)
		}
		from, recorded = "replaytest scenario "+in.Scenario, sc.RecordedAt
		all, res.Incomplete = scenarioExchanges(sc, in.Rules, res.Redacted)
	} else {
		s, err := flowhistory.Load(in.Dir, in.Flow)
		if err != nil {
			return nil, fmt.Errorf("flow %s: %w", in.Flow, err)
		}
		from, recorded = "flow recording "+in.Flow, s.Recording.Start.Format(time.RFC3339)
		all, res.Incomplete = flowExchanges(s, in.Rules, res.Redacted)
	}

	// Which API.
	seen := map[string]bool{}
	for _, e := range all {
		seen[orDefault(e.origin, "app")] = true
	}
	for o := range seen {
		res.Origins = append(res.Origins, o)
	}
	sort.Strings(res.Origins)
	origin := in.Origin
	if origin == "" {
		var others []string
		for _, o := range res.Origins {
			if o != "app" {
				others = append(others, o)
			}
		}
		switch {
		case len(others) == 1:
			origin = others[0]
		case len(others) > 1:
			return nil, fmt.Errorf("the recording called %d other origins; pick one with origin: %s (or \"app\" for the app's own calls)", len(others), strings.Join(others, ", "))
		default:
			origin = "app"
		}
	}
	if !seen[origin] {
		return nil, fmt.Errorf("the recording has no calls to %s; it has: %s", origin, strings.Join(res.Origins, ", "))
	}
	res.Origin = origin
	var calls []exchange
	for _, e := range all {
		if orDefault(e.origin, "app") == origin {
			calls = append(calls, e)
		}
	}
	res.Calls = len(calls)

	routes, left, dropped, guesses := buildRoutes(calls)
	res.Left, res.Routes, res.Headers, res.Guesses = left, len(routes), dropped, guesses
	if len(routes) == 0 {
		return nil, fmt.Errorf("none of the %d calls to %s can be a mock route: %s", len(calls), origin, strings.Join(left, "; "))
	}

	f := customFile{Title: "Recorded: " + origin, Routes: routes, Source: &customSource{
		From: from, Origin: origin, Recorded: recorded, Generated: time.Now().UTC().Format(time.RFC3339),
		Incomplete: res.Incomplete, LeftOut: left, Headers: dropped, Guesses: guesses,
		Note: "Generated by agnt from a recording. Credentials were redacted and email addresses replaced with example.com ones; names, phone numbers and postal addresses are not detected, so check the file before you commit it. Edit freely: this section is not read by the mock.",
	}}
	data, err := json.MarshalIndent(f, "", "  ")
	if err != nil {
		return nil, err
	}
	// Email addresses anywhere in the file (values, keys, paths, notes,
	// percent-encoded ones) become example.com ones, the same address the
	// same each time. JSON never escapes '@', and the replacement holds no
	// character JSON would.
	if data, err = mapEmails(data, emailMapper(res.Redacted)); err != nil {
		return nil, err
	}
	if len(data)+1 > maxBody {
		return nil, fmt.Errorf("the mock would be %d bytes, over the %d a mock file may be; record less, or pick one origin's calls", len(data)+1, maxBody)
	}
	// The file must load as it is written: check it the way the mock will.
	var back customFile
	if err := strictJSON(data, &back); err != nil {
		return nil, fmt.Errorf("the generated mock does not read back (an agnt bug): %w", err)
	}
	if err := back.check(); err != nil {
		return nil, fmt.Errorf("the generated mock does not pass its own checks (an agnt bug): %w", err)
	}

	rel := filepath.Join(".agnt", "mocks", in.Name+".json")
	if err := writeConfined(in.Dir, rel, append(data, '\n'), in.Overwrite); err != nil {
		return nil, err
	}
	res.File = rel
	res.Activate = fmt.Sprintf("Nothing runs it yet. Add it to .agnt.kdl: mocks { services { %s { file %q } } }, then run `agnt allow` (the .agnt.kdl change needs approval; edits to the JSON file later do not). Point the app at AGNT_MOCK_%s_URL in place of %s.",
		in.Name, filepath.ToSlash(rel), strings.ToUpper(strings.ReplaceAll(in.Name, "-", "_")), originLabel(origin))
	if len(res.Redacted) == 0 {
		res.Redacted = nil
	}
	return res, nil
}

// writeConfined writes rel inside dir through an os.Root, so a symlinked
// .agnt or .agnt/mocks cannot send the file outside the project.
func writeConfined(dir, rel string, data []byte, overwrite bool) error {
	root, err := os.OpenRoot(dir)
	if err != nil {
		return err
	}
	defer root.Close()
	if err := root.MkdirAll(filepath.Dir(rel), 0o755); err != nil {
		return fmt.Errorf("%s: %w", filepath.Dir(rel), err)
	}
	tmp := rel
	if overwrite {
		tmp = filepath.Join(filepath.Dir(rel), fmt.Sprintf(".tmp-%d", time.Now().UnixNano()))
	}
	f, err := root.OpenFile(tmp, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o644)
	if err != nil {
		if !overwrite && errors.Is(err, os.ErrExist) {
			return fmt.Errorf("%s already exists; pass overwrite: true to replace it: %w", rel, err)
		}
		return err
	}
	_, writeErr := f.Write(data)
	if err := errors.Join(writeErr, f.Close()); err != nil {
		return errors.Join(err, root.Remove(tmp))
	}
	if !overwrite {
		return nil
	}
	defer root.Remove(tmp)
	return root.Rename(tmp, rel)
}

// mapEmails replaces email addresses in every string and object key of a
// JSON document, on decoded values so an escape sequence is never touched.
func mapEmails(data []byte, m *emails) ([]byte, error) {
	var doc any
	dec := json.NewDecoder(strings.NewReader(string(data)))
	dec.UseNumber()
	if err := dec.Decode(&doc); err != nil {
		return nil, err
	}
	var walk func(any) any
	walk = func(v any) any {
		switch t := v.(type) {
		case string:
			return m.text(t)
		case map[string]any:
			out := make(map[string]any, len(t))
			for k, x := range t {
				out[m.text(k)] = walk(x)
			}
			return out
		case []any:
			for i, x := range t {
				t[i] = walk(x)
			}
			return t
		}
		return v
	}
	return json.MarshalIndent(walk(doc), "", "  ")
}

func originLabel(o string) string {
	if o == "app" {
		return "the app's own API"
	}
	return o
}

// scenarioExchanges reads a scenario's data calls, redacting the scenario
// again with the built-in rules on.
func scenarioExchanges(sc *replaytest.Scenario, rules replaytest.RedactRules, counts map[string]int) ([]exchange, []string) {
	rules.DefaultsOff = false
	for k, v := range replaytest.Redact(sc, rules) {
		counts[k] += v
	}
	var out []exchange
	var incomplete []string
	if c := sc.Completeness; c != nil {
		if c.CallsDropped > 0 {
			incomplete = append(incomplete, fmt.Sprintf("the recording dropped %d calls over its cap", c.CallsDropped))
		}
		if c.BodiesDropped > 0 {
			incomplete = append(incomplete, fmt.Sprintf("the recording dropped %d response bodies over its budget", c.BodiesDropped))
		}
		if c.InFlight > 0 {
			incomplete = append(incomplete, fmt.Sprintf("%d calls were still in flight when it stopped", c.InFlight))
		}
		if c.LogOnly {
			incomplete = append(incomplete, "it was made from the traffic log, which keeps at most 10KB of each body")
		}
	}
	for _, r := range sc.Recordings {
		if r.Kind == replaytest.KindDocument {
			continue // a page, not an API call
		}
		e := exchange{origin: r.Match.Origin, method: r.Match.Method, path: r.Match.Path, query: r.Match.Query,
			reqBody: r.RequestBody, status: r.Status, headers: r.Headers, body: sc.Blobs[r.BodyRef],
			binary: r.BodyEncoding == "base64", cut: r.Truncated, broken: r.Unreplayable, hits: max(r.Hits, 1)}
		e.ctype = headerGet(r.Headers, "Content-Type")
		out = append(out, e)
	}
	return out, incomplete
}

// flowExchanges reads a flow recording's calls (saved already redacted; done
// again with the built-in rules on).
func flowExchanges(s *flowhistory.Saved, rules replaytest.RedactRules, counts map[string]int) ([]exchange, []string) {
	rec := s.Recording
	var incomplete []string
	if rec.CallsDropped > 0 {
		incomplete = append(incomplete, fmt.Sprintf("the recording dropped %d calls over its cap", rec.CallsDropped))
	}
	if rec.InFlight > 0 {
		incomplete = append(incomplete, fmt.Sprintf("%d requests were still in flight when it stopped", rec.InFlight))
	}
	if rec.BodiesDropped > 0 {
		incomplete = append(incomplete, fmt.Sprintf("the recording dropped %d response bodies over its budget", rec.BodiesDropped))
	}
	incomplete = append(incomplete, "a flow recording keeps no response headers but Content-Type, so answers carry no Location, Cache-Control or other headers the API sent")
	sc := replaytest.Scenario{Blobs: map[string]string{}}
	for i, c := range rec.Calls {
		if c.Kind != "call" {
			continue
		}
		u, err := url.Parse(c.URL)
		if err != nil || u.Host != "" {
			// A flow records the proxied app's own calls by path.
			// The URL is not quoted: it has not been redacted yet.
			incomplete = append(incomplete, fmt.Sprintf("call %d has a URL a flow recording does not make; it is left out", c.Seq))
			continue
		}
		ref := strconv.Itoa(i)
		sc.Blobs[ref] = c.Body
		sc.Recordings = append(sc.Recordings, replaytest.Recording{Match: replaytest.MatchKey{Method: c.Method, Path: replaytest.TemplatePath(u.EscapedPath()), Query: u.Query()},
			// The raw path (with its ids) rides in Referer, which the redactor
			// rewrites as a URL, so a token in a path segment is redacted
			// before any segment can become a condition.
			RequestBody: c.RequestBody, Status: c.Status, Headers: map[string]string{"Content-Type": c.ContentType, rawPathHeader: u.EscapedPath()}, BodyRef: ref, Truncated: c.BodyTruncated})
		if c.BodyDropped {
			sc.Recordings[len(sc.Recordings)-1].Unreplayable = "its body was not kept (over the recording's budget)"
		}
	}
	rules.DefaultsOff = false
	for k, v := range replaytest.Redact(&sc, rules) {
		counts[k] += v
	}
	var out []exchange
	for _, r := range sc.Recordings {
		rawPath := r.Headers[rawPathHeader]
		delete(r.Headers, rawPathHeader)
		out = append(out, exchange{method: r.Match.Method, path: r.Match.Path, rawPath: rawPath, query: r.Match.Query, reqBody: r.RequestBody,
			status: r.Status, headers: r.Headers, ctype: r.Headers["Content-Type"], body: sc.Blobs[r.BodyRef],
			cut: r.Truncated, broken: r.Unreplayable, hits: 1})
	}
	return out, incomplete
}

// pathToken is a path segment long enough to be a credential rather than an id.
var pathToken = regexp.MustCompile(`^[A-Za-z0-9_~+/=.-]{32,}$`)

// rawPathHeader carries a flow call's raw path through redaction.
const rawPathHeader = "Referer"

func headerGet(h map[string]string, name string) string {
	for k, v := range h {
		if strings.EqualFold(k, name) {
			return v
		}
	}
	return ""
}

// pathParams turns a templated path (/v1/items/:id/parts/:id) into a route
// path with distinct names (/v1/items/:id/parts/:id2).
func pathParams(p string) string {
	segs := strings.Split(p, "/")
	n := 0
	for i, s := range segs {
		if strings.HasPrefix(s, ":") {
			n++
			name := strings.TrimPrefix(s, ":")
			if name == "" || name == "jwt" {
				name = "id"
			}
			if n > 1 {
				name += strconv.Itoa(n)
			}
			segs[i] = ":" + name
		}
	}
	return strings.Join(segs, "/")
}

type answerKey struct{ status, body, headers string }

// buildRoutes groups calls by method and path and works out what tells their
// answers apart: one answer, a query value, a body field, or the order.
func buildRoutes(calls []exchange) (routes []customRoute, left, droppedHeaders, guesses []string) {
	type group struct {
		method, path string
		calls        []exchange
	}
	var order []string
	groups := map[string]*group{}
	dropped := map[string]bool{}
	leftIn := map[string]int{}
	for _, e := range calls {
		what := e.method + " " + e.path
		leftIn[strings.ToUpper(e.method)+" "+pathParams(e.path)]++
		switch {
		case e.broken != "":
			left = append(left, what+": "+e.broken)
			continue
		case e.cut:
			left = append(left, what+": the recorded body is not the whole response")
			continue
		case e.binary:
			left = append(left, what+": the body is binary, which a mock file cannot hold")
			continue
		case e.status < 200 || e.status > 599:
			left = append(left, fmt.Sprintf("%s: status %d is not an answer a mock can give (the call failed or was cut off)", what, e.status))
			continue
		case !slices.Contains(methods, strings.ToUpper(e.method)):
			left = append(left, what+": a mock answers "+strings.Join(methods, ", ")+" only")
			continue
		}
		k := strings.ToUpper(e.method) + " " + pathParams(e.path)
		if groups[k] == nil {
			groups[k] = &group{method: strings.ToUpper(e.method), path: pathParams(e.path)}
			order = append(order, k)
		}
		groups[k].calls = append(groups[k].calls, e)
		leftIn[k]--
	}
	for _, k := range order {
		g := groups[k]
		if n := leftIn[k]; n > 0 {
			guesses = append(guesses, fmt.Sprintf("%s %s: %d recorded call%s on this path were left out (see left_out); a request like %s gets what was recorded for the others", g.method, g.path, n, plural(n), map[bool]string{true: "them", false: "it"}[n > 1]))
		}
		answers := make([]customAnswer, len(g.calls))
		keys := make([]answerKey, len(g.calls))
		for i, e := range g.calls {
			answers[i] = recordedAnswer(e, dropped)
			if e.ctype == "" && headerGet(e.headers, "Content-Type") == "" && e.body != "" && json.Valid([]byte(e.body)) {
				guesses = append(guesses, k+": no Content-Type was recorded, so the valid JSON response is served as application/json")
			}
			keys[i] = answerKey{strconv.Itoa(answers[i].Status), string(jsonBytes(answers[i].Body)), string(jsonBytes(answers[i].Headers))}
		}
		distinct := map[answerKey]bool{}
		for _, ak := range keys {
			distinct[ak] = true
		}
		base := customRoute{Method: g.method, Path: g.path}
		if len(distinct) == 1 {
			r := base
			r.customAnswer = answers[0]
			routes = append(routes, r)
			if len(g.calls) == 1 || strings.Contains(g.path, ":") || hasQueryOrBody(g.calls) {
				guesses = append(guesses, fmt.Sprintf("%s %s: every request gets the one answer recorded (%d call%s)", g.method, g.path, len(g.calls), plural(len(g.calls))))
			}
			continue
		}
		if fields := splitBy(g.calls, keys, len(distinct)); len(fields) > 0 {
			split := conditional(base, answers, g.calls, fields)
			routes = append(routes, split...)
			if len(fields) == 2 {
				guesses = append(guesses, fmt.Sprintf("%s %s: answers only the %d recorded combinations of %s.%s and %s.%s; another combination gets 501", g.method, g.path, len(split), fields[0].source, fields[0].name, fields[1].source, fields[1].name))
			} else if fields[0].source == "path" {
				guesses = append(guesses, fmt.Sprintf("%s %s: answers only the %d recorded %s values; another one gets 501", g.method, g.path, len(split), fields[0].name))
			} else {
				guesses = append(guesses, fmt.Sprintf("%s %s: answers only the %d recorded values of %s.%s; another value gets 501", g.method, g.path, len(split), fields[0].source, fields[0].name))
			}
			continue
		}
		// No matching condition was found: answer in recorded
		// order, a call recorded twice in a row taking two turns, the last
		// repeating. Said so, since the real API answered by something else.
		why := "agnt found no condition that tells them apart"
		if strings.Contains(g.path, ":") && g.calls[0].rawPath == "" {
			why = "they may differ by the id in the path, which this recording keeps only as :id"
		}
		guesses = append(guesses, fmt.Sprintf("%s %s: %d different answers come in recorded order, whatever is asked: %s. Answers may depend on request headers, which recordings do not keep. Add when.header by hand if needed.", g.method, g.path, len(distinct), why))
		r := base
		for i, a := range answers {
			if g.calls[i].hits > 20 {
				guesses = append(guesses, fmt.Sprintf("%s %s: an answer recorded %d times in a row is given 20 times before the next", g.method, g.path, g.calls[i].hits))
			}
			for range min(g.calls[i].hits, 20) {
				r.Responses = append(r.Responses, a)
			}
		}
		routes = append(routes, r)
	}
	for _, r := range routes {
		if names := routeEchoes(r); len(names) > 0 {
			guesses = append(guesses, fmt.Sprintf("%s %s: response values equal to the request's %s were made placeholders", r.Method, r.Path, strings.Join(names, ", ")))
		}
	}
	for h := range dropped {
		droppedHeaders = append(droppedHeaders, h)
	}
	sort.Strings(droppedHeaders)
	return routes, left, droppedHeaders, guesses
}

// Collect from the final routes so repeated and sequenced answers are
// reported once per route. Recorded literal braces have already been escaped.
func routeEchoes(r customRoute) []string {
	names := map[string]bool{}
	var visit func(any)
	visit = func(v any) {
		switch x := v.(type) {
		case string:
			if strings.HasPrefix(x, "{{body.") && strings.HasSuffix(x, "}}") {
				names[x[2:len(x)-2]] = true
			}
		case map[string]any:
			for _, child := range x {
				visit(child)
			}
		case []any:
			for _, child := range x {
				visit(child)
			}
		}
	}
	visit(r.Body)
	for _, a := range r.Responses {
		visit(a.Body)
	}
	return slices.Sorted(maps.Keys(names))
}

func plural(n int) string {
	if n == 1 {
		return ""
	}
	return "s"
}

func hasQueryOrBody(calls []exchange) bool {
	for _, e := range calls {
		if len(e.query) > 0 || e.reqBody != "" {
			return true
		}
	}
	return false
}

// absentValue stands for a field a call did not send.
const absentValue = "\x00absent"

type splitField struct {
	source, name string
	values       []string
}

// Several recorded combinations may give the same answer.
func conditional(base customRoute, answers []customAnswer, calls []exchange, fields []splitField) []customRoute {
	var out []customRoute
	done := map[[2]string]bool{}
	for i := range answers {
		var key [2]string
		for j, f := range fields {
			key[j] = f.values[i]
		}
		if done[key] {
			continue
		}
		done[key] = true
		r := base
		r.customAnswer = answers[i]
		w := &customWhen{Path: map[string]string{}, Query: map[string]string{}, Body: map[string]any{}}
		for _, f := range fields {
			v := f.values[i]
			if v == absentValue {
				w.Absent = append(w.Absent, f.source+"."+f.name)
				continue
			}
			switch f.source {
			case "path":
				w.Path[f.name] = v
			case "query":
				w.Query[f.name] = v
			case "body":
				// Reuse the typed value, including JSON null and exact numbers.
				w.Body[f.name] = requestFields(calls[i].reqBody)[f.name]
			}
		}
		r.When = w
		out = append(out, r)
	}
	return out
}

// volatileField names fields whose values change on every call (a cache
// buster, a time, a request id, a nonce): they would split recorded calls
// into routes no later request ever matches.
var volatileField = regexp.MustCompile(`(?i:^(_|t|ts|cb|v|ver|version|rev|time|timestamp|date|now|id|request_?id|trace_?id|idempotency_?key)$|nonce)|(_at|_id|-id|[a-z0-9](At|Id|ID))$`)

// splitBy prefers a single field to any pair, then path, query and body
// fields in name order. Keep only enough columns for the bounded pair search.
func splitBy(calls []exchange, keys []answerKey, distinct int) []splitField {
	const maxPairFields = 12
	var candidates []splitField
	for _, src := range []struct {
		name  string
		value func(exchange, string) (string, bool)
	}{{"path", pathValue}, {"query", queryValue}, {"body", bodyValue}} {
		names := map[string]bool{}
		excluded := map[string]bool{}
		for _, e := range calls {
			switch src.name {
			case "path":
				for _, k := range pathNames(e) {
					names[k] = true
				}
			case "query":
				for k, values := range e.query {
					if len(values) != 1 {
						excluded[k] = true
					}
					names[k] = true
				}
			case "body":
				for k, v := range requestFields(e.reqBody) {
					switch v.(type) {
					case nil, string, json.Number, bool:
						names[k] = true
					default:
						excluded[k] = true
					}
				}
			}
		}
	fields:
		for _, name := range slices.Sorted(maps.Keys(names)) {
			// A path parameter is an id by nature.
			if name == "" || excluded[name] || src.name != "path" && volatileField.MatchString(name) {
				continue
			}
			f := splitField{src.name, name, make([]string, len(calls))}
			for i, e := range calls {
				v, ok := src.value(e, name)
				if !ok {
					v = absentValue
				}
				// Redacted values and replaced emails cannot match the original request.
				if strings.Contains(strings.ToLower(v), "redacted") || emailRe.MatchString(v) {
					continue fields
				}
				f.values[i] = v
			}
			if decides(keys, distinct, f.values, nil) {
				return []splitField{f}
			}
			if len(candidates) <= maxPairFields {
				candidates = append(candidates, f)
			}
		}
	}
	if len(candidates) <= maxPairFields {
		for i, a := range candidates {
			for _, b := range candidates[i+1:] {
				if decides(keys, distinct, a.values, b.values) {
					return []splitField{a, b}
				}
			}
		}
	}
	return nil
}

// A combination must give one answer. A different combination on every
// call explains nothing unless all the answers are different too.
func decides(keys []answerKey, distinct int, first, second []string) bool {
	byValue := map[[2]string]answerKey{}
	for i, key := range keys {
		pair := [2]string{first[i], ""}
		if second != nil {
			pair[1] = second[i]
		}
		if prev, seen := byValue[pair]; seen && prev != key {
			return false
		}
		byValue[pair] = key
	}
	return len(byValue) < len(keys) || len(byValue) == distinct
}

// requestFields reads a JSON object or form body's top-level fields.
func requestFields(body string) map[string]any {
	var m map[string]any
	if strictJSON([]byte(body), &m) == nil {
		return m
	}
	vals, err := url.ParseQuery(body)
	if err != nil || len(vals) == 0 || strings.ContainsAny(body, "{[\n") {
		return nil
	}
	m = map[string]any{}
	for k, v := range vals {
		if len(v) == 1 {
			m[k] = v[0]
		}
	}
	return m
}

// pathNames are a call's route parameter names, when its raw path is known.
func pathNames(e exchange) []string {
	if e.rawPath == "" {
		return nil
	}
	var out []string
	for _, seg := range strings.Split(pathParams(e.path), "/") {
		if strings.HasPrefix(seg, ":") {
			out = append(out, seg[1:])
		}
	}
	return out
}

func pathValue(e exchange, k string) (string, bool) {
	if e.rawPath == "" {
		return "", false
	}
	tmpl, raw := strings.Split(pathParams(e.path), "/"), strings.Split(e.rawPath, "/")
	orig := strings.Split(e.path, "/")
	if len(tmpl) != len(raw) || len(orig) != len(raw) {
		return "", false
	}
	for i, seg := range tmpl {
		if seg == ":"+k {
			if orig[i] == ":jwt" {
				return "", false // a token in the path never becomes a condition
			}
			if v, err := url.PathUnescape(raw[i]); err == nil && pathToken.MatchString(v) {
				// 32+ characters of a token alphabet may be a signed link or
				// a key: never written into a file meant to be committed.
				return "", false
			}
			v, err := url.PathUnescape(raw[i])
			return v, err == nil && v != ""
		}
	}
	return "", false
}

func queryValue(e exchange, k string) (string, bool) {
	v, ok := e.query[k]
	if !ok || len(v) != 1 {
		return "", false
	}
	return v[0], true
}

func bodyValue(e exchange, k string) (string, bool) {
	v, ok := requestFields(e.reqBody)[k]
	if !ok {
		return "", false
	}
	switch v.(type) {
	case nil, string, json.Number, bool:
		return string(jsonBytes(v)), true
	}
	return "", false
}

// recordedAnswer turns one call's response into a mock answer: JSON stays
// JSON, a value the request sent becomes a placeholder, and any "{{" in the
// recorded text is escaped so it is not read as one.
func recordedAnswer(e exchange, dropped map[string]bool) customAnswer {
	a := customAnswer{Status: e.status, Headers: map[string]string{}}
	if a.Status < 200 || a.Status > 599 {
		a.Status = 200
	}
	for k, v := range e.headers {
		ck := http.CanonicalHeaderKey(k)
		if !keptHeaders[ck] || v == "" {
			dropped[ck] = true
			continue
		}
		a.Headers[ck] = escapeTemplates(v)
	}
	if len(a.Headers) == 0 {
		a.Headers = nil
	}
	if e.body == "" {
		return a
	}
	ctype := orDefault(e.ctype, a.Headers["Content-Type"])
	var doc any
	if (ctype == "" || strings.Contains(strings.ToLower(ctype), "json")) && strictJSON([]byte(e.body), &doc) == nil {
		switch doc.(type) {
		case map[string]any, []any:
			delete(a.Headers, "Content-Type")
			if len(a.Headers) == 0 {
				a.Headers = nil
			}
			a.Body = templateEchoes(escapeAll(doc), requestFields(e.reqBody))
			return a
		default:
			// Serve scalars as raw JSON text, including quotes around strings.
			ctype = orDefault(ctype, "application/json")
		}
	}
	if a.Headers == nil {
		a.Headers = map[string]string{}
	}
	if a.Headers["Content-Type"] == "" {
		a.Headers["Content-Type"] = orDefault(ctype, "text/plain; charset=utf-8")
	}
	a.Body = escapeTemplates(e.body)
	return a
}

// echoMin is the shortest request value that becomes a placeholder: shorter
// ones ("1", "yes") match by chance.
const echoMin = 4

func templateEchoes(v any, req map[string]any) any {
	if len(req) == 0 {
		return v
	}
	// string and json.Number keys stay distinct even with identical text.
	echo := map[any]string{}
	var collect func(map[string]any, string, int)
	collect = func(obj map[string]any, prefix string, depth int) {
		for name, value := range obj {
			if !tmplName.MatchString(name) {
				continue
			}
			path := prefix + name
			switch x := value.(type) {
			case map[string]any:
				if depth < 4 {
					collect(x, path+".", depth+1)
				}
				continue
			case string:
				if len(x) < echoMin || strings.Contains(strings.ToLower(x), "redacted") {
					continue
				}
			case json.Number:
				text, _, _ := strings.Cut(strings.ToLower(x.String()), "e")
				digits := len(strings.TrimPrefix(text, "-")) - strings.Count(text, ".")
				if digits < echoMin {
					continue
				}
			default:
				continue
			}
			old := echo[value]
			oldDepth := strings.Count(old, ".") + 1
			if old == "" || depth < oldDepth || depth == oldDepth && path < old {
				echo[value] = path
			}
		}
	}
	collect(req, "", 1)
	var walk func(any) any
	walk = func(v any) any {
		switch t := v.(type) {
		case string, json.Number:
			if p, ok := echo[t]; ok {
				return "{{body." + p + "}}"
			}
		case map[string]any:
			for k, x := range t {
				t[k] = walk(x)
			}
		case []any:
			for i, x := range t {
				t[i] = walk(x)
			}
		}
		return v
	}
	return walk(v)
}

var tmplName = regexp.MustCompile(`^[\w-]+$`)

// escapeTemplates keeps recorded text literal: "{{" would start a placeholder.
func escapeTemplates(s string) string {
	return strings.ReplaceAll(s, "{{", "{{literal.open}}")
}

func escapeAll(v any) any {
	switch t := v.(type) {
	case string:
		return escapeTemplates(t)
	case map[string]any:
		m := make(map[string]any, len(t))
		for k, x := range t {
			m[k] = escapeAll(x)
		}
		return m
	case []any:
		for i, x := range t {
			t[i] = escapeAll(x)
		}
		return t
	}
	return v
}

// emails replaces each email address with a synthetic one, the same address
// always becoming the same one, so a recorded flow stays consistent.
type emails struct {
	seen   map[string]string
	counts map[string]int
}

var emailRe = regexp.MustCompile(`[A-Za-z0-9._%+-]{1,64}(?:@|%40)[A-Za-z0-9.-]{1,253}\.[A-Za-z]{2,24}`)

func emailMapper(counts map[string]int) *emails {
	return &emails{seen: map[string]string{}, counts: counts}
}

func (m *emails) text(s string) string {
	return emailRe.ReplaceAllStringFunc(s, func(a string) string {
		la := strings.ToLower(strings.Replace(a, "%40", "@", 1))
		if strings.HasSuffix(la, "@example.com") || strings.HasSuffix(la, ".example.com") {
			return a
		}
		if r, ok := m.seen[la]; ok {
			return r
		}
		r := fmt.Sprintf("user%d@example.com", len(m.seen)+1)
		m.seen[la] = r
		m.counts["email"]++
		return r
	})
}
