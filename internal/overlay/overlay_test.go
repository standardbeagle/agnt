package overlay

import (
	"bytes"
	"fmt"
	"io"
	"strings"
	"testing"
	"unicode/utf8"

	"github.com/standardbeagle/vt10x"
	"github.com/stretchr/testify/assert"
)

// TestDraw_AllVisibleScreensIncludeStatusBar verifies the global status bar is
// drawn on every visible screen through the central draw() dispatch: the bare
// indicator and the panel view. The panel keybind footer is moved one row up so
// the protected bottom row is reserved for the status bar.
func TestDraw_AllVisibleScreensIncludeStatusBar(t *testing.T) {
	const w, h = 80, 24

	t.Run("indicator", func(t *testing.T) {
		var buf bytes.Buffer
		o := New(nil, w, h, DefaultConfig()) // ShowIndicator defaults true -> StateIndicator
		o.renderer = NewRenderer(&buf, w, h)
		o.statusMu.Lock()
		o.status = Status{DaemonConnected: ConnectionConnected}
		o.statusMu.Unlock()
		o.Redraw()

		out := buf.String()
		assert.Contains(t, out, "Ctrl+→", "indicator screen must show the status bar")
		assert.Contains(t, out, fmt.Sprintf("\x1b[%d;1H", h), "status bar targets the bottom row")
	})

	t.Run("panel", func(t *testing.T) {
		var buf bytes.Buffer
		o := New(nil, w, h, DefaultConfig())
		o.renderer = NewRenderer(&buf, w, h)
		o.panelMode = true
		o.panelItems = []PanelItem{{Type: "overview", Label: "overview"}}
		o.panelIndex = 0
		o.state.Store(int32(StateMenu))
		o.statusMu.Lock()
		o.status = Status{DaemonConnected: ConnectionConnected}
		o.statusMu.Unlock()
		o.Redraw()

		out := buf.String()
		assert.Contains(t, out, "Ctrl+→", "panel screen must show the status bar")
		assert.Contains(t, ansiSeq.ReplaceAllString(out, ""), "Esc Close", "panel keybind footer must remain")
		assert.Contains(t, out, fmt.Sprintf("\x1b[%d;1H", h), "status bar targets the bottom row")
		assert.Contains(t, out, fmt.Sprintf("\x1b[%d;1H", h-1), "panel footer sits one row above the status bar")
	})

	t.Run("hidden draws nothing", func(t *testing.T) {
		var buf bytes.Buffer
		cfg := DefaultConfig()
		cfg.ShowIndicator = false
		o := New(nil, w, h, cfg) // StateHidden
		o.renderer = NewRenderer(&buf, w, h)
		o.Redraw()
		assert.Empty(t, buf.String(), "hidden overlay must not draw the status bar")
	})
}

func TestNewOverlay(t *testing.T) {
	cfg := DefaultConfig()
	o := New(nil, 80, 24, cfg)

	if o == nil {
		t.Fatal("expected overlay, got nil")
	}

	if o.width != 80 {
		t.Errorf("expected width 80, got %d", o.width)
	}

	if o.height != 24 {
		t.Errorf("expected height 24, got %d", o.height)
	}

	// Default config should show indicator
	if !o.ShowIndicator() {
		t.Error("expected indicator to be shown by default")
	}

	if o.State() != StateIndicator {
		t.Errorf("expected StateIndicator, got %v", o.State())
	}
}

func TestOverlayStates(t *testing.T) {
	cfg := DefaultConfig()
	cfg.ShowIndicator = false
	o := New(nil, 80, 24, cfg)

	// Initial state should be hidden
	if o.State() != StateHidden {
		t.Errorf("expected StateHidden, got %v", o.State())
	}

	if o.IsActive() {
		t.Error("overlay should not be active when hidden")
	}

	// Entering the panel browser switches to the menu (panel) state.
	o.showPanelDirect()
	if o.State() != StateMenu {
		t.Errorf("expected StateMenu after showPanelDirect, got %v", o.State())
	}

	if !o.IsActive() {
		t.Error("overlay should be active when the panel view is shown")
	}

	// hideMenu should switch back to hidden.
	o.hideMenu()
	if o.State() != StateHidden {
		t.Errorf("expected StateHidden after hideMenu, got %v", o.State())
	}
}

