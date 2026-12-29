package mocks

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/standardbeagle/agnt/internal/flowhistory"
	"github.com/standardbeagle/agnt/internal/proxy"
	"github.com/standardbeagle/agnt/internal/replaytest"
)

const weather = "https://api.weather.example"

// rec is one recorded call for a test scenario.
func rec(sc *replaytest.Scenario, origin, method, path, query, reqBody string, status int, hdr map[string]string, body string) *replaytest.Recording {
	ref := "b" + string(rune('a'+len(sc.Blobs)))
	sc.Blobs[ref] = body
	q := map[string][]string{}
	if query != "" {
		for _, kv := range strings.Split(query, "&") {
			k, v, _ := strings.Cut(kv, "=")
			q[k] = append(q[k], v)
		}
	}
	if hdr == nil {
		hdr = map[string]string{"Content-Type": "application/json"}
	}
	sc.Recordings = append(sc.Recordings, replaytest.Recording{Match: replaytest.MatchKey{Method: method, Path: path, Query: q, Origin: origin},
		Kind: replaytest.KindData, RequestBody: reqBody, Status: status, Headers: hdr, BodyRef: ref, Hits: 1})
	return &sc.Recordings[len(sc.Recordings)-1]
}

func saveScenario(t *testing.T, dir string, sc *replaytest.Scenario) {
	t.Helper()
	if err := replaytest.NewStore(dir).SaveScenario(sc); err != nil {
		t.Fatal(err)
	}
}

// weatherScenario is a recording of a page calling a third-party weather API
// and the app's own API.
func weatherScenario() *replaytest.Scenario {
	sc := &replaytest.Scenario{Name: "rec", Version: replaytest.ScenarioVersion, BaseURL: "http://localhost:3000", Blobs: map[string]string{}}
	// One answer for an item, whatever its id.
	rec(sc, weather, "GET", "/v1/places/:id", "", "", 200, nil, `{"name":"Leeds","country":"GB","owner":"bob@corp.test"}`)
	// The currency decides the answer.
	rec(sc, weather, "GET", "/v1/forecast", "units=metric", "", 200, nil, `{"temp":12}`)
	rec(sc, weather, "GET", "/v1/forecast", "units=imperial", "", 200, nil, `{"temp":54}`)
	// Nothing in the request differs: answers come in order.
	rec(sc, weather, "GET", "/v1/status", "", "", 503, nil, `{"error":"busy"}`)
	rec(sc, weather, "GET", "/v1/status", "", "", 200, nil, `{"ok":true}`)
	// A value the request sent comes back.
	rec(sc, weather, "POST", "/v1/alerts", "", `{"place":"Leeds-001","email":"ann@corp.test"}`, 201,
		map[string]string{"Content-Type": "application/json", "Set-Cookie": "sid=abc", "X-Api-Key": "k", "Location": "/v1/alerts/77"},
		`{"id":"al_1","place":"Leeds-001","notify":"ops@corp.test","access_token":"tok_live_123","note":"use {{name}} here"}`)
	// Calls a mock file cannot hold.
	r := rec(sc, weather, "GET", "/v1/map", "", "", 200, map[string]string{"Content-Type": "image/png"}, "iVBORw0KGgo=")
	r.BodyEncoding = "base64"
	rec(sc, weather, "GET", "/v1/history", "", "", 200, nil, `{"days":[1,2`).Truncated = true
	// The app's own API.
	rec(sc, "", "GET", "/api/me", "", "", 200, nil, `{"user":"a"}`)
	sc.Completeness = &replaytest.RecordingCompleteness{CallsDropped: 2}
	return sc
}

func TestFromRecordingWritesALoadableMock(t *testing.T) {
	dir := t.TempDir()
	saveScenario(t, dir, weatherScenario())
	res, err := FromRecording(FromRecordingInput{Dir: dir, Scenario: "rec", Name: "weather"})
	if err != nil {
		t.Fatal(err)
	}
	if res.Origin != weather || res.File != filepath.Join(".agnt", "mocks", "weather.json") {
		t.Fatalf("%+v", res)
	}
	if len(res.Incomplete) != 1 || !strings.Contains(res.Incomplete[0], "dropped 2 calls") {
		t.Errorf("incomplete: %v", res.Incomplete)
	}
	left := strings.Join(res.Left, "\n")
	if !strings.Contains(left, "/v1/map: the body is binary") || !strings.Contains(left, "/v1/history: the recorded body is not the whole response") {
		t.Errorf("left out: %v", res.Left)
	}
	for _, h := range []string{"Set-Cookie", "X-Api-Key"} {
		if !strings.Contains(strings.Join(res.Headers, ","), h) {
			t.Errorf("%s not listed as dropped: %v", h, res.Headers)
		}
	}
	raw, err := os.ReadFile(filepath.Join(dir, res.File))
	if err != nil {
		t.Fatal(err)
	}
	text := string(raw)
	for _, secret := range []string{"tok_live_123", "ann@corp.test", "bob@corp.test", "sid=abc"} {
		if strings.Contains(text, secret) {
			t.Errorf("%q was written to the mock file", secret)
		}
	}
	var f customFile
	if err := strictJSON(raw, &f); err != nil {
		t.Fatal(err)
	}
	if f.Source == nil || len(f.Source.Incomplete) != 1 || len(f.Source.LeftOut) != 2 {
		t.Errorf("the file does not say what is missing: %+v", f.Source)
	}

	// The mock answers what the API answered.
	set, err := Open(Options{ProjectDir: dir, Services: []ServiceConfig{{Name: "weather", File: res.File}}, Warn: func(_, m string) { t.Error(m) }})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(set.Close)
	r := &rig{t: t, set: set}
	if got := r.must(r.do("weather", "GET", "/v1/places/9f8e7d6c5b", ""), 200); got["name"] != "Leeds" {
		t.Error(got)
	}
	if got := r.must(r.do("weather", "GET", "/v1/forecast?units=imperial", ""), 200); got["temp"] != 54.0 {
		t.Error(got)
	}
	if got := r.must(r.do("weather", "GET", "/v1/forecast?units=metric", ""), 200); got["temp"] != 12.0 {
		t.Error(got)
	}
	r.must(r.do("weather", "GET", "/v1/forecast?units=kelvin", ""), 501)
	r.must(r.do("weather", "GET", "/v1/status", ""), 503)
	r.must(r.do("weather", "GET", "/v1/status", ""), 200)
	r.must(r.do("weather", "GET", "/v1/status", ""), 200)
	out := r.do("weather", "POST", "/v1/alerts", `{"place":"York-002","email":"x@client.test"}`)
	got := r.must(out, 201)
	if got["place"] != "York-002" {
		t.Errorf("the request's place was not echoed: %v", got)
	}
	if got["note"] != "use {{name}} here" {
		t.Errorf("recorded braces were not kept literally: %v", got["note"])
	}
	if !strings.HasSuffix(str(got["notify"]), "@example.com") {
		t.Errorf("email not replaced: %v", got["notify"])
	}
	if out.Header.Get("Location") != "/v1/alerts/77" || out.Header.Get("Set-Cookie") != "" {
		t.Errorf("headers: %v", out.Header)
	}
	r.must(r.do("weather", "GET", "/v1/map", ""), 501)
}

