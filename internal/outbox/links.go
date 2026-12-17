package outbox

import (
	"context"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/mail"
	"net/url"
	"regexp"
	"slices"
	"strings"
	"syscall"
	"time"

	xhtml "golang.org/x/net/html"
	"golang.org/x/net/html/atom"
	"golang.org/x/net/publicsuffix"
)

// Link check limits. A message with more links than maxCheckedLinks has the
// rest listed as not checked, never dropped silently.
const (
	maxCheckedLinks = 200
	maxRedirects    = 5
	linkTimeout     = 4 * time.Second
)

var linkBudget = 15 * time.Second

// Link check verdicts.
const (
	LinkOK      = "ok"
	LinkWarn    = "warning"
	LinkError   = "error"
	LinkSkipped = "not checked"
)

// LinkFinding is one link in a message and what the check found.
type LinkFinding struct {
	// Kind is "link" (an href), "image" (an image source) or "stylesheet" (a
	// linked stylesheet, which many mail clients drop).
	Kind string `json:"kind"`
	// Part is "html", "text" or "html, text": where the link was found.
	Part string `json:"part"`
	URL  string `json:"url"`
	// Text is the link's visible text (HTML links only), cut to one line.
	Text   string `json:"text,omitempty"`
	Result string `json:"result"`
	// Problems are why Result is not ok, in plain words.
	Problems []string `json:"problems,omitempty"`
	// Status is the HTTP status of the last request made, 0 if none was.
	Status int `json:"status,omitempty"`
	// Redirects is the chain followed, first hop first.
	Redirects []string `json:"redirects,omitempty"`
	// Target is where a tracking link leads.
	Target string `json:"target,omitempty"`
}

// LinkReport is the link check of one message.
type LinkReport struct {
	Links []LinkFinding `json:"links"`
	// Counts by Result.
	OK       int `json:"ok"`
	Warnings int `json:"warnings"`
	Errors   int `json:"errors"`
	Skipped  int `json:"not_checked"`
	// Notes apply to the message as a whole (a development address, a cap).
	Notes []string `json:"notes,omitempty"`
}

// LinkCheckOptions says what the link check may reach.
type LinkCheckOptions struct {
	// AppOrigins are the app's own origins (scheme://host:port). A link to one
	// is fetched through ProxyOrigin, the dev proxy, so it shows in the
	// proxy's traffic like any other request.
	AppOrigins  []string
	ProxyOrigin string
	// MockOrigins are the project's mock services. Their links (a tracking
	// redirect) are fetched directly: they are loopback and the project's own.
	MockOrigins []string
	// ProductionURL, when set, is the origin mail must link to. A link to a
	// development address is then an error, and a link to ProductionURL is
	// checked against the app through the dev proxy.
	ProductionURL string
	// External lets the check reach hosts that are not the project's own. Off
	// unless the operator turns it on: the check never reaches the internet by
	// default. Even on, private and link-local addresses are refused.
	External bool
	// Transport overrides the HTTP transport (tests).
	Transport http.RoundTripper
}

// trackingHosts are hosts of mail services' click-tracking redirects, so a
// wrapped link is named as such. The suffix match covers per-account
// subdomains (url1234.example.com is not covered; it carries no service name).
var trackingHosts = map[string]string{
	"click.pstmrk.it": "Postmark", "ct.sendgrid.net": "SendGrid", "mandrillapp.com": "Mandrill",
	"list-manage.com": "Mailchimp", "r.mailjet.com": "Mailjet", "awstrack.me": "Amazon SES",
	"links.resend.dev": "Resend", "click.mlsend.com": "MailerLite",
}

// mockTrackPrefix is the path the agnt Postmark mock gives a tracking link
// (internal/mocks/postmark_tracking.go trackPrefix).
const mockTrackPrefix = "/__agnt/click/"

// styleBackground finds background and background-image declarations in a
// style block, up to the end of the declaration.
var styleBackground = regexp.MustCompile(`(?i)(?:^|[;{\s])background(?:-image)?\s*:([^;}]*)`)

var textURL = regexp.MustCompile(`https?://[^\s<>"'()\[\]{}]+`)

