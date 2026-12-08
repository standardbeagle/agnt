package proxy

import (
	"net/http"
	"regexp"
	"strings"
	"testing"

	"github.com/standardbeagle/agnt/internal/publish"
)

func boardRevision(html, css string) *publish.PublishedWalkthrough {
	return &publish.PublishedWalkthrough{Version: publish.SchemaV1, ID: "checkout", Title: "Checkout",
		Board: &publish.Board{HTML: html, CSS: css}}
}

// A published board is the page: its markup in the body, its CSS in the one
// nonced <style>, and the response headers exactly the self-contained shape.
func TestBoardShareRendersTheBoardUnderTheUnchangedCSP(t *testing.T) {
	rev := boardRevision(`<div data-b="root" class="agb wf"><p>Pay now</p></div>`, `.agb [data-b="root"]{display:grid;}`)
	h := NewPublicHandler(&fakeVerifier{token: validToken, rev: rev, id: subShareID}, nil, 0)
	w := do(h, http.MethodGet, sharePrefix+validToken, "", nil)
	if w.Code != http.StatusOK {
		t.Fatalf("board share: got %d", w.Code)
	}
	body := w.Body.String()
	if !strings.Contains(body, `<body><div data-b="root" class="agb wf"><p>Pay now</p></div></body>`) {
		t.Fatalf("board markup is not the page body:\n%s", body)
	}
	csp := w.Header().Get("Content-Security-Policy")
	nonce := regexp.MustCompile(`'nonce-([^']+)'`).FindStringSubmatch(csp)
	if nonce == nil {
		t.Fatalf("no style nonce in %q", csp)
	}
	if !strings.Contains(body, `<style nonce="`+nonce[1]+`">.agb [data-b="root"]{display:grid;}</style>`) {
		t.Fatalf("board CSS is not in a style element carrying the response nonce:\n%s", body)
	}
	// Literal pin: a board widens nothing.
	styleSrc, _ := cspDirective(csp, "style-src")
	if styleSrc != "'self' 'nonce-"+nonce[1]+"'" {
		t.Fatalf("style-src = %q", styleSrc)
	}
	scriptSrc, _ := cspDirective(csp, "script-src")
	if scriptSrc != "'"+h.cspHash+"'" {
		t.Fatalf("script-src = %q, want the bundle hash alone", scriptSrc)
	}
}

// The sink sanitizes again: a stored record whose markup skipped validation
// (here, built directly) still renders only allowlisted markup, and CSS that
// fails the board rule is never served.
func TestBoardShareSanitizesAtTheSink(t *testing.T) {
	rev := boardRevision(`<div data-b="root" onclick="steal()">x<script>steal()</script><meta http-equiv="refresh" content="0;url=https://evil.example"></div>`, `.agb{}`)
	h := NewPublicHandler(&fakeVerifier{token: validToken, rev: rev, id: subShareID}, nil, 0)
	body := do(h, http.MethodGet, sharePrefix+validToken, "", nil).Body.String()
	for _, bad := range []string{"steal", "<script>steal", "refresh", "evil.example"} {
		if strings.Contains(body, bad) {
			t.Fatalf("unsanitized markup reached the page (%q):\n%s", bad, body)
		}
	}
	if !strings.Contains(body, `<body><div data-b="root">x</div></body>`) {
		t.Fatalf("sanitized board missing:\n%s", body)
	}

	breakout := boardRevision(`<p>x</p>`, `p{}</style><script>steal()</script><style>`)
	h = NewPublicHandler(&fakeVerifier{token: validToken, rev: breakout, id: subShareID}, nil, 0)
	body = do(h, http.MethodGet, sharePrefix+validToken, "", nil).Body.String()
	if strings.Contains(body, "steal") {
		t.Fatalf("CSS breakout reached the page:\n%s", body)
	}
	if !strings.Contains(body, "This board could not be shown.") {
		t.Fatalf("a refused board must say so, not render blank:\n%s", body)
	}
}
