package tools

import (
	"testing"

	"github.com/standardbeagle/agnt/internal/replaytest"
	"github.com/stretchr/testify/assert"
)

// A failed replay's text must name a failure, so a reader of the text alone
// cannot take it for a pass (the story-app dogfood read "replayed scenario
// play-turn" for a failed run).
func TestFirstReplayFailure(t *testing.T) {
	r := replaytest.NewReport("s")
	assert.Equal(t, "", firstReplayFailure(r))
	r.AddSeedResult("none", true, nil)
	r.AddSeedResult("none", false, []string{"step 4: unmatched data request POST /api/chat", "later"})
	assert.Equal(t, "step 4: unmatched data request POST /api/chat", firstReplayFailure(r))
	r.AddCrash("/", "#x", "page crashed")
	assert.Equal(t, "page crashed", firstReplayFailure(r))
	r.Error = "browser would not start"
	assert.Equal(t, "browser would not start", firstReplayFailure(r))
}
