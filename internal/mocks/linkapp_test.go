package mocks

import (
	"bytes"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"
)

// accounts is a small made-up app with an emailed sign-up link: the app under
// test for the link playbooks. With no bugs it does everything right; each bug
// is one mistake real apps make with emailed links.
type accounts struct {
	mu       sync.Mutex
	bugs     map[string]bool
	web      string // the app's own address
	mailURL  string
	users    map[string]*account
	tokens   map[string]*linkToken
	sessions map[string]string // cookie value -> address
	asked    map[string][]time.Time
	client   *http.Client
}

type account struct {
	status string // pending, verified, bounced
	latest string // the newest token
	asker  string // the session of the browser that signed up
}

type linkToken struct {
	email   string
	used    bool
	expired bool
}

func newAccounts(bugs ...string) *accounts {
	a := &accounts{bugs: map[string]bool{}, users: map[string]*account{}, tokens: map[string]*linkToken{}, sessions: map[string]string{}, asked: map[string][]time.Time{}, client: &http.Client{Timeout: 8 * time.Second}}
	for _, b := range bugs {
		a.bugs[b] = true
	}
	return a
}

func randHex(n int) string {
	b := make([]byte, n)
	rand.Read(b)
	return hex.EncodeToString(b)
}

func (a *accounts) session(r *http.Request) string {
	if c, err := r.Cookie("sid"); err == nil {
		return c.Value
	}
	return ""
}

func (a *accounts) signIn(w http.ResponseWriter, email string) string {
	sid := randHex(16)
	a.sessions[sid] = email
	http.SetCookie(w, &http.Cookie{Name: "sid", Value: sid, Path: "/", HttpOnly: true})
	return sid
}

// mail sends through the Postmark mock, outside the lock.
func (a *accounts) mail(to, subject, body, link string) {
	host := a.web
	if a.bugs["prod_links"] {
		host = "https://app.example.com"
	}
	html, text := "<p>"+body+"</p>", body
	if link != "" {
		u := host + link
		html += `<p><a href="` + u + `">Confirm your address</a></p>`
		text += "\n\n" + u + "\n"
	}
	msg := map[string]any{"From": "hello@example.com", "To": to, "Subject": subject, "HtmlBody": html, "TextBody": text, "MessageStream": "outbound"}
	if a.bugs["tracked"] { // not a bug: Postmark's link tracking, which wraps every link in a redirect
		msg["TrackLinks"] = "HtmlAndText"
	}
	b, _ := json.Marshal(msg)
	req, _ := http.NewRequest("POST", a.mailURL+"/email", bytes.NewReader(b))
	req.Header.Set("X-Postmark-Server-Token", "POSTMARK_API_TEST")
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "application/json")
	if resp, err := a.client.Do(req); err == nil {
		resp.Body.Close()
	}
}