// ExtractLinks lists the links and images of a message, HTML first, then the
// URLs written in the text part.
func ExtractLinks(m *Message) []LinkFinding {
	var out []LinkFinding
	image := func(raw string) {
		out = append(out, LinkFinding{Kind: "image", Part: "html", URL: strings.TrimSpace(raw)})
	}
	cssImages := func(css string) {
		for _, m := range cssURLRe.FindAllStringSubmatch(css, -1) {
			image(cssURL(m))
		}
	}
	if m.HTML != "" {
		if root, err := xhtml.Parse(strings.NewReader(m.HTML)); err == nil {
			var walk func(*xhtml.Node)
			walk = func(n *xhtml.Node) {
				if n.Type == xhtml.ElementNode {
					if style, ok := attr(n, "style"); ok {
						for _, decl := range splitTop(cssComment.ReplaceAllString(style, " "), ';') {
							prop, value, _ := strings.Cut(decl, ":")
							switch strings.ToLower(strings.TrimSpace(prop)) {
							case "background", "background-image":
								cssImages(value)
							}
						}
					}
					switch n.DataAtom {
					case atom.Style:
						// Only background images: url() in @font-face and
						// @import names fonts and stylesheets, not images.
						for _, decl := range styleBackground.FindAllStringSubmatch(cssComment.ReplaceAllString(nodeText(n), " "), -1) {
							cssImages(decl[1])
						}
					case atom.Table, atom.Td, atom.Body:
						if v, ok := attr(n, "background"); ok {
							image(v)
						}
					case atom.A, atom.Area:
						if v, ok := attr(n, "href"); ok {
							out = append(out, LinkFinding{Kind: "link", Part: "html", URL: strings.TrimSpace(v), Text: oneLineText(nodeText(n), 120)})
						}
					case atom.Img:
						if v, ok := attr(n, "src"); ok {
							image(v)
						}
						fallthrough
					case atom.Source:
						if v, ok := attr(n, "srcset"); ok {
							srcsetImages(v, image)
						}
					case atom.Link:
						rel, _ := attr(n, "rel")
						if v, ok := attr(n, "href"); ok && strings.Contains(strings.ToLower(rel), "stylesheet") {
							out = append(out, LinkFinding{Kind: "stylesheet", Part: "html", URL: strings.TrimSpace(v)})
						}
					}
				}
				for c := n.FirstChild; c != nil; c = c.NextSibling {
					walk(c)
				}
			}
			walk(root)
		}
	}
	for _, u := range textURL.FindAllString(m.Text, -1) {
		u = strings.TrimRight(u, ".,;:!?")
		out = append(out, LinkFinding{Kind: "link", Part: "text", URL: u})
	}
	return out
}

// A srcset URL runs to whitespace. Commas inside it belong to the
// address (especially a data URL), while trailing commas end a candidate.
func srcsetImages(srcset string, image func(string)) {
	const space = " \t\r\n\f"
	for {
		srcset = strings.TrimLeft(srcset, space+",")
		if srcset == "" {
			return
		}
		end := strings.IndexAny(srcset, space)
		if end < 0 {
			image(strings.TrimRight(srcset, ","))
			return
		}
		raw := srcset[:end]
		image(strings.TrimRight(raw, ","))
		srcset = srcset[end:]
		if !strings.HasSuffix(raw, ",") {
			_, srcset, _ = strings.Cut(srcset, ",") // skip the width or pixel density
		}
	}
}

func attr(n *xhtml.Node, key string) (string, bool) {
	for _, a := range n.Attr {
		if a.Namespace == "" && strings.EqualFold(a.Key, key) {
			return a.Val, true
		}
	}
	return "", false
}

func nodeText(n *xhtml.Node) string {
	var b strings.Builder
	var walk func(*xhtml.Node)
	walk = func(n *xhtml.Node) {
		if n.Type == xhtml.TextNode {
			b.WriteString(n.Data)
		}
		if n.Type == xhtml.ElementNode && n.DataAtom == atom.Img {
			if alt, ok := attr(n, "alt"); ok {
				b.WriteString(alt)
			}
		}
		for c := n.FirstChild; c != nil; c = c.NextSibling {
			walk(c)
		}
	}
	walk(n)
	return b.String()
}

func oneLineText(s string, max int) string {
	s = strings.Join(strings.Fields(s), " ")
	if r := []rune(s); len(r) > max {
		return string(r[:max]) + "…"
	}
	return s
}