func TestFromRecordingPicksTheAPI(t *testing.T) {
	dir := t.TempDir()
	sc := weatherScenario()
	rec(sc, "https://maps.example", "GET", "/tiles", "", "", 200, nil, `{}`)
	saveScenario(t, dir, sc)
	if _, err := FromRecording(FromRecordingInput{Dir: dir, Scenario: "rec", Name: "w"}); err == nil || !strings.Contains(err.Error(), "pick one with origin") {
		t.Errorf("two other origins: %v", err)
	}
	res, err := FromRecording(FromRecordingInput{Dir: dir, Scenario: "rec", Name: "own", Origin: "app"})
	if err != nil || res.Calls != 1 || res.Routes != 1 {
		t.Fatalf("%v %+v", err, res)
	}
	if _, err := FromRecording(FromRecordingInput{Dir: dir, Scenario: "rec", Name: "own", Origin: "app"}); err == nil || !strings.Contains(err.Error(), "already exists") {
		t.Errorf("an existing file was replaced without overwrite: %v", err)
	}
	if _, err := FromRecording(FromRecordingInput{Dir: dir, Scenario: "rec", Name: "x", Origin: "https://nowhere.example"}); err == nil {
		t.Error("an origin with no calls was accepted")
	}
	for _, bad := range []string{"app", "../evil", "Up", ""} {
		if _, err := FromRecording(FromRecordingInput{Dir: dir, Scenario: "rec", Name: bad, Origin: "app"}); err == nil {
			t.Errorf("name %q was accepted", bad)
		}
	}
}

// The project turning its default redaction off does not reach a mock file,
// which is meant to be committed.
func TestFromRecordingRedactsEvenWithDefaultsOff(t *testing.T) {
	dir := t.TempDir()
	saveScenario(t, dir, weatherScenario())
	res, err := FromRecording(FromRecordingInput{Dir: dir, Scenario: "rec", Name: "weather", Rules: replaytest.RedactRules{DefaultsOff: true}})
	if err != nil {
		t.Fatal(err)
	}
	raw, _ := os.ReadFile(filepath.Join(dir, res.File))
	if strings.Contains(string(raw), "tok_live_123") {
		t.Error("a token was written with the project's defaults off")
	}
	if res.Redacted["email"] == 0 {
		t.Errorf("redaction counts: %v", res.Redacted)
	}
}

func TestCustomMockMatchersAndScenarios(t *testing.T) {
	dir := t.TempDir()
	write(t, dir, "m.json", `{"routes":[
	 {"method":"POST","path":"/pay","when":{"absent":["header.Idempotency-Key"]},"status":400,"body":{"error":"key required"}},
	 {"method":"POST","path":"/pay","when":{"regex":{"body.card":"^4242"}},"scenario":{"name":"pay","state":"start","next":"paid"},"status":201,"body":{"id":"{{uuid}}","at":"{{now.unix}}"}},
	 {"method":"POST","path":"/pay","scenario":{"name":"pay","state":"paid"},"status":409,"body":{"error":"already paid"}},
	 {"method":"POST","path":"/pay","status":402,"body":{"error":"declined"}},
	 {"path":"/echo","headers":{"X-Echo":"{{header.X-In}}"},"body":"{{literal.open}}x{{literal.close}}"}]}`)
	set, err := Open(Options{ProjectDir: dir, Services: []ServiceConfig{{Name: "m", File: "m.json"}}, Warn: func(_, m string) { t.Error(m) }})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(set.Close)
	r := &rig{t: t, set: set}
	key := []string{"Idempotency-Key", "k1"}
	r.must(r.do("m", "POST", "/pay", `{"card":"4242"}`), 400)
	r.must(r.do("m", "POST", "/pay", `{"card":"4000"}`, key...), 402)
	got := r.must(r.do("m", "POST", "/pay", `{"card":"4242424242424242"}`, key...), 201)
	if _, ok := got["at"].(float64); !ok {
		t.Errorf("now.unix is not a number: %v", got)
	}
	r.must(r.do("m", "POST", "/pay", `{"card":"4242424242424242"}`, key...), 409)
	set.Reset(0)
	r.must(r.do("m", "POST", "/pay", `{"card":"4242424242424242"}`, key...), 201)

	out := r.do("m", "GET", "/echo", "", "X-In", "hi\r\nSet-Cookie: a=b")
	if out.Raw != "{{x}}" {
		t.Errorf("literal braces: %q", out.Raw)
	}
	if h := out.Header.Get("X-Echo"); strings.ContainsAny(h, "\r\n") || out.Header.Get("Set-Cookie") != "" {
		t.Errorf("a request header broke out of the echo: %q %v", h, out.Header)
	}
}

