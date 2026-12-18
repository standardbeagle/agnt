package crawlsafe

import (
	"context"
	"net"
	"net/http"
	"strings"
	"testing"
	"testing/fstest"

	"github.com/standardbeagle/agnt/internal/config"
)

type lookup map[string][]net.IP

func (l lookup) LookupIPAddr(_ context.Context, h string) ([]net.IPAddr, error) {
	var a []net.IPAddr
	for _, ip := range l[h] {
		a = append(a, net.IPAddr{IP: ip})
	}
	return a, nil
}

type owners map[int]string

func (o owners) Owner(port int) (string, string, int, bool) {
	p, ok := o[port]
	return p, "812", 123, ok
}

func fixture() Inputs {
	return Inputs{
		Config: &config.AgntConfig{Crawl: &config.CrawlConfig{
			BaseURLEnv: map[string][]string{"stripe": {"STRIPE_API_BASE"}, "postmark": {"POSTMARK_URL"}},
			Breakable:  true, Providers: []string{"stripe"}, IssuerEnv: "OIDC_ISSUER",
			APIOrigins: []string{"https://api.dev.example:4000"},
		}},
		Approved: true, ProxyTarget: "http://localhost",
		Resolver: lookup{"localhost": {net.ParseIP("::1")}, "api.dev.example": {net.ParseIP("127.1.2.3")}},
		Project:  "/app", Owner: owners{80: "/app", 4000: "/app"},
		Record: EnvRecord{"812": {"STRIPE_SECRET_KEY": "sk_test_" + strings.Repeat("x", 8), "STRIPE_API_BASE": "http://localhost:3001", "OIDC_ISSUER": "issuer"}},
		FS:     fstest.MapFS{}, MockURL: func(string) string { return "http://localhost:3001" }, IssuerURL: "issuer",
	}
}

func refuse(t *testing.T, in Inputs, id, status, reason string) {
	t.Helper()
	report := Preflight(context.Background(), in)
	r := report.Results[len(report.Results)-1]
	if report.State != "guarded" || r.ID != id || r.OK || r.Status != status || !strings.Contains(r.Refusal, reason) {
		t.Fatalf("%+v", report)
	}
}

func TestCrawlSafety_RefusesUndeclared(t *testing.T) {
	in := fixture()
	in.Approved = false
	refuse(t, in, "B1", "fail", "breakable is not declared in the approved .agnt.kdl")
	in.Approved = true
	in.Config.Crawl.Breakable = false
	refuse(t, in, "B1", "fail", "approved")
}

func TestCrawlSafety_RefusesNonLoopbackAPIOrigin(t *testing.T) {
	in := fixture()
	in.Resolver.(lookup)["api.dev.example"] = []net.IP{net.ParseIP("::1"), net.ParseIP("10.0.0.4")}
	refuse(t, in, "B2", "fail", "api-origin api.dev.example resolves to 10.0.0.4, not loopback")
	in.ProxyTarget = "http://192.168.1.1"
	refuse(t, in, "B2", "fail", "proxy target")
	in.ProxyTarget = "http://missing"
	refuse(t, in, "B2", "fail", "missing")
}

func TestCrawlSafety_PinsResolvedAddress(t *testing.T) {
	in := fixture()
	report := Preflight(t.Context(), in)
	if report.Pins.Preferred()["localhost"] != "::1" || report.Pins.Preferred()["api.dev.example"] != "127.1.2.3" {
		t.Fatal(report)
	}
}

func TestCrawlSafety_RefusesUnmanagedPort(t *testing.T) {
	in := fixture()
	in.Owner.(owners)[4000] = "/app2"
	refuse(t, in, "B3", "fail", "port 4000 is held by pid 123 (managed process 812), which no script of this project started; start it with a declared script")
	delete(in.Owner.(owners), 80)
	refuse(t, in, "B3", "fail", "port 80")
}

func TestCrawlSafety_AcceptsWrapperChild(t *testing.T) {
	// Owner resolves the wrapper's child to its managed ancestor.
	if r := B3("/app", []int{4000}, owners{4000: "/app"}); !r.OK {
		t.Fatal(r)
	}
}

