package mocks

import (
	"fmt"
	"html"
	"io"
	"net"
	"net/http"
	"net/http/cookiejar"
	"net/url"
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
		reqs := map[string]*appRequest{"start": f.Start, "state": &f.State.appRequest, "expire": f.Expire}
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
	home *device // the person's own browser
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

// start asks the app to send the message, from a device.
func (l *linkRun) start(d *device, email string) answered {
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

// scan opens a link the way a mail security scanner or a link preview does:
// no cookies, a HEAD, then a GET, following redirects.
func (l *linkRun) scan(link string) {
	d := l.r.device("a mail scanner", false)
	h := d.open(http.MethodHead, link, nil)
	g := d.open(http.MethodGet, link, nil)
	l.r.step("%s: a mail scanner fetches the link: HEAD %s, GET %s", l.f.Name, h, g)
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
	return strings.ToLower(str(dig(a.body, strings.Split(l.f.Session.Field, ".")...))), true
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
		l.scan(link)
		l.stays("A scanner opening the link does not finish the flow", email, "pending",
			"Mail security scanners and link previews fetch every link in an email before the person reads it. A GET must only show a page; finishing takes a deliberate step (a POST from the page's button), or the scanner finishes the flow for whoever owns the inbox, and a one-time link is spent before the person clicks it.")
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
		if second == first {
			l.r.skip("The older link stops working after a resend", l.f.Name+": the resend carried the same link, so there is no older link to refuse.")
		} else {
			l.follow(l.r.device("their phone", true), first, email)
			l.stays("The older link stops working after a resend", email, "pending",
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
		land := l.r.device("a mail client", false).open(http.MethodGet, link, nil)
		short := ""
		if land.page != nil {
			short, ok = cut(land.page, l.f.Token)
		}
		if short == "" || !ok {
			l.r.skip("A cut-off link does not finish the flow", l.f.Name+": the link's token is too short to cut, or the link did not open: "+land.String())
		} else {
			l.follow(l.r.device("a narrow mail client", true), short, email)
			l.stays("A cut-off link does not finish the flow", email, "pending",
				"Mail clients wrap long lines and people copy links by hand, so links arrive cut short. A token has to be matched whole; matching a prefix, or finding the account by the email address in the link, lets a guessed or partial token in.")
		}
		l.follow(l.home, link, email)
		l.is("The whole link finishes the flow", email, "done", "The link exactly as it was sent has to work.")
		// Used again on a device with no session.
		again := l.r.device("a second browser", true)
		_, conf := l.follow(again, link, email)
		who, readable := l.signedIn(again)
		switch {
		case readable:
			l.r.check("A used link does not work twice", who != strings.ToLower(email), fmt.Sprintf("%s: after the link was used a second time, %s is signed in as %q (the confirm answered %s)", l.f.Name, again.name, who, conf),
				"A link is spent once it has worked. Reusing it, from browser history, a forwarded email or a shared inbox, must not sign anyone in or repeat the action.")
		case conf.err == nil && conf.status >= 400:
			l.r.check("A used link does not work twice", true, fmt.Sprintf("%s: the second use was refused: %s", l.f.Name, conf), "")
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
		l.follow(l.home, old, late)
		l.stays("An expired link does not finish the flow", late, "pending", "An expired link must be refused, with a way to ask for a new one.")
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
		// Someone else is signed in where the link is opened: a family
		// computer, a support agent's screen.
		shared := l.r.device("a shared computer", true)
		other := l.address("other")
		l.start(shared, other)
		if u, _ := url.Parse(l.r.set.opts.App); u == nil || len(shared.c.Jar.Cookies(u)) == 0 {
			l.r.skip("The link acts for its owner, not whoever is signed in", l.f.Name+": asking for the email set no cookie, so there is no signed-in session on the shared computer to mix up.")
			continue
		}
		owner := l.address("owner")
		l.start(l.r.device("the owner's computer", true), owner)
		link, ok := l.await("The link acts for its owner, not whoever is signed in", owner, 1)
		if !ok {
			continue
		}
		l.follow(shared, link, owner)
		l.is("The link acts for its owner, not whoever is signed in", owner, "done",
			"The link belongs to the address it was sent to. Finishing the flow for the account that happens to be signed in on that computer finishes someone else's.")
		l.stays("The signed-in account is not changed by someone else's link", other, "pending",
			"The account signed in on the shared computer did not click its own link; it must not be verified or changed by another person's.")
	}
	return nil
}

func linkUndeliverable(r *Run) error {
	b := senderOf(r.mail.prov)
	for _, l := range r.linkFlows() {
		if _, ok := l.f.State.Values["undeliverable"]; !ok {
			r.skip("The app tells the person the email could not be delivered", fmt.Sprintf("%s: links.%s.state.values has no \"undeliverable\", the state the app shows when the provider bounced its email. Add it, and this is checked.", l.f.Name, l.f.Name))
			continue
		}
		email := l.address("bounce")
		r.mail.mu.Lock()
		b.bounces = append(b.bounces, strings.ToLower(email))
		r.mail.mu.Unlock()
		r.step("%s: %s will bounce at %s", l.f.Name, email, r.mail.prov.Info().Title)
		l.start(l.home, email)
		// The bounce webhook comes when the provider gives up, after the
		// send: deliver what is held until the app's state moves.
		end := time.Now().Add(time.Duration(r.app.WaitSeconds) * time.Second)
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
			r.skip("The app tells the person the email could not be delivered", l.f.Name+": "+unreadable(l.f.State, got, a))
			continue
		}
		r.check("The app tells the person the email could not be delivered", got == "undeliverable", fmt.Sprintf("%s: %s is %s after the bounce", l.f.Name, email, got),
			"A bounced address never gets the link. An app that keeps saying \"check your inbox\" leaves the person waiting for an email that will never come; it should say the address could not be reached and let them correct it.")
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
				unknown := l.address("unknown")
				a1, a2 := l.start(probe, known), l.start(probe, unknown)
				same := a1.err == nil && a2.err == nil && a1.status == a2.status &&
					strings.ReplaceAll(a1.raw, known, "{email}") == strings.ReplaceAll(a2.raw, unknown, "{email}")
				l.r.check(enumeration, same, fmt.Sprintf("%s: for an address with an account: %s; for one without: %s", l.f.Name, a1, a2),
					"The answer to \"send me the link\" must read the same whether or not the address has an account, or anyone can test a list of addresses against the app. Send a different email instead (\"you already have an account\").")
			}
		}
		flood := l.address("flood")
		const asks = 8
		refused := 0
		for range asks {
			if a := l.start(probe, flood); a.err == nil && a.status == http.StatusTooManyRequests {
				refused++
			}
		}
		l.r.sleep(time.Duration(l.r.app.WaitSeconds) * time.Second / 4)
		got := len(l.sentTo(flood))
		if got == 0 && refused == 0 {
			l.r.skip("Resends are rate-limited", fmt.Sprintf("%s: %d requests for %s sent no email and none was refused, so whether the app limits them is not known.", l.f.Name, asks, flood))
			continue
		}
		l.r.check("Resends are rate-limited", refused > 0 || got < asks, fmt.Sprintf("%s: %d requests for %s in a row sent %d emails; %d were refused with 429", l.f.Name, asks, flood, got, refused),
			"Each request sends an email from your domain. Without a limit, anyone can flood an inbox in your name and spend your sending reputation and quota.")
	}
	return nil
}

// --- links in captured messages ------------------------------------------

var (
	hrefRe = regexp.MustCompile(`(?i)\bhref\s*=\s*(?:"([^"]*)"|'([^']*)')`)
	urlRe  = regexp.MustCompile(`https?://[^\s"'<>]+`)
)

// maxLinks caps the links kept per message.
const maxLinks = 50

// messageLinks lists the http(s) links in a message: the HTML part's hrefs,
// then the text part's addresses, without repeats.
func messageLinks(htmlBody, text string) []string {
	var out []string
	add := func(s string) {
		s = strings.TrimRight(strings.TrimSpace(s), ".,;:!?)]}")
		if (strings.HasPrefix(s, "http://") || strings.HasPrefix(s, "https://")) && !slices.Contains(out, s) && len(out) < maxLinks {
			out = append(out, s)
		}
	}
	for _, m := range hrefRe.FindAllStringSubmatch(htmlBody, -1) {
		add(html.UnescapeString(m[1] + m[2]))
	}
	for _, m := range urlRe.FindAllString(text, -1) {
		add(m)
	}
	return out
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
