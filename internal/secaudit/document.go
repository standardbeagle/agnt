package secaudit

import (
	"context"
	"encoding/json"
	"net/http"
	"net/url"
	"regexp"
	"strings"
)

// Document checks read the upstream's own response. They cannot run in the
// page: agnt's proxy removes X-Frame-Options and frame-ancestors so that it can
// frame the app, and the page would report that edit as the app's fault.

const maxPages, maxScriptsPerPage = 5, 8

var (
	scriptSrcRe   = regexp.MustCompile(`(?i)<script[^>]+src\s*=\s*["']?([^"'\s>]+)`)
	sourceMapRe   = regexp.MustCompile(`(?m)^[ \t]*//[#@]\s*sourceMappingURL=(\S+)`)
	sessionNameRe = regexp.MustCompile(`(?i)(sess|^sid$|\.sid$|auth|token|jwt|remember)`)
)

// documentChecks are the checks documentProbes runs on each HTML document.
var documentChecks = []string{"page-headers", "csp-quality", "cookie-flags", "source-maps"}

func documentProbes(ctx context.Context, st *runState, pages []string) error {
	if len(pages) == 0 {
		pages = []string{"/"}
	}
	seenScripts := map[string]bool{}
	for i, page := range pages {
		if i == maxPages {
			break
		}
		st.cl.destructive = looksDestructive(page)
		resp, err := st.cl.send(ctx, "GET", page, map[string]string{"Accept": "text/html"}, "")
		if err != nil {
			if _, withheld := err.(*PolicyError); withheld {
				continue
			}
			return err
		}
		if resp.Status == 401 || resp.Status == 403 {
			// The document is behind sign-in: say that, not "nothing observed".
			why := "the document " + stripQuery(page) + " answered " + itoa(resp.Status) + " without a session; pass a test account's credential (session_header) to test it"
			if st.cl.hasSession() {
				why = "the document " + stripQuery(page) + " answered " + itoa(resp.Status) + " even with the supplied session"
			}
			for _, c := range documentChecks {
				st.notTested(c, why)
			}
			continue
		}
		if resp.Status >= 400 || !strings.Contains(strings.ToLower(resp.Headers.Get("Content-Type")), "html") {
			for _, c := range documentChecks {
				st.notTested(c, strings.TrimSpace("the document "+stripQuery(page)+" answered "+itoa(resp.Status)+" "+resp.Headers.Get("Content-Type"))+", not an HTML page")
			}
			continue
		}
		where := stripQuery(page)
		headerCheck(st, where, resp.Headers)
		cspCheck(st, where, resp.Headers)
		cookieCheck(st, where, resp.Headers)
		if err := sourceMapCheck(ctx, st, where, resp.Body, seenScripts); err != nil {
			return err
		}
	}
	return nil
}

func (s *runState) passed(check, where, what string) {
	s.add(Finding{Check: check, Status: StatusPassed, Where: where, What: what})
}

func headerCheck(st *runState, where string, h http.Header) {
	var missing []string
	if h.Get("X-Frame-Options") == "" && cspDirectives(h)["frame-ancestors"] == nil {
		missing = append(missing, "X-Frame-Options or CSP frame-ancestors (another site can frame the page and trick clicks)")
	}
	if !strings.EqualFold(h.Get("X-Content-Type-Options"), "nosniff") {
		missing = append(missing, "X-Content-Type-Options: nosniff")
	}
	if h.Get("Referrer-Policy") == "" {
		missing = append(missing, "Referrer-Policy")
	}
	if len(missing) == 0 {
		st.passed("page-headers", where, "the document carries the baseline headers")
		return
	}
	st.add(Finding{Check: "page-headers", Status: StatusFound, Severity: SeverityLow, Confidence: ConfidenceHigh,
		Where: where, Method: "GET", What: "the document is sent without: " + strings.Join(missing, "; "),
		Fix: "set these response headers in the server or hosting configuration used for production"})
}

func cspDirectives(h http.Header) map[string][]string {
	out := map[string][]string{}
	for _, policy := range h.Values("Content-Security-Policy") {
		for _, d := range strings.Split(policy, ";") {
			f := strings.Fields(strings.ToLower(d))
			if len(f) > 0 && out[f[0]] == nil {
				out[f[0]] = append([]string{}, f[1:]...)
			}
		}
	}
	return out
}

// cspWeaknesses lists the ways injected script still runs under a policy.
func cspWeaknesses(d map[string][]string) []string {
	src, ok := d["script-src"]
	if !ok {
		src, ok = d["default-src"]
	}
	if !ok {
		return []string{"no script-src or default-src, so any script runs"}
	}
	var weak []string
	strict := false // a nonce, hash or strict-dynamic makes browsers ignore 'unsafe-inline'
	for _, s := range src {
		strict = strict || s == "'strict-dynamic'" || strings.HasPrefix(s, "'nonce-") || strings.HasPrefix(s, "'sha")
	}
	for _, s := range src {
		switch {
		case s == "'unsafe-inline'" && !strict:
			weak = append(weak, "'unsafe-inline' lets injected inline script run")
		case s == "'unsafe-eval'":
			weak = append(weak, "'unsafe-eval' lets strings run as code")
		case (s == "*" || s == "http:" || s == "https:" || s == "data:" || s == "blob:") && !strict:
			weak = append(weak, s+" allows script from anywhere")
		}
	}
	if d["base-uri"] == nil {
		weak = append(weak, "no base-uri, so an injected <base> can redirect relative scripts")
	}
	if d["object-src"] == nil && d["default-src"] == nil {
		weak = append(weak, "no object-src")
	}
	return weak
}

