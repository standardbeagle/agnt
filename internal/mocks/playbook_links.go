package mocks

import (
	"encoding/json"
	"fmt"
	"html"
	"io"
	"net"
	"net/http"
	"net/http/cookiejar"
	"net/url"
	"reflect"
	"regexp"
	"slices"
	"strings"
	"time"
)

// Flows that finish from a link in an email: sign-up verification, password
// reset, sign-in links, invites. The app owns the flow; the person finishes it
// from their inbox. These playbooks start a flow the way the app's page would,
// find the message the email mock captured, and open its link the ways links
// really get opened: by a mail scanner first, on another device, after a
// resend, cut short by a mail client, or twice. Then they read the flow's
// state from the app.
//
// They work with every email mock (the link comes from the captured message,
// whichever provider sent it). docs/mocks/postmark-coverage.md section E.

// linkFlow is one flow in app.json's links list.
type linkFlow struct {
	// Name says which flow this is in the report: "signup", "reset",
	// "login", "verify" or anything else.
	Name string `json:"name"`
	// Setup optionally makes {email} an account before the flow starts, for
	// flows that email only existing accounts (password reset, sign-in
	// links): a test-only request such as POST /test/users.
	Setup *appRequest `json:"setup"`
	// Start asks the app to send the message, as its page would. {email} is
	// the address the playbook made up.
	Start *appRequest `json:"start"`
	// Confirm is how a person finishes once the link's page is open. Without
	// it the playbook submits the page the way its form would: a POST to the
	// page's own address. {link} is that page's path and query, {token} the
	// token in it.
	Confirm *appRequest `json:"confirm"`
	// State reads the flow's state for {email}. values must name "done" and
	// "pending"; "undeliverable" is for an address the provider bounced.
	State *appState `json:"state"`
	// Session optionally reads who is signed in on a device: field is where
	// the answer has the signed-in address ("" when nobody is).
	Session *appState `json:"session"`
	// Link picks the flow's link out of the message by path prefix, when the
	// message has others. Default: the first link to the app.
	Link string `json:"link"`
	// Token names the query parameter that holds the token (default
	// "token"); without one, the token is the link's last path segment.
	Token string `json:"token"`
	// Expire is an optional test-only request that expires {email}'s
	// outstanding link, so the expired-link case can be checked.
	Expire *appRequest `json:"expire"`
}

func (a *appSpec) checkLinks(check func(string, *appRequest) error) error {
	for i, f := range a.Links {
		if f == nil || f.Name == "" {
			return fmt.Errorf("%s: links[%d] needs a name", AppFile, i)
		}
		where := "links." + f.Name
		if f.Start == nil || f.State == nil {
			return fmt.Errorf("%s: %s needs start and state", AppFile, where)
		}
		if _, ok := f.State.Values["done"]; !ok {
			return fmt.Errorf("%s: %s.state.values needs \"done\" (the flow finished) and \"pending\" (waiting for the link)", AppFile, where)
		}
		if _, ok := f.State.Values["pending"]; !ok {
			return fmt.Errorf("%s: %s.state.values needs \"pending\" (waiting for the link) as well as \"done\"", AppFile, where)
		}
		if f.State.Field == "" {
			return fmt.Errorf("%s: %s.state needs a field", AppFile, where)
		}
		reqs := map[string]*appRequest{"start": f.Start, "state": &f.State.appRequest, "expire": f.Expire, "setup": f.Setup}
		if f.Session != nil {
			if f.Session.Field == "" {
				return fmt.Errorf("%s: %s.session needs a field: where the answer has the signed-in address", AppFile, where)
			}
			reqs["session"] = &f.Session.appRequest
		}
		if f.Confirm != nil && f.Confirm.Path != "{link}" {
			reqs["confirm"] = f.Confirm
		}
		for n, r := range reqs {
			if r != nil {
				if err := check(where+"."+n, r); err != nil {
					return err
				}
			}
		}
		if f.Confirm != nil && f.Confirm.Path == "{link}" {
			if err := check(where+".confirm", &appRequest{Method: f.Confirm.Method, Path: "/"}); err != nil {
				return err
			}
			f.Confirm.Method = strings.ToUpper(f.Confirm.Method)
		}
		if f.Link != "" && !strings.HasPrefix(f.Link, "/") {
			return fmt.Errorf("%s: %s.link must be a path prefix that starts with /", AppFile, where)
		}
		if f.Token == "" {
			f.Token = "token"
		}
	}
	return nil
}

