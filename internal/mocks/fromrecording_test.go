package mocks

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"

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
		`{"id":"al_1","place":"Leeds-001","notify":"ann@corp.test","access_token":"tok_live_123","note":"use {{name}} here"}`)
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
	out := r.do("weather", "POST", "/v1/alerts", `{"place":"York-002","email":"x@example.com"}`)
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