func TestCustomMockRefusesUnsafeTemplatesAndBadMatchers(t *testing.T) {
	for name, body := range map[string]string{
		"ctype":    `{"routes":[{"path":"/","headers":{"Content-Type":"{{query.t}}"},"body":"x"}]}`,
		"hname":    `{"routes":[{"path":"/","headers":{"X Bad":"1"},"body":"x"}]}`,
		"regex":    `{"routes":[{"path":"/","when":{"regex":{"query.a":"("}},"body":"x"}]}`,
		"longre":   `{"routes":[{"path":"/","when":{"regex":{"query.a":"` + strings.Repeat("a", 300) + `"}},"body":"x"}]}`,
		"ref":      `{"routes":[{"path":"/","when":{"present":["cookie.sid"]},"body":"x"}]}`,
		"scenario": `{"routes":[{"path":"/","scenario":{"name":"a b","state":"start"},"body":"x"}]}`,
		"fault":    `{"routes":[{"path":"/","fault":{"type":"explode"},"body":"x"}]}`,
		"faultpth": `{"routes":[{"path":"/","fault":{"type":"lost_response","path":".*"},"body":"x"}]}`,
		"unknown":  `{"routes":[{"path":"/","whne":{},"body":"x"}]}`,
	} {
		f := customFile{}
		err := strictJSON([]byte(body), &f)
		if err == nil {
			err = f.check()
		}
		if err == nil {
			t.Errorf("%s was accepted", name)
		}
	}
}

func TestCustomMockRouteFaults(t *testing.T) {
	dir := t.TempDir()
	write(t, dir, "m.json", `{"routes":[{"method":"POST","path":"/send/:id","fault":{"type":"http_error","status":[503],"max_hits":1},"body":{"ok":true}},
	 {"path":"/other","body":{"ok":true}}]}`)
	adv := false
	set, err := Open(Options{ProjectDir: dir, Services: []ServiceConfig{{Name: "m", File: "m.json"}}, Advanced: func() bool { return adv }, Warn: func(_, m string) { t.Error(m) }})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(set.Close)
	r := &rig{t: t, set: set}
	// Faults are Pro: without it, the request a fault would hit is refused, never answered as if the fault were not there.
	r.must(r.do("m", "POST", "/send/a1", "{}"), 402)
	adv = true
	r.must(r.do("m", "GET", "/other", ""), 200)
	r.must(r.do("m", "POST", "/send/a1", "{}"), 503)
	r.must(r.do("m", "POST", "/send/a1", "{}"), 200) // max_hits spent
	// A tool clear leaves the file's fault; a reset re-arms it.
	if err := set.ClearFaults("m", ""); err != nil {
		t.Fatal(err)
	}
	set.Reset(0)
	r.must(r.do("m", "POST", "/send/zz", "{}"), 503)
	if err := set.ClearFaults("m", "route-0"); err == nil {
		t.Error("a file's fault was removed by id")
	}
	b, _ := json.Marshal(set.Faults()["m"])
	if !strings.Contains(string(b), "route-0") {
		t.Errorf("status does not list the route's fault: %s", b)
	}
}

// A cache-buster or time in the query never splits calls into routes no later
// request matches: with nothing stable to tell answers apart, they come in order.
func TestFromRecordingIgnoresVolatileFields(t *testing.T) {
	dir := t.TempDir()
	sc := &replaytest.Scenario{Name: "rec", Version: replaytest.ScenarioVersion, Blobs: map[string]string{}}
	rec(sc, weather, "GET", "/v1/jobs", "ts=1700000001", "", 200, nil, `{"state":"queued"}`)
	rec(sc, weather, "GET", "/v1/jobs", "ts=1700000002", "", 200, nil, `{"state":"done"}`)
	saveScenario(t, dir, sc)
	res, err := FromRecording(FromRecordingInput{Dir: dir, Scenario: "rec", Name: "jobs"})
	if err != nil {
		t.Fatal(err)
	}
	set, err := Open(Options{ProjectDir: dir, Services: []ServiceConfig{{Name: "jobs", File: res.File}}, Warn: func(_, m string) { t.Error(m) }})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(set.Close)
	r := &rig{t: t, set: set}
	if got := r.must(r.do("jobs", "GET", "/v1/jobs?ts=1800000000", ""), 200); got["state"] != "queued" {
		t.Error(got)
	}
	if got := r.must(r.do("jobs", "GET", "/v1/jobs?ts=1800000001", ""), 200); got["state"] != "done" {
		t.Error(got)
	}
}