func init() {
	playbooks = append(playbooks,
		playbook{PlaybookInfo{"link-scanner", "A mail scanner opens the link first", "Mail security scanners and link previews fetch every link before the person sees the email. A visit must not finish the flow or use up the link.", []string{"email", "links"}, "any email mock"}, linkScanner},
		playbook{PlaybookInfo{"link-superseded", "The person asks for another email", "The first email is slow or lost, so the person asks again. The older link must stop working; the newest one must work.", []string{"email", "links"}, "any email mock"}, linkSuperseded},
		playbook{PlaybookInfo{"link-bad-token", "A cut-off, used or expired link", "A mail client wraps the link and cuts the token short; the person clicks a link that already worked; the link has expired.", []string{"email", "links"}, "any email mock"}, linkBadToken},
		playbook{PlaybookInfo{"link-other-device", "The link is opened somewhere else", "The person opens the link on their phone, with no session, or on a computer where someone else is signed in.", []string{"email", "links"}, "any email mock"}, linkOtherDevice},
		playbook{PlaybookInfo{"link-undeliverable", "The email bounces", "The address bounces, so the link never arrives. The app has to say so instead of waiting forever.", []string{"email", "mailhook", "links"}, "any email mock that sends bounce webhooks"}, linkUndeliverable},
		playbook{PlaybookInfo{"link-resend-abuse", "Resend floods and account probing", "Someone asks for the email over and over, and probes which addresses have accounts.", []string{"email", "links"}, "any email mock"}, linkResendAbuse},
	)
}

// --- devices -----------------------------------------------------------

// device is a browser the playbook opens links in. Each has its own cookies,
// so a second device has no session; a scanner keeps none at all.
type device struct {
	r    *Run
	name string
	c    *http.Client
	ua   string
}

const scannerUA = "Mozilla/5.0 (compatible; agnt-mock link scanner; like a mail security gateway)"

// device makes a browser. cookies false makes a scanner.
func (r *Run) device(name string, cookies bool) *device {
	c := &http.Client{Transport: r.client.Transport, Timeout: 20 * time.Second,
		// Every hop is dialled through the same transport, which reaches
		// only this machine.
		CheckRedirect: func(_ *http.Request, via []*http.Request) error {
			if len(via) >= 10 {
				return fmt.Errorf("more than 10 redirects")
			}
			return nil
		}}
	if cookies {
		c.Jar, _ = cookiejar.New(nil)
	}
	ua := "Mozilla/5.0 (agnt-mock person on " + name + ")"
	if !cookies {
		ua = scannerUA
	}
	return &device{r: r, name: name, c: c, ua: ua}
}

// opened is a page a device loaded.
type opened struct {
	answered
	page *url.URL // where the redirects ended
}

func (d *device) open(method, u string, form url.Values) opened {
	var body io.Reader
	if form != nil {
		body = strings.NewReader(form.Encode())
	}
	req, err := http.NewRequestWithContext(d.r.ctx, method, u, body)
	if err != nil {
		return opened{answered: answered{err: err}}
	}
	req.Header.Set("User-Agent", d.ua)
	if form != nil {
		req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	}
	begin := time.Now()
	resp, err := d.c.Do(req)
	if err != nil {
		return opened{answered: answered{err: err, took: time.Since(begin)}}
	}
	defer resp.Body.Close()
	b, err := io.ReadAll(io.LimitReader(resp.Body, maxBody))
	return opened{answered: answered{status: resp.StatusCode, raw: string(b), took: time.Since(begin), err: err}, page: resp.Request.URL}
}

// ask makes one of app.json's requests from this device.
func (d *device) ask(req *appRequest, vars map[string]string) answered {
	return d.r.askOn(d.c, d.ua, req, vars)
}

// --- the flow ----------------------------------------------------------

// linkRun is one flow being played.
type linkRun struct {
	r    *Run
	f    *linkFlow
	n    int
	home *device         // the person's own browser
	set  map[string]bool // addresses setup has made accounts for
}

func (r *Run) linkFlows() []*linkRun {
	out := make([]*linkRun, 0, len(r.app.Links))
	for _, f := range r.app.Links {
		out = append(out, &linkRun{r: r, f: f, home: r.device("their computer", true)})
	}
	return out
}

// address makes up a new recipient for this run.
func (l *linkRun) address(tag string) string {
	l.n++
	return fmt.Sprintf("%s-%s-%s%d@example.com", l.f.Name, tag, l.r.nonce, l.n)
}

func (l *linkRun) vars(email string) map[string]string {
	return map[string]string{"email": email}
}

// start asks the app to send the message, from a device. The first time an
// address is used, setup (if any) makes its account first.
func (l *linkRun) start(d *device, email string) answered { return l.startAs(d, email, true) }