func TestOverlayStatus(t *testing.T) {
	cfg := DefaultConfig()
	o := New(nil, 80, 24, cfg)

	status := Status{
		DaemonConnected: ConnectionConnected,
		DaemonPingMs:    5,
		Processes: []ProcessInfo{
			{ID: "test-1", State: "running"},
			{ID: "test-2", State: "stopped"},
		},
		Proxies: []ProxyInfo{
			{ID: "proxy-1", HasErrors: false},
			{ID: "proxy-2", HasErrors: true, ErrorCount: 3},
		},
	}

	o.UpdateStatus(status)

	got := o.GetStatus()
	if got.DaemonConnected != ConnectionConnected {
		t.Errorf("expected ConnectionConnected, got %v", got.DaemonConnected)
	}

	if len(got.Processes) != 2 {
		t.Errorf("expected 2 processes, got %d", len(got.Processes))
	}

	if len(got.Proxies) != 2 {
		t.Errorf("expected 2 proxies, got %d", len(got.Proxies))
	}
}

func TestOverlaySetSize(t *testing.T) {
	cfg := DefaultConfig()
	o := New(nil, 80, 24, cfg)

	o.SetSize(120, 40)

	if o.width != 120 {
		t.Errorf("expected width 120, got %d", o.width)
	}

	if o.height != 40 {
		t.Errorf("expected height 40, got %d", o.height)
	}
}

func TestRendererEstimateVisibleLength(t *testing.T) {
	r := NewRenderer(&bytes.Buffer{}, 80, 24)

	tests := []struct {
		input    string
		expected int
	}{
		{"hello", 5},
		{"hello world", 11},
		{FgRed + "hello" + Reset, 5},
		{Bold + FgGreen + "test" + Reset, 4},
		{"", 0},
		{FgBlue + FgRed + "", 0},
		{"⚡ ⏰ ✨", 8},             // BMP emoji-presentation: wide
		{"👁 🗄", 3},               // text-presentation emoji: narrow
		{"👩‍💻" + FgRed + "x", 3}, // ZWJ sequence is one wide cluster
		{"⚠️", 2},                // VS16 widens its base
		{"é", 1},                // combining mark takes no cell
	}

	for _, tt := range tests {
		got := r.estimateVisibleLength(tt.input)
		if got != tt.expected {
			t.Errorf("estimateVisibleLength(%q) = %d, want %d", tt.input, got, tt.expected)
		}
	}
}

// The status bar is laid out from estimateVisibleLength; the host terminal
// is modelled by vt10x. They must agree cell for cell, or the bar's padding
// wraps onto the next line or leaves a gap. Every glyph the renderer draws
// is in this sweep.
func TestEstimateVisibleLengthMatchesHostModel(t *testing.T) {
	r := NewRenderer(&bytes.Buffer{}, 80, 24)
	glyphs := []string{"⏎", "⏰", "⏸", "⚙", "⚠", "⚡", "⛏", "✓", "✖", "✗", "✨", "●", "○", "▲", "▸", "█", "▎",
		"─", "│", "╭", "⠋", "🌐", "🐳", "👁", "📋", "📖", "📚", "📡", "📦", "📮", "🔇", "🔍", "🔗", "🔨",
		"🗄", "🚀", "🚢", "🟣", "🧪", "⚠️", "👩‍💻", "🇯🇵", "👍🏽", "é", "日本", "ａ"}
	for _, g := range glyphs {
		term := vt10x.New(vt10x.WithSize(20, 2))
		_, _ = term.Write([]byte(FgRed + g + Reset))
		if got, want := r.estimateVisibleLength(FgRed+g+Reset), term.Cursor().X; got != want {
			t.Errorf("%q: estimate %d cells, host model advanced %d", g, got, want)
		}
	}
}

