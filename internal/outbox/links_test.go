package outbox

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

// findLink returns the finding for url, failing the test when it is missing.
func findLink(t *testing.T, rep LinkReport, url string) LinkFinding {
	t.Helper()
	for _, f := range rep.Links {
		if f.URL == url {
			return f
		}
	}
	t.Fatalf("no finding for %s in %+v", url, rep.Links)
	return LinkFinding{}
}

func hasProblem(f LinkFinding, sub string) bool {
	for _, p := range f.Problems {
		if strings.Contains(p, sub) {
			return true
		}
	}
	return false
}

// appServer stands in for the dev proxy in front of the app.
func appServer(t *testing.T, methods *[]string) *httptest.Server {
	t.Helper()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if methods != nil {
			*methods = append(*methods, r.Method)
		}
		switch r.URL.Path {
		case "/ok", "/verify":
			w.WriteHeader(200)
		case "/logo.png":
			w.Header().Set("Content-Type", "image/png")
			w.WriteHeader(200)
		case "/page-as-image":
			w.Header().Set("Content-Type", "text/html")
			w.WriteHeader(200)
		case "/moved":
			http.Redirect(w, r, "/ok", http.StatusFound)
		case "/loop":
			http.Redirect(w, r, "/loop", http.StatusFound)
		case "/boom":
			w.WriteHeader(500)
		case "/nohead":
			w.WriteHeader(405)
		case "/private":
			w.WriteHeader(401)
		default:
			w.WriteHeader(404)
		}
	}))
	t.Cleanup(srv.Close)
	return srv
}

func TestLinkCheck_AppLinksGoThroughTheProxyWithHEADOnly(t *testing.T) {
	var methods []string
	proxy := appServer(t, &methods)
	m := &Message{HTML: `<a href="http://localhost:3000/ok">ok</a>
		<a href="http://localhost:3000/missing">gone</a>
		<a href="http://localhost:3000/moved">moved</a>
		<a href="http://localhost:3000/loop">loop</a>
		<a href="http://localhost:3000/boom">boom</a>
		<a href="http://localhost:3000/nohead">nohead</a>
		<a href="http://localhost:3000/private">account</a>
		<img src="http://localhost:3000/logo.png"><img src="http://localhost:3000/page-as-image">
		<link rel="stylesheet" href="http://localhost:3000/ok">`}
	rep := CheckLinks(context.Background(), m, LinkCheckOptions{AppOrigins: []string{"http://localhost:3000"}, ProxyOrigin: proxy.URL})

	for _, meth := range methods {
		if meth != http.MethodHead {
			t.Fatalf("the check sent %s; it must only ever send HEAD", meth)
		}
	}
	if f := findLink(t, rep, "http://localhost:3000/ok"); f.Result != LinkOK || f.Status != 200 {
		t.Errorf("ok link: %+v", f)
	}
	if f := findLink(t, rep, "http://localhost:3000/missing"); f.Result != LinkError || !hasProblem(f, "broken: 404") {
		t.Errorf("missing link: %+v", f)
	}
	if f := findLink(t, rep, "http://localhost:3000/moved"); f.Result != LinkOK || len(f.Redirects) != 1 || !strings.HasSuffix(f.Redirects[0], "/ok") {
		t.Errorf("redirect not followed: %+v", f)
	}
	if f := findLink(t, rep, "http://localhost:3000/loop"); f.Result != LinkError || !hasProblem(f, "redirects more than") {
		t.Errorf("redirect loop: %+v", f)
	}
	if f := findLink(t, rep, "http://localhost:3000/boom"); f.Result != LinkError || !hasProblem(f, "fails on the server") {
		t.Errorf("500: %+v", f)
	}
	if f := findLink(t, rep, "http://localhost:3000/nohead"); f.Result != LinkWarn || !hasProblem(f, "HEAD") {
		t.Errorf("405 to HEAD: %+v", f)
	}
	if f := findLink(t, rep, "http://localhost:3000/private"); f.Result != LinkWarn {
		t.Errorf("401: %+v", f)
	}
	if f := findLink(t, rep, "http://localhost:3000/logo.png"); f.Result != LinkOK {
		t.Errorf("image: %+v", f)
	}
	if f := findLink(t, rep, "http://localhost:3000/page-as-image"); f.Result != LinkError || !hasProblem(f, "used as an image") {
		t.Errorf("html as image: %+v", f)
	}
	if f := findStylesheet(rep); f.Result != LinkWarn || !hasProblem(f, "inline the styles") || f.Status != 200 {
		t.Errorf("linked stylesheet: %+v", f)
	}
	if rep.OK+rep.Warnings+rep.Errors+rep.Skipped != len(rep.Links) {
		t.Errorf("counts do not add up: %+v", rep)
	}
}