// startAs is start; setup false asks for an address that has no account (a
// stranger probing), so setup is not run for it.
func (l *linkRun) startAs(d *device, email string, setup bool) answered {
	if setup && l.f.Setup != nil && !l.set[email] {
		if l.set == nil {
			l.set = map[string]bool{}
		}
		l.set[email] = true
		a := l.r.ask(l.f.Setup, l.vars(email))
		l.r.step("%s: the account for %s is made first: %s", l.f.Name, email, a)
	}
	a := d.ask(l.f.Start, l.vars(email))
	l.r.step("%s: the person asks for the email for %s on %s: %s", l.f.Name, email, d.name, a)
	return a
}

// state reads the flow's state for an address.
func (l *linkRun) state(email string) (string, answered) {
	return l.r.state(l.f.State, l.vars(email))
}

// sentTo counts the messages the email mocks accepted for an address.
func (l *linkRun) sentTo(email string) []Sent {
	var out []Sent
	for _, m := range l.r.mails() {
		if slices.ContainsFunc(m.To, func(t string) bool { return strings.EqualFold(bare(t), email) }) {
			out = append(out, m)
		}
	}
	return out
}

// mail waits for message number n (from 1) to an address.
func (l *linkRun) mail(email string, n int) *Sent {
	end := time.Now().Add(time.Duration(l.r.app.WaitSeconds) * time.Second)
	for {
		if got := l.sentTo(email); len(got) >= n {
			return &got[n-1]
		}
		if time.Now().After(end) || l.r.ctx.Err() != nil {
			return nil
		}
		l.r.sleep(100 * time.Millisecond)
	}
}

// link picks the flow's link out of a message. bad says why there is none to
// open: the playbook opens only links that lead to the app on this machine.
func (l *linkRun) link(m *Sent) (link string, bad string) {
	app, _ := url.Parse(l.r.set.opts.App)
	var elsewhere []string
	for _, raw := range m.Links {
		target := raw
		if t, ok := l.r.set.clickTarget(raw); ok {
			target = t
		}
		u, err := url.Parse(target)
		if err != nil || u.Host == "" {
			continue
		}
		if l.f.Link != "" && !strings.HasPrefix(u.Path, l.f.Link) {
			continue
		}
		if app == nil || !sameAppOrigin(u, app) {
			elsewhere = append(elsewhere, u.Scheme+"://"+u.Host)
			continue
		}
		return raw, ""
	}
	switch {
	case len(elsewhere) > 0:
		return "", fmt.Sprintf("the email's link goes to %s, not the app being tested (%s). Links in a test email must point at the app that sent them; a hard-coded production host sends testers to the live site", strings.Join(slices.Compact(elsewhere), ", "), l.r.set.opts.App)
	case len(m.Links) == 0:
		return "", "the email has no link"
	case m.LinksCut:
		return "", fmt.Sprintf("none of the email's first %d links (all the mock keeps) starts with %s", maxLinks, l.f.Link)
	}
	return "", fmt.Sprintf("none of the email's %d links starts with %s (links.%s.link in %s)", len(m.Links), l.f.Link, l.f.Name, AppFile)
}

// sameAppOrigin is sameOrigin that also takes localhost and 127.0.0.1 as one.
func sameAppOrigin(a, b *url.URL) bool {
	if a.Scheme != b.Scheme {
		return false
	}
	ah, ap := hostPort(a)
	bh, bp := hostPort(b)
	loop := func(h string) bool { return h == "localhost" || net.ParseIP(h) != nil && net.ParseIP(h).IsLoopback() }
	return ap == bp && (ah == bh || loop(ah) && loop(bh))
}

func hostPort(u *url.URL) (string, string) {
	p := u.Port()
	if p == "" {
		p = map[string]string{"http": "80", "https": "443"}[u.Scheme]
	}
	return strings.ToLower(u.Hostname()), p
}

// await finds message n to an address and its link. ok false means it has
// been recorded as not checked under name.
func (l *linkRun) await(name, email string, n int) (link string, ok bool) {
	m := l.mail(email, n)
	if m == nil {
		l.r.skip(name, fmt.Sprintf("%s: no email reached %s within %ds of asking, so the link could not be tried. Is the app pointed at the email mock?", l.f.Name, email, l.r.app.WaitSeconds))
		return "", false
	}
	link, bad := l.link(m)
	if bad != "" {
		l.r.check(name, false, l.f.Name+": "+bad, "The playbook opens only links that lead back to the app under test.")
		return "", false
	}
	return link, true
}

// dest is where a link leads: through a click-tracking wrapper, the link it
// wraps.
func (l *linkRun) dest(link string) string {
	if t, ok := l.r.set.clickTarget(link); ok {
		return t
	}
	return link
}

