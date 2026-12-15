package secaudit

// CheckInfo describes one check the engine really runs.
type CheckInfo struct {
	ID    string `json:"id"`
	Side  string `json:"side"` // "page" or "api"
	Title string `json:"title"`
}

// Checks is the only list of what this package tests. Reports start from it, so
// a check that never ran shows as not tested, and the docs tables are compared
// with it. TestRegistry_EveryCheckHasAHoleAndAQuietTwin fails for an entry that
// does not find its planted hole, so an entry cannot be a promise.
var Checks = []CheckInfo{
	{"page-headers", "page", "Framing, MIME-sniffing and referrer headers on documents"},
	{"csp-quality", "page", "A missing Content-Security-Policy, or one that still lets injected script run"},
	{"cookie-flags", "page", "Session cookies without HttpOnly or SameSite"},
	{"source-maps", "page", "Source maps that hand out original source"},
	{"security-headers", "api", "API responses without nosniff, or naming the server stack"},
	{"cors", "api", "Any origin allowed to read responses"},
	{"method-tampering", "api", "TRACE echoing requests back"},
	{"missing-auth", "api", "Account data served without signing in"},
	{"other-users-objects", "api", "Another user's object readable by changing an id"},
	{"open-redirect", "api", "A redirect target taken from input"},
	{"reflected-xss", "api", "Input reflected unescaped into HTML"},
	{"nosql-injection", "api", "Input reaching a NoSQL query as an operator"},
	{"command-injection", "api", "Input reaching a shell"},
	{"mass-assignment", "api", "Privileged fields accepted from the body"},
	{"type-confusion", "api", "Wrong JSON types crashing the handler"},
	{"oversized-body", "api", "No limit on request-body size"},
	{"csrf-origin", "api", "State change from a cross-site Origin without a token"},
	{"double-submit", "api", "A once-only action repeated under concurrency"},
	{"graphql-introspection", "api", "GraphQL introspection left enabled"},
	{"sql-injection", "api", "Input reaching a SQL statement"},
	{"path-traversal", "api", "Input reaching a file path"},
	{"template-injection", "api", "Input evaluated by a server-side template"},
	{"verbose-errors", "api", "Stack traces in error responses"},
	{"jwt", "api", "Unsigned tokens accepted"},
	{"jwt-weak-key", "api", "A JWT signing key guessable from a wordlist"},
	{"stored-xss", "api", "A written value reflected unescaped when read back"},
	{"rate-limiting", "api", "No limit on repeated requests"},
	{"server-stability", "api", "A request that takes the server down"},
}

func checkInfo(id string) (CheckInfo, bool) {
	for _, c := range Checks {
		if c.ID == id {
			return c, true
		}
	}
	return CheckInfo{}, false
}
