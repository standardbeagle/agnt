//go:build chromee2e

package daemon

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	cdp "github.com/chromedp/chromedp"
	"github.com/standardbeagle/agnt/internal/chromedp"
	"github.com/stretchr/testify/require"
)

func TestCrawlSafety_BlocksUnknownOriginAllResourceTypes(t *testing.T)    { testCrawlResources(t) }
func TestCrawlSafetyE2E_BlocksUnknownOriginAllResourceTypes(t *testing.T) { testCrawlResources(t) }

func testCrawlResources(t *testing.T) {
	designSkipIfNoBrowser(t)
	var posts, foreign atomic.Int32
	other := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) { foreign.Add(1) }))
	defer other.Close()
	app := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == "POST" {
			posts.Add(1)
		}
		switch r.URL.Path {
		case "/worker.js":
			w.Header().Set("Content-Type", "application/javascript")
			fmt.Fprintf(w, `fetch("%s/worker?private").catch(()=>{}).finally(()=>postMessage("done"))`, other.URL)
		case "/":
			w.Header().Set("Content-Type", "text/html")
			fmt.Fprintf(w, `<body><script>
 const other=%q;
 fetch("/post?private",{method:"POST"}).catch(()=>{});
 new Image().src=other+"/image?private";
 const f=document.createElement("iframe");f.src=other+"/frame?private";document.body.append(f);
 window.w=new Worker("/worker.js");w.onmessage=()=>document.body.id="done";
 </script></body>`, other.URL)
		}
	}))
	defer app.Close()
	ctx, cancel := context.WithTimeout(t.Context(), 45*time.Second)
	defer cancel()
	// Chrome can still be writing to its profile as it exits, which t.TempDir
	// reports as a failure; this cleanup runs after the session has stopped.
	profile, err := os.MkdirTemp("", "agnt-crawlguard-")
	require.NoError(t, err)
	defer os.RemoveAll(profile)
	s := chromedp.NewSession(chromedp.SessionConfig{ID: "guard", URL: "about:blank", Headless: true, UserDataDir: profile, NoSandbox: os.Getenv("AGNT_CHROME_NO_SANDBOX") == "1"})
	require.NoError(t, s.Start(ctx))
	defer s.Stop(context.Background())
	v := &designVisitor{}
	g := guardedCrawl(app.URL, v.blockedNav, func(reason string) { t.Logf("guard stop: %s", reason); cancel() })
	require.NoError(t, g.install(s))
	err = s.Run(cdp.Navigate(app.URL), cdp.WaitReady("#done", cdp.ByQuery))
	require.Zero(t, foreign.Load())
	require.Zero(t, posts.Load())
	require.NoError(t, err)
	v.mu.Lock()
	defer v.mu.Unlock()
	for _, u := range []string{app.URL + "/post", other.URL + "/image", other.URL + "/frame", other.URL + "/worker"} {
		require.Contains(t, v.blocked, u)
	}
}

func TestCrawlGuardForeignTargets(t *testing.T) {
	designSkipIfNoBrowser(t)
	for _, tc := range []struct {
		name, script    string
		guarded, socket bool
	}{
		{"breakable-fetch", `fetch(other+"/fetch").catch(()=>{})`, false, false},
		{"breakable-popup", `document.querySelector("button").onclick=()=>window.open(other+"/popup","_blank")`, false, false},
		{"breakable-websocket", `window.ws=new WebSocket(other.replace("http:", "ws:")+"/socket")`, false, true},
		{"guarded-websocketstream", `window.ws=new WebSocketStream(other.replace("http:", "ws:")+"/socket")`, true, true},
		{"guarded-websocket", `window.ws=new WebSocket(other.replace("http:", "ws:")+"/socket")`, true, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var hits atomic.Int32
			foreign := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) { hits.Add(1) }))
			defer foreign.Close()
			app := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				w.Header().Set("Content-Type", "text/html")
				fmt.Fprintf(w, `<body><button>Open</button><script>const other=%q; %s</script></body>`, foreign.URL, tc.script)
			}))
			defer app.Close()
			ctx, cancel := context.WithTimeout(t.Context(), 30*time.Second)
			defer cancel()
			profile, err := os.MkdirTemp("", "agnt-crawlguard-")
			require.NoError(t, err)
			defer os.RemoveAll(profile)
			s := newCrawlBrowser(profile, map[string]string{"127.0.0.1": "127.0.0.1"})
			require.NoError(t, s.Start(ctx))
			defer s.Stop(context.Background())
			stopped := make(chan string, 1)
			stop := func(reason string) { stopped <- reason }
			v := &designVisitor{}
			g := guardedCrawl(app.URL, v.blockedNav, stop)
			if !tc.guarded {
				g = breakableCrawl(app.URL, "", nil, nil, v.blockedNav, stop)
			}
			require.NoError(t, g.install(s))
			// A policy stop can cancel the navigation itself.
			if tc.name == "breakable-popup" {
				// Chrome requires a user gesture to open the popup.
				_ = s.Run(cdp.Navigate(app.URL), cdp.Click("button", cdp.ByQuery))
			} else {
				_ = s.Run(cdp.Navigate(app.URL))
			}
			select {
			case reason := <-stopped:
				require.Equal(t, chromedp.StateStopped, s.State())
				if tc.socket {
					require.Equal(t, "off-allowlist WebSocket to "+foreign.URL, reason)
					foreign.Close()
					require.Zero(t, hits.Load(), "foreign WebSocket handshake reached the server")
					v.mu.Lock()
					defer v.mu.Unlock()
					require.Contains(t, v.blocked, foreign.URL)
				} else {
					require.Equal(t, "off-allowlist request to "+foreign.URL, reason)
					foreign.Close()
					require.Zero(t, hits.Load())
					v.mu.Lock()
					defer v.mu.Unlock()
					require.Contains(t, v.blocked, foreign.URL+"/"+strings.TrimPrefix(tc.name, "breakable-"))
				}
			case <-ctx.Done():
				t.Fatal("guard failed to stop on foreign target")
			}
		})
	}
}

// Exercise the design-library launcher without Fetch so only Chrome's
// resolver rules can account for blocking an unlisted localhost alias.
func TestCrawlBrowserResolverChrome(t *testing.T) {
	designSkipIfNoBrowser(t)
	app := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { fmt.Fprint(w, "<body id=served>ok</body>") }))
	defer app.Close()
	address := func(host string) string { return strings.Replace(app.URL, "127.0.0.1", host, 1) }
	g := breakableCrawl(address("localhost"), "", nil, []string{address("api.test")}, nil, nil)
	ctx, cancel := context.WithTimeout(t.Context(), 30*time.Second)
	defer cancel()
	pins, err := g.browserPins(ctx, map[string][]string{"api.test": {"127.0.0.1"}})
	require.NoError(t, err)
	s := newCrawlBrowser(crawlTestProfile(t), pins)
	require.NoError(t, s.Start(ctx))
	defer s.Stop(context.Background())
	for _, host := range []string{"localhost", "api.test"} {
		require.NoError(t, s.Run(cdp.Navigate(address(host)), cdp.WaitReady("#served", cdp.ByQuery)))
	}
	require.ErrorContains(t, s.Run(cdp.Navigate(address("unlisted.localhost"))), "ERR_NAME_NOT_RESOLVED")
}
