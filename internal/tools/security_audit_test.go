package tools

import (
	"encoding/json"
	"strings"
	"testing"
)

func pageSummary(t *testing.T, raw string) (string, error) {
	t.Helper()
	var v any
	if err := json.Unmarshal([]byte(raw), &v); err != nil {
		t.Fatal(err)
	}
	var b strings.Builder
	err := writePageSummary(&b, v)
	return b.String(), err
}

func TestPageSummary_ListsIssues(t *testing.T) {
	out, err := pageSummary(t, `{"score":80,"checksRun":["eval-usage"],"allIssues":[{"severity":"critical","type":"eval-usage","message":"Found 1 eval() calls"}]}`)
	if err != nil || !strings.Contains(out, "Found 1 eval() calls") || strings.Contains(out, "No issues") {
		t.Fatalf("issue not reported: %v\n%s", err, out)
	}
}

// The default auditSecurity shape has no issue list. Reading it as "no issues"
// called every page clean.
func TestPageSummary_MissingIssueListIsNotClean(t *testing.T) {
	out, err := pageSummary(t, `{"score":0,"raw":{"issuesByType":{"eval-usage":[{}]}}}`)
	if err == nil || strings.Contains(out, "No issues") {
		t.Fatalf("a result with no issue list must be an error, got %q", out)
	}
}