func TestLinkCheck_OtherSitesAreNotFetchedUnlessTurnedOn(t *testing.T) {
	var hits atomic.Int32
	rt := roundTripFunc(func(r *http.Request) (*http.Response, error) {
		hits.Add(1)
		return &http.Response{StatusCode: 200, Body: http.NoBody, Header: http.Header{}, Request: r}, nil
	})
	m := &Message{HTML: `<a href="https://example.com/x">x</a>`}
	rep := CheckLinks(context.Background(), m, LinkCheckOptions{Transport: rt})
	if f := findLink(t, rep, "https://example.com/x"); f.Result != LinkSkipped || !hasProblem(f, "check-external-links") {
		t.Errorf("an outside link was not left unchecked: %+v", f)
	}
	if hits.Load() != 0 {
		t.Fatalf("premise: no request may leave with External off, got %d", hits.Load())
	}
	rep = CheckLinks(context.Background(), m, LinkCheckOptions{Transport: rt, External: true})
	if f := findLink(t, rep, "https://example.com/x"); f.Result != LinkOK || hits.Load() != 1 {
		t.Errorf("with External on the link is fetched: %+v hits=%d", f, hits.Load())
	}
}

type roundTripFunc func(*http.Request) (*http.Response, error)

func (f roundTripFunc) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

func TestLinkCheck_PrivateAddressesAreRefusedEvenWithExternalOn(t *testing.T) {
	if err := publicOnly("tcp", "169.254.169.254:80", nil); err == nil {
		t.Error("the metadata address was allowed")
	}
	if err := publicOnly("tcp", "10.1.2.3:443", nil); err == nil {
		t.Error("a private address was allowed")
	}
	if err := publicOnly("tcp", "100.70.0.1:443", nil); err == nil {
		t.Error("a CGNAT (tailnet) address was allowed")
	}
	if err := publicOnly("tcp", "93.184.216.34:443", nil); err != nil {
		t.Errorf("a public address was refused: %v", err)
	}
	// A development host that is neither the app nor a mock is never fetched.
	m := &Message{HTML: `<a href="http://127.0.0.1:631/admin">printer</a>`}
	rep := CheckLinks(context.Background(), m, LinkCheckOptions{External: true})
	if f := findLink(t, rep, "http://127.0.0.1:631/admin"); f.Result != LinkSkipped {
		t.Errorf("an unrelated loopback port was fetched: %+v", f)
	}
}

