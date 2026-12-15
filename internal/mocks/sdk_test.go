package mocks

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// TestOfficialClients runs the providers' own libraries (sdktest/) against the
// mocks. It needs node and an npm install, so it runs only when asked for:
//
//	npm ci --prefix internal/mocks/sdktest
//	AGNT_SDK_TESTS=1 go test ./internal/mocks -run TestOfficialClients
//
// The always-on half is TestStripeObjectsMatchTheSchema, TestWebhookSignatures
// and TestEmailProviders.
func TestOfficialClients(t *testing.T) {
	if os.Getenv("AGNT_SDK_TESTS") != "1" {
		t.Skip("AGNT_SDK_TESTS=1 runs the providers' own client libraries; TestStripeObjectsMatchTheSchema, TestWebhookSignatures and TestEmailProviders ran without them")
	}
	if _, err := os.Stat(filepath.Join("sdktest", "node_modules")); err != nil {
		t.Fatal("run npm ci in internal/mocks/sdktest first")
	}
	type hook struct {
		URL     string            `json:"url"`
		Body    string            `json:"body"`
		Headers map[string]string `json:"headers"`
	}
	got := make(chan [2]any, 50)
	web := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		b, _ := io.ReadAll(r.Body)
		h := hook{URL: "http://" + r.Host + r.URL.RequestURI(), Body: string(b), Headers: map[string]string{}}
		for k := range r.Header {
			h.Headers[k] = r.Header.Get(k)
		}
		got <- [2]any{strings.TrimPrefix(r.URL.Path, "/"), h}
	}))
	defer web.Close()
	o := Options{ProjectDir: t.TempDir(), Warn: func(n, m string) { t.Errorf("%s: %s", n, m) }}
	for _, n := range Names() {
		c := ServiceConfig{Name: n}
		if n == "stripe" || n == "twilio" {
			c.Webhook = web.URL + "/" + n
		}
		o.Services = append(o.Services, c)
	}
	set, err := Open(o)
	if err != nil {
		t.Fatal(err)
	}
	defer set.Close()
	post := func(service, path string, form url.Values, user, pass string) {
		req, _ := http.NewRequest("POST", set.Server(service).URL()+path, strings.NewReader(form.Encode()))
		req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
		req.SetBasicAuth(user, pass)
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		resp.Body.Close()
	}
	post("stripe", "/v1/customers", url.Values{"name": {"Zoë"}}, "sk_test_x", "")
	post("twilio", "/2010-04-01/Accounts/AC1/Messages.json", url.Values{"To": {"+15551234567"}, "From": {"+15005550006"}, "Body": {"hi"}}, "AC1", "token")
	hooks := map[string]any{}
	for len(hooks) < 2 {
		select {
		case h := <-got:
			hooks[h[0].(string)] = h[1]
		case <-time.After(10 * time.Second):
			t.Fatal("the webhooks did not come")
		}
	}
	env := map[string]string{}
	for _, kv := range set.Env() {
		env[kv[0]] = kv[1]
	}
	cmd := exec.Command("node", "--test", "--test-reporter=spec", "sdk.test.mjs")
	cmd.Dir = "sdktest"
	m, _ := json.Marshal(env)
	h, _ := json.Marshal(hooks)
	cmd.Env = append(os.Environ(), "MOCKS="+string(m), "HOOKS="+string(h))
	out, err := cmd.CombinedOutput()
	if err != nil {
		t.Fatalf("%v\n%s", err, out)
	}
	t.Logf("%s", out)
}
