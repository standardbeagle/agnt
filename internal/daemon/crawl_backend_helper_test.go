//go:build unix

package daemon

import (
	"fmt"
	"net"
	"net/http"
	"os"
	"strconv"
)

// runCrawlBackend is the crawl tests' dev backend (see crawlBackendEnv): a
// loopback HTTP server that records each path in ./hits, answers /canary by
// calling the Postmark mock with the crawl nonce, and writes its port to
// ./port. Re-executing the test binary keeps the fixture independent of a
// python3 on the host.
func runCrawlBackend(port string) {
	p, err := strconv.Atoi(port)
	if err != nil {
		fmt.Fprintln(os.Stderr, "crawl backend: bad port", port)
		os.Exit(2)
	}
	ln, err := net.Listen("tcp", net.JoinHostPort("127.0.0.1", strconv.Itoa(p)))
	if err != nil {
		fmt.Fprintln(os.Stderr, "crawl backend:", err)
		os.Exit(2)
	}
	h := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if f, err := os.OpenFile("hits", os.O_APPEND|os.O_CREATE|os.O_WRONLY, 0o600); err == nil {
			fmt.Fprintln(f, r.URL.RequestURI())
			f.Close()
		}
		if r.URL.Path == "/canary" {
			req, _ := http.NewRequest("GET", os.Getenv("POSTMARK_URL")+"/templates?Count=10&Offset=0", nil)
			req.Header.Set("X-Postmark-Server-Token", "POSTMARK_API_TEST")
			req.Header.Set("X-Agnt-Crawl-Run", r.Header.Get("X-Agnt-Crawl-Run"))
			if res, err := http.DefaultClient.Do(req); err == nil {
				res.Body.Close()
			}
		}
		w.WriteHeader(200)
	})
	tmp := "port.tmp"
	if err := os.WriteFile(tmp, []byte(strconv.Itoa(ln.Addr().(*net.TCPAddr).Port)), 0o600); err == nil {
		os.Rename(tmp, "port")
	}
	_ = http.Serve(ln, h)
	os.Exit(0)
}