func TestLinkCheck_StaticProblems(t *testing.T) {
	m := &Message{HTML: `
		<a href="mailto:help@example.com?subject=Hi">mail</a>
		<a href="mailto:not an address">bad mail</a>
		<a href="mailto:">empty mail</a>
		<a href="tel:+1 (555) 010-0199">call</a>
		<a href="tel:call-us">bad tel</a>
		<a href="javascript:alert(1)">js</a>
		<a href="/account">relative</a>
		<a href="">empty</a>
		<a href="#top">anchor</a>
		<img src="cid:missing">
		<img src="data:image/png;base64,iVBORw0KGgo=">
		<a href="http://shop.example.com/a">plain http</a>
		<a href="https://evil.example.net/login">https://bank.example.com/login</a>
		<a href="https://www.example.com/a">example.com</a>
		<a href="https://click.pstmrk.it/abc">tracked</a>`,
		Text: "Reset here: https://example.com/reset?t=1. Thanks"}
	rep := CheckLinks(context.Background(), m, LinkCheckOptions{})
	want := map[string]struct{ result, problem string }{
		"mailto:help@example.com?subject=Hi": {LinkOK, ""},
		"mailto:not an address":              {LinkError, "malformed address"},
		"mailto:":                            {LinkError, "no address"},
		"tel:+1 (555) 010-0199":              {LinkOK, ""},
		"tel:call-us":                        {LinkError, "malformed number"},
		"javascript:alert(1)":                {LinkError, "javascript:"},
		"/account":                           {LinkError, "relative"},
		"":                                   {LinkWarn, "goes nowhere"},
		"#top":                               {LinkWarn, "anchor"},
		"cid:missing":                        {LinkError, "not attached"},
		"data:image/png;base64,iVBORw0KGgo=": {LinkOK, ""},
		"http://shop.example.com/a":          {LinkWarn, "uses http"},
		"https://evil.example.net/login":     {LinkWarn, "phishing"},
		"https://www.example.com/a":          {LinkSkipped, ""},
		"https://click.pstmrk.it/abc":        {LinkSkipped, "Postmark click tracking"},
		"https://example.com/reset?t=1":      {LinkSkipped, ""},
	}
	for url, w := range want {
		f := findLink(t, rep, url)
		if f.Result != w.result || (w.problem != "" && !hasProblem(f, w.problem)) {
			t.Errorf("%q: got %s %v, want %s with %q", url, f.Result, f.Problems, w.result, w.problem)
		}
	}
	if f := findLink(t, rep, "https://www.example.com/a"); hasProblem(f, "phishing") {
		t.Errorf("www. and the bare domain are the same site: %+v", f)
	}
	if f := findLink(t, rep, "https://example.com/reset?t=1"); f.Part != "text" {
		t.Errorf("a URL in the text part was not found as text: %+v", f)
	}
}

func TestLinkCheck_ProductionURLFlagsDevelopmentAddresses(t *testing.T) {
	proxy := appServer(t, nil)
	m := &Message{HTML: `<a href="http://localhost:3000/ok">dev</a><a href="https://app.example.com/verify">prod</a><a href="http://app.example.com/ok">http prod</a>`}
	rep := CheckLinks(context.Background(), m, LinkCheckOptions{AppOrigins: []string{"http://localhost:3000"}, ProxyOrigin: proxy.URL, ProductionURL: "https://app.example.com"})
	if f := findLink(t, rep, "http://localhost:3000/ok"); f.Result != LinkError || !hasProblem(f, "development address") {
		t.Errorf("a development address in production mail: %+v", f)
	}
	// A link to the production origin is checked against the app.
	if f := findLink(t, rep, "https://app.example.com/verify"); f.Result != LinkOK || f.Status != 200 {
		t.Errorf("a production link is checked through the proxy: %+v", f)
	}
	if f := findLink(t, rep, "http://app.example.com/ok"); f.Result != LinkWarn || !hasProblem(f, "http on an https site") {
		t.Errorf("http on an https site: %+v", f)
	}
	// Without production-url the development address is a note, not an error.
	rep = CheckLinks(context.Background(), m, LinkCheckOptions{AppOrigins: []string{"http://localhost:3000"}, ProxyOrigin: proxy.URL})
	if f := findLink(t, rep, "http://localhost:3000/ok"); f.Result != LinkOK {
		t.Errorf("without production-url a dev link is fine: %+v", f)
	}
	if len(rep.Notes) == 0 || !strings.Contains(rep.Notes[0], "development address") {
		t.Errorf("no note about development addresses: %v", rep.Notes)
	}
}

