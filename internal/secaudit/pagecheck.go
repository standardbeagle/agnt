package secaudit

// PassivePageCategories maps each category the passive page audit
// (audit-security.js) lists in its checksRun to the registry checks that
// category evaluates. A check in a category that ran and raised nothing
// passed. TestPassivePageCategories_MatchShippedJS (internal/tools) keeps this
// in step with the shipped script.
var PassivePageCategories = map[string][]string{
	"exposed-secrets":      {"exposed-secret"},
	"xss-vectors":          {"xss-vector"},
	"eval-usage":           {"eval-usage"},
	"insecure-storage":     {"insecure-storage"},
	"mixed-content":        {"mixed-content"},
	"insecure-forms":       {"insecure-form", "password-autocomplete", "http-login", "missing-csrf", "sensitive-params"},
	"clickjacking":         {"clickjacking"},
	"open-redirects":       {"redirect-pattern"},
	"postmessage-security": {"postmessage-no-origin"},
	"third-party-scripts":  {"third-party-scripts"},
	"inline-scripts":       {"inline-no-nonce"},
	"sri":                  {"missing-sri"},
	"noopener":             {"missing-noopener"},
}

// PageAudit is what the passive page audit returned, reduced to what the
// registry needs.
type PageAudit struct {
	IssueTypes []string // the type of every issue raised
	ChecksRun  []string // its checksRun categories
	Protocol   string   // the page's location.protocol ("http:" or "https:"); "" if unknown
}

// PageCheckOutcomes reports every browser-engine check in the registry for
// one page audit, so a page check that did not run shows as not tested with
// the reason, exactly as API checks do.
func PageCheckOutcomes(a PageAudit) []CheckOutcome {
	found := map[string]int{}
	for _, t := range a.IssueTypes {
		found[t]++
	}
	ran := map[string]bool{}
	for _, c := range a.ChecksRun {
		for _, id := range PassivePageCategories[c] {
			ran[id] = true
		}
	}
	passive := map[string]bool{}
	for _, ids := range PassivePageCategories {
		for _, id := range ids {
			passive[id] = true
		}
	}

	var out []CheckOutcome
	for _, info := range Checks {
		if info.Engine != "browser" {
			continue
		}
		o := CheckOutcome{Check: info.ID}
		switch {
		case found[info.ID] > 0:
			o.Status, o.Found = StatusFound, found[info.ID]
		case info.ID == "signin-fail-open":
			o.Status, o.Reason = StatusNotTested, "needs the panel's in-page phase, which faults the session dependency in an audit frame"
		case !passive[info.ID]:
			o.Status, o.Reason = StatusNotTested, "the page audit reports this check only when it finds something; the panel's Security checks give its passed or not-tested status"
		case !ran[info.ID]:
			o.Status, o.Reason = StatusNotTested, "the page audit did not run this check"
		case info.ID == "mixed-content" && a.Protocol != "https:":
			o.Status, o.Reason = StatusNotTested, "the page is not served over HTTPS, so there is no mixed content to find"
		case info.ID == "http-login" && a.Protocol == "":
			o.Status, o.Reason = StatusNotTested, "the page's protocol was not reported"
		default:
			o.Status = StatusPassed
		}
		out = append(out, o)
	}
	return out
}
