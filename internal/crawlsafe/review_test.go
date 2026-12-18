package crawlsafe

import (
	"encoding/json"
	"fmt"
	"net"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"testing/fstest"
	"time"

	"github.com/standardbeagle/agnt/internal/config"
	"github.com/stretchr/testify/require"
)

func TestCrawlLiveKeyRedaction(t *testing.T) {
	for name, prefix := range map[string]string{"mollie": "live_", "paddle": "pdl_live_apikey_", "stripe": "sk_live_"} {
		t.Run(name, func(t *testing.T) {
			in := fixture()
			in.Config.Crawl.Providers = []string{name}
			provider := ProviderTable(in.Config)[name]
			key := provider.CredentialVars[0]
			value := prefix + strings.Repeat("x", 30)
			if name == "paddle" {
				value = prefix + strings.Repeat("x", 26) + "_" + strings.Repeat("y", 12)
			}
			for _, launch := range []bool{false, true} {
				if launch {
					in.FS = fstest.MapFS{}
					in.Record["812"][key] = LaunchCredential(provider, value)
				} else {
					in.FS = fstest.MapFS{".env": {Data: []byte(key + "=" + value)}}
				}
				report := Preflight(t.Context(), in)
				require.Equal(t, Guarded, report.State)
				require.Contains(t, report.Results[3].Refusal, "("+prefix+"…)")
				for _, r := range report.Results {
					for _, field := range []string{r.ID, r.Status, r.Evidence, r.Refusal} {
						require.NotContains(t, field, value)
					}
				}
				b, err := json.Marshal(report)
				require.NoError(t, err)
				require.NotContains(t, string(b), value)
			}
		})
	}
}

func TestCrawlProviderURLProof(t *testing.T) {
	cfg := &config.AgntConfig{Crawl: &config.CrawlConfig{BaseURLEnv: map[string][]string{"stripe": {"AGNT_MOCK_STRIPE_URL"}, "resend": {"MAIL_URL"}}}}
	table := ProviderTable(cfg)
	mock := func(string) string { return "http://localhost:3123" }
	rec := EnvRecord{"web": {"AGNT_MOCK_STRIPE_URL": mock(""), "STRIPE_API_BASE": mock("")}}
	r := B5(&config.CrawlConfig{Providers: []string{"stripe", "postmark"}}, table, mock, rec, nil)
	require.Equal(t, "unverified", r.Status)
	for _, name := range []string{"stripe", "postmark"} {
		require.Contains(t, r.Refusal, fmt.Sprintf("declare base-url-env for %s: the variable your app reads its %s base URL from", name, name))
	}
	rec["web"]["MAIL_URL"] = "HTTP://LOCALHOST:3123/"
	c := &config.CrawlConfig{Providers: []string{"resend"}, EnvPrecedence: "process"}
	require.True(t, B5(c, table, mock, rec, nil).OK)
	for _, bad := range []string{"https://localhost:3123", "http://localhost:3124", "http://other:3123", mock("") + "/path"} {
		rec["web"]["RESEND_API_URL"] = bad
		files := EnvFiles{"RESEND_API_URL": {{source: ".env", value: mock("")}}}
		require.Equal(t, "fail", B5(c, table, mock, rec, files).Status)
	}
	require.Contains(t, B4([]string{"stripe", "postmark"}, table, nil, nil).Refusal, "stripe")
}

func TestCrawlOnlyBackendRecords(t *testing.T) {
	for _, key := range []string{"STRIPE_API_KEY", "STRIPE_API_BASE", "OIDC_ISSUER"} {
		in := fixture()
		in.Record["unrelated"] = map[string]string{key: "other"}
		require.Equal(t, Verifying, Preflight(t.Context(), in).State, key)
	}
}