// CheckLinks checks every link of m. Requests are HEAD only, without cookies,
// as a mail scanner makes them: a link check never opens a link the way the
// person would, so it cannot spend a one-time token unless the app spends it
// on HEAD (the scanner bug the link-scanner playbook catches).
func CheckLinks(ctx context.Context, m *Message, opts LinkCheckOptions) LinkReport {
	rep := LinkReport{Links: []LinkFinding{}}
	// Fetch once, but keep every label: two links to the same place can
	// make different promises about where they lead.
	type key struct{ kind, url string }
	seen := map[key]int{}
	labels := map[int][]string{}
	for _, f := range ExtractLinks(m) {
		k := key{f.Kind, f.URL}
		i, found := seen[k]
		if !found {
			i = len(rep.Links)
			seen[k] = i
			rep.Links = append(rep.Links, f)
		} else if rep.Links[i].Part != f.Part {
			rep.Links[i].Part = "html, text"
		}
		if f.Text != "" {
			labels[i] = append(labels[i], f.Text)
		}
	}
	c := newLinkChecker(opts)
	ctx, cancel := context.WithTimeout(ctx, linkBudget)
	defer cancel()
	devHosts := map[string]bool{}
	for i := range rep.Links {
		f := &rep.Links[i]
		f.Result = LinkOK
		if f.Kind == "stylesheet" {
			f.problem(LinkWarn, "is a linked stylesheet; Gmail and other clients drop these, so inline the styles")
		}
		if i >= maxCheckedLinks {
			f.problem(LinkSkipped, "not checked: the check stops after %d links", maxCheckedLinks)
		} else {
			c.check(ctx, f, labels[i])
		}
		if u, err := url.Parse(f.URL); err == nil && isDevHost(u.Hostname()) {
			devHosts[u.Host] = true
		}
		switch f.Result {
		case LinkOK:
			rep.OK++
		case LinkWarn:
			rep.Warnings++
		case LinkError:
			rep.Errors++
		default:
			rep.Skipped++
		}
	}
	if len(rep.Links) > maxCheckedLinks {
		rep.Notes = append(rep.Notes, fmt.Sprintf("%d links; the first %d were checked and the rest are listed as not checked", len(rep.Links), maxCheckedLinks))
	}
	if opts.ProductionURL == "" && len(devHosts) > 0 {
		hosts := slices.Sorted(func(yield func(string) bool) {
			for h := range devHosts {
				if !yield(h) {
					return
				}
			}
		})
		rep.Notes = append(rep.Notes, fmt.Sprintf("links point at a development address (%s). That is right while developing if the address comes from the app's base-URL setting; set production-url in the outbox block to check mail as production would send it", strings.Join(hosts, ", ")))
	}
	if !opts.External && rep.Skipped > 0 {
		rep.Notes = append(rep.Notes, "links to other sites were not fetched: the check reaches only this project's app and mocks unless check-external-links is on in the outbox block")
	}
	return rep
}

type linkChecker struct {
	opts    LinkCheckOptions
	local   *http.Client // the project's app (through the proxy) and mocks
	outside *http.Client // other sites, when External is on
	https   bool         // the site is served over https
	app     map[string]bool
	mocks   map[string]bool
	prodURL *url.URL
}

func newLinkChecker(opts LinkCheckOptions) *linkChecker {
	c := &linkChecker{opts: opts, app: map[string]bool{}, mocks: map[string]bool{}}
	for _, o := range opts.AppOrigins {
		if u, err := url.Parse(o); err == nil && u.Host != "" {
			c.app[strings.ToLower(u.Host)] = true
		}
	}
	if u, err := url.Parse(opts.ProxyOrigin); err == nil && u.Host != "" {
		c.app[strings.ToLower(u.Host)] = true
	}
	for _, o := range opts.MockOrigins {
		if u, err := url.Parse(o); err == nil && u.Host != "" {
			c.mocks[strings.ToLower(u.Host)] = true
		}
	}
	if u, err := url.Parse(opts.ProductionURL); err == nil && u.Host != "" {
		c.prodURL = u
		c.https = u.Scheme == "https"
	}
	noFollow := func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	local := opts.Transport
	if local == nil {
		local = &http.Transport{Proxy: nil, DisableKeepAlives: true, ResponseHeaderTimeout: linkTimeout}
	}
	c.local = &http.Client{Transport: local, CheckRedirect: noFollow, Timeout: linkTimeout}
	outside := opts.Transport
	if outside == nil {
		outside = outsideTransport()
	}
	c.outside = &http.Client{Transport: outside, CheckRedirect: noFollow, Timeout: linkTimeout}
	return c
}

func outsideTransport() *http.Transport {
	d := &net.Dialer{Timeout: linkTimeout, Control: publicOnly}
	return &http.Transport{Proxy: nil, DisableKeepAlives: true, DialContext: d.DialContext, ResponseHeaderTimeout: linkTimeout, TLSHandshakeTimeout: linkTimeout}
}

