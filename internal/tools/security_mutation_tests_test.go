package tools

import (
	"path/filepath"
	"strings"
	"testing"

	"github.com/standardbeagle/agnt/internal/secaudit"
	"github.com/stretchr/testify/require"
)

func TestMutationStore_ExplicitDirectory(t *testing.T) {
	dt := &DaemonTools{}
	dir := t.TempDir()
	s, err := dt.mutationStore(SecurityAuditInput{Directory: dir})
	require.NoError(t, err)
	require.Equal(t, filepath.Join(dir, ".agnt", "security", "mutation-tests.json"), s.Path())

	_, err = dt.mutationStore(SecurityAuditInput{Directory: "relative"})
	require.Error(t, err, "a relative directory must be refused, not resolved against the cwd")
}

func TestFormatMutationResults(t *testing.T) {
	out := formatMutationResults(&secaudit.APIReport{
		RequestsSent: 4,
		Mutations: []secaudit.MutationResult{
			{TestID: "mt_a", Kind: secaudit.MutMassAssign, Method: "POST", Path: "/api/items", Outcome: secaudit.MutationFailed, Status: 201, Judged: "rule", Reason: "echoed"},
			{TestID: "mt_b", Kind: secaudit.MutOtherUser, Method: "GET", Path: "/api/me", Outcome: secaudit.MutationNotTested, Reason: "needs a second signed-in persona"},
		},
		Created: []secaudit.CreatedRecord{{Method: "POST", Path: "/api/items", ID: "7", Cleanup: "left_behind: delete was not opted in"}},
	})
	for _, want := range []string{"0 passed, 1 failed, 1 not tested; 4 requests", "✗ mt_a", "→ 201", "rule: rule", "failed: echoed", "not_tested: needs a second", "id=7: left_behind", "regression set"} {
		require.True(t, strings.Contains(out, want), "missing %q in:\n%s", want, out)
	}
}

func TestFindingLinks(t *testing.T) {
	out := findingLinks(secaudit.Finding{
		Control: "form#search button (Search)", CallSite: "src/api.ts:12:3",
		ServerOutput: []secaudit.ServerOutput{{Line: "TypeError: x"}, {Line: "at a (/srv/a.js:1:1)"}, {Line: "at b"}, {Line: "at c"}},
		Source:       []string{"/srv/a.js:1"},
	})
	for _, want := range []string{"sent by: form#search button (Search)", "called from: src/api.ts:12:3", "server: TypeError: x", "…2 more line(s)", "source: /srv/a.js:1"} {
		require.Contains(t, out, want)
	}
	require.Empty(t, findingLinks(secaudit.Finding{}), "a finding with no links printed empty labels")
}