func TestFromRecordingRound1Fixes(t *testing.T) {
	dir := t.TempDir()
	sc := &replaytest.Scenario{Name: "rec", Version: replaytest.ScenarioVersion, Blobs: map[string]string{}}
	// A first page without a cursor and a next page with one.
	rec(sc, weather, "GET", "/v1/items", "", "", 200, nil, `{"page":1}`)
	rec(sc, weather, "GET", "/v1/items", "cursor=abc", "", 200, nil, `{"page":2}`)
	// A form body decides the answer.
	rec(sc, weather, "POST", "/v1/quote", "", "plan=basic", 200, nil, `{"price":5}`)
	rec(sc, weather, "POST", "/v1/quote", "", "plan=pro", 200, nil, `{"price":19}`)
	// A failed call, a JSON null, a 64-bit id, an email as a key and percent-encoded.
	rec(sc, weather, "GET", "/v1/broken", "", "", 0, nil, ``)
	rec(sc, weather, "GET", "/v1/nothing", "", "", 200, nil, `null`)
	rec(sc, weather, "GET", "/v1/big", "", "", 200, nil, `{"id":9007199254740993,"by":{"carl@corp.test":true},"link":"/u/carl%40corp.test"}`)
	// Answers that differ by an id the scenario templated away.
	rec(sc, weather, "GET", "/v1/places/:id", "", "", 200, nil, `{"name":"Leeds"}`)
	rec(sc, weather, "GET", "/v1/places/:id", "", "", 200, nil, `{"name":"York"}`)
	saveScenario(t, dir, sc)
	res, err := FromRecording(FromRecordingInput{Dir: dir, Scenario: "rec", Name: "w"})
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(strings.Join(res.Left, "\n"), "/v1/broken: status 0") {
		t.Errorf("a failed call was not left out: %v", res.Left)
	}
	g := strings.Join(res.Guesses, "\n")
	if !strings.Contains(g, "/v1/places/:id: 2 different answers come in recorded order") || !strings.Contains(g, "keeps only as :id") {
		t.Errorf("guesses: %v", res.Guesses)
	}
	raw, _ := os.ReadFile(filepath.Join(dir, res.File))
	if strings.Contains(string(raw), "carl") || !strings.Contains(string(raw), "9007199254740993") {
		t.Errorf("emails or numbers: %s", raw)
	}
	set, err := Open(Options{ProjectDir: dir, Services: []ServiceConfig{{Name: "w", File: res.File}}, Warn: func(_, m string) { t.Error(m) }})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(set.Close)
	r := &rig{t: t, set: set}
	if got := r.must(r.do("w", "GET", "/v1/items?cursor=zzz", ""), 501); got == nil {
		t.Log("a cursor the recording never saw is refused")
	}
	if got := r.must(r.do("w", "GET", "/v1/items", ""), 200); got["page"] != 1.0 {
		t.Error(got)
	}
	if got := r.must(r.do("w", "GET", "/v1/items?cursor=abc", ""), 200); got["page"] != 2.0 {
		t.Error(got)
	}
	if got := r.must(r.do("w", "POST", "/v1/quote", "plan=pro"), 200); got["price"] != 19.0 {
		t.Error(got)
	}
	if out := r.do("w", "GET", "/v1/nothing", ""); out.Code != 200 || out.Raw != "null" {
		t.Errorf("null: %d %q", out.Code, out.Raw)
	}
	if out := r.do("w", "GET", "/v1/big", ""); !strings.Contains(out.Raw, "9007199254740993") {
		t.Errorf("64-bit id rounded: %s", out.Raw)
	}
}

// The file is written through the project root: a symlinked .agnt/mocks does
// not send it elsewhere.
func TestFromRecordingStaysInTheProject(t *testing.T) {
	dir, outside := t.TempDir(), t.TempDir()
	saveScenario(t, dir, weatherScenario())
	if err := os.Symlink(outside, filepath.Join(dir, ".agnt", "mocks")); err != nil {
		t.Fatal(err)
	}
	if _, err := FromRecording(FromRecordingInput{Dir: dir, Scenario: "rec", Name: "weather"}); err == nil {
		t.Error("a symlinked .agnt/mocks was followed")
	}
	if ents, _ := os.ReadDir(outside); len(ents) != 0 {
		t.Errorf("written outside the project: %v", ents)
	}
}

