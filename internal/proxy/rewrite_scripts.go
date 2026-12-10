package proxy

import (
	"bytes"
	"fmt"
	"net/http"
	"regexp"
	"strings"
	"time"
)

// Inline scripts and the upstream's origin.
//
// A server-rendered page often hands its scripts the URLs to call in inline
// script text rather than in an attribute: WordPress writes its REST root and
// ajaxurl with wp_localize_script and wp_add_inline_script
// (`var wpApiSettings = {"root":"http:\/\/127.0.0.1:8080\/wp-json\/",...}`),
// many apps embed a JSON config in <script type="application/json">. Left
// pointing at the upstream, the page viewed through the proxy calls the
// upstream directly: another origin, so no cookies, a CORS failure, and
// nothing recorded or logged. rewriteInlineScripts maps those origins onto
// the proxy with the attribute rewrite's mapping (https stays https).
//
// What is rewritten, and only that: the target's absolute origin, plain
// (http://host:port) or with JSON-escaped slashes (http:\/\/host:port), at a
// URL boundary (the end, '/', '\/', '?', '#', a quote, whitespace, or a
// character that cannot continue a host), inside an inline <script> element
// (one without src). Not rewritten: a bare host without a scheme, text
// outside scripts, external scripts (which have integrity hashes of their
// own and come through as static responses), and application/ld+json
// (structured data about the page, not a URL the page calls).
//
// Content-Security-Policy hashes. A policy whose script-src (or default-src)
// lists 'sha256-…'/'sha384-…'/'sha512-…' sources allows an inline script
// only if its text hashes to one of them, and changing one byte blocks it.
// When the response's policy (header or <meta http-equiv>) has hash sources,
// inline scripts are left as they are, and the proxy logs a
// inline_script_urls_not_rewritten diagnostic (once per proxy) naming why:
// such a page still calls the upstream directly through the proxy. A nonce
// policy is unaffected (the nonce is an attribute, kept as is), and so is a
// policy with 'unsafe-inline' and no hashes.

// inlineScriptRe finds a <script> element: its open tag's attributes and its
// text. Script text cannot contain "</script" in HTML, so the shortest match
// to the next close tag is the element.
var inlineScriptRe = regexp.MustCompile(`(?is)(<script\b)([^>]*)(>)(.*?)(</script\s*>)`)

// scriptSrcAttrRe and scriptTypeAttrRe read the open tag's attributes.
var (
	scriptSrcAttrRe  = regexp.MustCompile(`(?i)(?:^|\s)src\s*=`)
	scriptTypeAttrRe = regexp.MustCompile(`(?i)(?:^|\s)type\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))`)
)

// cspHashSourceRe matches a hash source in a policy.
var cspHashSourceRe = regexp.MustCompile(`(?i)'sha(256|384|512)-`)

// metaCSPRe finds a policy delivered in a <meta http-equiv> tag.
var metaCSPRe = regexp.MustCompile(`(?is)<meta\b[^>]*http-equiv\s*=\s*["']?content-security-policy["']?[^>]*>`)

// rewriteOrigin is the target origin and what it maps to on the proxy.
type rewriteOrigin struct {
	targetHTTP, targetHTTPS string
	httpProxy, httpsProxy   string
}

// cspPinsInlineScripts reports whether a policy in policies (the response's
// Content-Security-Policy header values) or in a <meta http-equiv> tag in
// body pins inline scripts by hash. A script-src-elem/script-src/default-src
// directive with a hash source counts; report-only policies do not block and
// are not passed in.
func cspPinsInlineScripts(policies []string, body []byte) bool {
	for _, p := range policies {
		if policyPinsScripts(p) {
			return true
		}
	}
	for _, m := range metaCSPRe.FindAll(body, -1) {
		if policyPinsScripts(string(m)) {
			return true
		}
	}
	return false
}

func policyPinsScripts(policy string) bool {
	for _, dir := range strings.Split(policy, ";") {
		f := strings.Fields(strings.TrimSpace(dir))
		if len(f) == 0 {
			continue
		}
		switch strings.ToLower(f[0]) {
		case "script-src", "script-src-elem", "default-src":
			if cspHashSourceRe.MatchString(dir) {
				return true
			}
		}
		// A <meta> tag's content="…" attribute starts with the attribute
		// text, not a directive name; look inside it too.
		if i := strings.Index(strings.ToLower(dir), "content="); i >= 0 {
			if policyPinsScripts(strings.Trim(dir[i+len("content="):], `"' `)) {
				return true
			}
		}
	}
	return false
}

