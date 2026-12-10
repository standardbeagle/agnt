package replaytest

import (
	"testing"

	"github.com/stretchr/testify/assert"
)

// A run with any failure never becomes the DOM baseline: its skeletons are
// withheld and the scenario keeps none, so the next healthy run captures
// them instead of being compared against a failed page.
func TestKeepBaselines_OnlyFromAPassingRun(t *testing.T) {
	newSc := func() *Scenario {
		return &Scenario{Steps: []Step{
			{Index: 0, Kind: StepNavigate, Selector: "/"},
			{Index: 1, Kind: StepClick, Selector: "#go", DOMSignature: "legacy-hash"},
		}}
	}
	captured := map[int][]string{0: {"L main"}, 1: {"L main", `B main "go"`}}

	failed := newSc()
	kept, withheld := keepBaselines(failed, captured, false)
	assert.Equal(t, 0, kept)
	assert.Equal(t, 2, withheld)
	for _, st := range failed.Steps {
		assert.Empty(t, st.DOMSkeleton, "a failed run keeps no baseline for step %d", st.Index)
	}
	assert.Equal(t, "legacy-hash", failed.Steps[1].DOMSignature)

	passed := newSc()
	kept, withheld = keepBaselines(passed, captured, true)
	assert.Equal(t, 2, kept)
	assert.Equal(t, 0, withheld)
	assert.Equal(t, []string{"L main"}, passed.Steps[0].DOMSkeleton)
	assert.Equal(t, []string{"L main", `B main "go"`}, passed.Steps[1].DOMSkeleton)
	assert.Empty(t, passed.Steps[1].DOMSignature, "the legacy hash moves to a skeleton")
}
