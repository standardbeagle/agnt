package secaudit

import (
	"testing"

	"github.com/stretchr/testify/require"
)

func outcomeMap(os []CheckOutcome) map[string]CheckOutcome {
	m := map[string]CheckOutcome{}
	for _, o := range os {
		m[o.Check] = o
	}
	return m
}

// Every browser check is reported exactly once; no Go-engine check is.
func TestPageCheckOutcomes_CoverEveryBrowserCheckOnly(t *testing.T) {
	got := PageCheckOutcomes(PageAudit{})
	m := outcomeMap(got)
	require.Len(t, m, len(got), "a check was reported twice")
	for _, c := range Checks {
		_, has := m[c.ID]
		require.Equal(t, c.Engine == "browser", has, "check %s (engine %q)", c.ID, c.Engine)
	}
}

// The passive map names only registry browser checks, and every passive one.
func TestPassivePageCategories_NameRegistryChecks(t *testing.T) {
	seen := map[string]bool{}
	for _, ids := range PassivePageCategories {
		for _, id := range ids {
			info, ok := checkInfo(id)
			require.True(t, ok && info.Engine == "browser", "%s is not a registry browser check", id)
			require.False(t, seen[id], "%s is in two categories", id)
			seen[id] = true
		}
	}
	require.Len(t, seen, 17, "the 17 passive issue types")
}

func TestPageCheckOutcomes(t *testing.T) {
	m := outcomeMap(PageCheckOutcomes(PageAudit{
		IssueTypes: []string{"eval-usage", "eval-usage", "service-worker", "missing-sri"},
		ChecksRun:  []string{"eval-usage", "insecure-forms", "mixed-content", "inline-scripts", "service-worker"},
		Protocol:   "http:",
	}))
	require.Equal(t, CheckOutcome{Check: "eval-usage", Status: StatusFound, Found: 2}, m["eval-usage"])
	require.Equal(t, StatusFound, m["missing-sri"].Status)
	require.Equal(t, StatusFound, m["service-worker"].Status, "a found browser check from audit-security-checks.js")
	require.Equal(t, StatusPassed, m["missing-csrf"].Status, "a check in a category that ran and raised nothing passed")
	require.Equal(t, StatusPassed, m["inline-no-nonce"].Status, "inline-no-nonce passes when its inline-scripts category ran")
	require.Equal(t, StatusNotTested, m["missing-noopener"].Status, "noopener did not run")
	require.Equal(t, StatusNotTested, m["xss-vector"].Status, "a check whose category did not run")
	require.Contains(t, m["xss-vector"].Reason, "did not run")
	require.Equal(t, StatusNotTested, m["mixed-content"].Status, "mixed content cannot exist on an HTTP page")
	require.Contains(t, m["mixed-content"].Reason, "HTTPS")
	require.Equal(t, StatusNotTested, m["prototype-pollution"].Status, "a checks.js check reports only when found")
	require.Contains(t, m["prototype-pollution"].Reason, "only when it finds something")
	require.Equal(t, StatusNotTested, m["signin-fail-open"].Status)
	require.Contains(t, m["signin-fail-open"].Reason, "in-page phase")

	https := outcomeMap(PageCheckOutcomes(PageAudit{ChecksRun: []string{"mixed-content", "insecure-forms"}, Protocol: "https:"}))
	require.Equal(t, StatusPassed, https["mixed-content"].Status)
	require.Equal(t, StatusPassed, https["http-login"].Status)
	unknown := outcomeMap(PageCheckOutcomes(PageAudit{ChecksRun: []string{"insecure-forms"}}))
	require.Equal(t, StatusNotTested, unknown["http-login"].Status, "http-login cannot pass without the page's protocol")
}
