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
	{"sql-injection", "api", "Input reaching a SQL statement"},
	{"path-traversal", "api", "Input reaching a file path"},
	{"template-injection", "api", "Input evaluated by a server-side template"},
	{"verbose-errors", "api", "Stack traces in error responses"},
	{"jwt", "api", "Unsigned tokens accepted"},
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