func TestCustomMockRound1Fixes(t *testing.T) {
	for name, body := range map[string]string{
		"respextra":  `{"routes":[{"path":"/","headers":{"X-A":"1"},"responses":[{"body":"a"}]}]}`,
		"faultwhen":  `{"routes":[{"path":"/","when":{"query":{"a":"1"}},"fault":{"type":"lost_response"},"body":"x"}]}`,
		"faultreach": `{"routes":[{"path":"/o/:id","fault":{"type":"lost_response"},"body":"x"},{"path":"/o/count","body":"y"}]}`,
		"dupheader":  `{"routes":[{"path":"/","headers":{"x-a":"1","X-A":"2"},"body":"x"}]}`,
	} {
		f := customFile{}
		err := strictJSON([]byte(body), &f)
		if err == nil {
			err = f.check()
		}
		if err == nil {
			t.Errorf("%s was accepted", name)
		}
	}
	dir := t.TempDir()
	write(t, dir, "m.json", `{"routes":[
	 {"path":"/page","headers":{"content-type":"text/html"},"body":"<p>{{query.q}}</p>"},
	 {"path":"/h","headers":{"X-Missing":"{{body.nope}}","X-N":"{{query.n}}"},"body":{"ok":true}},
	 {"method":"POST","path":"/n","when":{"present":["body.x"]},"body":"present"},
	 {"method":"POST","path":"/n","body":"absent"},
	 {"path":"/f","fault":{"type":"http_error","status":[503],"max_hits":1},"body":{"ok":true}}]}`)
	set, err := Open(Options{ProjectDir: dir, Services: []ServiceConfig{{Name: "m", File: "m.json"}}, Advanced: func() bool { return true }, Warn: func(_, m string) { t.Error(m) }})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(set.Close)
	r := &rig{t: t, set: set}
	if out := r.do("m", "GET", "/page?q=%3Cscript%3E", ""); strings.Contains(out.Raw, "<script>") {
		t.Errorf("a lower-case Content-Type skipped escaping: %s", out.Raw)
	}
	if out := r.do("m", "GET", "/h", ""); out.Header.Get("X-Missing") != "" || strings.Contains(out.Header.Get("X-Missing"), "nil") {
		t.Errorf("missing value: %q", out.Header.Get("X-Missing"))
	}
	if out := r.do("m", "POST", "/n", `{"x":null}`); out.Raw != "present" {
		t.Errorf("a null field is present: %s", out.Raw)
	}
	if out := r.do("m", "POST", "/n", `{}`); out.Raw != "absent" {
		t.Errorf("%s", out.Raw)
	}
	r.must(r.do("m", "GET", "/f", ""), 503)
	r.must(r.do("m", "GET", "/f", ""), 200)
	// Clearing the tool's faults neither removes nor re-arms a file's spent fault.
	if err := set.ClearFaults("m", ""); err != nil {
		t.Fatal(err)
	}
	r.must(r.do("m", "GET", "/f", ""), 200)
}

func openRecordedMock(t *testing.T, sc *replaytest.Scenario) (*rig, *FromRecordingResult) {
	t.Helper()
	dir := t.TempDir()
	saveScenario(t, dir, sc)
	res, err := FromRecording(FromRecordingInput{Dir: dir, Scenario: sc.Name, Name: "shop"})
	if err != nil {
		t.Fatal(err)
	}
	set, err := Open(Options{ProjectDir: dir, Services: []ServiceConfig{{Name: "shop", File: res.File}}, Warn: func(_, m string) { t.Error(m) }})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(set.Close)
	return &rig{t: t, set: set}, res
}

func TestFromRecordingTwoFields(t *testing.T) {
	sc := &replaytest.Scenario{Name: "rec", Version: replaytest.ScenarioVersion, Blobs: map[string]string{}}
	cases := []struct {
		body  string
		price float64
	}{
		{`{"plan":"basic","period":"month"}`, 5},
		{`{"plan":"basic","period":"year"}`, 50},
		{`{"plan":"pro","period":"month"}`, 19},
		{`{"plan":"pro","period":"year"}`, 190},
	}
	for _, c := range cases {
		rec(sc, weather, "POST", "/v1/price", "", c.body, 200, nil, string(jsonBytes(map[string]float64{"price": c.price})))
	}
	r, _ := openRecordedMock(t, sc)
	// Ask in reverse order so a sequence cannot pass.
	for i := len(cases) - 1; i >= 0; i-- {
		c := cases[i]
		if got := r.must(r.do("shop", "POST", "/v1/price", c.body), 200); got["price"] != c.price {
			t.Errorf("%s: got %v, want price %v", c.body, got, c.price)
		}
	}
	r.must(r.do("shop", "POST", "/v1/price", `{"plan":"basic","period":"week"}`), 501)
}

func TestFromRecordingNestedEcho(t *testing.T) {
	sc := &replaytest.Scenario{Name: "rec", Version: replaytest.ScenarioVersion, Blobs: map[string]string{}}
	rec(sc, weather, "POST", "/v1/order", "", `{"customer":{"name":"Zed Quinn","ref":"CUST-0042"},"qty":12345}`, 200, nil, `{"name":"Zed Quinn","ref":"CUST-0042","qty":12345,"text":"12345"}`)
	rec(sc, weather, "POST", "/v1/small", "", `{"qty":123}`, 200, nil, `{"qty":123}`)
	r, _ := openRecordedMock(t, sc)
	got := r.must(r.do("shop", "POST", "/v1/order", `{"customer":{"name":"Ada Lee","ref":"CUST-0077"},"qty":67890}`), 200)
	if got["name"] != "Ada Lee" || got["ref"] != "CUST-0077" || got["qty"] != 67890.0 || got["text"] != "12345" {
		t.Error(got)
	}
	if got := r.must(r.do("shop", "POST", "/v1/small", `{"qty":456}`), 200); got["qty"] != 123.0 {
		t.Error(got)
	}
}

func TestFromRecordingHeaderGuess(t *testing.T) {
	sc := &replaytest.Scenario{Name: "rec", Version: replaytest.ScenarioVersion, Blobs: map[string]string{}}
	rec(sc, weather, "GET", "/v1/greeting", "", "", 200, nil, `{"hello":"Hello"}`)
	rec(sc, weather, "GET", "/v1/greeting", "", "", 200, nil, `{"hello":"Bonjour"}`)
	_, res := openRecordedMock(t, sc)
	g := strings.Join(res.Guesses, "\n")
	if !strings.Contains(g, "may depend on request headers, which recordings do not keep") || !strings.Contains(g, "when.header by hand") {
		t.Errorf("guesses: %v", res.Guesses)
	}
}

