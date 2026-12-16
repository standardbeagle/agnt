package secaudit

// CheckInfo describes one check the engine really runs.
type CheckInfo struct {
	ID    string `json:"id"`
	Side  string `json:"side"` // "page" or "api"
	Title string `json:"title"`
	// Engine is "" (the Go engine fetches and probes) or "browser" (the check
	// runs in an injected page script, audit-security-checks.js or the passive
	// audit-security.js, because it needs the live DOM or JS runtime). A browser check is never exercised by
	// the Go hole/twin harness; its proof lives in the jstest tier, and
	// TestBrowserChecks_RegistryMatchesShippedJS keeps the two lists in step.
	Engine string `json:"engine,omitempty"`
}

// Checks is the only list of what this package tests. Reports start from it, so
// a check that never ran shows as not tested, and the docs tables are compared
// with it. TestRegistry_EveryCheckHasAHoleAndAQuietTwin fails for an entry that
// does not find its planted hole, so an entry cannot be a promise.
var Checks = []CheckInfo{
	{"page-headers", "page", "Framing, MIME-sniffing and referrer headers on documents", ""},
	{"csp-quality", "page", "A missing Content-Security-Policy, or one that still lets injected script run", ""},
	{"cookie-flags", "page", "Session cookies without HttpOnly or SameSite", ""},
	{"source-maps", "page", "Source maps that hand out original source", ""},
	{"security-headers", "api", "API responses without nosniff, or naming the server stack", ""},
	{"cors", "api", "Any origin allowed to read responses", ""},
	{"method-tampering", "api", "TRACE echoing requests back", ""},
	{"missing-auth", "api", "Account data served without signing in", ""},
	{"other-users-objects", "api", "Another user's object readable by changing an id", ""},
	{"open-redirect", "api", "A redirect target taken from input", ""},
	{"reflected-xss", "api", "Input reflected unescaped into HTML", ""},
	{"nosql-injection", "api", "Input reaching a NoSQL query as an operator", ""},
	{"command-injection", "api", "Input reaching a shell", ""},
	{"mass-assignment", "api", "Privileged fields accepted from the body", ""},
	{"type-confusion", "api", "Wrong JSON types crashing the handler", ""},
	{"oversized-body", "api", "No limit on request-body size", ""},
	{"csrf-origin", "api", "State change from a cross-site Origin without a token", ""},
	{"double-submit", "api", "A once-only action repeated under concurrency", ""},
	{"graphql-introspection", "api", "GraphQL introspection left enabled", ""},
	{"sql-injection", "api", "Input reaching a SQL statement", ""},
	{"path-traversal", "api", "Input reaching a file path", ""},
	{"template-injection", "api", "Input evaluated by a server-side template", ""},
	{"verbose-errors", "api", "Stack traces in error responses", ""},
	{"jwt", "api", "Unsigned tokens accepted", ""},
	{"jwt-weak-key", "api", "A JWT signing key guessable from a wordlist", ""},
	{"stored-xss", "api", "A written value reflected unescaped when read back", ""},
	{"rate-limiting", "api", "No limit on repeated requests", ""},
	{"server-stability", "api", "A request that takes the server down", ""},
	// Browser-engine checks (audit-security-checks.js): they read the live page
	// and JS runtime, so the Go engine cannot run them. Side is "page".
	{ID: "service-worker", Side: "page", Title: "A service worker that can cache and replay responses", Engine: "browser"},
	{ID: "prototype-pollution", Side: "page", Title: "Script that merges input into objects by a key path (prototype pollution)", Engine: "browser"},
	{ID: "dom-xss-sink", Side: "page", Title: "Untrusted DOM input (URL, name, postMessage, storage) flowing to an HTML or script sink", Engine: "browser"},
	{ID: "sensitive-response-fields", Side: "page", Title: "Secrets or tokens in bootstrap JSON the page already holds", Engine: "browser"},
	{ID: "signin-fail-open", Side: "page", Title: "Auth that fails open when its session dependency is faulted", Engine: "browser"},
	// Passive page-audit issue types (audit-security.js, the indicator's Security
	// action and __devtool.auditSecurity). Also browser-engine; the guard reads
	// them from the shipped file (generateId(...), type: '...').
	{ID: "exposed-secret", Side: "page", Title: "An API key, token or secret written into page script or an HTML attribute", Engine: "browser"},
	{ID: "xss-vector", Side: "page", Title: "innerHTML, outerHTML or document.write in page script", Engine: "browser"},
	{ID: "eval-usage", Side: "page", Title: "eval() or new Function() in page script", Engine: "browser"},
	{ID: "insecure-storage", Side: "page", Title: "Tokens, passwords or credentials kept in localStorage or sessionStorage", Engine: "browser"},
	{ID: "mixed-content", Side: "page", Title: "HTTP scripts, stylesheets or images on an HTTPS page", Engine: "browser"},
	{ID: "insecure-form", Side: "page", Title: "A form that submits to an http: URL", Engine: "browser"},
	{ID: "password-autocomplete", Side: "page", Title: "A password field without autocomplete=current-password or new-password", Engine: "browser"},
	{ID: "http-login", Side: "page", Title: "A login form on a page served over plain HTTP", Engine: "browser"},
	{ID: "missing-csrf", Side: "page", Title: "A POST form with no visible CSRF token field", Engine: "browser"},
	{ID: "sensitive-params", Side: "page", Title: "A password, token, secret or API key in the page's query string", Engine: "browser"},
	{ID: "clickjacking", Side: "page", Title: "No frame-ancestors or X-Frame-Options in the page's meta tags", Engine: "browser"},
	{ID: "redirect-pattern", Side: "page", Title: "Script that assigns window.location (check the target is not user input)", Engine: "browser"},
	{ID: "postmessage-no-origin", Side: "page", Title: "A message listener whose script never checks event.origin", Engine: "browser"},
	{ID: "third-party-scripts", Side: "page", Title: "Scripts loaded from another origin", Engine: "browser"},
	{ID: "inline-no-nonce", Side: "page", Title: "Inline scripts without a CSP nonce", Engine: "browser"},
	{ID: "missing-sri", Side: "page", Title: "Cross-origin scripts or stylesheets without Subresource Integrity", Engine: "browser"},
	{ID: "missing-noopener", Side: "page", Title: "target=_blank links without rel=noopener", Engine: "browser"},
}

func checkInfo(id string) (CheckInfo, bool) {
	for _, c := range Checks {
		if c.ID == id {
			return c, true
		}
	}
	return CheckInfo{}, false
}