func TestCrawlPinSet(t *testing.T) {
	in := fixture()
	in.Resolver.(lookup)["localhost"] = []net.IP{net.ParseIP("::1"), net.ParseIP("127.0.0.2"), net.ParseIP("127.0.0.2")}
	report := Preflight(t.Context(), in)
	require.Equal(t, []Endpoint{{Host: "localhost", Port: 80}, {Host: "api.dev.example", Port: 4000}}, report.Endpoints)
	r := Receipt{Pins: report.Pins}
	require.ElementsMatch(t, []string{"::1", "127.0.0.2"}, r.Pins["localhost"])
	require.Equal(t, "127.0.0.2", r.Pins.Preferred()["localhost"])
	now := Receipt{Pins: Pins{"localhost": {"127.0.0.2", "::1", "::1"}, "api.dev.example": {"127.1.2.3"}}}
	require.Empty(t, r.Changed(now))
	now.Pins["localhost"] = []string{"127.0.0.2"}
	require.Contains(t, r.Changed(now), "pinned")
}

func TestCrawlEnvDiscovery(t *testing.T) {
	dir := t.TempDir()
	require.NoError(t, os.Mkdir(filepath.Join(dir, "app"), 0700))
	require.NoError(t, os.WriteFile(filepath.Join(dir, "app", ".env.local"), []byte("NESTED=ok"), 0600))
	require.NoError(t, os.WriteFile(filepath.Join(dir, "values"), []byte("LINKED=ok"), 0600))
	require.NoError(t, os.Symlink(filepath.Join(dir, "values"), filepath.Join(dir, ".env.link")))
	require.NoError(t, os.Symlink("..", filepath.Join(dir, "app", "loop")))
	for _, name := range strings.Fields(".git node_modules vendor dist build .next .agnt target") {
		require.NoError(t, os.Mkdir(filepath.Join(dir, name), 0700))
		require.NoError(t, os.WriteFile(filepath.Join(dir, name, ".env"), []byte("invalid"), 0600))
	}
	files, err := ReadEnvFiles(os.DirFS(dir))
	require.NoError(t, err)
	require.Equal(t, "app/.env.local", files["NESTED"][0].source)
	require.Equal(t, "ok", files["LINKED"][0].value)
	require.NoError(t, os.Symlink(t.TempDir(), filepath.Join(dir, ".env.outside")))
	_, err = ReadEnvFiles(os.DirFS(dir))
	require.ErrorContains(t, err, "outside")
}

func TestCrawlEnvDirectoryLimit(t *testing.T) {
	fs := fstest.MapFS{}
	for i := range 5000 {
		fs[fmt.Sprintf("d%d", i)] = &fstest.MapFile{Mode: os.ModeDir}
	}
	_, err := ReadEnvFiles(fs)
	require.ErrorContains(t, err, "5000")
}

func TestCrawlDotenvSyntax(t *testing.T) {
	data := `A="a\"b\\c\n
d" # end
B='literal\n#'
C=a#b # comment
D= # comment
E=#value
F=` + strings.Repeat("z", 100000)
	read := func(s string) (EnvFiles, error) { return ReadEnvFiles(fstest.MapFS{"app/.env": {Data: []byte(s)}}) }
	files, err := read(data)
	require.NoError(t, err)
	for key, want := range map[string]string{"A": "a\"b\\c\n\nd", "B": `literal\n#`, "C": "a#b", "D": "", "E": "#value"} {
		require.Equal(t, want, files[key][0].value)
	}
	require.Len(t, files["F"][0].value, 100000)
	for _, bad := range []string{`G="unfinished`, `G='ok'junk`, strings.Repeat("a", 1<<20)} {
		_, err = read(data + "\n" + bad)
		require.ErrorContains(t, err, "app/.env line 8")
	}
}