// rewriteInlineScripts rewrites the target's origin inside inline scripts of
// body (see the comment above). targetHost is the upstream's host[:port].
// pinned is cspPinsInlineScripts for the response: then nothing is changed,
// and the first time that leaves an upstream URL in place it is reported.
func (ps *ProxyServer) rewriteInlineScripts(body []byte, targetHost string, o rewriteOrigin, pinned bool) []byte {
	if !bytes.Contains(bytes.ToLower(body), []byte("<script")) {
		return body
	}
	escHost := []byte(targetHost)
	skipped := false
	out := inlineScriptRe.ReplaceAllFunc(body, func(m []byte) []byte {
		sub := inlineScriptRe.FindSubmatch(m)
		attrs, text := sub[2], sub[4]
		if scriptSrcAttrRe.Match(attrs) || !bytes.Contains(text, escHost) {
			return m
		}
		if t := scriptTypeAttrRe.FindSubmatch(attrs); t != nil {
			typ := strings.ToLower(string(t[1]) + string(t[2]) + string(t[3]))
			if strings.Contains(typ, "ld+json") {
				return m
			}
		}
		nt := rewriteOriginsInText(text, o)
		if bytes.Equal(nt, text) {
			return m
		}
		if pinned {
			skipped = true
			return m
		}
		res := make([]byte, 0, len(m)+len(nt)-len(text))
		res = append(res, sub[1]...)
		res = append(res, attrs...)
		res = append(res, sub[3]...)
		res = append(res, nt...)
		res = append(res, sub[5]...)
		return res
	})
	if skipped && ps.logger != nil && ps.inlineCSPNoted.CompareAndSwap(false, true) {
		ps.logger.LogDiagnostic(ProxyDiagnostic{
			Timestamp: time.Now(),
			Level:     DiagnosticWarning,
			Category:  "proxy",
			Event:     "inline_script_urls_not_rewritten",
			Message: fmt.Sprintf("an inline script names the upstream %s, but the page's Content-Security-Policy allows inline scripts by hash, "+
				"and rewriting the URL would block the script: the page calls the upstream directly, without the proxy's cookies, and those calls are not logged or recorded. "+
				"Serve the URL relative to the page, or drop the hash sources from the policy in development", targetHost),
			Target: ps.TargetURL.String(),
		})
	}
	return out
}

// rewriteOriginsInText maps the target's origin onto the proxy's in text,
// plain and with JSON-escaped slashes, at URL boundaries only.
func rewriteOriginsInText(text []byte, o rewriteOrigin) []byte {
	type pair struct{ from, to string }
	esc := func(s string) string { return strings.ReplaceAll(s, "/", `\/`) }
	pairs := []pair{
		{o.targetHTTPS, o.httpsProxy},
		{o.targetHTTP, o.httpProxy},
		{esc(o.targetHTTPS), esc(o.httpsProxy)},
		{esc(o.targetHTTP), esc(o.httpProxy)},
	}
	for _, p := range pairs {
		text = replaceAtBoundary(text, []byte(p.from), []byte(p.to))
	}
	return text
}

// replaceAtBoundary replaces from with to where from is followed by the end
// of text or a character that cannot continue a host[:port]: "localhost:3000"
// must not match inside "localhost:30001" or "localhost:3000.example.com".
func replaceAtBoundary(text, from, to []byte) []byte {
	if !bytes.Contains(text, from) {
		return text
	}
	var out bytes.Buffer
	for {
		i := bytes.Index(text, from)
		if i < 0 {
			out.Write(text)
			return out.Bytes()
		}
		end := i + len(from)
		out.Write(text[:i])
		if end == len(text) || !continuesHost(text[end]) {
			out.Write(to)
		} else {
			out.Write(from)
		}
		text = text[end:]
	}
}

func continuesHost(c byte) bool {
	return c >= 'a' && c <= 'z' || c >= 'A' && c <= 'Z' || c >= '0' && c <= '9' || c == '.' || c == '-' || c == '_' || c == ':' || c == '@'
}

// cspPolicies returns the enforced Content-Security-Policy values of h.
func cspPolicies(h http.Header) []string {
	if h == nil {
		return nil
	}
	return h.Values("Content-Security-Policy")
}