func TestFromRecordingPairLimit(t *testing.T) {
	sc := &replaytest.Scenario{Name: "rec", Version: replaytest.ScenarioVersion, Blobs: map[string]string{}}
	// Ten constant fields plus the optional query field and the body field.
	common := "a=1&b=1&c=1&d=1&e=1&f=1&g=1&h=1&i=1&j=1"
	for _, path := range []string{"/twelve", "/thirteen"} {
		query := common
		if path == "/thirteen" {
			query += "&k=1"
		}
		rec(sc, weather, "POST", path, query, `{"plan":"basic"}`, 200, nil, `{"price":5}`)
		rec(sc, weather, "POST", path, query, `{"plan":"pro"}`, 200, nil, `{"price":19}`)
		rec(sc, weather, "POST", path, query+"&annual=yes", `{"plan":"pro"}`, 200, nil, `{"price":190}`)
	}
	r, _ := openRecordedMock(t, sc)
	if got := r.must(r.do("shop", "POST", "/twelve?annual=yes", `{"plan":"pro"}`), 200); got["price"] != 190.0 {
		t.Error(got)
	}
	r.must(r.do("shop", "POST", "/twelve?annual=yes", `{"plan":"basic"}`), 501)
	if got := r.must(r.do("shop", "POST", "/thirteen?annual=yes", `{"plan":"pro"}`), 200); got["price"] != 5.0 {
		t.Errorf("expected recorded order above the pair limit, got %v", got)
	}
}

func TestFromRecordingEchoPaths(t *testing.T) {
	req := requestFields(`{"z":"same","longName":"same","a":{"b":{"c":{"qty":1234,"d":{"x":"deep"}}},"x":"same"},"bad.key":{"x":"invalid"},"list":[{"x":"array"}]}`)
	response := []any{"same", json.Number("1234"), json.Number("1234.0"), "deep", "invalid", "array"}
	got := templateEchoes(response, req)
	if s := string(jsonBytes(got)); s != `["{{body.longName}}","{{body.a.b.c.qty}}",1234.0,"deep","invalid","array"]` {
		t.Error(s)
	}
}

func TestFromRecordingJSONScalars(t *testing.T) {
	sc := &replaytest.Scenario{Name: "rec", Version: replaytest.ScenarioVersion, Blobs: map[string]string{}}
	bodies := []string{`"ready"`, `42`, `false`, `null`, `"{{body.foo}}"`}
	const ct = "application/vnd.shop+json"
	for i, b := range bodies {
		rec(sc, weather, "GET", fmt.Sprintf("/scalar%d", i), "", "", 200, map[string]string{"Content-Type": ct, "Etag": "v1"}, b)
	}
	rec(sc, weather, "GET", "/untyped", "", "", 200, map[string]string{}, `"ready"`)
	r, res := openRecordedMock(t, sc)
	if out := r.do("shop", "GET", "/untyped", ""); out.Raw != `"ready"` || out.Header.Get("Content-Type") != "application/json" || !strings.Contains(strings.Join(res.Guesses, " "), "/untyped: no Content-Type") {
		t.Errorf("untyped scalar: %+v, guesses %v", out, res.Guesses)
	}
	for i, b := range bodies {
		out := r.do("shop", "GET", fmt.Sprintf("/scalar%d", i), "")
		if out.Code != 200 || out.Raw != b || out.Header.Get("Content-Type") != ct || out.Header.Get("Etag") != "v1" {
			t.Errorf("want %s, got %+v", b, out)
		}
	}
}

func TestFromRecordingBodyConditions(t *testing.T) {
	sc := &replaytest.Scenario{Name: "rec", Version: replaytest.ScenarioVersion, Blobs: map[string]string{}}
	cases := map[string][]string{
		"/null":    {`{"x":null}`, `{}`},
		"/account": {`{"account":9007199254740992}`, `{"account":9007199254740993}`},
	}
	for path, bodies := range cases {
		for i, b := range bodies {
			rec(sc, weather, "POST", path, "", b, 200+i, nil, `{}`)
		}
	}
	r, res := openRecordedMock(t, sc)
	for path, bodies := range cases {
		t.Run(path[1:], func(t *testing.T) {
			client := &rig{t: t, set: r.set}
			for i := 1; i >= 0; i-- {
				client.must(client.do("shop", "POST", path, bodies[i]), 200+i)
			}
			client.must(client.do("shop", "POST", path, `{"account":1,"x":"null"}`), 501)
		})
	}
	if res.Routes != 4 || !strings.Contains(strings.Join(res.Guesses, "\n"), "2 recorded values of body.account") {
		t.Error(res)
	}
}

func TestFromRecordingCandidates(t *testing.T) {
	for _, tc := range []struct {
		name, body, query string
		decide            bool
	}{
		{"object", `{"x":{}}`, "", false}, {"array", `{"x":[]}`, "", false}, {"repeated", "", "x=a&x=b", false},
		{"format", "", "format=a", true}, {"paid", "", "paid=a", true}, {"createdAt", "", "createdAt=a", false}, {"user_id", "", "user_id=a", false},
		{"nonceField", "", "myNONCEkey=a", false}, {"marker", "", "x=[REDACTED]", false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			sc := &replaytest.Scenario{Name: "rec", Version: replaytest.ScenarioVersion, Blobs: map[string]string{}}
			q, b := "", `{"x":1}`
			if tc.query != "" {
				k, _, _ := strings.Cut(tc.query, "=")
				q, b = k+"=other", ""
			}
			rec(sc, weather, "POST", "/choose", tc.query, tc.body, 200, nil, `{}`)
			rec(sc, weather, "POST", "/choose", q, b, 201, nil, `{}`)
			r, res := openRecordedMock(t, sc)
			if tc.decide {
				r.must(r.do("shop", "POST", "/choose?"+q, b), 201)
			} else if res.Routes != 1 || !strings.Contains(strings.Join(res.Guesses, " "), "recorded order") {
				t.Error(res)
			}
		})
	}
}

