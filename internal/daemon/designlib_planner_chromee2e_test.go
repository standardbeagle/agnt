//go:build chromee2e

package daemon

import (
	"slices"
	"testing"

	"github.com/standardbeagle/agnt/internal/coverage/designlib"
	"github.com/stretchr/testify/require"
)

// S2 fixtures also exercise independent probes and crawl captures now.
func onlyRuleWitness(t *testing.T, graph *designlib.StateGraph) designlib.Evidence {
	t.Helper()
	var witnesses []designlib.Evidence
	for _, record := range graph.Evidence {
		if record.Witness != nil {
			witnesses = append(witnesses, record)
		}
	}
	require.Len(t, witnesses, 1)
	return witnesses[0]
}

func TestStates_PlannerEndToEnd(t *testing.T) {
	fixture := renderSite(t, hoverRule+".btn.is-loading:hover{color:red}", renderButton+` <a id="docs" href="#docs">Documentation</a>`, nil)
	graph := fixture.crawl(t)
	for _, selector := range []string{"#save", "#docs"} {
		check := func(parts ...string) designlib.Evidence {
			t.Helper()
			var matches []designlib.Evidence
			for _, record := range graph.Evidence {
				if record.Example.Selector == selector && slices.Equal(record.Assignment, designlib.NewAssignment(parts...)) {
					matches = append(matches, record)
				}
			}
			require.Len(t, matches, 1, "%s %v", selector, parts)
			require.Equal(t, "pure", matches[0].Render, "%s %v", selector, parts)
			require.NoError(t, graph.Skipped[matches[0].Example.Family].CheckIdentities())
			return matches[0]
		}
		check()
		check("self.keyboard-focus=on")
		check("media.forced-colors=active")
		check("self.keyboard-focus=on", "media.forced-colors=active")
		check("self.attr.aria-disabled==true")
		if selector == "#save" {
			check("self.pseudo.disabled=on")
			require.NotNil(t, check("self.pseudo.hover=on").Witness)
			check("self.class.is-loading=on")
			require.NotNil(t, check("self.class.is-loading=on", "self.pseudo.hover=on").Witness)
		}
	}
	require.True(t, slices.ContainsFunc(graph.Evidence, func(record designlib.Evidence) bool {
		return record.Origin == "captured" && record.Reachable == "captured" && record.Assignment.Value("self.pseudo.hover") == "on" && record.Assignment.Value(keyboardID) == "unknown"
	}))
}

func TestStates_TabReachability(t *testing.T) {
	graph := renderSite(t, "", `<a id="skip" tabindex="-1" href="#skip">Skip</a>`, nil).crawl(t)
	require.Equal(t, "not_rendered: not keyboard-reachable", renderFind(t, graph, "self.keyboard-focus=on").Render)
}