func TestTruncateANSIDropsAClusterThatDoesNotFit(t *testing.T) {
	r := NewRenderer(&bytes.Buffer{}, 80, 24)
	s := FgRed + "ab👩‍💻cd"
	cases := []struct {
		max  int
		want string
	}{
		{2, FgRed + "ab" + Reset},
		{3, FgRed + "ab" + Reset},
		{4, FgRed + "ab👩‍💻" + Reset},
		{5, FgRed + "ab👩‍💻c" + Reset},
		{99, s + Reset},
	}
	for _, tc := range cases {
		got := r.truncateANSI(s, tc.max)
		if got != tc.want {
			t.Errorf("truncateANSI(%d) = %q, want %q", tc.max, got, tc.want)
		}
		if n := r.estimateVisibleLength(got); n > tc.max {
			t.Errorf("truncateANSI(%d) is %d cells wide", tc.max, n)
		}
	}
}

func TestRendererPadRight(t *testing.T) {
	r := NewRenderer(&bytes.Buffer{}, 80, 24)

	result := r.padRight("hello", 10)
	if len(result) != 10 {
		t.Errorf("expected length 10, got %d", len(result))
	}

	if !strings.HasPrefix(result, "hello") {
		t.Error("expected string to start with 'hello'")
	}
}

func TestRendererPadCenter(t *testing.T) {
	r := NewRenderer(&bytes.Buffer{}, 80, 24)

	result := r.padCenter("hi", 10)
	expected := "    hi    "
	if result != expected {
		t.Errorf("expected %q, got %q", expected, result)
	}
}

func TestEscapeSequenceReader(t *testing.T) {
	r := NewEscapeSequenceReader()

	// Test regular character
	key, complete := r.Feed('a')
	if !complete || key != "a" {
		t.Errorf("expected 'a' complete, got %q complete=%v", key, complete)
	}

	// Test escape sequence for Up arrow
	r.Reset()
	_, complete = r.Feed(0x1b) // ESC
	if complete {
		t.Error("expected incomplete after ESC")
	}

	_, complete = r.Feed('[')
	if complete {
		t.Error("expected incomplete after [")
	}

	key, complete = r.Feed('A')
	if !complete || key != "Up" {
		t.Errorf("expected 'Up' complete, got %q complete=%v", key, complete)
	}

	// Test Down arrow
	r.Reset()
	r.Feed(0x1b)
	r.Feed('[')
	key, complete = r.Feed('B')
	if !complete || key != "Down" {
		t.Errorf("expected 'Down' complete, got %q complete=%v", key, complete)
	}
}

func TestEscapeSequenceReaderAllArrowKeys(t *testing.T) {
	tests := []struct {
		sequence []byte
		expected string
	}{
		{[]byte{0x1b, '[', 'A'}, "Up"},
		{[]byte{0x1b, '[', 'B'}, "Down"},
		{[]byte{0x1b, '[', 'C'}, "Right"},
		{[]byte{0x1b, '[', 'D'}, "Left"},
		{[]byte{0x1b, '[', 'H'}, "Home"},
		{[]byte{0x1b, '[', 'F'}, "End"},
		{[]byte{0x1b, '[', '3', '~'}, "Delete"},
	}

	for _, tt := range tests {
		r := NewEscapeSequenceReader()
		var key string
		var complete bool

		for _, b := range tt.sequence {
			key, complete = r.Feed(b)
		}

		if !complete {
			t.Errorf("sequence %v: expected complete, got incomplete", tt.sequence)
		}
		if key != tt.expected {
			t.Errorf("sequence %v: expected %q, got %q", tt.sequence, tt.expected, key)
		}
	}
}

func TestEscapeSequenceReaderTimeout(t *testing.T) {
	r := NewEscapeSequenceReader()

	// Feed just ESC
	_, complete := r.Feed(0x1b)
	if complete {
		t.Error("expected incomplete after ESC")
	}

	// Check IsPending
	if !r.IsPending() {
		t.Error("expected IsPending() to be true after ESC")
	}

	// Timeout should return Escape
	key, hadPending := r.Timeout()
	if !hadPending {
		t.Error("expected hadPending to be true")
	}
	if key != "Escape" {
		t.Errorf("expected 'Escape', got %q", key)
	}

	// After timeout, should not be pending
	if r.IsPending() {
		t.Error("expected IsPending() to be false after Timeout()")
	}
}

