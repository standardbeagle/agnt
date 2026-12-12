// Package overlay provides a terminal overlay system for agnt.
// It renders a status indicator bar and popup menus using ANSI escape sequences,
// while passing through input/output to the underlying PTY.
package overlay

import (
	"io"
	"os"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

// PtyReadWriter is an interface for interacting with a PTY.
// This allows both Unix PTY (*os.File) and Windows ConPTY to be used.
type PtyReadWriter interface {
	io.Reader
	io.Writer
}

// State represents the overlay display state.
type State int

const (
	StateHidden    State = iota // No overlay visible, full PTY passthrough
	StateIndicator              // Status bar visible at bottom
	StateMenu                   // Panel browser active
)

// ConnectionStatus represents daemon connection state.
type ConnectionStatus int

const (
	ConnectionUnknown ConnectionStatus = iota
	ConnectionConnected
	ConnectionDisconnected
	ConnectionError
)

// ProcessInfo holds information about a running process.
type ProcessInfo struct {
	ID            string
	Command       string
	State         string
	Runtime       time.Duration
	LastOutput    string   // Last line of output (trimmed)
	URLs          []string // URLs parsed from recent output
	LinkedProxyID string   // ID of proxy targeting this process (if any)
	HasAlerts     bool     // Whether process has recent alerts/errors
}

// ProxyInfo holds information about a running proxy.
type ProxyInfo struct {
	ID            string
	ConfigName    string // Original proxy name in .agnt.kdl; empty for manual proxies.
	TargetURL     string
	ListenAddr    string
	HasErrors     bool
	ErrorCount    int
	TunnelURL     string
	TunnelRunning bool
	// StatusURL is the address .agnt.kdl pins for display (status-url). It
	// replaces the loopback URL in the status bar so the developer sees the
	// address they actually reach the proxy on. A live tunnel still wins.
	StatusURL       string
	LinkedProcessID string // ID of process this proxy targets (if any)
	// URL is the proxy's real address as the daemon reports it, scheme
	// included: https at the MagicDNS name for a tailnet proxy serving the
	// tailnet certificate. Display and dial this, never http + ListenAddr.
	URL          string
	TailscaleURL string // Tailscale DNS URL if available (e.g., http://machine.tailnet.ts.net:port)

	// State is the runtime state reported by the daemon. Values:
	//   "running"                   — forwarding requests normally
	//   "waiting_for_dependencies"  — bound, but holding the gate until
	//                                 every `wait-for` script reports ready
	//   "stopped"                   — not running
	// When empty, renderers fall back to the legacy "running" vs
	// "error" distinction.
	State string

	// WaitingOn holds the sorted list of pending `wait-for` script
	// names. Populated only when State is "waiting_for_dependencies".
	WaitingOn []string

	// Uptime is the daemon-formatted proxy uptime (e.g. "14m"); empty if not running.
	Uptime string
	// TotalRequests is the cumulative request count the proxy has forwarded.
	TotalRequests int64
}

// ErrorInfo holds recent error information.
type ErrorInfo struct {
	Source    string // "proxy", "process", "daemon"
	Message   string
	Timestamp time.Time
}

// BrowserSession holds information about a connected browser.
type BrowserSession struct {
	ProxyID      string
	SessionID    string
	URL          string
	Interactions int
	Mutations    int
	LastActivity time.Time
}

// ScriptInfo holds information about a managed script from the ScriptRegistry.
// Scripts persist across process lifetimes, so their state is always available.
type ScriptInfo struct {
	Name       string // Script name (e.g., "dev")
	ProcessID  string // Current process ID (empty if idle)
	State      string // "idle", "starting", "running", "failed", "stopped", "restarting"
	Command    string
	StartCount int64
	FailCount  int64
	LastError  string
	HasAlerts  bool // Whether process has recent alerts/errors
}

// StartupLogEntry holds a startup log entry for display.
type StartupLogEntry struct {
	ScriptName string
	Level      string // "info", "warning", "error"
	EventType  string
	Message    string
	Timestamp  time.Time
}

// NoticeInfo is one surfaced silent-failure for the overview notice banner: a
// config-declared resource (proxy, script, port) that failed to start and has
// not since recovered. Mirror of the daemon's Notice (JSON-bridged).
type NoticeInfo struct {
	ID          string // "<domain>:<process_id>", stable per resource+domain
	Domain      string // "proxy" | "script" | "port"
	Severity    string // "error" | "warning"
	Resource    string // short name, e.g. "dev"
	Summary     string // one-line headline
	Detail      string // full message
	Remediation string // actionable hint, may be empty
	EventType   string // originating event_type
}

// PortInfo is one listening TCP port and its owner for the overview ports
// section. Status is "managed", "unmanaged", or "conflict".
type PortInfo struct {
	Port      int
	PID       int
	Name      string
	Windows   bool
	Status    string
	System    bool // OS/infra daemon — hidden from overview unless showAllPorts
	Forwarded bool
	LocalPort int
	ProxyID   string
}

// OrphanInfo is one orphaned process group (leader dead, members alive).
type OrphanInfo struct {
	PGID  int
	Count int
}

// Status holds the current system status for display.
type Status struct {
	DaemonConnected ConnectionStatus
	DaemonPingMs    int64
	Processes       []ProcessInfo
	Scripts         []ScriptInfo
	Proxies         []ProxyInfo
	Ports           []PortInfo
	Orphans         []OrphanInfo
	BrowserSessions []BrowserSession
	RecentErrors    []ErrorInfo
	StartupLog      []StartupLogEntry
	Notices         []NoticeInfo
	// Queue is the in-process alert-delivery queue depth (pending/suppressed/
	// deferred). Populated from the AlertScanner, not the daemon, so it is
	// available even when the daemon is unreachable.
	Queue         QueueDepth
	LastUpdate    time.Time
	ForwardPaused bool // agent-inbound push is paused (errors still pullable)
}

// PanelItem represents a navigable panel in the horizontal panel view.
// Process panels persist until explicitly closed by the user.
type PanelItem struct {
	Type         string // "overview", "process", "proxy"
	ID           string // process or proxy ID
	Label        string // short display label for tab bar
	Content      string // cached output content (accumulates across restarts)
	ScrollOffset int    // lines scrolled up from bottom (0 = pinned to bottom)
	ProcessState string // last known process state ("running", "failed", "stopped", "")
	lineCount    int    // cached line count, updated by SetContent
}

// IsDone returns true if the process has stopped and the panel can be closed.
func (p *PanelItem) IsDone() bool {
	return p.ProcessState == "stopped" || p.ProcessState == "failed"
}

// ContentLines returns the cached number of lines in the panel's content.
func (p *PanelItem) ContentLines() int {
	return p.lineCount
}

// SetContent replaces the panel content and updates the cached line count.
func (p *PanelItem) SetContent(content string) {
	p.Content = content
	p.lineCount = countLines(content)
}

// AppendContent appends text to the panel content with a separator and caps at maxLines.
func (p *PanelItem) AppendContent(text, separator string, maxLines int) {
	if p.Content == "" {
		p.SetContent(text)
		return
	}
	combined := p.Content + separator + text
	// Cap content size
	lines := strings.Split(combined, "\n")
	if len(lines) > maxLines {
		lines = lines[len(lines)-maxLines:]
	}
	p.SetContent(strings.Join(lines, "\n"))
}

func countLines(s string) int {
	if s == "" {
		return 0
	}
	n := 1
	for i := 0; i < len(s); i++ {
		if s[i] == '\n' {
			n++
		}
	}
	return n
}

// Overlay manages the terminal overlay display.
type Overlay struct {
	// Terminal state
	ptmx   PtyReadWriter
	width  int
	height int

	// Display state
	state   atomic.Int32 // State enum
	showBar atomic.Bool  // Whether indicator bar is visible

	// Status data
	status   Status
	statusMu sync.RWMutex

	// forwardPaused mirrors the "stop pushing errors/notifications to the agent"
	// toggle so the indicator can show a persistent muted marker. Injected into
	// Status at draw time (not stored in o.status, which the daemon overwrites).
	forwardPaused atomic.Bool

	// Panel navigation (niri-style horizontal panels)
	panelIndex int         // Current panel index (0 = overview)
	panelItems []PanelItem // Available panels built from status

	// configEditor backs the "config" panel. Guarded by mu like the rest of
	// the panel state: the input router mutates it while the draw path reads
	// it.
	configEditor *ConfigEditor
	panelMode    bool // Whether in panel view (vs indicator)

	// childMouseRestore hands the mouse back to the child (SetChildMouseRestore);
	// mouseBorrowed is set while the panel view has mouse reports on.
	childMouseRestore func() string
	mouseBorrowed     bool

	// Overview panel: interactive script selection
	overviewSelectedIdx int // Selected script row in overview (0-based)

	// Command input mode (bottom of overview)
	commandInput       bool   // Whether command input is active
	commandBuffer      string // Current command text being typed
	commandSelectedIdx int    // Highlighted row in the filtered command palette

	// Ports section: hide system/infra ports by default (toggle-ports flips it)
	showAllPorts bool

	// Overview notice banner: session-only dismissals of silent-failure notices
	notices noticeDismissals

	// Transient user notifications stacked above the status bar (see
	// notify.go). notifyRows is the row count painted last time so an
	// expired entry's row is cleared; notifyTimer drives TTL repaints.
	notifications notifyStore
	notifyRows    int         // under mu
	notifyTimer   *time.Timer // under mu

	// Overview global actions (summarize / reconnect)
	summarizing      atomic.Bool  // AI summarize in flight (drives spinner + re-entrancy guard)
	connecting       atomic.Bool  // daemon reconnect in flight (spinner + re-entrancy guard)
	spinnerTick      atomic.Int64 // bumped by the action spinner ticker to advance frames
	summarizeEnabled bool         // whether a summarizer is configured (gates the 'm' action; under mu)
	summaryText      string       // latest AI summary (source for the summary panel; under mu)
	summaryErr       string       // last summarize error, shown on the actions line (under mu)
	connectErr       string       // last reconnect error, shown on the connection line (under mu)

	// Rendering
	renderer *Renderer

	// Output gating for freeze/unfreeze
	gate *OutputGate

	// Callbacks
	onFreeze         func() // Called when screen should freeze (stop PTY output)
	onUnfreeze       func() // Called when screen should unfreeze (send SIGWINCH)
	childInAltScreen func() bool

	// childScreen renders the child's current screen as an ANSI repaint. Set
	// by the run pipeline from the virtual screen the output monitor keeps.
	childScreen func() []byte

	// repaintedFromModel says the last panel close restored the child's
	// screen from childScreen, so the child need not be asked to redraw.
	repaintedFromModel atomic.Bool

	// Whether alt screen is currently used for menu/viewer (per open/close cycle)
	usingAltScreen bool

	// Redraw pausing (prevents indicator writes during streaming)
	redrawPaused atomic.Bool

	// Transition spinner: signals the spinner goroutine to stop
	transitionStop chan struct{}

	// Mutex for state changes
	mu sync.Mutex
}

// Config holds overlay configuration.
type Config struct {
	// Whether to show indicator bar by default
	ShowIndicator bool

	// Version string to display in dashboard
	Version string

	// Freeze/unfreeze callbacks for screen management
	OnFreeze   func() // Called when menu opens (freeze PTY output)
	OnUnfreeze func() // Called when menu closes (send SIGWINCH to redraw)
}

// DefaultConfig returns the default overlay configuration.
func DefaultConfig() Config {
	return Config{
		ShowIndicator: true,
	}
}

// New creates a new Overlay.
func New(ptmx PtyReadWriter, width, height int, cfg Config) *Overlay {
	renderer := NewRenderer(os.Stdout, width, height)
	if cfg.Version != "" {
		renderer.SetVersion(cfg.Version)
	}

	o := &Overlay{
		ptmx:       ptmx,
		width:      width,
		height:     height,
		renderer:   renderer,
		onFreeze:   cfg.OnFreeze,
		onUnfreeze: cfg.OnUnfreeze,
	}

	if cfg.ShowIndicator {
		o.showBar.Store(true)
		o.state.Store(int32(StateIndicator))
	} else {
		o.state.Store(int32(StateHidden))
	}

	return o
}

// SetGate sets the output gate for freeze/unfreeze control.
func (o *Overlay) SetGate(gate *OutputGate) {
	o.mu.Lock()
	defer o.mu.Unlock()
	o.gate = gate

	// Route renderer writes through the gate's mutex so overlay draws
	// and PTY output never interleave on stdout. Critical on Windows
	// ConPTY where scroll regions aren't reliably enforced.
	o.renderer.SetOutput(gateDirectWriter{gate})
}

// gateDirectWriter is an io.Writer that routes through OutputGate.WriteDirect.
type gateDirectWriter struct {
	gate *OutputGate
}

func (w gateDirectWriter) Write(p []byte) (int, error) {
	return w.gate.WriteDirect(p)
}

// SetChildScreenSource registers a renderer for the child's current screen.
// With it, closing a panel over a fullscreen TUI repaints from our own model
// of that screen instead of clearing and waiting for the child to redraw.
func (o *Overlay) SetChildScreenSource(fn func() []byte) {
	o.mu.Lock()
	defer o.mu.Unlock()
	o.childScreen = fn
}

// SetChildMouseRestore sets where the panel view gets the bytes that hand
// the mouse back to the child. Without it the panels leave the mouse alone:
// they could not put the child's mode back.
func (o *Overlay) SetChildMouseRestore(fn func() string) {
	o.mu.Lock()
	defer o.mu.Unlock()
	o.childMouseRestore = fn
}

// SetAltScreenChecker sets a callback that reports whether the child process
// is currently in the alternate screen buffer. Used to decide whether the
// overlay can safely use alt screen for menus (only when child is on main screen).
func (o *Overlay) SetAltScreenChecker(fn func() bool) {
	o.mu.Lock()
	defer o.mu.Unlock()
	o.childInAltScreen = fn
}

// isChildInAltScreen returns true if the child is in the alt screen buffer.
func (o *Overlay) isChildInAltScreen() bool {
	if o.childInAltScreen != nil {
		return o.childInAltScreen()
	}
	return false
}

// State returns the current overlay state.
func (o *Overlay) State() State {
	return State(o.state.Load())
}

// IsActive returns true if the overlay is capturing input.
func (o *Overlay) IsActive() bool {
	state := o.State()
	return state == StateMenu
}

// ShowIndicator returns whether the indicator bar is visible.
func (o *Overlay) ShowIndicator() bool {
	return o.showBar.Load()
}

// SetSize updates the terminal dimensions.
func (o *Overlay) SetSize(width, height int) {
	o.mu.Lock()
	defer o.mu.Unlock()

	o.width = width
	o.height = height
	o.renderer.SetSize(width, height)

	// Redraw if visible
	if o.showBar.Load() {
		o.draw()
	}
}

// UpdateStatus updates the displayed status.
func (o *Overlay) UpdateStatus(status Status) {
	o.statusMu.Lock()
	o.status = status
	o.status.LastUpdate = time.Now()
	o.statusMu.Unlock()

	if o.redrawPaused.Load() {
		return
	}
	switch o.State() {
	case StateIndicator:
		if o.showBar.Load() {
			o.mu.Lock()
			o.stopTransitionSpinnerLocked()
			o.draw()
			o.mu.Unlock()
		}
	case StateMenu:
		// An open panel view shows live status too. It used to repaint only
		// on a keypress, so the result of kill-orphans, a proxy stop or a
		// script start appeared only after the user touched a key, and a
		// started proxy got no tab until the view was reopened. The panel
		// frame is diffed, so an unchanged status writes nothing.
		o.mu.Lock()
		if o.panelMode {
			o.buildPanelItems()
			o.draw()
		}
		o.mu.Unlock()
	}
}

// SetRedrawPaused pauses or resumes indicator redraws.
// Status updates are still stored — just not rendered until unpaused.
func (o *Overlay) SetRedrawPaused(paused bool) {
	o.redrawPaused.Store(paused)
}

// GetStatus returns the current status.
func (o *Overlay) GetStatus() Status {
	o.statusMu.RLock()
	defer o.statusMu.RUnlock()
	return o.status
}

// showPanelDirect prepares the overlay to enter panel mode directly from the
// indicator state. The caller should follow up with handlePanelNav to navigate
// to the target panel.
// Must be called with mu held.
func (o *Overlay) showPanelDirect() {
	o.stopTransitionSpinnerLocked()

	// Freeze PTY output so it doesn't corrupt the panel view.
	if o.gate != nil {
		o.gate.Freeze()
	}

	// Use alt screen when child is on main screen (terminal restores content on exit).
	// When child is in alt screen (fullscreen app), draw directly — SIGWINCH will
	// trigger the child to redraw when the panel view closes.
	o.usingAltScreen = !o.isChildInAltScreen()
	if o.usingAltScreen {
		o.renderer.EnterAltScreen()
	}

	o.state.Store(int32(StateMenu))
	o.panelMode = false
	o.panelIndex = 0
	o.buildPanelItems()

	if o.childMouseRestore != nil && !o.mouseBorrowed {
		o.renderer.WriteControl(panelMouseOn)
		o.mouseBorrowed = true
	}
}

// buildPanelItems merges current status into the panel list.
// Existing panels are preserved (content, scroll); new scripts/proxies are added.
// Panel IDs for scripts use the script name (not the process ID).
func (o *Overlay) buildPanelItems() {
	o.statusMu.RLock()
	status := o.status
	o.statusMu.RUnlock()

	// Ensure overview exists at index 0
	if len(o.panelItems) == 0 || o.panelItems[0].Type != "overview" {
		o.panelItems = append([]PanelItem{{Type: "overview", Label: "overview"}}, o.panelItems...)
	}

	// Ensure the summary panel sits at index 1 once a summary exists. Inserted
	// before the existing-panel index is built so later panels index correctly.
	if o.summaryText != "" {
		sumIdx := -1
		for i, p := range o.panelItems {
			if p.Type == "summary" {
				sumIdx = i
				break
			}
		}
		if sumIdx == -1 {
			o.panelItems = append(o.panelItems, PanelItem{})
			copy(o.panelItems[2:], o.panelItems[1:])
			o.panelItems[1] = PanelItem{Type: "summary", ID: "__summary", Label: "summary"}
			sumIdx = 1
		}
		o.panelItems[sumIdx].SetContent(o.summaryText)
	}

	// Index existing panels
	existing := make(map[string]int, len(o.panelItems))
	for i, p := range o.panelItems {
		if p.ID != "" {
			existing[p.ID] = i
		}
	}

	// Build script state lookup
	activeScripts := make(map[string]string, len(status.Scripts))
	for _, s := range status.Scripts {
		activeScripts[s.Name] = s.State
	}

	// Update existing script panels and add new ones
	for _, s := range status.Scripts {
		if idx, ok := existing[s.Name]; ok {
			o.panelItems[idx].ProcessState = s.State
		} else {
			label := s.Name
			if len(label) > 12 {
				label = TruncateRunes(label, 12, "")
			}
			o.panelItems = append(o.panelItems, PanelItem{
				Type: "process", ID: s.Name, Label: label, ProcessState: s.State,
			})
		}
	}

	// Mark panels whose script is gone as stopped
	for i := range o.panelItems {
		p := &o.panelItems[i]
		if p.Type == "process" && activeScripts[p.ID] == "" {
			if p.ProcessState == "" || p.ProcessState == "running" {
				p.ProcessState = "stopped"
			}
		}
	}

	// Drop tabs for proxies that are gone. Only on a connected status: a
	// daemon blip reports no proxies at all, and the tabs should outlive it.
	if status.DaemonConnected == ConnectionConnected {
		live := make(map[string]bool, len(status.Proxies))
		for _, p := range status.Proxies {
			live[p.ID] = true
		}
		active, removedBefore := o.panelIndex, 0
		kept := o.panelItems[:0]
		for i, p := range o.panelItems {
			if p.Type == "proxy" && !live[p.ID] {
				if i == active {
					active = -1 // the viewed proxy stopped: back to the overview
				} else if i < active {
					removedBefore++
				}
				continue
			}
			kept = append(kept, p)
		}
		if active < 0 {
			o.panelIndex = 0
		} else {
			o.panelIndex = active - removedBefore
		}
		o.panelItems = kept
		existing = make(map[string]int, len(o.panelItems))
		for i, p := range o.panelItems {
			if p.ID != "" {
				existing[p.ID] = i
			}
		}
	}

	// Add new proxies
	for _, p := range status.Proxies {
		if _, ok := existing[p.ID]; !ok {
			label := stripProjectPrefix(p.ID)
			if len(label) > 12 {
				label = TruncateRunes(label, 12, "")
			}
			o.panelItems = append(o.panelItems, PanelItem{
				Type: "proxy", ID: p.ID, Label: label,
			})
		}
	}

	// The config panel is not derived from daemon status like the others, so
	// the rebuild has to re-assert it — otherwise the next status refresh
	// would drop the panel out from under someone mid-edit.
	if o.configEditor != nil {
		found := false
		for _, p := range o.panelItems {
			if p.Type == "config" {
				found = true
				break
			}
		}
		if !found {
			o.panelItems = append(o.panelItems, PanelItem{Type: "config", ID: "__config", Label: "config"})
		}
	}

	// Ensure log panel exists as the last panel and update its content
	logIdx := -1
	for i, p := range o.panelItems {
		if p.Type == "log" {
			logIdx = i
			break
		}
	}
	if logIdx == -1 {
		o.panelItems = append(o.panelItems, PanelItem{Type: "log", ID: "__log", Label: "log"})
		logIdx = len(o.panelItems) - 1
	}
	o.panelItems[logIdx].SetContent(formatStartupLog(status.StartupLog))

	o.orderPanels()

	// Clamp overview selection to script count
	if n := len(status.Scripts); n > 0 {
		if o.overviewSelectedIdx >= n {
			o.overviewSelectedIdx = n - 1
		}
	} else {
		o.overviewSelectedIdx = 0
	}
}

// panelRank fixes the tab order by panel type. Panels are appended as they
// first appear, so without it a script started after the first open landed
// after the log, and the config editor after that, and the order changed from
// one session to the next.
var panelRank = map[string]int{"overview": 0, "summary": 1, "process": 2, "proxy": 3, "config": 4, "log": 5}

// orderPanels sorts panelItems into panelRank order, keeping same-type panels
// in arrival order and panelIndex on the panel it pointed at.
func (o *Overlay) orderPanels() {
	var active *PanelItem
	if o.panelIndex >= 0 && o.panelIndex < len(o.panelItems) {
		p := o.panelItems[o.panelIndex]
		active = &p
	}
	slices.SortStableFunc(o.panelItems, func(a, b PanelItem) int {
		return panelRank[a.Type] - panelRank[b.Type]
	})
	if active == nil {
		return
	}
	for i, p := range o.panelItems {
		if p.Type == active.Type && p.ID == active.ID {
			o.panelIndex = i
			return
		}
	}
}

// formatStartupLog formats startup log entries into readable text for the log panel.
// Each line is prefixed with HH:MM:SS so users can correlate events with timing.
// Entries with a zero Timestamp render with blank time padding so columns stay aligned.
func formatStartupLog(entries []StartupLogEntry) string {
	if len(entries) == 0 {
		return "no startup log entries"
	}
	var b strings.Builder
	for _, e := range entries {
		icon := "  "
		switch e.Level {
		case "error":
			icon = "✗ "
		case "warning":
			icon = "⚠ "
		case "info":
			icon = "✓ "
		}
		ts := "        "
		if !e.Timestamp.IsZero() {
			ts = e.Timestamp.Format("15:04:05")
		}
		line := ts + " " + icon + "[" + e.EventType + "]"
		if e.ScriptName != "" {
			line += " " + e.ScriptName + ":"
		}
		line += " " + e.Message
		b.WriteString(line)
		b.WriteByte('\n')
	}
	return strings.TrimRight(b.String(), "\n")
}

func (o *Overlay) hideMenu() {
	o.panelMode = false
	o.panelIndex = 0
	if o.mouseBorrowed {
		o.renderer.WriteControl(o.childMouseRestore())
		o.mouseBorrowed = false
	}
	// panelItems are intentionally NOT cleared — they persist across open/close

	if o.showBar.Load() {
		o.state.Store(int32(StateIndicator))
	} else {
		o.state.Store(int32(StateHidden))
	}

	o.repaintedFromModel.Store(false)
	childMustRedraw := false
	if o.usingAltScreen {
		// Exit alt screen — terminal restores the previous main screen content.
		o.renderer.ExitAltScreen()
	} else if frame := o.renderChildScreenLocked(); len(frame) > 0 {
		// Child is a fullscreen TUI. Our virtual screen is a complete model of
		// what it last painted, so repaint from that. The alternative — clear
		// the area and nudge the child with a winsize jiggle — is a race the
		// child sometimes loses, and losing it leaves the user on a blank
		// screen until the next keystroke.
		o.renderer.ClearVisible()
		o.renderer.WriteFrame(frame)
		o.repaintedFromModel.Store(true)
	} else {
		// No model available: fall back to clearing and letting the child's
		// own repaint fill the screen.
		o.renderer.ClearVisible()
		childMustRedraw = true
	}

	// The screen is already back when the terminal restored it or the model
	// repainted it, so the status bar is drawn at once. Only a cleared screen
	// waiting on the child's repaint shows the transition spinner; started
	// on every close, it read "loading..." for up to a status poll (2s)
	// over a screen that had nothing left to load.
	if o.showBar.Load() {
		if childMustRedraw {
			o.startTransitionSpinner()
		} else {
			o.draw()
		}
	}

	// Unfreeze PTY output so it resumes flowing.
	// The gate's onUnfreeze callback sends SIGWINCH and re-enforces scroll region.
	// A model repaint already shows what the child wrote while frozen (the
	// model parses upstream of the gate), so that buffer is dropped, not
	// replayed over the frame a second time.
	if o.gate != nil {
		if o.repaintedFromModel.Load() {
			o.gate.UnfreezeDiscarding()
		} else if err := o.gate.Unfreeze(); err != nil {
			o.notifyLocked(Notification{Level: LevelError, Text: "Flush PTY output: " + err.Error()})
		}
	}
}

// RepaintedFromModel reports whether the last panel close restored the
// child's screen from the virtual-screen model. The gate-unfreeze callback
// reads it: a model repaint is complete, so asking the child to redraw as
// well (the winsize jiggle) only sleeps under the overlay lock and paints the
// same screen a second time.
func (o *Overlay) RepaintedFromModel() bool { return o.repaintedFromModel.Load() }

// renderChildScreenLocked renders the child's screen, or nil when no source is
// registered. Must be called with mu held.
func (o *Overlay) renderChildScreenLocked() []byte {
	if o.childScreen == nil {
		return nil
	}
	return o.childScreen()
}

// spinnerFrames are ASCII spinner characters compatible with all terminals.
var spinnerFrames = [4]string{"|", "/", "-", "\\"}

// startTransitionSpinner launches a goroutine that cycles a spinner character
// on the status bar. It runs until stopTransitionSpinner is called or
// UpdateStatus fires (indicating real content has arrived).
// Must be called with mu held.
func (o *Overlay) startTransitionSpinner() {
	o.stopTransitionSpinnerLocked()

	stop := make(chan struct{})
	o.transitionStop = stop

	go func() {
		ticker := time.NewTicker(200 * time.Millisecond)
		defer ticker.Stop()

		i := 0
		o.renderer.DrawStatusBarMessage(spinnerFrames[i] + " loading...")
		for {
			select {
			case <-stop:
				return
			case <-ticker.C:
				i = (i + 1) % len(spinnerFrames)
				o.renderer.DrawStatusBarMessage(spinnerFrames[i] + " loading...")
			}
		}
	}()
}

// stopTransitionSpinner stops the transition spinner if running and redraws
// the normal indicator. Safe to call when no spinner is active.
func (o *Overlay) stopTransitionSpinner() {
	o.mu.Lock()
	defer o.mu.Unlock()
	o.stopTransitionSpinnerLocked()
}

// stopTransitionSpinnerLocked stops the transition spinner. Must be called with mu held.
func (o *Overlay) stopTransitionSpinnerLocked() {
	if o.transitionStop != nil {
		close(o.transitionStop)
		o.transitionStop = nil
	}
}

func (o *Overlay) draw() {
	state := o.State()
	if state == StateHidden {
		return
	}

	o.statusMu.RLock()
	status := o.status
	o.statusMu.RUnlock()
	status.ForwardPaused = o.forwardPaused.Load()

	// Apply session dismissals (and prune resolved ones) before rendering the
	// overview notice banner.
	status.Notices = o.notices.filter(status.Notices)

	// Mode-specific content occupies the region above the bottom status row.
	// Each screen leaves the bottom row free for the global status bar, which
	// is drawn once below.
	if state == StateMenu && o.panelMode && len(o.panelItems) > 0 {
		idx := o.panelIndex
		if idx >= len(o.panelItems) {
			idx = len(o.panelItems) - 1
		}
		actions := o.overviewActionsLocked()
		actions.Toast = o.panelToastLocked()
		o.renderer.DrawPanelView(o.panelItems, idx, status, o.overviewSelectedIdx, o.commandInput, o.commandBuffer, o.commandSelectedIdx, o.showAllPorts, actions)
	}

	// The status bar is the single global element shared by every visible
	// screen. Drawing it last, in one place, guarantees consistent presence on
	// the protected bottom row across all states (indicator and panel views).
	o.renderer.DrawIndicator(status)

	// Notifications stack on the child's rows just above the status bar, so
	// they exist only on the main screen: a panel view owns the alt screen
	// and returns to whatever the child repaints.
	if state == StateIndicator {
		o.drawNotificationsLocked()
	}
}

// Redraw forces a redraw of the overlay.
func (o *Overlay) Redraw() {
	o.mu.Lock()
	defer o.mu.Unlock()
	o.draw()
}

// RedrawAfterChildOutput refreshes the indicator after the child PTY emits a
// redraw-triggering escape sequence. Child output can continue while a menu
// is open, but the menu owns the screen until it closes, so child-triggered
// redraws must not repaint the panel (or clear the screen) in that state.
func (o *Overlay) RedrawAfterChildOutput() {
	o.mu.Lock()
	defer o.mu.Unlock()
	if o.State() != StateIndicator {
		return
	}
	o.draw()
}

// OverviewActions carries the transient global-action state rendered on the
// overview panel's connection and actions lines.
type OverviewActions struct {
	SummarizeEnabled bool   // a summarizer is configured (show the 'm' action)
	Summarizing      bool   // summarize in flight (spinner on the actions line)
	SummaryErr       string // last summarize error
	Connecting       bool   // reconnect in flight (spinner on the connection line)
	ConnectErr       string // last reconnect error
	SpinnerFrame     int    // current spinner frame index

	// ConfigEditor is the .agnt.kdl buffer behind the config panel, or nil
	// when it has not been opened. Passed through the draw path rather than
	// read from the Overlay directly so the renderer keeps taking a snapshot
	// instead of reaching into live state under the draw lock.
	ConfigEditor *ConfigEditor

	// Toast is the newest active notification, shown in place of the key
	// hints on the panel footer: the notification stack itself is painted
	// only on the main screen, which a panel view covers.
	Toast *NotificationView
}

// overviewActionsLocked snapshots the overview action state. Must be called
// with mu held (draw path).
func (o *Overlay) overviewActionsLocked() OverviewActions {
	return OverviewActions{
		SummarizeEnabled: o.summarizeEnabled,
		Summarizing:      o.summarizing.Load(),
		SummaryErr:       o.summaryErr,
		Connecting:       o.connecting.Load(),
		ConnectErr:       o.connectErr,
		SpinnerFrame:     int(o.spinnerTick.Load()),
		ConfigEditor:     o.configEditor,
	}
}

// SetSummarizeEnabled records whether a summarizer is configured. Gates the
// overview 'm' action affordance.
func (o *Overlay) SetSummarizeEnabled(enabled bool) {
	o.mu.Lock()
	defer o.mu.Unlock()
	o.summarizeEnabled = enabled
}

// DrawStatusBarMessage draws a message on the status bar.
// This is used for transient messages like spinner updates.
// Note: The caller should call Redraw() or DrawIndicator() when done
// to restore the normal status bar.
func (o *Overlay) DrawStatusBarMessage(message string) {
	o.renderer.DrawStatusBarMessage(message)
}

// RedrawIndicator redraws just the status bar indicator with current status.
func (o *Overlay) RedrawIndicator() {
	o.statusMu.RLock()
	status := o.status
	o.statusMu.RUnlock()
	status.ForwardPaused = o.forwardPaused.Load()
	o.renderer.DrawIndicator(status)
}

// SetForwardPaused updates the persistent muted marker shown in the indicator
// bar and repaints it. Pure UI state; the actual gating lives in the delivery
// path (in-process OnAlert) and the daemon (incident digest sink).
func (o *Overlay) SetForwardPaused(paused bool) {
	o.forwardPaused.Store(paused)
	o.RedrawIndicator()
}