// errNotPublic refuses a connection to a non-public address on the outside
// client: the check of other sites must not become a way into the local
// network. The check is on the address actually dialled, after DNS.
var errNotPublic = errors.New("not a public address")

func publicOnly(_, address string, _ syscall.RawConn) error {
	host, _, err := net.SplitHostPort(address)
	if err != nil {
		return err
	}
	ip := net.ParseIP(host)
	if ip == nil || !publicIP(ip) {
		return errNotPublic
	}
	return nil
}

var cgnat = &net.IPNet{IP: net.IPv4(100, 64, 0, 0), Mask: net.CIDRMask(10, 32)}

func publicIP(ip net.IP) bool {
	return !(ip.IsLoopback() || ip.IsPrivate() || ip.IsLinkLocalUnicast() || ip.IsLinkLocalMulticast() ||
		ip.IsUnspecified() || ip.IsMulticast() || ip.IsInterfaceLocalMulticast() || cgnat.Contains(ip))
}

// isDevHost reports a host that only works on the developer's machine or
// network: loopback, a private address, or a development name.
func isDevHost(host string) bool {
	h := strings.ToLower(strings.TrimSuffix(host, "."))
	if h == "localhost" || strings.HasSuffix(h, ".localhost") || strings.HasSuffix(h, ".local") ||
		strings.HasSuffix(h, ".test") || strings.HasSuffix(h, ".internal") || strings.HasSuffix(h, ".lan") {
		return true
	}
	if ip := net.ParseIP(h); ip != nil {
		return !publicIP(ip)
	}
	return false
}

func (f *LinkFinding) problem(result, format string, args ...any) {
	// Several redirects can point at the same development address.
	problem := fmt.Sprintf(format, args...)
	if !slices.Contains(f.Problems, problem) {
		f.Problems = append(f.Problems, problem)
	}
	if rank(result) > rank(f.Result) {
		f.Result = result
	}
}

func rank(r string) int {
	switch r {
	case LinkError:
		return 3
	case LinkWarn:
		return 2
	case LinkSkipped:
		return 1
	}
	return 0
}

// check runs the static checks, then fetches what may be fetched.
func (c *linkChecker) check(ctx context.Context, f *LinkFinding, labels []string) {
	raw := f.URL
	if raw == "" || raw == "#" {
		f.problem(LinkWarn, "goes nowhere (an empty link)")
		return
	}
	u, err := url.Parse(raw)
	if err != nil {
		f.problem(LinkError, "is not a valid address: %v", err)
		return
	}
	scheme := strings.ToLower(u.Scheme)
	switch scheme {
	case "mailto":
		checkMailto(f, u)
		return
	case "tel", "sms":
		checkTel(f, u)
		return
	case "javascript", "data", "vbscript", "file":
		if f.Kind == "image" && scheme == "data" {
			return // an inline image
		}
		f.problem(LinkError, "uses %s:, which mail clients remove or refuse", scheme)
		return
	case "cid":
		if f.Kind == "image" {
			f.problem(LinkError, "names an inline image that is not attached")
		} else {
			f.problem(LinkError, "uses cid:, which only works for images")
		}
		return
	case "http", "https":
	case "":
		if strings.HasPrefix(raw, "#") {
			f.problem(LinkWarn, "is an in-message anchor; many mail clients ignore these")
			return
		}
		f.problem(LinkError, "is relative: a mail client has no page to resolve it against, so it leads nowhere")
		return
	default:
		f.problem(LinkWarn, "uses %s:, which many mail clients do not open", scheme)
		return
	}
	if u.Host == "" {
		f.problem(LinkError, "has no host")
		return
	}
	host := strings.ToLower(u.Host)
	c.checkAddress(f, u)
	if svc := trackingService(u.Hostname()); svc != "" {
		f.problem(LinkSkipped, "is wrapped in %s click tracking; where it leads cannot be checked without the service", svc)
	}
	c.fetch(ctx, f, u)
	// Only the mock's redirect tells us where its tracking link leads.
	if c.mocks[host] && strings.HasPrefix(u.Path, mockTrackPrefix) && f.Target == "" {
		return
	}
	for _, label := range labels {
		textMismatch(f, label)
	}
}