func TestFromRecordingManyToOne(t *testing.T) {
	sc := &replaytest.Scenario{Name: "rec", Version: replaytest.ScenarioVersion, Blobs: map[string]string{}}
	queries := []string{"a=1&b=x", "a=1&b=y", "a=2&b=x", "a=1&b=x"}
	for i, q := range queries {
		status := 200
		if i == 0 || i == 3 {
			status = 201
		}
		rec(sc, weather, "GET", "/pair", q, "", status, nil, `{}`)
		rec(sc, weather, "GET", "/single", fmt.Sprintf("mode=%d", i%3), "", status, nil, `{}`)
		rec(sc, weather, "GET", "/unique", fmt.Sprintf("mode=%d", i), "", status, nil, `{}`)
	}
	r, res := openRecordedMock(t, sc)
	for i := 2; i >= 0; i-- {
		status := 200
		if i == 0 {
			status = 201
		}
		r.must(r.do("shop", "GET", "/pair?"+queries[i], ""), status)
		r.must(r.do("shop", "GET", fmt.Sprintf("/single?mode=%d", i), ""), status)
	}
	r.must(r.do("shop", "GET", "/pair?a=2&b=y", ""), 501)
	r.must(r.do("shop", "GET", "/single?mode=4", ""), 501)
	g := strings.Join(res.Guesses, "\n")
	for _, s := range []string{"3 recorded combinations of query.a and query.b", "3 recorded values of query.mode", "/unique: 2 different answers come in recorded order"} {
		if !strings.Contains(g, s) {
			t.Errorf("missing %s in %s", s, g)
		}
	}
}

func TestFromRecordingEchoGuesses(t *testing.T) {
	sc := &replaytest.Scenario{Name: "rec", Version: replaytest.ScenarioVersion, Blobs: map[string]string{}}
	for _, q := range []string{"mode=a", "mode=b"} {
		rec(sc, weather, "POST", "/echo", q, `{"customer":{"name":"Ada Lee"},"qty":9007199254740993,"field":"[REDACTED]"}`, 200, nil, `{"a":["Ada Lee",9007199254740993,"[REDACTED]"],"mode":"`+q+`"}`)
	}
	r, res := openRecordedMock(t, sc)
	if strings.Count(strings.Join(res.Guesses, "\n"), "POST /echo: response values equal to the request's body.customer.name, body.qty were made placeholders") != 2 {
		t.Error(res.Guesses)
	}
	out := r.do("shop", "POST", "/echo?mode=b", `{"customer":{"name":"New Name"},"qty":1234,"field":"other"}`)
	if !strings.Contains(out.Raw, `["New Name",1234,"[REDACTED]"]`) {
		t.Error(out.Raw)
	}
}

func TestCustomMockRouteValidation(t *testing.T) {
	for _, tc := range []struct{ want, doc string }{
		{"also hit", `{"routes":[{"path":"/teams/:team/users/me","fault":{"type":"lost_response"}},{"path":"/teams/acme/users/:id"}]}`},
		{"collections.items", `{"collections":{"items":{"path":"/items"}},"routes":[{"path":"/items/:id","fault":{"type":"lost_response"}}]}`},
		{"collections.items", `{"collections":{"items":{"path":"/items"}},"routes":[{"method":"POST","path":"/{name}","fault":{"type":"lost_response"}}]}`},
		{"Set-Cookie", `{"routes":[{"path":"/","headers":{"Set-Cookie":"a=b"}}]}`},
		{"Refresh", `{"routes":[{"path":"/","responses":[{"headers":{"Refresh":"1"}}]}]}`},
		{"typo", `{"routes":[{"path":"/:id","when":{"path":{"typo":"x"}}}]}`},
	} {
		var f customFile
		if err := strictJSON([]byte(tc.doc), &f); err != nil {
			t.Fatal(err)
		}
		if err := f.check(); err == nil || !strings.Contains(err.Error(), tc.want) {
			t.Errorf("want %s for %s, got %v", tc.want, tc.doc, err)
		}
	}
	var f customFile
	for i := range 21 {
		f.Routes = append(f.Routes, customRoute{Path: fmt.Sprintf("/p%d", i), Fault: &FaultSpec{Type: "lost_response"}})
	}
	if err := f.check(); err == nil || !strings.Contains(err.Error(), "20") {
		t.Errorf("21 faults: %v", err)
	}
}

func TestCustomMockEmbeddedEmpty(t *testing.T) {
	q := &Req{Form: map[string]any{"x": "", "y": "end"}}
	if got := new(custom).fill(q, "{{body.x}}-{{body.y}}"); got != "-end" {
		t.Errorf("got %q", got)
	}
}

func TestFromRecordingExclusiveCreate(t *testing.T) {
	dir := t.TempDir()
	start := make(chan struct{})
	results := make(chan error, 8)
	for range cap(results) {
		go func() {
			<-start
			results <- writeConfined(dir, "mock.json", []byte("first"), false)
		}()
	}
	close(start)
	successes := 0
	for range cap(results) {
		if err := <-results; err == nil {
			successes++
		} else if !errors.Is(err, os.ErrExist) {
			t.Errorf("expected exclusive creation error, got %v", err)
		}
	}
	if successes != 1 {
		t.Errorf("%d writers succeeded", successes)
	}
	if err := writeConfined(dir, "mock.json", []byte("second"), true); err != nil {
		t.Fatal(err)
	}
	if b, err := os.ReadFile(filepath.Join(dir, "mock.json")); err != nil || string(b) != "second" {
		t.Errorf("overwrite: %s %v", b, err)
	}
}

