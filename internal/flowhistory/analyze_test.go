package flowhistory

import (
	"bytes"
	"compress/gzip"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"

	"github.com/standardbeagle/agnt/internal/proxy"
)

func TestPrivateRedactedFlow(t *testing.T) {
	dir := t.TempDir()
	if err := os.MkdirAll(Dir(dir), 0700); err != nil {
		t.Fatal(err)
	}
	old := filepath.Join(Dir(dir), "sample.json.tmp")
	if err := os.WriteFile(old, []byte("untouched"), 0600); err != nil {
		t.Fatal(err)
	}
	c := proxy.FlowCall{URL: "/path?code=private", Page: "/?token=private", RequestBody: "password=private", Body: `{"password":"private"}`}
	path, _, err := Save(dir, &Saved{Recording: &proxy.FlowRecording{Name: "sample", Calls: []proxy.FlowCall{c}}})
	if err != nil {
		t.Fatal(err)
	}
	data, err := os.ReadFile(path)
	if err != nil || bytes.Contains(data, []byte("private")) || !bytes.Contains(data, []byte("[redacted:field]")) {
		t.Fatalf("flow not redacted: %v", err)
	}
	if data, err := os.ReadFile(old); err != nil || string(data) != "untouched" {
		t.Fatalf("fixed temp path changed: %v", err)
	}
	if fi, err := os.Stat(path); err != nil || runtime.GOOS != "windows" && fi.Mode().Perm() != 0600 {
		t.Fatalf("flow permissions: %v %v", fi, err)
	}
}

// builder makes a recording with monotonically increasing start times.
type builder struct {
	t0  time.Time
	off time.Duration
	rec proxy.FlowRecording
}

func newBuilder() *builder {
	t0 := time.Date(2026, 12, 9, 10, 0, 0, 0, time.UTC)
	return &builder{t0: t0, rec: proxy.FlowRecording{Name: "t", Start: t0}}
}

func (b *builder) nav(url string) *builder {
	b.off += 10 * time.Millisecond
	b.rec.Calls = append(b.rec.Calls, proxy.FlowCall{Seq: len(b.rec.Calls), Kind: proxy.FlowKindNavigation, Method: "GET", URL: url, Page: url, Start: b.t0.Add(b.off), Duration: 5 * time.Millisecond, Status: 200})
	return b
}

// get adds a finished call; each starts after the previous one ended.
func (b *builder) get(page, url, body string) *builder {
	return b.call("GET", page, url, body, 200)
}

func (b *builder) call(method, page, url, body string, status int) *builder {
	b.off += 20 * time.Millisecond
	b.rec.Calls = append(b.rec.Calls, proxy.FlowCall{Seq: len(b.rec.Calls), Kind: proxy.FlowKindCall, Method: method, URL: url, Page: page, Start: b.t0.Add(b.off), Duration: 10 * time.Millisecond, Status: status, ContentType: "application/json", Body: body, Size: int64(len(body))})
	return b
}

func kinds(r *Report) map[string]int {
	m := map[string]int{}
	for _, f := range r.Findings {
		m[f.Kind]++
	}
	return m
}

func only(t *testing.T, r *Report, kind string) Finding {
	t.Helper()
	var hit []Finding
	for _, f := range r.Findings {
		if f.Kind == kind {
			hit = append(hit, f)
		}
	}
	if len(hit) != 1 {
		t.Fatalf("want exactly one %s finding, got %d: %+v", kind, len(hit), r.Findings)
	}
	return hit[0]
}

const list3 = `{"items":[{"id":1,"name":"a"},{"id":2,"name":"b"},{"id":3,"name":"c"}]}`

// ---------------------------------------------------------------- duplicates