func TestCrawlSafety_RefusesLiveKeyInEnvFile(t *testing.T) {
	in := fixture()
	in.FS = fstest.MapFS{".env.local": {Data: []byte("export STRIPE_SECRET_KEY = 'sk_live_" + strings.Repeat("secret", 4) + "' # comment\nSTRIPE_SECRET_KEY=sk_test_" + strings.Repeat("y", 4))}}
	in.Record["812"]["STRIPE_API_KEY"] = "unknown"
	refuse(t, in, "B4", "fail", "STRIPE_SECRET_KEY in .env.local is a live key (sk_live_…)")
	refuse(t, in, "B4", "fail", "is a live key")
	in.FS = fstest.MapFS{}
	in.Record["812"]["STRIPE_API_KEY"] = "rk_test_" + strings.Repeat("y", 4)
	in.Record["812"]["STRIPE_WEBHOOK_SECRET"] = "not-checked"
	if r := Preflight(t.Context(), in); r.State != "verifying" {
		t.Fatal(r)
	}
	in.Record["812"]["STRIPE_API_KEY"] = "rk_live_" + strings.Repeat("x", 24)
	refuse(t, in, "B4", "fail", "STRIPE_API_KEY in 812")
}

func TestCrawlSafety_RefusesUnknownPostmarkToken(t *testing.T) {
	in := fixture()
	in.Config.Crawl.Providers = []string{"postmark"}
	in.Record["812"]["POSTMARK_SERVER_TOKEN"] = "opaque"
	refuse(t, in, "B4", "unverified", "POSTMARK_SERVER_TOKEN is not POSTMARK_API_TEST or the mock's token")
	in.Config.Mocks = &config.MocksConfig{Services: map[string]*config.MockServiceConfig{"postmark": {Token: "opaque"}}}
	in.Record["812"]["POSTMARK_URL"] = "http://localhost:3001"
	if r := Preflight(t.Context(), in); r.State != "verifying" {
		t.Fatal(r)
	}
}

func TestCrawlSafety_RefusesOverriddenMockURL(t *testing.T) {
	in := fixture()
	in.FS = fstest.MapFS{".env.development": {Data: []byte("AGNT_MOCK_STRIPE_URL=remote")}}
	refuse(t, in, "B5", "fail", "AGNT_MOCK_STRIPE_URL is overridden in .env.development")
	in.Config.Crawl.EnvPrecedence = "process"
	refuse(t, in, "B5", "fail", "AGNT_MOCK_STRIPE_URL is overridden in .env.development")
	in.FS = fstest.MapFS{}
	in.Record["812"]["STRIPE_API_BASE"] = "elsewhere"
	refuse(t, in, "B5", "fail", "STRIPE_API_BASE")
	in.FS = fstest.MapFS{}
	delete(in.Record["812"], "STRIPE_API_BASE")
	in.Record["812"]["AGNT_MOCK_STRIPE_URL"] = in.MockURL("stripe")
	refuse(t, in, "B5", "unverified", "stripe")
}

func TestCrawlSafety_RefusesForeignIssuer(t *testing.T) {
	in := fixture()
	in.FS = fstest.MapFS{".env": {Data: []byte("OIDC_ISSUER=https://login.example.com")}}
	refuse(t, in, "B6", "fail", "OIDC_ISSUER is https://login.example.com, not dev-oidc")
	in.Config.Crawl.EnvPrecedence = "process"
	if r := Preflight(t.Context(), in); r.State != Verifying {
		t.Fatal(r)
	}
	in.Config.Crawl.NoSignIn = true
	in.Config.Crawl.IssuerEnv = ""
	if r := Preflight(t.Context(), in); r.State != "verifying" {
		t.Fatal(r)
	}
}

type counter int

func (c *counter) RoundTrip(*http.Request) (*http.Response, error) {
	*c++
	return nil, http.ErrNotSupported
}

func TestCrawlSafety_PreflightSendsNothing(t *testing.T) {
	var n counter
	old := http.DefaultTransport
	http.DefaultTransport = &n
	defer func() { http.DefaultTransport = old }()
	in := fixture()
	r := Preflight(t.Context(), in)
	if n != 0 || len(r.Results) != 6 || r.State != "verifying" {
		t.Fatal(n, r)
	}
}