func TestFaultOperationsWaitForRouteReload(t *testing.T) {
	dir := t.TempDir()
	write(t, dir, "m.json", `{"routes":[{"path":"/"}]}`)
	set, err := Open(Options{ProjectDir: dir, NoListen: true, Services: []ServiceConfig{{Name: "m", File: "m.json"}}})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(set.Close)
	srv := set.Server("m")
	for name, op := range map[string]func() error{
		"list":  func() error { set.Faults(); return nil },
		"clear": func() error { return set.ClearFaults("m", "") },
	} {
		t.Run(name, func(t *testing.T) {
			srv.mu.Lock()
			started, done := make(chan struct{}), make(chan error, 1)
			go func() {
				close(started)
				done <- op()
			}()
			<-started
			select {
			case err := <-done:
				srv.mu.Unlock()
				t.Fatalf("finished during reload: %v", err)
			case <-time.After(25 * time.Millisecond):
				srv.mu.Unlock()
			}
			select {
			case err := <-done:
				if err != nil {
					t.Fatal(err)
				}
			case <-time.After(2 * time.Second):
				t.Fatal("blocked after reload")
			}
		})
	}
}

// A file's number matches a request's number by value, and a 64-bit one exactly.
func TestCustomMockNumbersMatchByValue(t *testing.T) {
	dir := t.TempDir()
	write(t, dir, "m.json", `{"routes":[{"method":"POST","path":"/q","when":{"body":{"qty":1.0,"acct":9007199254740993}},"body":"hit"},
	 {"method":"POST","path":"/q","body":"miss"}]}`)
	set, err := Open(Options{ProjectDir: dir, Services: []ServiceConfig{{Name: "m", File: "m.json"}}, Warn: func(_, m string) { t.Error(m) }})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(set.Close)
	r := &rig{t: t, set: set}
	if out := r.do("m", "POST", "/q", `{"qty":1,"acct":9007199254740993}`); out.Raw != "hit" {
		t.Errorf("1 against 1.0: %s", out.Raw)
	}
	if out := r.do("m", "POST", "/q", `{"qty":1,"acct":9007199254740992}`); out.Raw != "miss" {
		t.Errorf("a different 64-bit id matched: %s", out.Raw)
	}
}

// A token in a flow's path is redacted before any segment can become a
// condition, and an email next to an escape sequence keeps the JSON valid.
func TestFromRecordingFlowPathsAreRedacted(t *testing.T) {
	dir := t.TempDir()
	jwt := "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJhbGljZSJ9.c2lnbmF0dXJlLXZhbHVl"
	rec := &proxy.FlowRecording{Name: "f", Calls: []proxy.FlowCall{
		{Seq: 1, Kind: "call", Method: "GET", URL: "/api/share/" + jwt, Status: 200, ContentType: "application/json", Body: `{"n":1}`},
		{Seq: 2, Kind: "call", Method: "GET", URL: "/api/share/" + jwt[:len(jwt)-2] + "xx", Status: 200, ContentType: "application/json", Body: `{"n":2}`},
		{Seq: 3, Kind: "call", Method: "GET", URL: "/api/note", Status: 200, ContentType: "application/json", Body: `{"text":"line\nalice@corp.test"}`},
	}}
	if _, _, err := flowhistory.Save(dir, &flowhistory.Saved{Recording: rec}); err != nil {
		t.Fatal(err)
	}
	res, err := FromRecording(FromRecordingInput{Dir: dir, Flow: "f", Name: "share"})
	if err != nil {
		t.Fatal(err)
	}
	raw, _ := os.ReadFile(filepath.Join(dir, res.File))
	if strings.Contains(string(raw), "eyJ") || strings.Contains(string(raw), "alice@") {
		t.Errorf("a token or email reached the file: %s", raw)
	}
	var f customFile
	if err := strictJSON(raw, &f); err != nil {
		t.Fatal(err)
	}
}

func TestFromRecordingLongPathTokensNeverDecide(t *testing.T) {
	dir := t.TempDir()
	tok1, tok2 := "Zk3mQ9xPq2Lw7Rt5Yb8Nc4Vd6Hf1Gj0K", "Ab9cD8eF7gH6iJ5kL4mN3oP2qR1sT0uV"
	rec := &proxy.FlowRecording{Name: "f", Calls: []proxy.FlowCall{
		{Seq: 1, Kind: "call", Method: "GET", URL: "/api/files/" + tok1, Status: 200, ContentType: "application/json", Body: `{"n":1}`},
		{Seq: 2, Kind: "call", Method: "GET", URL: "/api/files/" + tok2, Status: 200, ContentType: "application/json", Body: `{"n":2}`},
	}}
	if _, _, err := flowhistory.Save(dir, &flowhistory.Saved{Recording: rec}); err != nil {
		t.Fatal(err)
	}
	res, err := FromRecording(FromRecordingInput{Dir: dir, Flow: "f", Name: "files"})
	if err != nil {
		t.Fatal(err)
	}
	raw, _ := os.ReadFile(filepath.Join(dir, res.File))
	if strings.Contains(string(raw), tok1) || strings.Contains(string(raw), tok2) {
		t.Errorf("a path token became a condition: %s", raw)
	}
}