func TestDuplicate_SamePageIdenticalBody(t *testing.T) {
	b := newBuilder().nav("/shop").
		get("/shop", "/api/me", `{"user":"ann","plan":"pro"}`).
		get("/shop", "/api/me", `{"user":"ann","plan":"pro"}`).
		get("/shop", "/api/me", `{"user":"ann","plan":"pro"}`)
	r := Analyze(&b.rec, nil)
	f := only(t, r, KindDuplicate)
	if f.Severity != "warning" || f.Count != 3 || f.Avoidable != 2 {
		t.Fatalf("got %+v", f)
	}
	if f.WastedMs != 20 || f.WastedBytes != 2*int64(len(`{"user":"ann","plan":"pro"}`)) {
		t.Fatalf("waste: %d ms %d bytes", f.WastedMs, f.WastedBytes)
	}
}

// Near miss: same URL, body changed between calls — fresh data, not waste.
func TestDuplicate_NearMiss_DifferentBody(t *testing.T) {
	b := newBuilder().nav("/shop").
		get("/shop", "/api/stock", `{"left":4,"sku":"x"}`).
		get("/shop", "/api/stock", `{"left":3,"sku":"x"}`)
	if k := kinds(Analyze(&b.rec, nil)); k[KindDuplicate] != 0 {
		t.Fatalf("different bodies flagged as duplicate: %v", k)
	}
}

// Near miss: identical POSTs are never flagged (unsafe method may be intended).
func TestDuplicate_NearMiss_UnsafeMethod(t *testing.T) {
	b := newBuilder().nav("/shop").
		call("POST", "/shop", "/api/track", `{"ok":true,"n":1}`, 200).
		call("POST", "/shop", "/api/track", `{"ok":true,"n":1}`, 200)
	if k := kinds(Analyze(&b.rec, nil)); k[KindDuplicate] != 0 {
		t.Fatalf("POST flagged: %v", k)
	}
}

func TestDuplicate_AcrossPagesIsInfo(t *testing.T) {
	b := newBuilder().
		nav("/a").get("/a", "/api/me", `{"user":"ann","plan":"pro"}`).
		nav("/b").get("/b", "/api/me", `{"user":"ann","plan":"pro"}`)
	r := Analyze(&b.rec, nil)
	f := only(t, r, KindDuplicate)
	if f.Severity != "info" || len(r.Pages) != 2 {
		t.Fatalf("got %+v pages=%v", f, r.Pages)
	}
}

// ---------------------------------------------------------------- N+1

func TestNPlusOne_IDsFromList(t *testing.T) {
	b := newBuilder().nav("/orders").
		get("/orders", "/api/orders", list3).
		get("/orders", "/api/orders/1", `{"id":1,"name":"a","total":5}`).
		get("/orders", "/api/orders/2", `{"id":2,"name":"b","total":6}`).
		get("/orders", "/api/orders/3", `{"id":3,"name":"c","total":7}`)
	r := Analyze(&b.rec, nil)
	f := only(t, r, KindNPlusOne)
	if f.Count != 3 || f.Template != "GET /api/orders/{id}" {
		t.Fatalf("got %+v", f)
	}
	// Each started after the previous finished.
	if !strings.Contains(strings.Join(f.Evidence, "\n"), "2 of them started only after") {
		t.Fatalf("serial evidence missing: %v", f.Evidence)
	}
	if k := kinds(r); k[KindComputable] != 0 {
		t.Fatalf("per-item calls double-reported as computable: %v", k)
	}
}

// Near miss: the per-item ids are not the list's ids.
func TestNPlusOne_NearMiss_IDsNotFromList(t *testing.T) {
	b := newBuilder().nav("/orders").
		get("/orders", "/api/orders", list3).
		get("/orders", "/api/orders/7", `{"id":7}`).
		get("/orders", "/api/orders/8", `{"id":8}`).
		get("/orders", "/api/orders/9", `{"id":9}`)
	if k := kinds(Analyze(&b.rec, nil)); k[KindNPlusOne] != 0 {
		t.Fatalf("unrelated ids flagged as N+1: %v", k)
	}
}