func (a *accounts) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	reply := func(code int, v any) {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(code)
		json.NewEncoder(w).Encode(v)
	}
	switch {
	case r.URL.Path == "/signup" && r.Method == "POST":
		var in struct{ Email string }
		json.NewDecoder(r.Body).Decode(&in)
		email := strings.ToLower(in.Email)
		a.mu.Lock()
		now := time.Now()
		recent := slices.DeleteFunc(a.asked[email], func(t time.Time) bool { return now.Sub(t) > time.Minute })
		if len(recent) >= 3 && !a.bugs["no_resend_limit"] {
			a.asked[email] = recent
			a.mu.Unlock()
			reply(429, map[string]string{"error": "too many requests, try again in a minute"})
			return
		}
		a.asked[email] = append(recent, now)
		u := a.users[email]
		if u != nil && u.status == "verified" {
			a.mu.Unlock()
			if a.bugs["leaks_account"] {
				reply(409, map[string]string{"error": "an account with this address already exists"})
				return
			}
			a.mail(email, "You already have an account", "Someone asked to sign up with this address, which already has an account.", "")
			reply(200, map[string]string{"status": "check your email"})
			return
		}
		if u == nil {
			u = &account{status: "pending", asker: a.signIn(w, email)}
			a.users[email] = u
		}
		tok := randHex(16)
		if !a.bugs["accepts_old_token"] && u.latest != "" {
			a.tokens[u.latest].expired = true
		}
		u.latest = tok
		a.tokens[tok] = &linkToken{email: email}
		a.mu.Unlock()
		a.mail(email, "Confirm your address", "Confirm your address to finish signing up.", "/verify?token="+tok)
		reply(200, map[string]string{"status": "check your email"})
	case r.URL.Path == "/verify":
		if (r.Method == "GET" || r.Method == "HEAD") && !a.bugs["consume_on_get"] {
			w.Header().Set("Content-Type", "text/html")
			fmt.Fprintf(w, `<form method="post"><button>Confirm</button></form>`)
			return
		}
		given := r.URL.Query().Get("token")
		a.mu.Lock()
		defer a.mu.Unlock()
		t := a.tokens[given]
		if t == nil && a.bugs["accepts_truncated"] && len(given) >= 8 {
			for k, v := range a.tokens {
				if strings.HasPrefix(k, given) {
					t = v
				}
			}
		}
		if t == nil || t.expired && !(a.bugs["ignores_expiry"] && t.email != "") || t.used && !a.bugs["accepts_reused"] {
			reply(400, map[string]string{"error": "this link has expired or was already used; ask for a new one"})
			return
		}
		u := a.users[t.email]
		if a.bugs["needs_session"] && a.session(r) != u.asker {
			reply(400, map[string]string{"error": "open the link in the browser you signed up in"})
			return
		}
		target := t.email
		if who := a.sessions[a.session(r)]; a.bugs["verifies_session_user"] && who != "" {
			target = who
		}
		t.used = true
		a.users[target].status = "verified"
		a.signIn(w, target)
		reply(200, map[string]string{"status": "verified"})
	case r.URL.Path == "/me":
		a.mu.Lock()
		who := a.sessions[a.session(r)]
		a.mu.Unlock()
		if who == "" {
			reply(401, map[string]string{"error": "not signed in"})
			return
		}
		reply(200, map[string]string{"email": who})
	case r.URL.Path == "/test/account":
		a.mu.Lock()
		st := "none"
		if u := a.users[strings.ToLower(r.URL.Query().Get("email"))]; u != nil {
			st = u.status
		}
		a.mu.Unlock()
		reply(200, map[string]string{"status": st})
	case r.URL.Path == "/test/expire":
		var in struct{ Email string }
		json.NewDecoder(r.Body).Decode(&in)
		a.mu.Lock()
		for _, t := range a.tokens {
			if t.email == strings.ToLower(in.Email) {
				t.expired = true
			}
		}
		a.mu.Unlock()
		reply(200, map[string]string{"status": "expired"})
	case r.URL.Path == "/hook/postmark":
		var ev map[string]any
		json.NewDecoder(r.Body).Decode(&ev)
		if ev["RecordType"] == "Bounce" && !a.bugs["ignores_bounce"] {
			a.mu.Lock()
			if u := a.users[strings.ToLower(fmt.Sprint(ev["Email"]))]; u != nil && u.status == "pending" {
				u.status = "bounced"
			}
			a.mu.Unlock()
		}
		w.WriteHeader(200)
	default:
		http.NotFound(w, r)
	}
}

const linkAppJSON = `{
  "links": [{
    "name": "signup",
    "start": {"method": "POST", "path": "/signup", "body": {"email": "{email}"}},
    "state": {"method": "GET", "path": "/test/account?email={email}", "field": "status",
              "values": {"done": ["verified"], "pending": ["pending"], "undeliverable": ["bounced"]}},
    "session": {"method": "GET", "path": "/me", "field": "email"},
    "expire": {"method": "POST", "path": "/test/expire", "body": {"email": "{email}"}},
    "link": "/verify"
  }],
  "wait_seconds": 5
}`

func openAccounts(t *testing.T, bugs ...string) *Set {
	t.Helper()
	dir := t.TempDir()
	write(t, dir, AppFile, linkAppJSON)
	a := newAccounts(bugs...)
	web := httptest.NewServer(a)
	t.Cleanup(web.Close)
	a.web = web.URL
	set, err := Open(Options{ProjectDir: dir, App: web.URL, Services: []ServiceConfig{{Name: "postmark", Webhook: web.URL + "/hook/postmark"}},
		Advanced: func() bool { return true }, Warn: func(n, m string) { t.Errorf("%s: %s", n, m) }})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(set.Close)
	a.mailURL = set.Server("postmark").URL()
	return set
}

func linkPlaybook(p PlaybookInfo) bool { return slices.Contains(p.Needs, "links") }