func cspCheck(st *runState, where string, h http.Header) {
	f := Finding{Check: "csp-quality", Status: StatusFound, Severity: SeverityMedium, Confidence: ConfidenceHigh, Where: where, Method: "GET",
		Fix: "send a Content-Security-Policy with a nonce- or hash-based script-src, plus base-uri and object-src 'none'"}
	policy := strings.Join(h.Values("Content-Security-Policy"), "; ")
	if policy == "" {
		f.What = "no Content-Security-Policy, so nothing limits a script that gets injected"
		if h.Get("Content-Security-Policy-Report-Only") != "" {
			f.What = "the Content-Security-Policy is report-only, so it blocks nothing"
		}
		st.add(f)
		return
	}
	weak := cspWeaknesses(cspDirectives(h))
	if len(weak) == 0 {
		st.passed("csp-quality", where, "the policy limits which scripts can run")
		return
	}
	f.What = "the Content-Security-Policy has gaps: " + strings.Join(weak, "; ")
	f.Evidence = policy
	st.add(f)
}

func cookieCheck(st *runState, where string, h http.Header) {
	judged := false
	for _, c := range (&http.Response{Header: h}).Cookies() {
		if !sessionNameRe.MatchString(c.Name) {
			continue
		}
		judged = true
		var missing []string
		sev := SeverityLow
		if !c.HttpOnly {
			missing, sev = append(missing, "HttpOnly (page script can read it)"), SeverityMedium
		}
		if c.SameSite == 0 || c.SameSite == http.SameSiteDefaultMode {
			missing = append(missing, "SameSite")
		}
		if c.SameSite == http.SameSiteNoneMode && !c.Secure {
			missing = append(missing, "Secure (browsers drop SameSite=None without it)")
		}
		if len(missing) == 0 {
			st.passed("cookie-flags", where, "cookie "+c.Name+" has HttpOnly and SameSite")
			continue
		}
		// The name only: the value is a live session.
		st.add(Finding{Check: "cookie-flags", Status: StatusFound, Severity: sev, Confidence: ConfidenceHigh, Where: where, Method: "GET",
			What: "cookie " + c.Name + " looks like a session and is set without " + strings.Join(missing, ", "),
			Fix:  "set HttpOnly and SameSite=Lax on session cookies, and Secure in production"})
	}
	if !judged {
		st.notTested("cookie-flags", "no page response set a cookie that looks like a session")
	}
}

func sourceMapCheck(ctx context.Context, st *runState, where, body string, seen map[string]bool) error {
	base, err := url.Parse(st.cl.target.Origin() + where)
	if err != nil {
		return nil
	}
	fetched := 0
	for _, m := range scriptSrcRe.FindAllStringSubmatch(body, -1) {
		u, err := base.Parse(m[1])
		if err != nil || u.Host != st.cl.target.Host || seen[u.Path] || fetched == maxScriptsPerPage {
			continue
		}
		seen[u.Path] = true
		fetched++
		st.cl.destructive = false
		js, err := st.cl.send(ctx, "GET", u.RequestURI(), nil, "")
		if err != nil {
			if _, withheld := err.(*PolicyError); withheld {
				continue
			}
			return err
		}
		refs := sourceMapRe.FindAllStringSubmatch(js.Body, -1)
		// The body is capped, so a large bundle's trailing comment may be cut
		// off: fall back to the conventional name.
		ref := u.Path + ".map"
		if len(refs) > 0 {
			ref = refs[len(refs)-1][1]
		}
		found := strings.HasPrefix(ref, "data:")
		if !found {
			mu, err := u.Parse(ref)
			if err != nil || mu.Host != st.cl.target.Host {
				continue
			}
			mr, err := st.cl.send(ctx, "GET", mu.RequestURI(), nil, "")
			if err != nil {
				if _, withheld := err.(*PolicyError); withheld {
					continue
				}
				return err
			}
			found = mr.Status == http.StatusOK && looksLikeSourceMap(mr.Body)
		}
		if found {
			st.add(Finding{Check: "source-maps", Status: StatusFound, Severity: SeverityInfo, Confidence: ConfidenceHigh, Where: u.Path, Method: "GET",
				What: "a source map gives anyone the original source of " + u.Path + " (normal while developing)",
				Fix:  "make sure the production build does not publish source maps, or restricts who can fetch them"})
		} else {
			st.passed("source-maps", u.Path, "no source map is served for this script")
		}
	}
	return nil
}

// looksLikeSourceMap accepts a map cut short by the body cap, and rejects the
// HTML a single-page app answers for an unknown path.
func looksLikeSourceMap(body string) bool {
	var m struct {
		Version  int    `json:"version"`
		Mappings string `json:"mappings"`
	}
	if json.Unmarshal([]byte(body), &m) == nil {
		return m.Version > 0 && m.Mappings != ""
	}
	t := strings.TrimSpace(body)
	return strings.HasPrefix(t, "{") && strings.Contains(t, `"version"`) && strings.Contains(t, `"sources"`)
}