// Near miss: only NPlusOneMin-1 per-item calls.
func TestNPlusOne_NearMiss_BelowThreshold(t *testing.T) {
	b := newBuilder().nav("/orders").
		get("/orders", "/api/orders", list3).
		get("/orders", "/api/orders/1", `{"id":1,"x":true}`).
		get("/orders", "/api/orders/2", `{"id":2,"x":true}`)
	if k := kinds(Analyze(&b.rec, nil)); k[KindNPlusOne] != 0 {
		t.Fatalf("2 calls flagged as N+1: %v", k)
	}
}

// Near miss: the per-item calls are on another page (a list → detail
// navigation is normal).
func TestNPlusOne_NearMiss_OtherPage(t *testing.T) {
	b := newBuilder().nav("/orders").
		get("/orders", "/api/orders", list3).
		nav("/orders/1").get("/orders/1", "/api/orders/1", `{"id":1,"q":1}`).
		nav("/orders/2").get("/orders/2", "/api/orders/2", `{"id":2,"q":1}`).
		nav("/orders/3").get("/orders/3", "/api/orders/3", `{"id":3,"q":1}`)
	if k := kinds(Analyze(&b.rec, nil)); k[KindNPlusOne] != 0 {
		t.Fatalf("cross-page detail loads flagged: %v", k)
	}
}

// ---------------------------------------------------------------- computable

func TestComputable_Subtree(t *testing.T) {
	b := newBuilder().nav("/cart").
		get("/cart", "/api/cart", `{"owner":{"id":9,"name":"ann"},"items":[]}`).
		get("/cart", "/api/users/9", `{"name":"ann","id":9}`)
	f := only(t, Analyze(&b.rec, nil), KindComputable)
	if !strings.Contains(strings.Join(f.Evidence, " "), "the object at owner") {
		t.Fatalf("evidence: %v", f.Evidence)
	}
}

// Near miss: a 1-key object matches by coincidence too easily.
func TestComputable_NearMiss_OneKeySubtree(t *testing.T) {
	b := newBuilder().nav("/cart").
		get("/cart", "/api/cart", `{"owner":{"id":9},"items":[]}`).
		get("/cart", "/api/users/9", `{"id":9}`)
	if k := kinds(Analyze(&b.rec, nil)); k[KindComputable] != 0 {
		t.Fatalf("1-key subtree flagged: %v", k)
	}
}

func TestComputable_AggregateSum(t *testing.T) {
	b := newBuilder().nav("/cart").
		get("/cart", "/api/cart", `{"items":[{"sku":"a","qty":2},{"sku":"b","qty":3}]}`).
		get("/cart", "/api/cart/count", `{"count":5}`)
	f := only(t, Analyze(&b.rec, nil), KindComputable)
	if !strings.Contains(strings.Join(f.Evidence, " "), "the sum of items[].qty") {
		t.Fatalf("evidence: %v", f.Evidence)
	}
}

func TestComputable_AggregateLength(t *testing.T) {
	b := newBuilder().nav("/cart").
		get("/cart", "/api/cart", `{"items":[{"sku":"a","qty":7},{"sku":"b","qty":7},{"sku":"c","qty":7}]}`).
		get("/cart", "/api/cart/lines", `3`)
	f := only(t, Analyze(&b.rec, nil), KindComputable)
	if !strings.Contains(strings.Join(f.Evidence, " "), "the length of items[]") {
		t.Fatalf("evidence: %v", f.Evidence)
	}
}

// Near miss: a value of 1 is too common to attribute.
func TestComputable_NearMiss_ValueOne(t *testing.T) {
	b := newBuilder().nav("/cart").
		get("/cart", "/api/cart", `{"items":[{"qty":1},{"qty":0}]}`).
		get("/cart", "/api/cart/count", `{"count":1}`)
	if k := kinds(Analyze(&b.rec, nil)); k[KindComputable] != 0 {
		t.Fatalf("value 1 flagged: %v", k)
	}
}

// Near miss: a 1-element array is below AggregateMinItems.
func TestComputable_NearMiss_SingleItemArray(t *testing.T) {
	b := newBuilder().nav("/cart").
		get("/cart", "/api/cart", `{"items":[{"qty":4}]}`).
		get("/cart", "/api/cart/count", `{"count":4}`)
	if k := kinds(Analyze(&b.rec, nil)); k[KindComputable] != 0 {
		t.Fatalf("1-element sum flagged: %v", k)
	}
}