// scan opens a link the way a mail security scanner or a link preview does:
// no cookies, a HEAD, then a GET, following redirects.
func (l *linkRun) scan(link string) (fetched bool, saw string) {
	d := l.r.device("a mail scanner", false)
	h := d.open(http.MethodHead, link, nil)
	g := d.open(http.MethodGet, link, nil)
	saw = fmt.Sprintf("HEAD %s, GET %s", h, g)
	l.r.step("%s: a mail scanner fetches the link: %s", l.f.Name, saw)
	return g.err == nil && g.status < 500, saw
}

// follow opens a link on a device and finishes the flow the way the page's
// form would. It returns the page and the confirming answer.
func (l *linkRun) follow(d *device, link, email string) (opened, answered) {
	page := d.open(http.MethodGet, link, nil)
	if page.err != nil || page.page == nil {
		l.r.step("%s: the person opens the link on %s: %s", l.f.Name, d.name, page)
		return page, page.answered
	}
	l.r.step("%s: the person opens the link on %s: %s", l.f.Name, d.name, page)
	var conf answered
	if l.f.Confirm == nil {
		conf = d.open(http.MethodPost, page.page.String(), url.Values{}).answered
	} else {
		vars := l.vars(email)
		vars["link"] = page.page.RequestURI()
		vars["token"] = tokenOf(page.page, l.f.Token)
		req := *l.f.Confirm
		if req.Path == "{link}" {
			req.Path = page.page.RequestURI()
		}
		conf = d.ask(&req, vars)
	}
	l.r.step("%s: the person confirms on %s: %s", l.f.Name, d.name, conf)
	return page, conf
}

func tokenOf(u *url.URL, param string) string {
	if v := u.Query().Get(param); v != "" {
		return v
	}
	p := strings.TrimSuffix(u.Path, "/")
	return p[strings.LastIndex(p, "/")+1:]
}

// cut returns the link's address with its token cut short, as a mail client
// that wraps long lines leaves it.
func cut(u *url.URL, param string) (string, bool) {
	c := *u
	if v := c.Query().Get(param); len(v) > 8 {
		q := c.Query()
		q.Set(param, v[:len(v)-6])
		c.RawQuery = q.Encode()
		return c.String(), true
	}
	p := strings.TrimSuffix(c.Path, "/")
	last := p[strings.LastIndex(p, "/")+1:]
	if len(last) <= 8 {
		return "", false
	}
	c.Path = p[:len(p)-6]
	c.RawPath = ""
	return c.String(), true
}

// is checks that a flow is in a state, waiting for it. A state the app's
// answer cannot be read as is not checked rather than failed.
func (l *linkRun) is(name, email, want, why string) bool {
	got := l.r.until(l.f.State, l.vars(email), want)
	if !known(l.f.State, got) {
		_, a := l.state(email)
		l.r.skip(name, l.f.Name+": "+unreadable(l.f.State, got, a))
		return false
	}
	return l.r.check(name, got == want, fmt.Sprintf("%s: %s is %s", l.f.Name, email, got), why)
}

// stays checks that a flow is still in a state after giving the app time to
// act (it is never waited into).
func (l *linkRun) stays(name, email, want, why string) bool {
	l.r.sleep(300 * time.Millisecond)
	got, a := l.state(email)
	if !known(l.f.State, got) {
		l.r.skip(name, l.f.Name+": "+unreadable(l.f.State, got, a))
		return false
	}
	return l.r.check(name, got == want, fmt.Sprintf("%s: %s is %s", l.f.Name, email, got), why)
}

// refused checks a bad link was refused: the person's confirming request
// was answered (a crash or a dropped connection is not a refusal), and the
// flow did not finish.
func (l *linkRun) refused(name, email string, conf answered, why string) {
	if conf.err != nil || conf.status >= 500 {
		l.r.check(name, false, fmt.Sprintf("%s: confirming answered %s", l.f.Name, conf), "A link that must not work has to be refused with a page that says so (and a way to get a new one); a crash or a dropped connection is not a refusal.")
		return
	}
	l.stays(name, email, "pending", why)
}

// signedIn reads who is signed in on a device, when app.json says how.
func (l *linkRun) signedIn(d *device) (who string, readable bool) {
	if l.f.Session == nil {
		return "", false
	}
	a := d.ask(&l.f.Session.appRequest, nil)
	if a.err != nil || a.status >= 500 {
		return "", false
	}
	if a.status == 401 || a.status == 403 {
		return "", true
	}
	v := dig(a.body, strings.Split(l.f.Session.Field, ".")...)
	if v == nil {
		return "", false // no such field: not evidence of anything
	}
	return strings.ToLower(str(v)), true
}

// --- the playbooks -----------------------------------------------------