func TestEscapeSequenceReaderNonCSI(t *testing.T) {
	r := NewEscapeSequenceReader()

	// Feed ESC followed by a non-[ character (not a CSI sequence)
	_, complete := r.Feed(0x1b)
	if complete {
		t.Error("expected incomplete after ESC")
	}

	// Feed 'a' instead of '[' - this is "Escape+a"
	key, complete := r.Feed('a')
	if !complete {
		t.Error("expected complete after non-CSI byte")
	}
	if key != "Escape+a" {
		t.Errorf("expected 'Escape+a', got %q", key)
	}
}

func TestEscapeSequenceReaderIsPending(t *testing.T) {
	r := NewEscapeSequenceReader()

	// Initially not pending
	if r.IsPending() {
		t.Error("expected not pending initially")
	}

	// After regular char, not pending
	r.Feed('x')
	if r.IsPending() {
		t.Error("expected not pending after regular char")
	}

	// After ESC, pending
	r.Feed(0x1b)
	if !r.IsPending() {
		t.Error("expected pending after ESC")
	}

	// After '[', still pending
	r.Feed('[')
	if !r.IsPending() {
		t.Error("expected pending after [")
	}

	// After 'A' (complete sequence), not pending
	r.Feed('A')
	if r.IsPending() {
		t.Error("expected not pending after complete sequence")
	}
}

func TestDefaultConfig(t *testing.T) {
	cfg := DefaultConfig()

	if !cfg.ShowIndicator {
		t.Error("expected ShowIndicator to be true by default")
	}
}

func TestProcessStateIconHealthy(t *testing.T) {
	// Running without alerts = green circle
	icon, color := processStateIcon("running", false, 0)
	assert.Equal(t, "\u25cf", icon)
	assert.Equal(t, FgGreen, color)
}

func TestProcessStateIconWithAlerts(t *testing.T) {
	// Running with alerts = yellow square
	icon, color := processStateIcon("running", true, 0)
	assert.Equal(t, "\u25a0", icon)
	assert.Equal(t, FgYellow, color)
}

func TestProcessStateIconFailed(t *testing.T) {
	// Failed ignores hasAlerts (already an error state)
	icon, color := processStateIcon("failed", false, 0)
	assert.Equal(t, "\u2717", icon)
	assert.Equal(t, FgRed, color)

	icon2, color2 := processStateIcon("failed", true, 0)
	assert.Equal(t, icon, icon2)
	assert.Equal(t, color, color2)
}

func TestProcessStateIconStopped(t *testing.T) {
	icon, color := processStateIcon("stopped", false, 0)
	assert.Equal(t, "\u2717", icon)
	assert.Equal(t, FgYellow, color)
}

func TestProcessStateIconStarting(t *testing.T) {
	icon, color := processStateIcon("starting", false, 0)
	assert.Equal(t, "\u25cc", icon)
	assert.Equal(t, FgCyan, color)
}

func TestProcessStateIconIdle(t *testing.T) {
	icon, color := processStateIcon("idle", false, 0)
	assert.Equal(t, "\u25cb", icon)
	assert.Equal(t, FgBrightBlack, color)
}

func TestProcessStateIconUnknown(t *testing.T) {
	icon, color := processStateIcon("something-else", false, 0)
	assert.Equal(t, "\u25cb", icon)
	assert.Equal(t, FgBrightBlack, color)
}

func TestTransitionSpinnerStartsOnHideMenu(t *testing.T) {
	var buf bytes.Buffer
	cfg := DefaultConfig()
	cfg.ShowIndicator = true
	o := New(nil, 80, 24, cfg)
	gate := NewOutputGate(&buf)
	o.SetGate(gate)
	// A fullscreen child with no screen model: the close clears the screen
	// and waits on the child's repaint, the one case the spinner covers.
	o.SetAltScreenChecker(func() bool { return true })

	// Open the overlay to enter menu state
	o.showPanelDirect()
	assert.Equal(t, StateMenu, o.State())

	// Close the overlay (the child must repaint: spinner)
	o.hideMenu()
	assert.Equal(t, StateIndicator, o.State())

	// Spinner should be running
	o.mu.Lock()
	assert.NotNil(t, o.transitionStop, "spinner should be running after hideMenu")
	o.mu.Unlock()

	// Stop it to clean up
	o.stopTransitionSpinner()
}