// checkAddress checks the address a recipient would visit, before route
// replaces it with the dev proxy or decides it cannot be fetched.
func (c *linkChecker) checkAddress(f *LinkFinding, u *url.URL) {
	dev := isDevHost(u.Hostname())
	if c.prodURL != nil && dev && !c.mocks[strings.ToLower(u.Host)] {
		f.problem(LinkError, "points at a development address (%s); with production-url %s this mail would link where no recipient can reach", u.Host, c.prodURL.Host)
	}
	if u.Scheme == "http" && !dev {
		if c.https {
			f.problem(LinkWarn, "uses http on an https site; clients warn, and the link can be read or changed in transit")
		} else {
			f.problem(LinkWarn, "uses http, not https")
		}
	}
}

// textMismatch flags a link whose visible text is an address on another site
// than the one it goes to: what phishing looks like, and what spam filters
// score. A tracking redirect is compared by where it leads. Only a whole
// address counts, so "Confirm at bank.example.com" is not checked.
func textMismatch(f *LinkFinding, label string) {
	shown := looksLikeAddress(label)
	if shown == "" {
		return
	}
	dest := f.URL
	if f.Target != "" {
		dest = f.Target
	}
	du, err := url.Parse(dest)
	if err != nil || du.Hostname() == "" {
		return
	}
	if trackingService(du.Hostname()) != "" {
		return // the target of an outside tracker is unknown
	}
	if !sameSite(shown, du.Hostname()) {
		f.problem(LinkWarn, "shows the address %s but goes to %s; spam filters and readers treat this as phishing", shown, du.Hostname())
	}
}

var shownAddress = regexp.MustCompile(`(?i)^(?:https?://)?((?:[a-z0-9-]+\.)+[a-z]{2,})(?::\d+)?(?:[/?#]\S*)?$`)

func looksLikeAddress(text string) string {
	t := strings.TrimSpace(text)
	if m := shownAddress.FindStringSubmatch(t); m != nil {
		host := strings.ToLower(m[1])
		// A download often shows the file name instead of the site's address.
		switch host[strings.LastIndexByte(host, '.')+1:] {
		case "pdf", "zip", "csv", "txt", "doc", "docx", "xls", "xlsx", "ppt", "pptx",
			"png", "jpg", "jpeg", "gif", "webp", "svg", "ics", "json", "xml", "html", "htm", "eml":
			return ""
		}
		return host
	}
	return ""
}

// sameSite groups subdomains by the domain a site can register.
func sameSite(a, b string) bool {
	a, b = strings.ToLower(strings.TrimSuffix(a, ".")), strings.ToLower(strings.TrimSuffix(b, "."))
	if a == b {
		return true
	}
	left, errA := publicsuffix.EffectiveTLDPlusOne(a)
	right, errB := publicsuffix.EffectiveTLDPlusOne(b)
	return errA == nil && errB == nil && left == right
}

func trackingService(host string) string {
	h := strings.ToLower(host)
	for suffix, name := range trackingHosts {
		if h == suffix || strings.HasSuffix(h, "."+suffix) {
			return name
		}
	}
	return ""
}

