package mocks

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/standardbeagle/agnt/internal/flowhistory"
	"github.com/standardbeagle/agnt/internal/proxy"
	"github.com/standardbeagle/agnt/internal/testutil/wait"
)

// End to end: an API is called through agnt's proxy while a flow recording
// runs; the saved recording becomes a mock; the mock gives the app the same
// answers the API gave.
func TestFromRecordingThroughTheProxy(t *testing.T) {
	api := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch {
		case r.URL.Path == "/api/rates" && r.URL.Query().Get("cur") == "EUR":
			io.WriteString(w, `{"rate":0.92}`)
		case r.URL.Path == "/api/rates":
			io.WriteString(w, `{"rate":1}`)
		case r.URL.Path == "/api/orders/ord12345a":
			io.WriteString(w, `{"status":"shipped","contact":"dana@shop.test"}`)
		case strings.HasPrefix(r.URL.Path, "/api/orders/"):
			io.WriteString(w, `{"status":"packing"}`)
		case r.URL.Path == "/api/orders" && r.Method == "POST":
			b, _ := io.ReadAll(r.Body)
			w.WriteHeader(201)
			io.WriteString(w, `{"created":true,"echo":`+string(b)+`}`)
		default:
			http.NotFound(w, r)
		}
	}))
	t.Cleanup(api.Close)
	ps, err := proxy.NewProxyServer(proxy.ProxyConfig{ID: "rec-e2e", TargetURL: api.URL, ListenPort: 0})
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	t.Cleanup(cancel)
	if err := ps.Start(ctx); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { ps.Stop(context.Background()) })
	base := "http://" + ps.ListenAddr

	type call struct{ method, path, body string }
	calls := []call{{"GET", "/api/rates?cur=USD", ""}, {"GET", "/api/rates?cur=EUR", ""},
		{"GET", "/api/orders/ord12345a", ""}, {"GET", "/api/orders/ord67890b", ""}, {"POST", "/api/orders", `{"sku":"mug-0042","qty":2}`}}
	do := func(c call) (int, string) {
		t.Helper()
		var body io.Reader
		if c.body != "" {
			body = strings.NewReader(c.body)
		}
		req, _ := http.NewRequest(c.method, base+c.path, body)
		req.Header.Set("Sec-Fetch-Dest", "empty") // a fetch from the page
		if c.body != "" {
			req.Header.Set("Content-Type", "application/json")
		}
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer resp.Body.Close()
		b, _ := io.ReadAll(resp.Body)
		return resp.StatusCode, string(b)
	}
	wait.Until(t, "proxy HTTP response", func() bool {
		if resp, err := http.Get(base + "/api/rates"); err == nil {
			resp.Body.Close()
			return true
		}
		return false
	}, wait.Within(5*time.Second))
	if err := ps.StartFlow("orders"); err != nil {
		t.Fatal(err)
	}
	type answer struct {
		code int
		body string
	}
	live := map[call]answer{}
	for _, c := range calls {
		code, body := do(c)
		live[c] = answer{code, body}
	}
	rec, err := ps.StopFlow()
	if err != nil {
		t.Fatal(err)
	}
	dir := t.TempDir()
	if _, _, err := flowhistory.Save(dir, &flowhistory.Saved{Recording: rec}); err != nil {
		t.Fatal(err)
	}
	res, err := FromRecording(FromRecordingInput{Dir: dir, Flow: "orders", Name: "shop"})
	if err != nil {
		t.Fatal(err)
	}
	if res.Origin != "app" || len(res.Left) != 0 {
		t.Fatalf("%+v", res)
	}
	set, err := Open(Options{ProjectDir: dir, Services: []ServiceConfig{{Name: "shop", File: res.File}}, Warn: func(_, m string) { t.Error(m) }})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(set.Close)
	r := &rig{t: t, set: set}
	for _, c := range calls {
		out := r.do("shop", c.method, c.path, c.body)
		want := live[c]
		got := out.Raw
		// The recorded contact address is replaced with a synthetic one.
		want.body = strings.ReplaceAll(want.body, "dana@shop.test", "user1@example.com")
		if out.Code != want.code || !sameJSON(got, want.body) {
			t.Errorf("%s %s: mock %d %s, API %d %s", c.method, c.path, out.Code, got, want.code, want.body)
		}
	}
	// Each order answers as it did (a flow keeps the ids); one never
	// recorded is refused, and the result says so.
	if out := r.do("shop", "GET", "/api/orders/zz99999z", ""); out.Code != 501 {
		t.Errorf("an id never recorded: %d %s", out.Code, out.Raw)
	}
	if !strings.Contains(strings.Join(res.Guesses, "\n"), "answers only the 2 recorded id values") {
		t.Errorf("guesses: %v", res.Guesses)
	}
	// A posted value comes back as the request sent it.
	if out := r.do("shop", "POST", "/api/orders", `{"sku":"cup-0007","qty":1}`); !strings.Contains(out.Raw, `"sku":"cup-0007"`) {
		t.Errorf("echo: %s", out.Raw)
	}
}

func sameJSON(a, b string) bool {
	var x, y any
	if json.Unmarshal([]byte(a), &x) != nil || json.Unmarshal([]byte(b), &y) != nil {
		return a == b
	}
	return string(jsonBytes(x)) == string(jsonBytes(y))
}