// Near miss: the earlier response finished after the later call started — the
// page did not have it yet.
func TestComputable_NearMiss_NotYetAvailable(t *testing.T) {
	b := newBuilder().nav("/cart").
		get("/cart", "/api/cart", `{"items":[{"qty":2},{"qty":3}]}`).
		get("/cart", "/api/cart/count", `{"count":5}`)
	b.rec.Calls[1].Duration = time.Second // still in flight when count starts
	if k := kinds(Analyze(&b.rec, nil)); k[KindComputable] != 0 {
		t.Fatalf("in-flight source flagged: %v", k)
	}
}

// ---------------------------------------------------------------- recording plumbing

func TestPagesFromReferer_SPARouteChange(t *testing.T) {
	b := newBuilder().nav("/app").
		get("/app", "/api/a", `{"a":1,"b":2}`).
		get("/app/settings", "/api/b", `{"c":1,"d":2}`)
	r := Analyze(&b.rec, nil)
	if len(r.Pages) != 2 || r.Pages[1].URL != "/app/settings" {
		t.Fatalf("pages: %+v", r.Pages)
	}
}

func TestShellAndContentNavigationAreOneView(t *testing.T) {
	b := newBuilder().nav("/app").nav("/app?__agnt_frame=1").get("/app?__agnt_frame=1", "/api/a", `{"a":1,"b":2}`)
	r := Analyze(&b.rec, nil)
	if len(r.Pages) != 1 {
		t.Fatalf("pages: %+v", r.Pages)
	}
}

func TestGzipBodyIsDecoded(t *testing.T) {
	var buf bytes.Buffer
	zw := gzip.NewWriter(&buf)
	_, _ = zw.Write([]byte(`{"user":"ann","plan":"pro"}`))
	_ = zw.Close()
	b := newBuilder().nav("/a").get("/a", "/api/me", buf.String()).get("/a", "/api/me", buf.String())
	for i := range b.rec.Calls {
		b.rec.Calls[i].ContentEncoding = "gzip"
	}
	if k := kinds(Analyze(&b.rec, nil)); k[KindDuplicate] != 1 {
		t.Fatalf("gzip duplicate not found: %v", k)
	}
}

func TestLimitsAreReported(t *testing.T) {
	b := newBuilder().nav("/a").get("/a", "/api/x", `{"a":1}`)
	b.rec.CallsDropped, b.rec.BodiesDropped, b.rec.BodiesCut, b.rec.InFlight = 4, 2, 1, 3
	b.rec.Calls[1].ContentEncoding = "br"
	r := Analyze(&b.rec, nil)
	joined := strings.Join(r.Limits, "\n")
	for _, want := range []string{"4 call(s) not recorded", "3 request(s) had not ended", "2 response body(ies) not kept", "1 response body(ies) over", "1 response body(ies) in an encoding"} {
		if !strings.Contains(joined, want) {
			t.Fatalf("limit %q missing from %q", want, joined)
		}
	}
}

// ---------------------------------------------------------------- storms and compare

func TestStormFindings(t *testing.T) {
	r := Analyze(&newBuilder().rec, []RenderStorm{
		{Component: "Row", Renders: 25, WindowMs: 1000, UnchangedProps: 24, UnstableProps: []string{"onSelect"}},
		{Component: "Row", Renders: 31, WindowMs: 1000, UnchangedProps: 30, UnstableProps: []string{"onSelect"}},
	})
	f := only(t, r, KindRenderStorm)
	if f.Count != 31 || !strings.Contains(f.Fix, "React.memo") || !strings.Contains(f.Fix, "onSelect") {
		t.Fatalf("got %+v", f)
	}
}