func TestCrawlProviderDisclosure(t *testing.T) {
	for _, tc := range []struct{ value, want string }{
		{"POSTMARK_API_TEST", "a documented test credential"},
		{"local-token", "the mock's configured token"},
	} {
		in := fixture()
		c := in.Config.Crawl
		c.Providers = []string{"stripe", "postmark"}
		c.Canaries = config.Canaries{"stripe": "/one", "postmark": "/two"}
		in.Config.Mocks = &config.MocksConfig{Services: map[string]*config.MockServiceConfig{"postmark": {Token: "local-token"}}}
		in.Record["812"]["POSTMARK_SERVER_TOKEN"] = LaunchCredential(ProviderTable(in.Config)["postmark"], tc.value)
		in.Record["812"]["POSTMARK_URL"] = in.MockURL("postmark")
		r := Preflight(t.Context(), in)
		calls := 0
		require.NoError(t, r.Verify(c, "run", func() error { return nil }, func(string, string) error { calls++; return nil }, func(string) []Call { return []Call{{ID: fmt.Sprint(calls)}} }))
		require.Equal(t, Breakable, r.State)
		require.Contains(t, r.ResidualRisk, "\nstripe has a documented live key shape. B4 verified a documented test credential")
		require.Contains(t, r.ResidualRisk, "\npostmark has no documented live key shape. B4 verified "+tc.want)
		require.NotContains(t, r.ResidualRisk, tc.value)
	}
}

func TestCrawlEmptyCanaries(t *testing.T) {
	r := Report{State: Verifying}
	require.NoError(t, r.Verify(&config.CrawlConfig{}, "", nil, nil, nil))
	require.Equal(t, Breakable, r.State)
	require.Equal(t, []Result{pass("B7", "no providers declared")}, r.Results)
}

func TestCrawlPreflightOpensNoConnection(t *testing.T) {
	ln, err := net.ListenTCP("tcp4", &net.TCPAddr{IP: net.IPv4(127, 0, 0, 1)})
	require.NoError(t, err)
	defer ln.Close()
	in := fixture()
	in.ProxyTarget = "http://" + ln.Addr().String()
	in.Owner.(owners)[ln.Addr().(*net.TCPAddr).Port] = in.Project
	require.Equal(t, Verifying, Preflight(t.Context(), in).State)
	require.NoError(t, ln.SetDeadline(time.Now().Add(50*time.Millisecond)))
	conn, err := ln.Accept()
	if conn != nil {
		conn.Close()
		t.Fatal("preflight connected to backend")
	}
	require.ErrorIs(t, err, os.ErrDeadlineExceeded)
}

func TestCrawlLaunchPrefixes(t *testing.T) {
	table := ProviderTable(fixture().Config)
	for name, prefix := range map[string]string{"stripe": "rk_test_", "mollie": "test_", "paddle": "pdl_sdbx_apikey_", "paypal": ""} {
		class := Test
		if prefix == "" {
			class = Unknown
		}
		require.Equal(t, "\x00"+name+"\x00"+string(class)+"\x00"+prefix, LaunchCredential(table[name], prefix+strings.Repeat("z", 25)))
	}
}

func TestCrawlCandidateSources(t *testing.T) {
	for _, key := range []string{"STRIPE_API_BASE", "AGNT_MOCK_STRIPE_URL", "OIDC_ISSUER"} {
		t.Run(key, func(t *testing.T) {
			in := fixture()
			id, safe := "B5", in.MockURL("stripe")
			if key == "OIDC_ISSUER" {
				id, safe = "B6", in.IssuerURL
			}
			in.Record["812"][key] = "wrong"
			in.FS = fstest.MapFS{".env": {Data: []byte(key + "=" + safe)}}
			require.Equal(t, Verifying, Preflight(t.Context(), in).State)
			in.FS = fstest.MapFS{".env": {Data: []byte(key + "=wrong")}}
			for precedence, first := range map[string]string{"file": ".env", "process": "812"} {
				in.Config.Crawl.EnvPrecedence = precedence
				r := Preflight(t.Context(), in)
				require.Contains(t, strings.Split(r.Results[len(r.Results)-1].Refusal, "\n")[0], first)
			}
			in.Record["812"][key] = safe
			in.Config.Crawl.EnvPrecedence = "process"
			require.Equal(t, Verifying, Preflight(t.Context(), in).State)
			in.Config.Crawl.EnvPrecedence = "file"
			refuse(t, in, id, "fail", ".env")
		})
	}
}