func linkScanner(r *Run) error {
	for _, l := range r.linkFlows() {
		email := l.address("scan")
		l.start(l.home, email)
		link, ok := l.await("A scanner opening the link does not finish the flow", email, 1)
		if !ok {
			continue
		}
		if ok, saw := l.scan(link); !ok {
			l.r.skip("A scanner opening the link does not finish the flow", fmt.Sprintf("%s: the scanner's GET of the link did not load (%s), so whether a visit finishes the flow is not known.", l.f.Name, saw))
		} else {
			l.stays("A scanner opening the link does not finish the flow", email, "pending",
				"Mail security scanners and link previews fetch every link in an email before the person reads it. A GET must only show a page; finishing takes a deliberate step (a POST from the page's button), or the scanner finishes the flow for whoever owns the inbox, and a one-time link is spent before the person clicks it.")
		}
		l.follow(l.home, link, email)
		l.is("The person can still finish after a scanner opened the link", email, "done",
			"The scanner's visit must not use the link up: the person clicking it afterwards has to be able to finish.")
	}
	return nil
}

func linkSuperseded(r *Run) error {
	for _, l := range r.linkFlows() {
		email := l.address("resend")
		l.start(l.home, email)
		first, ok := l.await("The older link stops working after a resend", email, 1)
		if !ok {
			continue
		}
		l.r.step("%s: the first email is slow, so the person asks again", l.f.Name)
		l.start(l.home, email)
		second, ok := l.await("The newest link finishes the flow", email, 2)
		if !ok {
			continue
		}
		if l.dest(second) == l.dest(first) {
			l.r.skip("The older link stops working after a resend", l.f.Name+": the resend carried the same link, so there is no older link to refuse.")
		} else {
			_, conf := l.follow(l.r.device("their phone", true), first, email)
			l.refused("The older link stops working after a resend", email, conf,
				"Once a new email is sent, the link in the old one must stop working. Otherwise every email ever sent stays a live key to the account, and an old email in a shared or stolen inbox still works.")
		}
		l.follow(l.home, second, email)
		l.is("The newest link finishes the flow", email, "done", "The link in the newest email has to work.")
	}
	return nil
}

func linkBadToken(r *Run) error {
	for _, l := range r.linkFlows() {
		email := l.address("token")
		l.start(l.home, email)
		link, ok := l.await("A cut-off link does not finish the flow", email, 1)
		if !ok {
			continue
		}
		// Find where the link lands (a tracking redirect is followed) and
		// cut that page's token short.
		short := ""
		if u, err := url.Parse(l.dest(link)); err == nil {
			short, ok = cut(u, l.f.Token)
		}
		if short == "" || !ok {
			l.r.skip("A cut-off link does not finish the flow", l.f.Name+": the link's token is too short to cut: "+l.dest(link))
		} else {
			_, conf := l.follow(l.r.device("a narrow mail client", true), short, email)
			l.refused("A cut-off link does not finish the flow", email, conf,
				"Mail clients wrap long lines and people copy links by hand, so links arrive cut short. A token has to be matched whole; matching a prefix, or finding the account by the email address in the link, lets a guessed or partial token in.")
		}
		l.follow(l.home, link, email)
		l.is("The whole link finishes the flow", email, "done", "The link exactly as it was sent has to work.")
		// Used again on a device with no session.
		again := l.r.device("a second browser", true)
		_, conf := l.follow(again, link, email)
		who, readable := l.signedIn(again)
		const reuse = "A used link does not work twice"
		const reuseWhy = "A link is spent once it has worked. Reusing it, from browser history, a forwarded email or a shared inbox, must not sign anyone in or repeat the action."
		switch {
		case conf.err != nil || conf.status >= 500:
			l.r.check(reuse, false, fmt.Sprintf("%s: the second use of the link answered %s", l.f.Name, conf), "A used link has to be refused with a page that says so; a crash or a dropped connection is not a refusal.")
		case conf.status >= 400:
			l.r.check(reuse, true, fmt.Sprintf("%s: the second use was refused: %s", l.f.Name, conf), "")
		case readable && who == strings.ToLower(email):
			l.r.check(reuse, false, fmt.Sprintf("%s: the second use answered %s, and %s is then signed in as %s", l.f.Name, conf, again.name, who), reuseWhy)
		case readable:
			l.r.skip(reuse, fmt.Sprintf("%s: the second use answered %s and signed nobody in, but whether it repeated the action cannot be told from a success answer. Answer a used link with a 4xx (410 Gone), and this is checked.", l.f.Name, conf))
		default:
			l.r.skip("A used link does not work twice", fmt.Sprintf("%s: the second use answered %s, and app.json has no links.%s.session to read whether it signed anyone in. Add session (who is signed in on a device), and this is checked.", l.f.Name, conf, l.f.Name))
		}
		if l.f.Expire == nil {
			l.r.skip("An expired link does not finish the flow", fmt.Sprintf("%s: app.json has no links.%s.expire, a test-only request that expires an address's link, so expiry cannot be reached in a test run.", l.f.Name, l.f.Name))
			continue
		}
		late := l.address("expired")
		l.start(l.home, late)
		old, ok := l.await("An expired link does not finish the flow", late, 1)
		if !ok {
			continue
		}
		a := l.home.ask(l.f.Expire, l.vars(late))
		l.r.step("%s: time passes and the link expires: %s", l.f.Name, a)
		if !a.ok() {
			l.r.skip("An expired link does not finish the flow", fmt.Sprintf("%s: the expire request answered %s, so the link may not have expired.", l.f.Name, a))
			continue
		}
		_, conf = l.follow(l.home, old, late)
		l.refused("An expired link does not finish the flow", late, conf, "An expired link must be refused, with a way to ask for a new one.")
	}
	return nil
}