func TestStormFindings_NamesTheTrigger(t *testing.T) {
	r := Analyze(&newBuilder().rec, []RenderStorm{
		{Component: "BerthPlan", Renders: 400, WindowMs: 3000, TriggerKind: "state", TriggerDetail: "state hook 1 (useState)", SameValue: true},
	})
	f := only(t, r, KindRenderStorm)
	if got := strings.Join(f.Evidence, "\n"); !strings.Contains(got, "trigger: state hook 1 (useState) was set to a new object with the same value") {
		t.Fatalf("evidence = %q", got)
	}
}

func TestCompare_FixedAndReduced(t *testing.T) {
	before := newBuilder().nav("/orders").
		get("/orders", "/api/orders", list3).
		get("/orders", "/api/orders/1", `{"id":1,"q":1}`).
		get("/orders", "/api/orders/2", `{"id":2,"q":1}`).
		get("/orders", "/api/orders/3", `{"id":3,"q":1}`).
		get("/orders", "/api/me", `{"u":"a","p":"b"}`).
		get("/orders", "/api/me", `{"u":"a","p":"b"}`)
	before.rec.Name = "before"
	after := newBuilder().nav("/orders").get("/orders", "/api/orders", list3).get("/orders", "/api/me", `{"u":"a","p":"b"}`)
	after.rec.Name = "after"
	c := Compare(Analyze(&before.rec, nil), Analyze(&after.rec, nil))
	if len(c.Findings) != 2 {
		t.Fatalf("findings: %+v", c.Findings)
	}
	for _, d := range c.Findings {
		if d.Status != StatusFixed {
			t.Fatalf("want fixed, got %+v", d)
		}
	}
	if c.Totals[0].Calls != 6 || c.Totals[1].Calls != 2 {
		t.Fatalf("totals: %+v", c.Totals)
	}
}

func TestCompare_New(t *testing.T) {
	before := newBuilder().nav("/a")
	after := newBuilder().nav("/a").get("/a", "/api/me", `{"u":"a","p":"b"}`).get("/a", "/api/me", `{"u":"a","p":"b"}`)
	c := Compare(Analyze(&before.rec, nil), Analyze(&after.rec, nil))
	if len(c.Findings) != 1 || c.Findings[0].Status != StatusNew {
		t.Fatalf("got %+v", c.Findings)
	}
}

func TestStoreRoundTripAndNames(t *testing.T) {
	dir := t.TempDir()
	b := newBuilder().nav("/a").get("/a", "/api/x", `{"a":1}`)
	b.rec.Name = "checkout-before"
	if _, replaced, err := Save(dir, &Saved{Recording: &b.rec}); err != nil || replaced {
		t.Fatal(replaced, err)
	}
	got, err := Load(dir, "checkout-before")
	if err != nil || len(got.Recording.Calls) != 2 {
		t.Fatalf("load: %v %+v", err, got)
	}
	names, _ := List(dir)
	if len(names) != 1 || names[0] != "checkout-before" {
		t.Fatalf("names: %v", names)
	}
	// A second recording of the name keeps the first, which reads like any other.
	again := newBuilder().nav("/a")
	again.rec.Name = "checkout-before"
	if _, replaced, err := Save(dir, &Saved{Recording: &again.rec}); err != nil || !replaced {
		t.Fatal(replaced, err)
	}
	if got, err := Load(dir, "checkout-before.prev"); err != nil || len(got.Recording.Calls) != 2 {
		t.Fatalf("the replaced recording: %v %+v", err, got)
	}
	if got, err := Load(dir, "checkout-before"); err != nil || len(got.Recording.Calls) != 1 {
		t.Fatalf("the new recording: %v %+v", err, got)
	}
	for name, ok := range map[string]bool{"checkout": true, "checkout.prev": false, strings.Repeat("a", 59): true, strings.Repeat("a", 60): false} {
		if ValidNewName(name) != ok {
			t.Fatalf("ValidNewName(%q) = %v", name, !ok)
		}
	}
	for _, bad := range []string{"", "../x", "a/b", ".hidden", strings.Repeat("a", 65)} {
		if ValidName(bad) {
			t.Fatalf("%q accepted", bad)
		}
	}
}
