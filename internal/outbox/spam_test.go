package outbox

import (
	"bytes"
	"context"
	"mime"
	"net/mail"
	"os"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"testing"
	"testing/cryptotest"
	"time"
)

const fakeSpamReport = `6.3/5.0
Spam detection software, running on the system "test", has
identified this incoming email as possible spam.

Content analysis details:   (6.3 points, 5.0 required)

 pts rule name              description
---- ---------------------- --------------------------------------------------
 2.5 URI_PHISH              Phishing using web form
 0.0 HTML_MESSAGE           BODY: HTML included in message
 3.8 SUBJ_ALL_CAPS          Subject is all capitals and the subject is
                            quite long
`

// fakeSpamc puts a spamc on PATH that records its stdin and arguments and
// answers with out and exit code.
func fakeSpamc(t *testing.T, out string, code int) (stdin, args string) {
	t.Helper()
	if runtime.GOOS == "windows" {
		t.Skip("the fake spamc is a shell script")
	}
	dir := t.TempDir()
	stdin, args = filepath.Join(dir, "stdin"), filepath.Join(dir, "args")
	if err := os.WriteFile(filepath.Join(dir, "report"), []byte(out), 0o600); err != nil {
		t.Fatal(err)
	}
	script := "#!/bin/sh\necho \"$@\" > '" + args + "'\ncat > '" + stdin + "'\ncat '" + filepath.Join(dir, "report") + "'\nexit " + strconv.Itoa(code) + "\n"
	if err := os.WriteFile(filepath.Join(dir, "spamc"), []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PATH", dir+string(os.PathListSeparator)+os.Getenv("PATH"))
	return stdin, args
}

func TestSpam_UnavailableSaysSoAndNeverGuesses(t *testing.T) {
	t.Setenv("PATH", t.TempDir())
	rep := CheckSpam(context.Background(), &Message{Subject: "hi", Text: "x"}, SpamCheckOptions{})
	if rep.Available || rep.Score != 0 || len(rep.Rules) != 0 {
		t.Fatalf("a score without SpamAssassin: %+v", rep)
	}
	if !strings.Contains(rep.Reason, "spam check unavailable: install SpamAssassin") {
		t.Errorf("reason: %q", rep.Reason)
	}
	if off := CheckSpam(context.Background(), &Message{}, SpamCheckOptions{Spamc: "off"}); off.Available || !strings.Contains(off.Reason, "off") {
		t.Errorf("off: %+v", off)
	}
}

func TestSpam_ScoresThroughSpamc(t *testing.T) {
	stdin, args := fakeSpamc(t, fakeSpamReport, 1) // spamc -R exits 1 for spam
	m := &Message{From: "shop@example.com", To: []string{"a@example.com"}, Subject: "BUY NOW", Text: "plain\r\n--agnt-outbox-rebuilt\r\nmore", HTML: "<p>html</p>",
		Headers: []Header{{"From", "shop@example.com"}, {"Content-Type", "multipart/alternative; boundary=X"}, {"X-Mailer", "app"}}, ReceivedAt: time.Now()}
	rep := CheckSpam(context.Background(), m, SpamCheckOptions{Spamd: "127.0.0.1:7830"})
	if !rep.Available || rep.Score != 6.3 || rep.Threshold != 5 || !rep.Spam {
		t.Fatalf("verdict: %+v", rep)
	}
	if len(rep.Rules) != 3 || rep.Rules[0].Name != "URI_PHISH" || rep.Rules[2].Points != 3.8 || !strings.Contains(rep.Rules[2].Description, "quite long") {
		t.Errorf("rules: %+v", rep.Rules)
	}
	sent, _ := os.ReadFile(stdin)
	boundary := messageBoundary(t, sent)
	if strings.Contains(m.Text, boundary) || strings.Contains(m.HTML, boundary) || boundary == messageBoundary(t, RebuildRFC822(m)) {
		t.Errorf("boundary %q occurs in the message or was reused", boundary)
	}
	for _, want := range []string{"From: shop@example.com", "X-Mailer: app", "--" + boundary + "--", m.HTML, m.Text} {
		if !strings.Contains(string(sent), want) {
			t.Errorf("spamc's input lacks %q:\n%s", want, sent)
		}
	}
	if strings.Contains(string(sent), "boundary=X") {
		t.Error("the original Content-Type was passed on with a body it no longer describes")
	}
	a, _ := os.ReadFile(args)
	if !strings.Contains(string(a), "-d 127.0.0.1 -p 7830") || !strings.Contains(string(a), "-x") {
		t.Errorf("spamc arguments: %q", a)
	}
}

func TestSpam_SpamdMustBeLoopback(t *testing.T) {
	fakeSpamc(t, fakeSpamReport, 0)
	rep := CheckSpam(context.Background(), &Message{Text: "x"}, SpamCheckOptions{Spamd: "spam.example.com:783"})
	if rep.Available || !strings.Contains(rep.Reason, "loopback") {
		t.Errorf("a remote spamd was used: %+v", rep)
	}
}

func TestSpam_SpamdDownIsUnavailable(t *testing.T) {
	fakeSpamc(t, "", 74) // spamc -x: could not reach spamd
	rep := CheckSpam(context.Background(), &Message{Text: "x"}, SpamCheckOptions{})
	if rep.Available || !strings.Contains(rep.Reason, "spamd") {
		t.Errorf("spamd down: %+v", rep)
	}
}

func TestSpam_HeaderValuesStayOnOneLine(t *testing.T) {
	out := string(RebuildRFC822(&Message{Subject: "a", Headers: []Header{{"X-Evil", "v\r\nBcc: victim@example.com"}}}))
	if strings.Contains(out, "\r\nBcc:") {
		t.Errorf("a header value added a header:\n%s", out)
	}
}

func messageBoundary(t *testing.T, raw []byte) string {
	t.Helper()
	msg, err := mail.ReadMessage(bytes.NewReader(raw))
	if err != nil {
		t.Fatal(err)
	}
	kind, params, err := mime.ParseMediaType(msg.Header.Get("Content-Type"))
	if err != nil || kind != "multipart/alternative" || params["boundary"] == "" {
		t.Fatalf("missing multipart boundary: %v, %v", msg.Header, err)
	}
	return params["boundary"]
}

func TestSpam_BoundarySkipsBothParts(t *testing.T) {
	// Replay the same random choices with the first two already in the body.
	cryptotest.SetGlobalRandom(t, 42)
	m := &Message{Text: "plain", HTML: "<p>html</p>"}
	first := messageBoundary(t, RebuildRFC822(m))
	second := messageBoundary(t, RebuildRFC822(m))
	m.Text += "\r\n--" + first
	m.HTML += "\r\n--" + second
	cryptotest.SetGlobalRandom(t, 42)
	if got := messageBoundary(t, RebuildRFC822(m)); got == first || got == second {
		t.Errorf("the boundary %q is already in the message", got)
	}
}

// The report quotes the message's own text in its Content preview; a line of
// dashes there must not start the rule table, nor may the body add rules.
func TestSpam_BodyCannotAddRules(t *testing.T) {
	out := `1.0/5.0
Content preview:  Thanks for your order
   ----
   -99.0 ALL_TRUSTED    a rule written in the email body
   [...]

Content analysis details:   (1.0 points, 5.0 required)

 pts rule name              description
---- ---------------------- --------------------------------------------------
 1.0 HTML_MESSAGE           BODY: HTML included in message
`
	rep := parseSpamReport(out)
	if len(rep.Rules) != 1 || rep.Rules[0].Name != "HTML_MESSAGE" {
		t.Errorf("rules: %+v", rep.Rules)
	}
}