func TestCrawlCanary(t *testing.T) {
	c := &config.CrawlConfig{Providers: []string{"stripe"}, Canaries: map[string]string{"stripe": "/products"}}
	old := Call{ID: "1", Headers: http.Header{"X-Agnt-Crawl-Run": {"abc"}}}
	for _, mode := range []string{"none", "missing", "wrong", "match", "error"} {
		var log []Call
		reset := false
		report := Report{State: Verifying}
		err := report.Verify(c, "abc", func() error { reset = true; log = []Call{old}; return nil }, func(path, nonce string) error {
			if !reset || path != "/products" || nonce != "abc" {
				t.Fatal("GET before reset or wrong path/nonce")
			}
			if mode == "error" {
				return http.ErrNotSupported
			}
			if mode != "none" {
				h := http.Header{}
				if mode == "match" {
					h.Set("X-Agnt-Crawl-Run", "abc")
				} else if mode == "wrong" {
					h.Set("X-Agnt-Crawl-Run", "other")
				}
				log = append([]Call{{ID: "2", Headers: h}}, log...)
			}
			return nil
		}, func(n string) []Call {
			if n != "stripe" {
				t.Fatal(n)
			}
			return log
		})
		if err != nil {
			t.Fatal(err)
		}
		r := report.Results[0]
		if r.OK != (mode == "missing" || mode == "match") || mode == "missing" && !strings.Contains(r.Evidence, "unverified-attribution") || mode == "match" && strings.Contains(r.Evidence, "unverified") {
			t.Fatal(mode, r)
		}
	}
}

type backendPair struct{}

func (backendPair) Owner(port int) (string, string, int, bool) {
	if port == 80 {
		return "/app", "812", 123, true
	}
	return "/app", "second", 456, true
}
func TestCrawlProcessPrecedencePerBackend(t *testing.T) {
	in := fixture()
	in.Config.Crawl.EnvPrecedence = "process"
	in.Owner = backendPair{}
	in.Record["second"] = map[string]string{}
	in.FS = fstest.MapFS{".env": {Data: []byte("AGNT_MOCK_STRIPE_URL=remote")}}
	refuse(t, in, "B5", "fail", "is overridden in .env")
	in.FS = fstest.MapFS{".env": {Data: []byte("OIDC_ISSUER=https://login.example.com")}}
	refuse(t, in, "B6", "fail", "not dev-oidc")
}

func TestCrawlOverrides(t *testing.T) {
	in := fixture()
	in.Config.Crawl.Credentials = map[string][]string{"stripe": {"CUSTOM_KEY"}}
	in.Config.Crawl.BaseURLEnv = map[string][]string{"stripe": {"CUSTOM_URL"}}
	in.Record["812"]["CUSTOM_KEY"] = "sk_live_" + strings.Repeat("bad", 4)
	refuse(t, in, "B4", "fail", "CUSTOM_KEY")
	in.Record["812"]["CUSTOM_KEY"] = "sk_test_" + strings.Repeat("ok", 4)
	in.Record["812"]["CUSTOM_URL"] = "wrong"
	refuse(t, in, "B5", "fail", "CUSTOM_URL")
	in.Record["812"]["CUSTOM_URL"] = "http://localhost:3001"
	in.FS = fstest.MapFS{".env": {Data: []byte("CUSTOM_KEY='unterminated")}}
	refuse(t, in, "B4", "unverified", ".env")
}

func TestCrawlVerify(t *testing.T) {
	in := fixture()
	c := in.Config.Crawl
	c.Canaries = config.Canaries{"stripe": "/products"}
	for _, mode := range []string{"guarded", "reset failed", "no calls", "success"} {
		in.Approved = mode != "guarded"
		r := Preflight(t.Context(), in)
		resets, gets := 0, 0
		err := r.Verify(c, "run", func() error {
			resets++
			if mode == "reset failed" {
				return http.ErrNotSupported
			}
			return nil
		}, func(path, nonce string) error { gets++; return nil }, func(string) []Call {
			if mode == "success" && gets > 0 {
				return []Call{{ID: "new", Headers: http.Header{"X-Agnt-Crawl-Run": {"run"}}}}
			}
			return nil
		})
		switch mode {
		case "guarded":
			if err == nil || resets != 0 || gets != 0 {
				t.Fatal("verification ran in guarded")
			}
		case "reset failed":
			if err != nil || r.State != "guarded" || gets != 0 || !strings.Contains(r.Results[6].Refusal, "reset") {
				t.Fatal(r, err)
			}
		case "no calls":
			if err != nil || r.State != "guarded" || r.Results[6].ID != "B7" {
				t.Fatal(r, err)
			}
		case "success":
			if err != nil || r.State != "breakable" || r.ResidualRisk == "" || gets != 1 || resets != 1 || !r.Results[6].OK {
				t.Fatal(r, err)
			}
		}
	}
}

func TestCrawlMissingLaunchRecord(t *testing.T) {
	in := fixture()
	delete(in.Record, "812")
	in.FS = fstest.MapFS{".env": {Data: []byte("STRIPE_SECRET_KEY=sk_test_" + strings.Repeat("x", 4) + "\nAGNT_MOCK_STRIPE_URL=mock\nOIDC_ISSUER=issuer")}}
	refuse(t, in, "B4", "unverified", "812")
}