func linkOtherDevice(r *Run) error {
	for _, l := range r.linkFlows() {
		email := l.address("phone")
		l.start(l.home, email)
		if link, ok := l.await("The link works on a device with no session", email, 1); ok {
			l.follow(l.r.device("their phone", true), link, email)
			l.is("The link works on a device with no session", email, "done",
				"People read email on their phone and asked on their computer. The link carries what is needed; it must not depend on a cookie from the browser that asked.")
		}
		l.sharedComputer()
	}
	return nil
}

// sharedComputer opens someone's link where another person is signed in: a
// family computer, a support agent's screen.
func (l *linkRun) sharedComputer() {
	const owns = "The link acts for its owner, not whoever is signed in"
	const stays = "The person signed in on the shared computer stays signed in as themselves"
	shared := l.r.device("a shared computer", true)
	other := l.address("other")
	l.start(shared, other)
	before, readable := l.signedIn(shared)
	switch {
	case readable && before != other:
		why := fmt.Sprintf("%s: asking for the email did not sign %s in on that computer (it is signed in as %q), so there is no other person's session to mix up.", l.f.Name, other, before)
		l.r.skip(owns, why)
		l.r.skip(stays, why)
		return
	case !readable:
		if u, _ := url.Parse(l.r.set.opts.App); u == nil || len(shared.c.Jar.Cookies(u)) == 0 {
			why := l.f.Name + ": asking for the email set no cookie, and app.json has no links." + l.f.Name + ".session to read who is signed in, so there is no other person's session to mix up."
			l.r.skip(owns, why)
			l.r.skip(stays, why)
			return
		}
	}
	owner := l.address("owner")
	l.start(l.r.device("the owner's computer", true), owner)
	link, ok := l.await(owns, owner, 1)
	if !ok {
		return
	}
	l.follow(shared, link, owner)
	l.is(owns, owner, "done",
		"The link belongs to the address it was sent to. Finishing the flow for the account that happens to be signed in on that computer finishes someone else's.")
	l.stays("The signed-in account is not changed by someone else's link", other, "pending",
		"The account signed in on the shared computer did not click its own link; it must not be verified or changed by another person's.")
	if !readable {
		l.r.skip(stays, l.f.Name+": app.json has no links."+l.f.Name+".session, so who is signed in on the shared computer afterwards cannot be read.")
		return
	}
	after, ok := l.signedIn(shared)
	if !ok {
		l.r.skip(stays, l.f.Name+": who is signed in on the shared computer afterwards could not be read.")
		return
	}
	l.r.check(stays, after == other || after == "", fmt.Sprintf("%s: the shared computer was signed in as %s; after %s's link it is signed in as %q", l.f.Name, other, owner, after),
		"Opening a link must not swap the session of whoever is at the computer for the link owner's: the next person to sit down is in the owner's account. Finish the owner's flow, and let them sign in themselves (or sign the other person out first).")
}