// Every check of every link playbook passes for an app that gets links right:
// none is left not_checked, so each one is really exercised.
func TestLinkPlaybooksPassAGoodApp(t *testing.T) {
	for _, p := range Playbooks() {
		if !linkPlaybook(p) {
			continue
		}
		t.Run(p.ID, func(t *testing.T) {
			rep := play(t, openAccounts(t), p.ID, 42)
			for _, c := range rep.Checks {
				if c.Result != "passed" {
					t.Errorf("%q is %s:\n%s", c.Name, c.Result, dump(rep))
				}
			}
			if rep.Result != "passed" {
				t.Errorf("%s", dump(rep))
			}
		})
	}
}

// Every link playbook catches the mistake it exists for, in the check that
// names it.
func TestLinkPlaybooksCatchTheirBug(t *testing.T) {
	cases := []struct{ playbook, bug, check string }{
		{"link-scanner", "consume_on_get", "A scanner opening the link does not finish the flow"},
		{"link-scanner", "prod_links", "A scanner opening the link does not finish the flow"},
		{"link-superseded", "accepts_old_token", "The older link stops working after a resend"},
		{"link-bad-token", "accepts_truncated", "A cut-off link does not finish the flow"},
		{"link-bad-token", "accepts_reused", "A used link does not work twice"},
		{"link-bad-token", "ignores_expiry", "An expired link does not finish the flow"},
		{"link-other-device", "needs_session", "The link works on a device with no session"},
		{"link-other-device", "verifies_session_user", "The link acts for its owner, not whoever is signed in"},
		{"link-other-device", "verifies_session_user", "The signed-in account is not changed by someone else's link"},
		{"link-undeliverable", "ignores_bounce", "The app tells the person the email could not be delivered"},
		{"link-resend-abuse", "leaks_account", "The reply does not show whether an account exists"},
		{"link-resend-abuse", "no_resend_limit", "Resends are rate-limited"},
	}
	covered := map[string]bool{}
	for _, c := range cases {
		covered[c.playbook] = true
		t.Run(c.playbook+"/"+c.bug, func(t *testing.T) {
			rep := play(t, openAccounts(t, c.bug), c.playbook, 7)
			for _, k := range rep.Checks {
				if k.Name == c.check && k.Result == "failed" && k.Why != "" {
					return
				}
			}
			t.Errorf("%q did not fail:\n%s", c.check, dump(rep))
		})
	}
	for _, p := range Playbooks() {
		if linkPlaybook(p) && !covered[p.ID] {
			t.Errorf("no buggy app proves that %s catches anything", p.ID)
		}
	}
}

// The links in a captured message are found in the HTML and the text, in
// order, without repeats or trailing punctuation.
func TestMessageLinks(t *testing.T) {
	got := messageLinks(`<a href="http://a.test/x?t=1&amp;u=2">x</a> <a href='https://b.test/y'>y</a>`, "Go to http://a.test/x?t=1&u=2. Or (https://c.test/z).\nhttps://b.test/y")
	want := []string{"http://a.test/x?t=1&u=2", "https://b.test/y", "https://c.test/z"}
	if !slices.Equal(got, want) {
		t.Fatalf("links = %q, want %q", got, want)
	}
	if n := len(messageLinks(strings.Repeat(`<a href="http://a.test/`+randHex(2)+`">`, 200), "")); n > maxLinks {
		t.Fatalf("kept %d links, more than %d", n, maxLinks)
	}
}

// With Postmark's link tracking on, the links in the email are redirects
// through Postmark: the playbooks follow them and still judge the app.
func TestLinkPlaybooksFollowTrackingLinks(t *testing.T) {
	for _, id := range []string{"link-scanner", "link-bad-token", "link-superseded"} {
		t.Run(id, func(t *testing.T) {
			rep := play(t, openAccounts(t, "tracked"), id, 5)
			for _, c := range rep.Checks {
				if c.Result != "passed" {
					t.Errorf("%q is %s:\n%s", c.Name, c.Result, dump(rep))
				}
			}
		})
	}
	t.Run("bug still caught", func(t *testing.T) {
		rep := play(t, openAccounts(t, "tracked", "consume_on_get"), "link-scanner", 5)
		for _, k := range rep.Checks {
			if k.Name == "A scanner opening the link does not finish the flow" && k.Result == "failed" {
				return
			}
		}
		t.Errorf("a scanner through a tracking link was not caught:\n%s", dump(rep))
	})
}
