//go:build chromee2e

package daemon

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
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