func TestLinkCheck_MockTrackingLinksAreFollowedAndJudgedByTarget(t *testing.T) {
	proxy := appServer(t, nil)
	var mockMethods []string
	mock := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mockMethods = append(mockMethods, r.Method)
		switch r.URL.Path {
		case mockTrackPrefix + "m1/0":
			http.Redirect(w, r, "http://localhost:3000/verify", http.StatusFound)
		case mockTrackPrefix + "m1/1":
			http.Redirect(w, r, "https://other.example.org/", http.StatusFound)
		default:
			http.NotFound(w, r)
		}
	}))
	defer mock.Close()
	m := &Message{HTML: `<a href="` + mock.URL + mockTrackPrefix + `m1/0">localhost:3000/verify</a>` +
		`<a href="` + mock.URL + mockTrackPrefix + `m1/1">app.example.com/verify</a>` +
		`<a href="` + mock.URL + mockTrackPrefix + `gone/9">x</a>`}
	rep := CheckLinks(context.Background(), m, LinkCheckOptions{AppOrigins: []string{"http://localhost:3000"}, ProxyOrigin: proxy.URL, MockOrigins: []string{mock.URL}})
	ok := findLink(t, rep, mock.URL+mockTrackPrefix+"m1/0")
	if ok.Result != LinkOK || ok.Target != "http://localhost:3000/verify" || ok.Status != 200 {
		t.Errorf("tracking link to the app: %+v", ok)
	}
	if hasProblem(ok, "phishing") {
		t.Errorf("a tracking link was compared by its own host, not where it leads: %+v", ok)
	}
	if f := findLink(t, rep, mock.URL+mockTrackPrefix+"m1/1"); !hasProblem(f, "phishing") {
		t.Errorf("a tracking link whose text names another site: %+v", f)
	}
	if f := findLink(t, rep, mock.URL+mockTrackPrefix+"gone/9"); f.Result != LinkError || !hasProblem(f, "no longer knows") {
		t.Errorf("a stale tracking link: %+v", f)
	}
	for _, meth := range mockMethods {
		if meth != http.MethodHead {
			t.Fatalf("the check sent %s to the mock; a GET would record a click", meth)
		}
	}
}

func TestLinkCheck_CapListsTheRestAsNotChecked(t *testing.T) {
	var b strings.Builder
	for i := 0; i < maxCheckedLinks+5; i++ {
		b.WriteString(`<a href="mailto:a` + itoa(i) + `@example.com">a</a>`)
	}
	rep := CheckLinks(context.Background(), &Message{HTML: b.String()}, LinkCheckOptions{})
	if len(rep.Links) != maxCheckedLinks+5 {
		t.Fatalf("links were dropped: %d", len(rep.Links))
	}
	if rep.Skipped != 5 || len(rep.Notes) == 0 || !strings.Contains(rep.Notes[0], "not checked") {
		t.Errorf("the cap is not said: skipped=%d notes=%v", rep.Skipped, rep.Notes)
	}
}

func findStylesheet(rep LinkReport) LinkFinding {
	for _, f := range rep.Links {
		if f.Kind == "stylesheet" {
			return f
		}
	}
	return LinkFinding{}
}

// serveLinks runs the app handler in memory and drops its answer if the
// request expired while the app was working.
func serveLinks(handler http.HandlerFunc) roundTripFunc {
	return func(r *http.Request) (*http.Response, error) {
		w := httptest.NewRecorder()
		handler(w, r)
		if err := r.Context().Err(); err != nil {
			return nil, err
		}
		return w.Result(), nil
	}
}

func TestLinkCheck_BudgetExpiresDuringRequest(t *testing.T) {
	old := linkBudget
	defer func() { linkBudget = old }()
	linkBudget = 25 * time.Millisecond
	const proxy = "http://localhost:8080"
	started := false
	app := serveLinks(func(w http.ResponseWriter, r *http.Request) {
		started = true
		time.Sleep(2 * linkBudget)
	})
	rep := CheckLinks(context.Background(), &Message{Text: proxy}, LinkCheckOptions{ProxyOrigin: proxy, Transport: app})
	f := findLink(t, rep, proxy)
	if !started || f.Result != LinkSkipped || !hasProblem(f, "not checked: the whole check stops after "+linkBudget.String()) || hasProblem(f, "did not answer") {
		t.Errorf("budget expired during HEAD: %+v", f)
	}
}