// fetch follows the link with HEAD, hop by hop, as far as the options allow.
func (c *linkChecker) fetch(ctx context.Context, f *LinkFinding, u *url.URL) {
	for hop := 0; ; hop++ {
		if hop > maxRedirects {
			f.problem(LinkError, "redirects more than %d times", maxRedirects)
			return
		}
		if ctx.Err() != nil {
			f.problem(LinkSkipped, "not checked: the whole check stops after %s", linkBudget)
			return
		}
		client, reqURL, why := c.route(u)
		if client == nil {
			if why != "" {
				f.problem(LinkSkipped, "%s", why)
			}
			return
		}
		req, err := http.NewRequestWithContext(ctx, http.MethodHead, reqURL, nil)
		if err != nil {
			f.problem(LinkError, "cannot be requested: %v", err)
			return
		}
		req.Header.Set("User-Agent", "agnt-outbox-link-check")
		resp, err := client.Do(req)
		if err != nil {
			// The whole check can run out of time while HEAD is in flight.
			if ctx.Err() != nil {
				f.problem(LinkSkipped, "not checked: the whole check stops after %s", linkBudget)
				return
			}
			if errors.Is(err, errNotPublic) {
				f.problem(LinkSkipped, "not checked: %s resolves to a private address", u.Host)
				return
			}
			f.problem(LinkError, "did not answer: %s", shortErr(err))
			return
		}
		resp.Body.Close()
		f.Status = resp.StatusCode
		if resp.StatusCode >= 300 && resp.StatusCode < 400 {
			loc := resp.Header.Get("Location")
			if loc == "" {
				f.problem(LinkError, "redirects (%d) with no Location", resp.StatusCode)
				return
			}
			next, err := u.Parse(loc)
			if err != nil {
				f.problem(LinkError, "redirects to an invalid address")
				return
			}
			c.checkAddress(f, next)
			if strings.HasPrefix(u.Path, mockTrackPrefix) && c.mocks[strings.ToLower(u.Host)] {
				f.Target = next.String()
			}
			f.Redirects = append(f.Redirects, next.String())
			u = next
			continue
		}
		switch {
		case resp.StatusCode == http.StatusMethodNotAllowed || resp.StatusCode == http.StatusNotImplemented:
			f.problem(LinkWarn, "answered %d to HEAD; mail scanners send HEAD, so the check stops here rather than open the link", resp.StatusCode)
		case resp.StatusCode == http.StatusNotFound || resp.StatusCode == http.StatusGone:
			if strings.HasPrefix(u.Path, mockTrackPrefix) {
				f.problem(LinkError, "is a tracking link the mock no longer knows (the mocks were reset, or it was never sent)")
			} else {
				f.problem(LinkError, "is broken: %d", resp.StatusCode)
			}
		case resp.StatusCode >= 500:
			f.problem(LinkError, "fails on the server: %d", resp.StatusCode)
		case resp.StatusCode >= 400:
			f.problem(LinkWarn, "answered %d (it may need the person to be signed in)", resp.StatusCode)
		}
		if f.Kind == "image" && resp.StatusCode < 300 {
			if ct := resp.Header.Get("Content-Type"); ct != "" && !strings.HasPrefix(strings.ToLower(ct), "image/") {
				f.problem(LinkError, "is used as an image but is %s", ct)
			}
		}
		return
	}
}

// route picks the client and address for u, or says why it is not fetched.
func (c *linkChecker) route(u *url.URL) (*http.Client, string, string) {
	host := strings.ToLower(u.Host)
	switch {
	case c.app[host] || (c.prodURL != nil && host == strings.ToLower(c.prodURL.Host)):
		if c.opts.ProxyOrigin == "" {
			return nil, "", "not checked: no dev proxy is running for this project"
		}
		p := c.opts.ProxyOrigin + u.EscapedPath()
		if u.RawQuery != "" {
			p += "?" + u.RawQuery
		}
		return c.local, p, ""
	case c.mocks[host]:
		return c.local, u.String(), ""
	case isDevHost(u.Hostname()):
		return nil, "", "not checked: a development address that is not this project's app or a mock"
	case !c.opts.External:
		return nil, "", "not checked: another site (turn on check-external-links in the outbox block to check it)"
	}
	return c.outside, u.String(), ""
}

func shortErr(err error) string {
	var ue *url.Error
	if errors.As(err, &ue) {
		err = ue.Err
	}
	if errors.Is(err, context.DeadlineExceeded) {
		return fmt.Sprintf("no answer within %s", linkTimeout)
	}
	return oneLineText(err.Error(), 160)
}

func checkMailto(f *LinkFinding, u *url.URL) {
	to := u.Opaque
	if to == "" {
		to = u.Path
	}
	if dec, err := url.PathUnescape(to); err == nil {
		to = dec
	}
	q := u.Query()
	if to == "" && q.Get("to") == "" {
		f.problem(LinkError, "is a mailto: link with no address")
		return
	}
	for _, list := range []string{to, q.Get("to"), q.Get("cc"), q.Get("bcc")} {
		if strings.TrimSpace(list) == "" {
			continue
		}
		if _, err := mail.ParseAddressList(list); err != nil {
			f.problem(LinkError, "is a mailto: link with a malformed address (%s)", oneLineText(list, 80))
		}
	}
}

var telChars = regexp.MustCompile(`^\+?[0-9().\- ]+(;[a-z-]+=[^;]+)*$`)

func checkTel(f *LinkFinding, u *url.URL) {
	n := u.Opaque
	if n == "" {
		n = u.Path
	}
	if dec, err := url.PathUnescape(n); err == nil {
		n = dec
	}
	digits := 0
	for _, r := range n {
		if r >= '0' && r <= '9' {
			digits++
		}
	}
	if !telChars.MatchString(n) || digits < 3 {
		f.problem(LinkError, "is a %s: link with a malformed number (%s)", u.Scheme, oneLineText(n, 40))
	}
}