func TestCrawlEnvUnrelatedLinks(t *testing.T) {
	dir := t.TempDir()
	require.NoError(t, os.Symlink("missing", filepath.Join(dir, "broken")))
	require.NoError(t, os.Symlink(t.TempDir(), filepath.Join(dir, "outside")))
	_, err := ReadEnvFiles(os.DirFS(dir))
	require.NoError(t, err)
}

func TestCrawlEnvSkippedDirs(t *testing.T) {
	fs := fstest.MapFS{}
	for _, dir := range strings.Fields(".venv .cache __pycache__ .tox coverage") {
		fs[dir+"/.env"] = &fstest.MapFile{Data: []byte("IGNORE=1")}
	}
	files, err := ReadEnvFiles(fs)
	require.NoError(t, err)
	require.Empty(t, files)
}

func TestCrawlEnvBareKey(t *testing.T) {
	files, err := ReadEnvFiles(fstest.MapFS{".env": {Data: []byte("KEY\nEMPTY=")}})
	require.NoError(t, err)
	require.NotContains(t, files, "KEY")
	require.Len(t, files["EMPTY"], 1)
}

func TestCrawlEffectiveEnvFiles(t *testing.T) {
	in := fixture()
	files := fstest.MapFS{}
	in.FS = files
	for _, name := range []string{".env.production", ".envrc", ".env.production.local"} {
		files[name] = &fstest.MapFile{Data: []byte("STRIPE_API_BASE=wrong\nOIDC_ISSUER=wrong")}
	}
	require.Equal(t, Verifying, Preflight(t.Context(), in).State)
	files[".env"] = &fstest.MapFile{Data: []byte("STRIPE_API_BASE=" + in.MockURL("stripe") + "\nOIDC_ISSUER=" + in.IssuerURL)}
	files[".env.development.local"] = files[".env.production"]
	refuse(t, in, "B5", "fail", ".env.development.local")
	in.Config.Crawl.EnvFiles = []string{".env.development.local", ".env"}
	r := Preflight(t.Context(), in)
	require.Equal(t, Verifying, r.State)
	for _, check := range r.Results[4:] {
		require.Contains(t, check.Evidence, "from .env")
	}
	in.Config.Crawl.EnvFiles = nil
	in.Config.Crawl.EnvPrecedence = "process"
	r = Preflight(t.Context(), in)
	require.Equal(t, Verifying, r.State)
	for _, check := range r.Results[4:] {
		require.Contains(t, check.Evidence, "from 812")
	}
}

func TestCrawlLiveKeySymlinkPackage(t *testing.T) {
	dir := t.TempDir()
	pkg := filepath.Join(dir, "build", "package")
	require.NoError(t, os.MkdirAll(pkg, 0700))
	require.NoError(t, os.Symlink(pkg, filepath.Join(dir, "app")))
	require.NoError(t, os.Symlink(dir, filepath.Join(pkg, "loop")))
	require.NoError(t, os.Symlink(t.TempDir(), filepath.Join(dir, "outside")))
	key := strings.Join([]string{"sk", "live", strings.Repeat("hidden", 4)}, "_")
	require.NoError(t, os.WriteFile(filepath.Join(pkg, ".env"), []byte("OTHER="+key), 0600))
	files, err := ReadEnvFiles(os.DirFS(dir))
	require.NoError(t, err)
	require.Len(t, files["OTHER"], 1)
	r := B4(nil, ProviderTable(config.DefaultAgntConfig()), nil, files)
	require.Equal(t, "fail", r.Status)
	require.Contains(t, r.Refusal, "OTHER in build/package/.env")
	require.NotContains(t, r.Refusal, "hidden")
}