func TestLinkCheck_PerLinkTimeout(t *testing.T) {
	const proxy = "http://localhost:8080"
	timeout := roundTripFunc(func(*http.Request) (*http.Response, error) {
		return nil, context.DeadlineExceeded
	})
	rep := CheckLinks(context.Background(), &Message{Text: proxy}, LinkCheckOptions{ProxyOrigin: proxy, Transport: timeout})
	if f := findLink(t, rep, proxy); f.Result != LinkError || !hasProblem(f, "did not answer") {
		t.Errorf("one request timed out while the check still had time: %+v", f)
	}
}

func TestLinkCheck_RedirectTargets(t *testing.T) {
	const prod = "https://app.example.com"
	const local = "http://localhost:3000"
	const mock = "http://localhost:9000"
	app := serveLinks(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case mockTrackPrefix + "m1/0":
			http.Redirect(w, r, local+"/verify", http.StatusFound)
		case "/start":
			http.Redirect(w, r, local+"/next", http.StatusFound)
		case "/next":
			http.Redirect(w, r, local+"/verify", http.StatusFound)
		case "/insecure":
			http.Redirect(w, r, "http://app.example.com/verify", http.StatusFound)
		case "/verify":
			w.WriteHeader(200)
		default:
			http.NotFound(w, r)
		}
	})
	tracked := mock + mockTrackPrefix + "m1/0"
	opts := LinkCheckOptions{ProductionURL: prod, AppOrigins: []string{local, prod}, ProxyOrigin: "http://localhost:8080", MockOrigins: []string{mock}, Transport: app}
	rep := CheckLinks(context.Background(), &Message{Text: tracked + " " + prod + "/start " + prod + "/insecure"}, opts)
	for _, address := range []string{tracked, prod + "/start"} {
		f := findLink(t, rep, address)
		if f.Result != LinkError || f.Status != 200 || !hasProblem(f, "development address (localhost:3000)") || len(f.Problems) != 1 {
			t.Errorf("a redirect to the developer's machine: %+v", f)
		}
	}
	if f := findLink(t, rep, prod+"/insecure"); f.Result != LinkWarn || !hasProblem(f, "http on an https site") {
		t.Errorf("redirect to http: %+v", f)
	}
	opts.ProductionURL = ""
	rep = CheckLinks(context.Background(), &Message{Text: prod + "/insecure"}, opts)
	if f := findLink(t, rep, prod+"/insecure"); f.Result != LinkWarn || !hasProblem(f, "uses http, not https") {
		t.Errorf("redirect to http without production-url: %+v", f)
	}
}

func TestLinkCheck_ShownAddresses(t *testing.T) {
	for _, ext := range strings.Fields("PDF zip csv txt doc docx xls xlsx ppt pptx png jpg jpeg gif webp svg ics json xml html htm eml") {
		if host := looksLikeAddress("invoice." + ext); host != "" {
			t.Errorf("a file name was read as a host: %s", host)
		}
	}
	for _, tt := range []struct {
		label, host string
		warn        bool
	}{
		{"bank.example.com", "evil.bank.example.com.attacker.net", true},
		{"example.com", "mail.example.com", false},
		{"bank.example.co.uk", "mail.example.co.uk", false},
		{"bank.co.uk", "other.co.uk", true},
		{"shop.github.io", "other.github.io", true},
		{"Confirm at bank.example.com", "attacker.net", false},
	} {
		m := &Message{HTML: `<a href="https://` + tt.host + `/">` + tt.label + `</a>`}
		f := CheckLinks(context.Background(), m, LinkCheckOptions{}).Links[0]
		if hasProblem(f, "phishing") != tt.warn {
			t.Errorf("wrong phishing verdict: %+v", f)
		}
	}
}