func TestTransitionSpinnerStopsOnUpdateStatus(t *testing.T) {
	var buf bytes.Buffer
	cfg := DefaultConfig()
	cfg.ShowIndicator = true
	o := New(nil, 80, 24, cfg)
	gate := NewOutputGate(&buf)
	o.SetGate(gate)
	// A fullscreen child with no screen model: the close clears the screen
	// and waits on the child's repaint, the one case the spinner covers.
	o.SetAltScreenChecker(func() bool { return true })

	// Open and close to start the spinner
	o.showPanelDirect()
	o.hideMenu()

	o.mu.Lock()
	assert.NotNil(t, o.transitionStop, "spinner should be running")
	o.mu.Unlock()

	// UpdateStatus should stop the spinner
	o.UpdateStatus(Status{DaemonConnected: ConnectionConnected})

	o.mu.Lock()
	assert.Nil(t, o.transitionStop, "spinner should be stopped after UpdateStatus")
	o.mu.Unlock()
}

func TestTransitionSpinnerStopsOnShowMenu(t *testing.T) {
	var buf bytes.Buffer
	cfg := DefaultConfig()
	cfg.ShowIndicator = true
	o := New(nil, 80, 24, cfg)
	gate := NewOutputGate(&buf)
	o.SetGate(gate)
	// A fullscreen child with no screen model: the close clears the screen
	// and waits on the child's repaint, the one case the spinner covers.
	o.SetAltScreenChecker(func() bool { return true })

	// Start spinner
	o.showPanelDirect()
	o.hideMenu()

	o.mu.Lock()
	assert.NotNil(t, o.transitionStop, "spinner should be running")
	o.mu.Unlock()

	// Re-opening should stop the spinner
	o.showPanelDirect()

	o.mu.Lock()
	assert.Nil(t, o.transitionStop, "spinner should be stopped after Show")
	o.mu.Unlock()

	o.hideMenu()
}

func TestTransitionSpinnerNotStartedWhenBarHidden(t *testing.T) {
	var buf bytes.Buffer
	cfg := DefaultConfig()
	cfg.ShowIndicator = false
	o := New(nil, 80, 24, cfg)
	gate := NewOutputGate(&buf)
	o.SetGate(gate)

	o.showPanelDirect()
	o.hideMenu()

	o.mu.Lock()
	assert.Nil(t, o.transitionStop, "spinner should not start when bar is hidden")
	o.mu.Unlock()
}

func TestTransitionSpinnerDoubleStopIsSafe(t *testing.T) {
	cfg := DefaultConfig()
	o := New(nil, 80, 24, cfg)

	// Stopping when nothing is running should not panic
	o.stopTransitionSpinner()
	o.stopTransitionSpinner()
}

func TestBuildPanelItems_LabelTruncationKeepsValidUTF8(t *testing.T) {
	ov := New(&bytes.Buffer{}, 80, 24, DefaultConfig())
	name := "x" + strings.Repeat("日", 8)
	ov.statusMu.Lock()
	ov.status.Scripts = []ScriptInfo{{Name: name, State: "running"}}
	ov.statusMu.Unlock()

	ov.mu.Lock()
	ov.buildPanelItems()
	ov.mu.Unlock()

	var label string
	for _, p := range ov.panelItems {
		if p.Type == "process" {
			label = p.Label
		}
	}
	if label == "" {
		t.Fatal("no process panel built")
	}
	if !utf8.ValidString(label) {
		t.Fatalf("label %q is not valid UTF-8", label)
	}
}

