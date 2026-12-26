package overlay

import (
	"github.com/rivo/uniseg"

	"github.com/standardbeagle/agnt/internal/agentmsg"
)

// RuneCells returns the number of terminal cells r occupies on its own, from
// uniseg: the table the renderer pads with (estimateVisibleLength) and the
// host model draws with. Never less than one, because cmd/agnt's line editor
// moves its cursor one rune at a time and a zero-cell move (CSI 0 D) would
// still move one cell. Exposed for that line editor.
func RuneCells(r rune) int {
	return max(uniseg.StringWidth(string(r)), 1)
}

// TruncateRunes is agentmsg.TruncateRunes.
func TruncateRunes(s string, maxRunes int, suffix string) string {
	return agentmsg.TruncateRunes(s, maxRunes, suffix)
}