func TestLinkCheck_OneRequestPerKindAndURL(t *testing.T) {
	const address = "https://example.com/logo"
	m := &Message{HTML: `<a href="` + address + `">logo</a>
		<a href="` + address + `">bank.example.org</a>
		<a href="` + address + `">bank.example.org</a>
		<a href="` + address + `">shop.example.net</a>
		<img src="` + address + `">`, Text: address + " " + address}
	hits := 0
	rt := serveLinks(func(w http.ResponseWriter, r *http.Request) {
		hits++
		w.Header().Set("Content-Type", "image/png")
		w.WriteHeader(200)
	})
	rep := CheckLinks(context.Background(), m, LinkCheckOptions{External: true, Transport: rt})
	if hits != 2 || len(rep.Links) != 2 || rep.OK != 1 || rep.Warnings != 1 || rep.Links[1].Kind != "image" {
		t.Fatalf("got %d requests and report %+v", hits, rep)
	}
	f := rep.Links[0]
	if f.Part != "html, text" || len(f.Problems) != 2 || !hasProblem(f, "bank.example.org") || !hasProblem(f, "shop.example.net") {
		t.Errorf("each misleading label should be reported once: %+v", f)
	}
}

func TestLinkCheck_ImageSources(t *testing.T) {
	m := &Message{HTML: `<style>/* url(skip) */ .hero { background: url("Hero(2).png"), url(tile.png) }</style>
		<body background="body.jpg"><table background="table.jpg"><tr><td background="cell.jpg">
		<div style="color:red; background: URL('cover.png') no-repeat"></div>
		<p style="background-image:url(banner.png)"></p>
		<picture><source srcset="small.webp 320w, large.webp 640w">
		<img srcset="data:image/png;base64,AA== 1x, two.png 2x, three.png 3x"></picture></td></tr></table></body>`}
	rep := CheckLinks(context.Background(), m, LinkCheckOptions{})
	want := strings.Fields("Hero(2).png tile.png body.jpg table.jpg cell.jpg cover.png banner.png small.webp large.webp two.png three.png")
	for _, raw := range want {
		if f := findLink(t, rep, raw); f.Kind != "image" || f.Part != "html" || f.Result != LinkError || !hasProblem(f, "relative") {
			t.Errorf("relative image: %+v", f)
		}
	}
	if f := findLink(t, rep, "data:image/png;base64,AA=="); f.Result != LinkOK || len(rep.Links) != len(want)+1 {
		t.Errorf("unexpected images: %+v", rep)
	}
}

func TestLinkCheck_UnfetchedStylesheet(t *testing.T) {
	m := &Message{HTML: `<link rel="stylesheet" href="https://example.org/mail.css">`}
	f := findStylesheet(CheckLinks(context.Background(), m, LinkCheckOptions{}))
	if f.Status != 0 || f.Result != LinkWarn || !hasProblem(f, "inline the styles") || !hasProblem(f, "not checked") {
		t.Errorf("unfetched stylesheet: %+v", f)
	}
}

func TestOutsideTransportRefusesLoopback(t *testing.T) {
	var hits atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) {
		hits.Add(1)
	}))
	defer srv.Close()
	// Bypass route so the dialer itself has to refuse the connection.
	client := &http.Client{Transport: outsideTransport(), Timeout: linkTimeout}
	resp, err := client.Head(srv.URL + "/")
	if resp != nil {
		resp.Body.Close()
	}
	if !errors.Is(err, errNotPublic) || hits.Load() != 0 {
		t.Errorf("wanted a private address refusal, got %v and %d requests", err, hits.Load())
	}
}

// url() in @font-face and @import is a font or a stylesheet, not an image.
func TestLinkCheck_StyleURLsOnlyFromBackgrounds(t *testing.T) {
	m := &Message{HTML: `<style>@import url("https://cdn.example.com/mail.css");
		@font-face { font-family: Brand; src: url(https://cdn.example.com/brand.woff2) format("woff2") }
		.hero { color: red; background-image: url(https://cdn.example.com/hero.png) }
		.band{background:#fff url('https://cdn.example.com/band.png') repeat-x}</style>`}
	var images []string
	for _, f := range ExtractLinks(m) {
		if f.Kind == "image" {
			images = append(images, f.URL)
		}
	}
	if strings.Join(images, " ") != "https://cdn.example.com/hero.png https://cdn.example.com/band.png" {
		t.Errorf("images from the style block: %v", images)
	}
}
