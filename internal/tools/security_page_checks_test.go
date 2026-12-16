package tools

import (
	"encoding/json"
	"os"
	"regexp"
	"sort"
	"strings"
	"testing"

	"github.com/standardbeagle/agnt/internal/secaudit"
	"github.com/stretchr/testify/require"
)

// TestPassivePageCategories_MatchShippedJS keeps secaudit's category map in
// step with audit-security.js: each checksRun category's section raises the
// issue types the map gives it and no other. A new issue type or category in the
// script fails here until the map names it.
func TestPassivePageCategories_MatchShippedJS(t *testing.T) {
	raw, err := os.ReadFile("../proxy/scripts/audit-security.js")
	require.NoError(t, err)
	src := string(raw)
	if i := strings.Index(src, "__devtool_audit_security_checks"); i > 0 {
		src = src[:i] // the registry-checks merge raises only checks.js types
	}
	passive := map[string]bool{}
	for _, ids := range secaudit.PassivePageCategories {
		for _, id := range ids {
			passive[id] = true
		}
	}
	typeRe := regexp.MustCompile(`type: '([a-z0-9-]+)'`)
	typesIn := func(s string) []string {
		set := map[string]bool{}
		for _, m := range typeRe.FindAllStringSubmatch(s, -1) {
			if passive[m[1]] || strings.Contains(m[1], "-") && !map[string]bool{"stripe-key": true, "api-key": true, "bearer-token": true, "aws-key": true, "google-api-key": true}[m[1]] {
				set[m[1]] = true
			}
		}
		var out []string
		for k := range set {
			out = append(out, k)
		}
		sort.Strings(out)
		return out
	}

	pushRe := regexp.MustCompile(`checksRun\.push\('([a-z0-9-]+)'\)`) // literal categories only, not the checks.js merge
	locs := pushRe.FindAllStringSubmatchIndex(src, -1)
	require.NotEmpty(t, locs)
	var cats []string
	for i, l := range locs {
		cat := src[l[2]:l[3]]
		cats = append(cats, cat)
		end := len(src)
		if i+1 < len(locs) {
			end = locs[i+1][0]
		}
		got := typesIn(src[l[1]:end])
		want := append([]string(nil), secaudit.PassivePageCategories[cat]...)
		sort.Strings(want)
		require.Equal(t, want, got, "category %q in audit-security.js", cat)
	}
	var mapped []string
	for c := range secaudit.PassivePageCategories {
		mapped = append(mapped, c)
	}
	sort.Strings(mapped)
	sort.Strings(cats)
	require.Equal(t, mapped, cats, "checksRun categories in the script vs PassivePageCategories")
	require.Empty(t, typesIn(src[:locs[0][0]]), "an issue type raised before the first category")
}

func TestPageCheckOutcomes_FromPageReport(t *testing.T) {
	var report any
	require.NoError(t, json.Unmarshal([]byte(`{"allIssues":[{"type":"eval-usage"}],"checksRun":["eval-usage","mixed-content"],"__page_protocol":"https:"}`), &report))
	m := map[string]secaudit.CheckOutcome{}
	for _, o := range pageCheckOutcomes(report) {
		m[o.Check] = o
	}
	require.Equal(t, secaudit.StatusFound, m["eval-usage"].Status)
	require.Equal(t, secaudit.StatusPassed, m["mixed-content"].Status, "the protocol was not read from the report")
	out := formatCheckOutcomes(pageCheckOutcomes(report))
	require.Contains(t, out, "eval-usage: found (1)")
	require.Contains(t, out, "signin-fail-open: not_tested (needs the panel's in-page phase")
}

func TestPageAuditCode_ReportsTheProtocol(t *testing.T) {
	code := pageAuditCode(false)
	require.Contains(t, code, "r.__page_protocol=location.protocol")
	require.Contains(t, code, "active:false")
	require.Contains(t, pageAuditCode(true), "active:true")
}

// The browser-engine checks report their own passed or not-tested status in
// registryChecks; the page action shows that, not a placeholder.
func TestPageCheckOutcomes_UseTheChecksOwnStatus(t *testing.T) {
	var report any
	require.NoError(t, json.Unmarshal([]byte(`{"allIssues":[],"checksRun":["xss-vectors"],"registryChecks":[
		{"check":"prototype-pollution","status":"passed"},
		{"check":"dom-xss-sink","status":"not_tested","reason":"the page's same-origin scripts are still being fetched; run again in a moment"},
		{"check":"service-worker","status":"found"}]}`), &report))
	m := map[string]secaudit.CheckOutcome{}
	for _, o := range pageCheckOutcomes(report) {
		m[o.Check] = o
	}
	require.Equal(t, secaudit.StatusPassed, m["prototype-pollution"].Status)
	require.Empty(t, m["prototype-pollution"].Reason)
	require.Equal(t, secaudit.StatusNotTested, m["dom-xss-sink"].Status)
	require.Contains(t, m["dom-xss-sink"].Reason, "still being fetched")
	// A "found" there without an issue is not trusted over the issue list.
	require.NotEqual(t, secaudit.StatusFound, m["service-worker"].Status)
}

func TestPageAuditCode_WaitsForThePageScripts(t *testing.T) {
	require.Contains(t, pageAuditCode(false), "whenScriptsReady(10000).then(go)")
}

func TestPageSummary_ProvisionalAndLocations(t *testing.T) {
	out, err := pageSummary(t, `{"score":90,"provisional":true,"checksRun":["xss-vectors"],"allIssues":[{"severity":"warning","type":"xss-vector","message":"Found 1 innerHTML assignments","sources":[{"source":"/assets/app.js","locations":["1:5123"]}]}]}`)
	require.NoError(t, err)
	require.Contains(t, out, "PROVISIONAL")
	require.Contains(t, out, "at: /assets/app.js @ 1:5123")
}