func linkUndeliverable(r *Run) error {
	b := senderOf(r.mail.prov)
	const told = "The app tells the person the email could not be delivered"
	const again = "Asking again for a bounced address is handled"
	for _, l := range r.linkFlows() {
		if _, ok := l.f.State.Values["undeliverable"]; !ok {
			why := fmt.Sprintf("%s: links.%s.state.values has no \"undeliverable\", the state the app shows when the provider bounced its email. Add it, and this is checked.", l.f.Name, l.f.Name)
			r.skip(told, why)
			r.skip(again, why)
			continue
		}
		email := l.address("bounce")
		r.mail.mu.Lock()
		b.bounces = append(b.bounces, strings.ToLower(email))
		r.mail.mu.Unlock()
		r.step("%s: %s will bounce at %s", l.f.Name, email, r.mail.prov.Info().Title)
		l.start(l.home, email)
		if l.mail(email, 1) == nil {
			why := fmt.Sprintf("%s: the app sent no email to %s, so there was nothing to bounce.", l.f.Name, email)
			r.skip(told, why)
			r.skip(again, why)
			continue
		}
		// The bounce comes when the provider gives up, after the send (the
		// Postmark mock waits 3 seconds): deliver what is held until the
		// app's state moves.
		wait := max(time.Duration(r.app.WaitSeconds)*time.Second, 8*time.Second)
		end := time.Now().Add(wait)
		got := ""
		for {
			r.flush()
			if got, _ = l.state(email); got == "undeliverable" || time.Now().After(end) || r.ctx.Err() != nil {
				break
			}
			r.sleep(150 * time.Millisecond)
		}
		if !known(l.f.State, got) {
			_, a := l.state(email)
			r.skip(told, l.f.Name+": "+unreadable(l.f.State, got, a))
			r.skip(again, l.f.Name+": "+unreadable(l.f.State, got, a))
			continue
		}
		r.check(told, got == "undeliverable", fmt.Sprintf("%s: %s is %s %s after the send", l.f.Name, email, got, wait),
			"A bounced address never gets the link. An app that keeps saying \"check your inbox\" leaves the person waiting for an email that will never come; it should say the address could not be reached and let them correct it.")
		if got != "undeliverable" {
			r.skip(again, l.f.Name+": the app never showed the bounce, so asking again was not tried.")
			continue
		}
		// The address is now inactive: the provider refuses the next send to
		// it at once (Postmark: 422, ErrorCode 406).
		a := l.start(l.home, email)
		after, _ := l.state(email)
		r.check(again, a.err == nil && a.status < 500 && after == "undeliverable", fmt.Sprintf("%s: asking again answered %s; %s is then %s", l.f.Name, a, email, after),
			"Once an address has bounced, the provider refuses mail to it outright. The app must expect that refusal (it is not an outage to retry or a crash), and keep telling the person the address does not work.")
	}
	return nil
}

func linkResendAbuse(r *Run) error {
	for _, l := range r.linkFlows() {
		known := l.address("known")
		l.start(l.home, known)
		probe := l.r.device("a stranger's script", true)
		const enumeration = "The reply does not show whether an account exists"
		if link, ok := l.await(enumeration, known, 1); ok {
			l.follow(l.home, link, known)
			if got := l.r.until(l.f.State, l.vars(known), "done"); got != "done" {
				l.r.skip(enumeration, fmt.Sprintf("%s: %s did not become an account (it is %s), so there is no known account to probe for.", l.f.Name, known, got))
			} else {
				// The stranger's addresses have no account: setup is not run
				// for them.
				u1, u2 := l.address("unknown"), l.address("unknown")
				// Each address has been asked for once before the probe, as the
				// known one has, so a per-address cooldown treats all three
				// alike.
				l.startAs(probe, u1, false)
				l.startAs(probe, u2, false)
				k, a1, a2 := l.startAs(probe, known, false), l.startAs(probe, u1, false), l.startAs(probe, u2, false)
				switch verdict, saw := sameReply(k, known, a1, u1, a2, u2); verdict {
				case "unknown":
					l.r.skip(enumeration, fmt.Sprintf("%s: %s", l.f.Name, saw))
				default:
					l.r.check(enumeration, verdict == "same", fmt.Sprintf("%s: %s", l.f.Name, saw),
						"The answer to \"send me the link\" must read the same whether or not the address has an account, or anyone can test a list of addresses against the app. Send a different email instead (\"you already have an account\").")
				}
			}
		}
		flood := l.address("flood")
		const asks = 8
		refused, broken := 0, 0
		for range asks {
			switch a := l.start(probe, flood); {
			case a.err != nil || a.status >= 500:
				broken++
			case a.status == http.StatusTooManyRequests:
				refused++
			}
		}
		const limited = "Resends are rate-limited"
		if broken > 0 {
			l.r.skip(limited, fmt.Sprintf("%s: %d of %d requests for %s failed outright, so whether the app limits them is not known.", l.f.Name, broken, asks, flood))
			continue
		}
		// Give every accepted request the whole wait to send its email: a
		// slow mail queue is not a limit.
		end := time.Now().Add(time.Duration(l.r.app.WaitSeconds) * time.Second)
		for len(l.sentTo(flood)) < asks-refused && time.Now().Before(end) && l.r.ctx.Err() == nil {
			l.r.sleep(200 * time.Millisecond)
		}
		got := len(l.sentTo(flood))
		if got == 0 {
			l.r.skip(limited, fmt.Sprintf("%s: %d requests for %s sent no email at all (%d refused), so whether the app limits them is not known.", l.f.Name, asks, flood, refused))
			continue
		}
		l.r.check(limited, got <= asks-refused && got < asks, fmt.Sprintf("%s: %d requests for %s in a row sent %d emails within %ds; %d were answered 429", l.f.Name, asks, flood, got, l.r.app.WaitSeconds, refused),
			"Each request sends an email from your domain. Without a limit, anyone can flood an inbox in your name and spend your sending reputation and quota. A request answered 429 must not send an email.")
	}
	return nil
}

