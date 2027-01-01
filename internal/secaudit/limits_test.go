package secaudit

import (
	"context"
	"encoding/json"
	"errors"
	"net"
	"net/http"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/standardbeagle/agnt/internal/testutil/bubble"
)

// A target built around ResolveTarget must still not be dialled: the socket
// is the last place the address is checked. The listener proves the refusal is
// the guard's, not a failed connection.
func TestClient_RefusesToDialNonPrivateAddress(t *testing.T) {
	cl := newClient(&Target{Scheme: "http", Host: "example.test:80", IPs: []net.IP{net.ParseIP("169.254.169.254")}}, Budget{}, Consent{})
	defer cl.close()
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	_, err := cl.send(ctx, "GET", "/", nil, "")
	var refused *ErrTargetRefused
	if !errors.As(err, &refused) {
		t.Fatalf("want the target guard to refuse the dial, got %v", err)
	}
}

func TestClient_DoesNotFollowRedirects(t *testing.T) {
	var followed atomic.Int32
	other := bubble.Serve(t, http.HandlerFunc(func(http.ResponseWriter, *http.Request) { followed.Add(1) }))
	defer other.Close()
	srv := bubble.Serve(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/go" {
			followed.Add(1)
			return
		}
		http.Redirect(w, r, r.URL.Query().Get("to"), http.StatusFound)
	}))
	defer srv.Close()
	cl := newClient(loopbackTarget(t, srv), Budget{}, Consent{})
	defer cl.close()
	for _, to := range []string{other.URL, "/elsewhere"} {
		resp, err := cl.send(context.Background(), "GET", "/go?to="+to, nil, "")
		if err != nil || resp.Status != http.StatusFound {
			t.Fatalf("want the 302 itself back, got %+v, %v", resp, err)
		}
	}
	if followed.Load() != 0 {
		t.Fatal("a redirect was followed")
	}
}

// The secret is planted in a body that a probe quotes as evidence.
func TestRun_ReportHoldsNoSecret(t *testing.T) {
	bubble.Test(t, func(t *testing.T) {
		const secret = "sk_live_abcdefghij0123456789"
		srv := bubble.Serve(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			_, _ = w.Write([]byte(`{"apiKey":"` + secret + `","note":"profile"}`))
		}))
		defer srv.Close()
		rep := Run(context.Background(), loopbackTarget(t, srv), []Endpoint{{Method: "GET", Path: "/account"}}, Config{})
		if len(findingsByCheck(rep, "missing-auth")) == 0 {
			t.Fatal("no finding quoted the body, so this proves nothing")
		}
		out, _ := json.Marshal(rep)
		if strings.Contains(string(out), secret) {
			t.Fatalf("the report leaks a secret: %s", out)
		}
	})
}

// A signature past the evidence length must still be seen.
func TestRun_JudgesTheWholeBodyNotTheEvidence(t *testing.T) {
	bubble.Test(t, func(t *testing.T) {
		srv := bubble.Serve(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if strings.Contains(r.URL.Query().Get("q"), "'") {
				_, _ = w.Write([]byte(strings.Repeat("x", 4000) + "You have an error in your SQL syntax"))
				return
			}
			_, _ = w.Write([]byte("{}"))
		}))
		defer srv.Close()
		rep := Run(context.Background(), loopbackTarget(t, srv), []Endpoint{{Method: "GET", Path: "/find?q=a"}}, Config{})
		if len(findingsByCheck(rep, "sql-injection")) == 0 {
			t.Fatal("an error message deep in the body was missed")
		}
	})
}

// Spacing and overlap are judged by what the server saw. Scheduling can only
// stretch the total time, so the lower bound cannot flake.
func TestClient_RateAndConcurrencyCaps(t *testing.T) {
	var inFlight, peak atomic.Int32
	srv := bubble.Serve(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		n := inFlight.Add(1)
		defer inFlight.Add(-1)
		for p := peak.Load(); n > p && !peak.CompareAndSwap(p, n); p = peak.Load() {
		}
		time.Sleep(400 * time.Millisecond)
	}))
	defer srv.Close()
	// 20/s against 400 ms requests would put 8 in flight without the cap of 2.
	cl := newClient(loopbackTarget(t, srv), Budget{MaxConcurrency: 2, MaxRatePerSec: 20}, Consent{})
	defer cl.close()
	start := time.Now()
	var wg sync.WaitGroup
	for i := 0; i < 10; i++ {
		wg.Add(1)
		go func() { defer wg.Done(); _, _ = cl.send(context.Background(), "GET", "/", nil, "") }()
	}
	wg.Wait()
	if got := peak.Load(); got != 2 {
		t.Errorf("peak concurrency %d, want exactly the cap of 2", got)
	}

	fast := bubble.Serve(t, http.HandlerFunc(func(http.ResponseWriter, *http.Request) {}))
	defer fast.Close()
	cl2 := newClient(loopbackTarget(t, fast), Budget{MaxConcurrency: 6, MaxRatePerSec: 20}, Consent{})
	defer cl2.close()
	start = time.Now()
	for i := 0; i < 10; i++ {
		if _, err := cl2.send(context.Background(), "GET", "/", nil, ""); err != nil {
			t.Fatal(err)
		}
	}
	// Ten sends need ten ticks of 50 ms; one buffered tick is allowed for.
	if d := time.Since(start); d < 440*time.Millisecond {
		t.Errorf("10 requests at 20/s took %v", d)
	}
}

func TestClient_RequestBodyCap(t *testing.T) {
	var hits atomic.Int32
	srv := bubble.Serve(t, http.HandlerFunc(func(http.ResponseWriter, *http.Request) { hits.Add(1) }))
	defer srv.Close()
	b := Budget{}.Clamp()
	cl := newClient(loopbackTarget(t, srv), b, Consent{StateChanging: true})
	defer cl.close()
	if _, err := cl.send(context.Background(), "POST", "/", nil, strings.Repeat("A", int(b.MaxBodyBytes)+1)); err == nil || hits.Load() != 0 {
		t.Fatalf("a body over the cap was sent (err %v, hits %d)", err, hits.Load())
	}
	if _, err := cl.send(context.Background(), "POST", "/", nil, "{}"); err != nil || hits.Load() != 1 {
		t.Fatalf("a small body should be sent: %v", err)
	}
}

// The accepted defers are named on every report, with their reason.
func TestLimits_NameTheAcceptedDefers(t *testing.T) {
	lims := strings.Join(limitsFor(Config{}, nil, nil), "\n")
	for _, want := range []string{"signin-fail-open is not probed from the API: it is covered page-side", "header-injection", "strips CR/LF"} {
		if !strings.Contains(lims, want) {
			t.Errorf("limits do not say %q:\n%s", want, lims)
		}
	}
}