// Closing the panel over a fullscreen child repaints from the model and says
// so, so the run pipeline skips asking the child to redraw (the winsize
// jiggle). On the main screen, or with no model, it says it did not.
// Closing the panel shows the loading spinner only when the screen was cleared
// and waits on the child's repaint. A restored main screen or a model repaint
// is already complete, so the status bar is drawn at once.
func TestHideMenuSpinsOnlyWhileChildMustRedraw(t *testing.T) {
	cases := []struct {
		name        string
		childAlt    bool
		frame       []byte
		wantSpinner bool
	}{
		{"fullscreen child with model", true, []byte("MODEL-FRAME"), false},
		{"fullscreen child, empty model", true, nil, true},
		{"main-screen child", false, nil, false},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			o := New(nil, 80, 24, DefaultConfig())
			o.SetGate(NewOutputGate(io.Discard))
			alt := tc.childAlt
			o.SetAltScreenChecker(func() bool { return alt })
			frame := tc.frame
			o.SetChildScreenSource(func() []byte { return frame })

			o.mu.Lock()
			o.showPanelDirect()
			o.hideMenu()
			spinning := o.transitionStop != nil
			o.stopTransitionSpinnerLocked()
			o.mu.Unlock()

			assert.Equal(t, tc.wantSpinner, spinning)
			assert.Equal(t, StateIndicator, o.State())
			assert.False(t, o.gate.IsFrozen(), "close must unfreeze child output")
		})
	}
}

func TestHideMenuReportsModelRepaint(t *testing.T) {
	cases := []struct {
		name       string
		childAlt   bool
		frame      []byte
		wantModel  bool
		wantInDraw string
	}{
		{"fullscreen child with model", true, []byte("MODEL-FRAME"), true, "MODEL-FRAME"},
		{"fullscreen child, empty model", true, nil, false, ""},
		{"main-screen child", false, []byte("MODEL-FRAME"), false, ""},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			var buf bytes.Buffer
			cfg := DefaultConfig()
			cfg.ShowIndicator = false // no transition spinner writing into buf
			o := New(nil, 80, 24, cfg)
			o.SetGate(NewOutputGate(&buf))
			alt := tc.childAlt
			o.SetAltScreenChecker(func() bool { return alt })
			frame := tc.frame
			o.SetChildScreenSource(func() []byte { return frame })

			o.showPanelDirect()
			buf.Reset()
			o.hideMenu()

			assert.Equal(t, tc.wantModel, o.RepaintedFromModel())
			if tc.wantInDraw != "" {
				assert.Contains(t, buf.String(), tc.wantInDraw)
			} else {
				assert.NotContains(t, buf.String(), "MODEL-FRAME")
			}
		})
	}
}

func TestHideMenuReportsFailedFlush(t *testing.T) {
	r, w := io.Pipe()
	r.Close()
	defer w.Close()
	o := New(nil, 80, 24, DefaultConfig())
	o.SetGate(NewOutputGate(w))
	o.showPanelDirect()
	o.gate.Write([]byte("buffered"))
	o.hideMenu()
	assert.True(t, o.HasNotifications(), "missing output flush error")
}

// TestHideMenuDoesNotReplayOutputTheModelAlreadyPainted: while a panel is
// open the child's output is parsed into the screen model (upstream of the
// gate) and also buffered by the gate. A close that repaints from the model
// shows those bytes already; replaying the buffer on top applied them twice,
// from the model's cursor rather than the one they were written against.
// Paths that do not repaint from the model still replay it.
func TestHideMenuDoesNotReplayOutputTheModelAlreadyPainted(t *testing.T) {
	for _, tc := range []struct {
		name       string
		childAlt   bool
		wantReplay bool
	}{
		{"fullscreen child repainted from the model", true, false},
		{"main-screen child", false, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var buf bytes.Buffer
			cfg := DefaultConfig()
			cfg.ShowIndicator = false
			o := New(nil, 80, 24, cfg)
			gate := NewOutputGate(&buf)
			o.SetGate(gate)
			alt := tc.childAlt
			o.SetAltScreenChecker(func() bool { return alt })
			o.SetChildScreenSource(func() []byte { return []byte("MODEL-FRAME") })

			o.showPanelDirect()
			_, _ = gate.Write([]byte("CHILD-WHILE-FROZEN"))
			buf.Reset()
			o.hideMenu()

			if tc.wantReplay {
				assert.Contains(t, buf.String(), "CHILD-WHILE-FROZEN")
			} else {
				assert.NotContains(t, buf.String(), "CHILD-WHILE-FROZEN")
			}
		})
	}
}