// sameReply compares the reply for an address with an account against the
// replies for two without: "same", "differs", or "unknown" when the replies
// carry no evidence (an error, or text that varies from request to request).
// What differs between the two without (a request id, a time) is not
// evidence and is left out; the address itself is normalised away. Headers,
// such as a cookie set for a new account only, are not compared.
func sameReply(k answered, known string, a1 answered, u1 string, a2 answered, u2 string) (string, string) {
	saw := fmt.Sprintf("for an address with an account: %s; for ones without: %s, %s", k, a1, a2)
	for _, a := range []answered{k, a1, a2} {
		if a.err != nil || a.status >= 500 {
			return "unknown", saw + " (a request failed, so the replies show nothing)"
		}
	}
	if a1.status != a2.status {
		return "unknown", saw + " (two addresses without an account got different statuses, so the app's replies vary for some other reason)"
	}
	if k.status != a1.status {
		return "differs", saw
	}
	norm := func(a answered, addr string) any {
		var v any
		if err := json.Unmarshal([]byte(strings.ReplaceAll(a.raw, addr, "{email}")), &v); err != nil {
			return strings.ReplaceAll(a.raw, addr, "{email}")
		}
		return v
	}
	nk, n1, n2 := norm(k, known), norm(a1, u1), norm(a2, u2)
	m1, ok1 := n1.(map[string]any)
	m2, ok2 := n2.(map[string]any)
	mk, okk := nk.(map[string]any)
	if ok1 && ok2 && okk {
		for key := range m1 {
			if !reflect.DeepEqual(m1[key], m2[key]) { // varies by request: not evidence
				delete(m1, key)
				delete(mk, key)
			}
		}
		if reflect.DeepEqual(mk, m1) {
			return "same", saw
		}
		return "differs", saw
	}
	if !reflect.DeepEqual(n1, n2) {
		return "unknown", saw + " (the reply is a page that changes from request to request, so only its status could be compared; the statuses match)"
	}
	if reflect.DeepEqual(nk, n1) {
		return "same", saw
	}
	return "differs", saw
}

// --- links in captured messages ------------------------------------------

var (
	hrefRe = regexp.MustCompile(`(?i)\bhref\s*=\s*(?:"([^"]*)"|'([^']*)')`)
	urlRe  = regexp.MustCompile(`https?://[^\s"'<>]+`)
)

// maxLinks caps the links kept per message part. A message with more says
// so (Sent.LinksCut), and a search for a later link says why it is missing.
const maxLinks = 1000

// messageLinks lists the http(s) links in a message: the HTML part's hrefs,
// then the text part's addresses, without repeats.
func messageLinks(htmlBody, text string) []string {
	out, _ := allLinks(htmlBody, text)
	return out
}

// messageLinksOf is messageLinks for byte counts.
func messageLinksOf(htmlBody, text string) []string { return messageLinks(htmlBody, text) }

// allLinks is messageLinks, and whether it stopped at maxLinks.
func allLinks(htmlBody, text string) (out []string, cut bool) {
	seen := map[string]bool{}
	add := func(s string, prose bool) {
		s = strings.TrimSpace(s)
		if prose { // a link at the end of a sentence; an href is exact
			s = strings.TrimRight(s, ".,;:!?)]}")
		}
		if !(strings.HasPrefix(s, "http://") || strings.HasPrefix(s, "https://")) || seen[s] {
			return
		}
		if len(out) >= maxLinks {
			cut = true
			return
		}
		seen[s] = true
		out = append(out, s)
	}
	for _, m := range hrefRe.FindAllStringSubmatch(htmlBody, -1) {
		add(html.UnescapeString(m[1]+m[2]), false)
	}
	for _, m := range urlRe.FindAllString(text, -1) {
		add(m, true)
	}
	return out, cut
}

// clickTarget resolves a click-tracking address a mock wrote into a message
// back to the link it wraps.
func (s *Set) clickTarget(u string) (string, bool) {
	for _, srv := range s.servers {
		if t, ok := srv.prov.(interface{ clickTarget(string) (string, bool) }); ok {
			srv.mu.Lock()
			target, found := t.clickTarget(u)
			srv.mu.Unlock()
			if found {
				return target, true
			}
		}
	}
	return "", false
}