func TestCrawlEnvFilesLinkedDirectory(t *testing.T) {
	dir := t.TempDir()
	pkg := filepath.Join(dir, "package")
	require.NoError(t, os.Mkdir(pkg, 0700))
	require.NoError(t, os.Symlink(pkg, filepath.Join(dir, "app")))
	require.NoError(t, os.WriteFile(filepath.Join(pkg, ".env"), []byte("STRIPE_API_BASE=wrong"), 0600))
	in := fixture()
	in.FS = os.DirFS(dir)
	in.Config.Crawl.EnvFiles = []string{"app/.env"}
	refuse(t, in, "B5", "fail", "app/.env")
}

func TestCrawlMissingBackendIssuer(t *testing.T) {
	in := fixture()
	in.Owner = backendPair{}
	in.Record["second"] = map[string]string{}
	refuse(t, in, "B6", "unverified", "second")
	in.FS = fstest.MapFS{".env": {Data: []byte("OIDC_ISSUER=issuer")}}
	for _, precedence := range []string{"file", "process"} {
		in.Config.Crawl.EnvPrecedence = precedence
		require.Equal(t, Verifying, Preflight(t.Context(), in).State)
	}
}

func TestCrawlMissingBackendURL(t *testing.T) {
	in := fixture()
	in.Owner = backendPair{}
	in.Record["second"] = map[string]string{"OIDC_ISSUER": "issuer"}
	require.Equal(t, Verifying, Preflight(t.Context(), in).State)
	in.FS = fstest.MapFS{".env": {Data: []byte("STRIPE_API_KEY=sk_test_example")}}
	refuse(t, in, "B5", "unverified", "second has credentials for stripe")
	in.Record["second"]["AGNT_MOCK_STRIPE_URL"] = in.MockURL("stripe")
	require.Equal(t, Verifying, Preflight(t.Context(), in).State)
	delete(in.Record["second"], "AGNT_MOCK_STRIPE_URL")
	in.Record["second"]["STRIPE_SECRET_KEY"] = "sk_test_example"
	in.FS = fstest.MapFS{}
	refuse(t, in, "B5", "unverified", "second has credentials for stripe")
}

func TestCrawlEmbeddedLiveKey(t *testing.T) {
	table := ProviderTable(fixture().Config)
	for _, value := range []string{"Bearer sk_live_hidden", `{"key":"sk_live_hidden"}`, "https://example.test/?token=sk_live_hidden", "`sk_live_hidden`"} {
		files, err := ReadEnvFiles(fstest.MapFS{".env": {Data: []byte("OTHER=" + value)}})
		require.NoError(t, err)
		require.Equal(t, "OTHER in .env is a live key (sk_live_…)", B4(nil, table, nil, files).Refusal)
		require.Equal(t, Live, table["stripe"].Classify(value))
		require.Equal(t, "OTHER in web is a live key (sk_live_…)", B4(nil, table, EnvRecord{"web": {"OTHER": value}}, nil).Refusal)
	}
}

func TestCrawlStableLiveRefusal(t *testing.T) {
	in := fixture()
	in.Owner = backendPair{}
	in.Config.Crawl.EnvFiles = []string{".env.z", ".env.a"}
	in.FS = fstest.MapFS{".env.z": {Data: []byte("Z=sk_live_hidden\nY=sk_live_hidden")}, ".env.a": {Data: []byte("A=sk_live_hidden")}}
	for range 20 {
		in.Record = EnvRecord{"812": {"B": "sk_live_hidden", "A": "sk_live_hidden"}, "second": {"C": "sk_live_hidden"}}
		refuse(t, in, "B4", "fail", "A in 812")
		in.Record = EnvRecord{"812": {}, "second": {}}
		refuse(t, in, "B4", "fail", "Y in .env.z")
	}
}

func TestCrawlReceiptResolutionError(t *testing.T) {
	in := fixture()
	missing, pins, _ := B2(t.Context(), in.Config.Crawl, "http://missing", in.Resolver)
	require.Error(t, missing.ResolutionError)
	require.Empty(t, pins)
	changed, _, _ := B2(t.Context(), in.Config.Crawl, "http://192.168.1.1", in.Resolver)
	require.False(t, changed.OK)
	require.NoError(t, changed.ResolutionError)
}
