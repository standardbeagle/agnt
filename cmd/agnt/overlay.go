package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"os/user"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/gorilla/websocket"
	"github.com/standardbeagle/agnt/internal/debug"
	"github.com/standardbeagle/agnt/internal/httpcaps"
	"github.com/standardbeagle/agnt/internal/overlay"
	"github.com/standardbeagle/agnt/internal/pathutil"
)

// PtyWriter is an interface for writing to a PTY.
// This allows both Unix PTY (*os.File) and Windows ConPTY to be used.
type PtyWriter interface {
	io.Writer
}

// Overlay receives events from devtool-mcp and injects them into the PTY.
type Overlay struct {
	socketPath string
	ptmx       PtyWriter
	// ttyRecorder holds the last bytes to and from the agent's terminal,
	// served on /tty; nil when the overlay is not in front of a PTY.
	ttyRecorder     *overlay.TTYRecorder
	server          *http.Server
	listener        net.Listener
	upgrader        websocket.Upgrader
	clients         sync.Map // map[*websocket.Conn]*sync.Mutex (per-conn write lock)
	mu              sync.RWMutex
	auditSummarizer *overlay.AuditSummarizer
	activityCh      chan struct{} // Signaled when output activity is detected
	// injectMu serializes whole injections (text plus its Enter retries), so
	// two senders cannot interleave text or submit each other's message.
	injectMu sync.Mutex
	// inputProbe reports whether the agent's screen still shows a typed
	// message near the cursor (ActivityMonitor.CursorRowsContain). The Enter
	// retries use it to stop once the message left the input box, even when
	// the agent works silently. Nil until the PTY output monitor exists.
	inputProbe atomic.Pointer[func(tail string) (found, ok bool)]

	// forwardPaused, when set, suppresses PTY injection of errors/notifications
	// into the agent (the in-process delivery path). Pull surfaces are untouched:
	// alert matches still report to the daemon store. Toggled from the overlay.
	forwardPaused atomic.Bool

	// alertQueue is the canonical PTY-injection queue (dedup, batch,
	// activity-defer). Browser and HTTP errors do not enter it here: they are
	// incidents, and the daemon's digest is the one message that types them
	// (see the messaging-queue skill). atomic.Pointer because SetAlertScanner
	// runs on the pipeline goroutine after Start() already has the HTTP event
	// server reading it.
	alertQueue atomic.Pointer[overlay.AlertScanner]

	// enterSettle is the echo-settle window duration in sendEntersUntilActivity.
	// Zero means use the production default (1100ms).
	enterSettle time.Duration
	// enterRetryDelays are the three retry delays in sendEntersUntilActivity.
	// Zero elements mean use production defaults (1500ms, 2000ms, 3000ms).
	enterRetryDelays [3]time.Duration
	// sleepFn and afterFn are the clock typeText and sendEntersUntilActivity
	// run on. Nil in production, where they mean time.Sleep and time.After.
	//
	// The Enter retry loop only makes sense against activity that arrives inside
	// a window it owns — after the echo drain, before the next retry fires. A
	// test that reaches for that window with its own sleeps is racing this
	// goroutine, and loses whenever the machine is loaded: output published
	// before the drain is swallowed by it, output after the deadline arrives to
	// an Enter already sent. Injecting the clock lets a test observe the window
	// instead of guessing at it — afterFn is called precisely once the loop is
	// waiting, and fires only when the test says so.
	sleepFn func(time.Duration)
	afterFn func(time.Duration) <-chan time.Time
}

// sleep blocks for d on the overlay's clock.
func (o *Overlay) sleep(d time.Duration) {
	if o.sleepFn != nil {
		o.sleepFn(d)
		return
	}
	time.Sleep(d)
}

// after returns a channel that receives after d on the overlay's clock.
func (o *Overlay) after(d time.Duration) <-chan time.Time {
	if o.afterFn != nil {
		return o.afterFn(d)
	}
	return time.After(d)
}

// OverlayMessage represents a message from devtool-mcp.
type OverlayMessage struct {
	Type    string          `json:"type"`
	Payload json.RawMessage `json:"payload"`
}

// TypeMessage is a message to type into the PTY.
type TypeMessage struct {
	Text    string `json:"text"`
	Enter   bool   `json:"enter"`   // Whether to send Enter after text
	Instant bool   `json:"instant"` // Type instantly vs simulate typing
}

// KeyMessage is a key event to inject.
type KeyMessage struct {
	Key      string `json:"key"`      // Key name (e.g., "Enter", "Tab", "Escape")
	Ctrl     bool   `json:"ctrl"`     // Ctrl modifier
	Alt      bool   `json:"alt"`      // Alt modifier
	Shift    bool   `json:"shift"`    // Shift modifier
	Sequence string `json:"sequence"` // Raw escape sequence to send
}

// ToastMessage is a toast notification to show in the browser.
type ToastMessage struct {
	Type     string `json:"type"`     // success, error, warning, info
	Title    string `json:"title"`    // Toast title (optional)
	Message  string `json:"message"`  // Toast message
	Duration int    `json:"duration"` // Duration in ms (0 for default)
}

// overlaySocketDir returns the per-user directory that holds overlay sockets.
// Uses /tmp (or os.TempDir on Windows) unconditionally — XDG_RUNTIME_DIR is
// intentionally ignored for the same reason as the daemon socket: pam_systemd
// cleans it up on logout, which would delete the socket mid-session.
//
// The directory, not the socket name, is what scopes sockets to a user.
// Session codes ("claude-1") are generated per user, so two users on one host
// produce the same socket name; directly under /tmp the second lost its
// overlay, and anyone could pre-create a victim's predictable path. The
// directory is created 0700 and verified by prepareOverlaySocket.
func overlaySocketDir() string {
	if os.PathSeparator == '\\' {
		// os.TempDir is already per-user on Windows; the username keeps the
		// name unique where TEMP is shared (services, some CI images).
		username := os.Getenv("USERNAME")
		if username == "" {
			u, err := user.Current()
			if err == nil {
				username = u.Username
			}
		}
		if username == "" {
			username = fmt.Sprintf("%d", os.Getuid())
		}
		return filepath.Join(os.TempDir(), "agnt-overlay-"+pathutil.SafePathComponent(username))
	}
	return fmt.Sprintf("/tmp/agnt-overlay-%d", os.Getuid())
}

// DefaultOverlaySocketPath returns the default socket path for the overlay:
// a fixed name inside the per-user overlaySocketDir.
func DefaultOverlaySocketPath() string {
	return filepath.Join(overlaySocketDir(), "devtool-overlay.sock")
}

// overlaySocketProbeTimeout bounds the liveness probe of an existing socket.
const overlaySocketProbeTimeout = 500 * time.Millisecond

// listenOverlaySocket creates the overlay's Unix-socket listener at path. It
// is the one place both overlay servers (Overlay, AIOverlay) get a listener,
// so the hygiene rules cannot drift between them:
//
//   - A socket in the default per-user directory gets that directory created
//     and checked (0700, ours, not a symlink). A caller-chosen path
//     (--overlay-socket) is used as given.
//   - An existing socket is removed only when nothing answers on it. A socket
//     that accepts a connection belongs to a live session — a second run with
//     the same --session — and unlinking it would silently steal that
//     session's browser events; that is an error instead.
//   - The socket is chmod 0600. Anything that can connect can type into the
//     agent (/type, /key), so access must not depend on the umask.
func listenOverlaySocket(path string) (net.Listener, error) {
	if path == "" {
		return nil, fmt.Errorf("no overlay socket path")
	}
	if filepath.Dir(path) == overlaySocketDir() {
		if err := secureOverlayDir(filepath.Dir(path)); err != nil {
			return nil, fmt.Errorf("overlay socket directory %s: %w", filepath.Dir(path), err)
		}
	}

	if info, err := os.Lstat(path); err == nil {
		if info.Mode()&os.ModeSocket == 0 {
			return nil, fmt.Errorf("overlay path %s is not a socket", path)
		}
		if conn, dialErr := net.DialTimeout("unix", path, overlaySocketProbeTimeout); dialErr == nil {
			_ = conn.Close()
			return nil, fmt.Errorf("overlay socket %s is in use by a live session (is another agnt run using the same --session code?)", path)
		}
		debug.Log("overlay", "removing stale socket: %s", path)
		if err := os.Remove(path); err != nil {
			return nil, fmt.Errorf("stale overlay socket %s could not be removed: %w", path, err)
		}
	}

	debug.Log("overlay", "creating Unix socket listener at: %s", path)
	listener, err := net.Listen("unix", path)
	if err != nil {
		return nil, fmt.Errorf("failed to create overlay socket at %s: %w", path, err)
	}
	if err := restrictOverlaySocket(path); err != nil {
		_ = listener.Close()
		_ = os.Remove(path)
		return nil, fmt.Errorf("overlay socket %s could not be restricted to its owner: %w", path, err)
	}
	return listener, nil
}

func newOverlay(socketPath string, ptmx PtyWriter) *Overlay {
	if socketPath == "" {
		socketPath = DefaultOverlaySocketPath()
	}

	// Initialize audit summarizer for LLM-powered audit reports
	auditSummarizer := overlay.NewAuditSummarizer(overlay.AuditSummarizerConfig{
		UseAPI:  true, // Use API mode for faster responses
		Timeout: 30 * time.Second,
	})

	return &Overlay{
		socketPath:      socketPath,
		ptmx:            ptmx,
		auditSummarizer: auditSummarizer,
		activityCh:      make(chan struct{}, 1), // Buffered to avoid blocking
		upgrader: websocket.Upgrader{
			CheckOrigin: func(r *http.Request) bool {
				return true // Allow all origins for local development
			},
		},
	}
}

// SocketPath returns the socket path the overlay is configured for.
func (o *Overlay) SocketPath() string {
	return o.socketPath
}

// Endpoint returns the socket path to register with the daemon: the path when
// the overlay is listening, "" when Start failed or has not run. Registering
// the bare path after a failed Start pointed the daemon at a socket nothing
// of ours answers — or one another process owns.
func (o *Overlay) Endpoint() string {
	if o.listener == nil {
		return ""
	}
	return o.socketPath
}

// NotifyActivity signals that output activity has been detected.
// Called by ActivityMonitor when agent starts producing output.
func (o *Overlay) NotifyActivity() {
	select {
	case o.activityCh <- struct{}{}:
	default:
		// Channel already has a signal, don't block
	}
}

func (o *Overlay) Start(ctx context.Context) error {
	// Create the Unix socket listener (per-user dir, liveness-probed stale
	// removal, owner-only mode — see listenOverlaySocket).
	listener, err := listenOverlaySocket(o.socketPath)
	if err != nil {
		return err
	}
	debug.Log("overlay", "socket listener started successfully")

	mux := http.NewServeMux()
	mux.HandleFunc("/ws", o.handleWebSocket)
	mux.HandleFunc("/health", o.handleHealth)
	mux.HandleFunc("/type", o.handleType)
	mux.HandleFunc("/inject", o.handleInject)
	mux.HandleFunc("/key", o.handleKey)
	mux.HandleFunc("/event", o.handleEvent)
	mux.HandleFunc("/toast", o.handleToast)
	mux.HandleFunc("/tty", o.handleTTY)

	// Loopback (unix socket), routed through the shared constructor for
	// uniformity — every listener inherits the caps, so none is uncapped by
	// omission. Streaming because /ws is a long-lived gorilla/websocket
	// connection a whole-request write deadline would sever.
	caps := httpcaps.Streaming()
	listener = caps.LimitListener(listener)
	o.listener = listener
	o.server = caps.NewServer(mux)

	go func() {
		if err := o.server.Serve(listener); err != nil && err != http.ErrServerClosed {
			debug.Error("overlay", "server error: %v", err)
		}
	}()

	return nil
}

func (o *Overlay) Stop() {
	if o.server != nil {
		ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
		defer cancel()
		_ = o.server.Shutdown(ctx)
	}

	// Close listener and remove socket file. Only when this overlay actually
	// listened: after a failed Start the path may be a live session's socket
	// (that is one of the ways Start fails), and it is not ours to unlink.
	if o.listener != nil {
		o.listener.Close()
		os.Remove(o.socketPath)
	}

	// Close all WebSocket connections
	o.clients.Range(func(key, value interface{}) bool {
		if conn, ok := key.(*websocket.Conn); ok {
			_ = conn.Close()
		}
		return true
	})
}

func (o *Overlay) handleHealth(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(map[string]interface{}{
		"status":      "ok",
		"socket_path": o.socketPath,
	})
}

// WebSocket keepalive/hardening timings for browser overlay connections.
// A ping is sent every overlayWSPingPeriod; a pong (or any inbound frame)
// extends the read deadline. Without these a dead browser connection sat in
// o.clients until process exit.
const (
	overlayWSPongWait   = 60 * time.Second
	overlayWSPingPeriod = (overlayWSPongWait * 9) / 10
	overlayWSWriteWait  = 10 * time.Second
	// overlayWSMaxMessage caps inbound frames; overlay messages are small
	// control payloads, so a large frame indicates a confused peer.
	overlayWSMaxMessage = 64 << 10
)

func (o *Overlay) handleWebSocket(w http.ResponseWriter, r *http.Request) {
	conn, err := o.upgrader.Upgrade(w, r, nil)
	if err != nil {
		debug.Error("overlay", "WebSocket upgrade error: %v", err)
		return
	}
	defer conn.Close()

	o.clients.Store(conn, &sync.Mutex{})
	defer o.clients.Delete(conn)

	conn.SetReadLimit(overlayWSMaxMessage)
	conn.SetReadDeadline(time.Now().Add(overlayWSPongWait))
	conn.SetPongHandler(func(string) error {
		return conn.SetReadDeadline(time.Now().Add(overlayWSPongWait))
	})

	// Ping the peer so a silently-dead connection (browser tab killed,
	// network drop without FIN) is detected and reaped instead of leaking.
	pingDone := make(chan struct{})
	defer close(pingDone)
	go func() {
		ticker := time.NewTicker(overlayWSPingPeriod)
		defer ticker.Stop()
		for {
			select {
			case <-pingDone:
				return
			case <-ticker.C:
				v, ok := o.clients.Load(conn)
				if !ok {
					return
				}
				// Writes serialize on the per-conn mutex, same as Broadcast.
				wmu := v.(*sync.Mutex)
				wmu.Lock()
				_ = conn.SetWriteDeadline(time.Now().Add(overlayWSWriteWait))
				err := conn.WriteMessage(websocket.PingMessage, nil)
				wmu.Unlock()
				if err != nil {
					conn.Close()
					return
				}
			}
		}
	}()

	for {
		_, message, err := conn.ReadMessage()
		if err != nil {
			if websocket.IsUnexpectedCloseError(err, websocket.CloseGoingAway, websocket.CloseAbnormalClosure) {
				debug.Warn("overlay", "WebSocket error: %v", err)
			}
			break
		}

		var msg OverlayMessage
		if err := json.Unmarshal(message, &msg); err != nil {
			debug.Warn("overlay", "invalid message: %v", err)
			continue
		}

		o.handleMessage(msg)
	}
}

func (o *Overlay) handleType(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		http.Error(w, "Method not allowed", http.StatusMethodNotAllowed)
		return
	}

	var msg TypeMessage
	if !decodeOverlayJSON(w, r, maxOverlayControlBody, &msg) {
		return
	}

	// Accept, then type. With Enter, typeText waits several seconds for the
	// agent to react; a sender with a shorter timeout (the scheduler's 5s
	// delivery) would count that as a failure and retype the message.
	go o.typeText(msg)

	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(map[string]string{"status": "ok"})
}

// handleTTY dumps the recording of the agent's terminal, one write or read
// per line, oldest first. `agnt debug tty` reads it; the socket is
// uid-scoped, and the dump holds what the user typed.
func (o *Overlay) handleTTY(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		http.Error(w, "Method not allowed", http.StatusMethodNotAllowed)
		return
	}
	if o.ttyRecorder == nil {
		http.Error(w, "no terminal recording in this session", http.StatusNotFound)
		return
	}
	w.Header().Set("Content-Type", "text/plain; charset=utf-8")
	_, _ = io.WriteString(w, o.ttyRecorder.Dump())
}

// maxInjectBody caps a plain-text /inject message.
const maxInjectBody = 64 << 10

const (
	// maxOverlayControlBody caps a /type, /key or /toast JSON body. Their
	// text is a message (64KB at the tool layer), and JSON escaping can
	// grow it several times over.
	maxOverlayControlBody = 1 << 20
	// maxOverlayEventBody caps a proxy /event. A sketch or screenshot event
	// carries base64 image data from a browser frame of up to 16MB
	// (wsMaxMessageBytes in internal/proxy), re-encoded as JSON.
	maxOverlayEventBody = 32 << 20
)

// decodeOverlayJSON decodes a JSON request body of at most limit bytes into
// v, writing the error response itself (413 over the cap, 400 otherwise)
// when it returns false.
func decodeOverlayJSON(w http.ResponseWriter, r *http.Request, limit int64, v any) bool {
	err := json.NewDecoder(http.MaxBytesReader(w, r.Body, limit)).Decode(v)
	if err == nil {
		return true
	}
	var tooLarge *http.MaxBytesError
	if errors.As(err, &tooLarge) {
		http.Error(w, err.Error(), http.StatusRequestEntityTooLarge)
	} else {
		http.Error(w, err.Error(), http.StatusBadRequest)
	}
	return false
}

// handleInject receives a plain-text message from the daemon (`agnt session
// send`, the browser's session send, and the incident pipeline's PTY hint) and
// queues it as an explicit send: activity-deferred, never throttled or deduped.
// With ?when=idle it is refused (409) while the agent works, so the sender can
// write it again later instead of leaving a text that goes stale in the queue.
func (o *Overlay) handleInject(w http.ResponseWriter, r *http.Request) {
	text, ok := readInjectBody(w, r)
	if !ok {
		return
	}
	if scanner := o.alertQueue.Load(); scanner != nil && r.URL.Query().Get("when") == "idle" && scanner.AgentBusy() {
		http.Error(w, "agent busy", http.StatusConflict)
		return
	}
	o.injectOrFallback(&overlay.AlertMatch{
		Pattern: &overlay.AlertPattern{
			ID:       "user:session_send",
			Severity: overlay.AlertSeverityInfo,
			Category: "user",
		},
		Line:         text,
		ScriptID:     "session",
		Source:       overlay.AlertSourceUser,
		RenderedText: text,
		Protected:    true,
	})
	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(map[string]string{"status": "ok"})
}

// readInjectBody reads and validates an /inject request body, writing the
// error response itself when it returns false.
func readInjectBody(w http.ResponseWriter, r *http.Request) (string, bool) {
	if r.Method != http.MethodPost {
		http.Error(w, "Method not allowed", http.StatusMethodNotAllowed)
		return "", false
	}
	body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, maxInjectBody))
	if err != nil {
		http.Error(w, err.Error(), http.StatusRequestEntityTooLarge)
		return "", false
	}
	text := strings.TrimSpace(string(body))
	if text == "" {
		http.Error(w, "empty message", http.StatusBadRequest)
		return "", false
	}
	return text, true
}

func (o *Overlay) handleKey(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		http.Error(w, "Method not allowed", http.StatusMethodNotAllowed)
		return
	}

	var msg KeyMessage
	if !decodeOverlayJSON(w, r, maxOverlayControlBody, &msg) {
		return
	}

	o.sendKey(msg)

	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(map[string]string{"status": "ok"})
}

func (o *Overlay) handleToast(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		http.Error(w, "Method not allowed", http.StatusMethodNotAllowed)
		return
	}

	var msg ToastMessage
	if !decodeOverlayJSON(w, r, maxOverlayControlBody, &msg) {
		return
	}

	// Set default type
	if msg.Type == "" {
		msg.Type = "info"
	}

	// Broadcast to all connected browsers to show toast
	o.Broadcast("toast", msg)

	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(map[string]string{"status": "ok"})
}

// ProxyEvent represents an event received from devtool-mcp proxy.
type ProxyEvent struct {
	Type      string          `json:"type"`
	ProxyID   string          `json:"proxy_id"`
	Timestamp string          `json:"timestamp"`
	Data      json.RawMessage `json:"data"`
}

func (o *Overlay) handleEvent(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		http.Error(w, "Method not allowed", http.StatusMethodNotAllowed)
		return
	}

	var event ProxyEvent
	if !decodeOverlayJSON(w, r, maxOverlayEventBody, &event) {
		return
	}

	if err := o.processProxyEvent(event); err != nil {
		w.Header().Set("Agnt-Panel-Error", "block-size")
		http.Error(w, err.Error(), http.StatusRequestEntityTooLarge)
		return
	}

	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(map[string]string{"status": "ok"})
}

func (o *Overlay) processProxyEvent(event ProxyEvent) error {
	parts, err := formatProxyEventParts(event, o.auditSummarizer)
	if err != nil {
		return err
	}
	debug.Log("overlay", "received proxy event: type=%s proxy_id=%s data_len=%d", event.Type, event.ProxyID, len(event.Data))

	for _, text := range parts {
		// These are explicit user actions (panel message, sketch, design
		// interaction). Route them through the canonical queue as Protected so
		// they share activity-deferral (never injected mid-response) but are
		// NEVER dropped by the overload throttle or dedup.
		o.injectOrFallback(&overlay.AlertMatch{
			Pattern: &overlay.AlertPattern{
				ID:       "user:" + event.Type,
				Severity: overlay.AlertSeverityInfo,
				Category: "user",
			},
			Line:         text,
			ScriptID:     "proxy:" + event.ProxyID,
			Source:       overlay.AlertSourceUser,
			RenderedText: text,
			Protected:    true,
		})
	}
	o.Broadcast("proxy_event", event)
	return nil
}

// injectOrFallback routes a match through the canonical alert queue (dedup,
// batch, activity-defer). When no scanner is wired — alerts disabled in
// config (setupAlertScanner returns nil) or the pipeline goroutine has not
// called SetAlertScanner yet — it falls back to direct PTY injection of the
// match's RenderedText: without the scanner there is no queue, so direct
// injection is the lesser evil over silent loss. The fallback bypasses every
// queue gate; keeping that policy in exactly one place is the point.
func (o *Overlay) injectOrFallback(m *overlay.AlertMatch) {
	if scanner := o.alertQueue.Load(); scanner != nil {
		debug.Log("overlay", "queueing alert id=%s source=%s protected=%v", m.Pattern.ID, m.Source, m.Protected)
		scanner.Inject(m)
		return
	}
	debug.Log("overlay", "alert fallback (no scanner): id=%s", m.Pattern.ID)
	o.typeText(TypeMessage{Text: m.RenderedText, Enter: true, Instant: true})
}

// SetAlertScanner wires the canonical queue. Must be called once after
// setupAlertScanner returns.
func (o *Overlay) SetAlertScanner(scanner *overlay.AlertScanner) {
	o.alertQueue.Store(scanner)
}

// SetForwardingPaused pauses/resumes PTY injection of agent-inbound alerts.
func (o *Overlay) SetForwardingPaused(paused bool) {
	o.forwardPaused.Store(paused)
}

// IsForwardingPaused reports whether PTY injection is currently paused.
func (o *Overlay) IsForwardingPaused() bool {
	return o.forwardPaused.Load()
}

// offLayer records a shadow layer the user turned off, with its original position.
type offLayer struct {
	ID    string `json:"id"`
	CSS   string `json:"css"`
	Index int    `json:"index"`
}

type tokenDefinition struct {
	Evidence string
	Value    string
	Selector string
	Sheet    string
}

// styleChange represents a single CSS property change in a style-edit attachment.
type styleChange struct {
	Kind     string `json:"kind,omitempty"`
	Property string `json:"property"`
	Scope    string `json:"scope"`
	Original string `json:"original"`
	Current  string `json:"current"`
	// Token is the CSS custom property whose value equals Current ("--ink").
	Token            string `json:"token"`
	TokenNames       []string
	TokenDefinitions []tokenDefinition
	TokenCount       int
	// LayersOff holds shadow layers the user turned off, with their position among all layers.
	LayersOff  []offLayer `json:"layersOff,omitempty"`
	ThreeDNote string     `json:"threeDNote"`
	// TracksNote records when editing one track inside a repeat() wrote the repeat out in full.
	TracksNote string `json:"tracksNote"`
	// FontNote records when a declared web font was loaded for this preview.
	FontNote string `json:"fontNote"`
	// Source is the authored declaration the edit replaces, when the page's
	// stylesheets could be read.
	Source *styleSource `json:"source"`
	// Resize is "resize" or "move" when the change came from Inspect's
	// handles rather than a typed value (it waits in the same Attach queue).
	Resize string `json:"resize"`
	// FixedNote records when a resize turned a fluid axis (auto, %, fr) into a
	// fixed px length, e.g. "was auto; now a fixed 240px".
	FixedNote       string          `json:"fixedNote"`
	Widths          string          `json:"widths,omitempty"`
	Box             string          `json:"box,omitempty"`
	Rendered        string          `json:"rendered,omitempty"`
	RestorePrevious bool            `json:"restorePrevious,omitempty"`
	MatchesSource   bool            `json:"matchesSource,omitempty"`
	RenderedAt      string          `json:"renderedAt,omitempty"`
	HiddenBase      bool            `json:"hiddenBase,omitempty"`
	OverriddenBy    []styleOverride `json:"overriddenBy,omitempty"`
	VerifiedCount   *int            `json:"verifiedCount,omitempty"`
	OverriddenCount int             `json:"overriddenCount,omitempty"`
	OverriddenAt    string          `json:"overriddenAt,omitempty"`
	// SeenAt is the px width the edit was made at in the responsive frame (§4).
	SeenAt int `json:"seenAt,omitempty"`
	// OverridesRuleEdit is the ruleEditId this per-element change overrides (§1).
	OverridesRuleEdit string `json:"overridesRuleEdit,omitempty"`
	// OverridesRuleSelector names the rule selector being overridden (e.g. ".card").
	OverridesRuleSelector string `json:"overridesRuleSelector,omitempty"`
	// SourceMap is where the edit goes in the source (§11): a utility class
	// swap, a CSS-module or source-mapped rule, or why it is unmapped.
	SourceMap *styleSourceMap `json:"sourceMap,omitempty"`
}

// styleSourceMap mirrors the editor's sourceMap object (§11).
type styleSourceMap struct {
	Kind       string   `json:"kind"`
	Framework  string   `json:"framework"`
	From       string   `json:"from"`
	To         string   `json:"to"`
	Add        string   `json:"add"`
	Value      string   `json:"value"`
	Reason     string   `json:"reason"`
	File       string   `json:"file"`
	Selector   string   `json:"selector"`
	Generated  string   `json:"generated"`
	NestedLine string   `json:"nestedLine,omitempty"`
	Line       int      `json:"line"`
	Column     int      `json:"column"`
	Classes    []string `json:"classes"`
}

type styleOverride struct {
	Element, Selector, Sheet string
}

// styleRuleEdit holds parsed data for a style-rule-edit attachment (§1).
type styleRuleEdit struct {
	NewRule   bool
	Placement string
	Selector  string
	// Scope is the state or condition the rule edit applies to (":hover",
	// "@media (min-width: 768px)", "@container card (min-width: 400px)"),
	// "" for the base rule.
	Scope      string
	Source     *styleSource
	Changes    []styleChange
	Matches    int
	Unreadable int
	Members    []styleElement
}

// styleSource is where a value was authored: the rule's selector, the
// stylesheet (a path on the page's origin), the enclosing at-rules,
// and the authored value (which may be var(--x) or clamp(...)).
type styleSource struct {
	Selector string
	Sheet    string
	Media    string
	Layer    string
	Supports string
	// Container is the enclosing @container ("@container card (min-width: 400px)").
	Container       string
	Value           string
	Important       bool
	Unreadable      int
	UnreadableHrefs []string
	// Via is the shorthand the value was authored in ("background").
	Via string
	// Base marks a state edit whose state rule does not exist yet: this is
	// the element's base rule.
	Base bool
	// None: no readable stylesheet rule sets the property (inherited or the
	// browser default).
	None bool
	// Shared is how many other elements the rule also styles.
	Shared int
	// NestedIn is the enclosing rule's selector when the rule is written
	// with CSS nesting (Selector is then as written, "&.wide").
	NestedIn string
}

// styleElement is what the element is, for finding it in the source.
type styleElement struct {
	Selector string
	Tag      string
	ID       string
	Classes  []string
	Text     string
}

// StyleSelection summarizes the selection size for a grouped style-edit block.
type StyleSelection struct {
	Selected int
}

// attachmentInfo holds parsed attachment data for non-audit attachments.
type attachmentInfo struct {
	Type     string
	ID       string
	Selector string
	Tag      string
	Text     string
	Summary  string
	Area     *screenshotArea
	FilePath string // Path to the saved file (for screenshots, sketches)
	FileName string // Just the filename for display
	RawData  map[string]interface{}

	// Style-edit fields
	StyleElement   *styleElement
	StyleElements  []styleElement
	StyleSelection StyleSelection
	StyleChanges   []styleChange
	// StyleRuleEdit holds parsed fields for a style-rule-edit attachment (§1).
	StyleRuleEdit *styleRuleEdit
	// StyleElementGone: the element left the page after the edits (a
	// navigation or re-render) and the changes were attached anyway.
	StyleElementGone bool
	// NarrowOnly marks an element found only at the narrow viewport width (§4).
	NarrowOnly       bool
	ReactComponent   string // e.g. "Button"
	ReactSource      string // e.g. "src/Button.tsx:42"
	ScreenshotBefore string
	ScreenshotAfter  string
}

// screenshotArea represents coordinates for a screenshot region.
type screenshotArea struct {
	X      int `json:"x"`
	Y      int `json:"y"`
	Width  int `json:"width"`
	Height int `json:"height"`
}

func parseStyleSource(src map[string]interface{}) *styleSource {
	if src == nil {
		return nil
	}
	ss := &styleSource{
		Selector: getStr(src, "selector"),
		Sheet:    getStr(src, "sheet"),
		Media:    getStr(src, "media"),
		Value:    getStr(src, "value"),
	}
	ss.Important, _ = src["important"].(bool)
	ss.Via = getStr(src, "via")
	ss.NestedIn = getStr(src, "nestedIn")
	ss.Container = getStr(src, "container")
	ss.Layer = getStr(src, "layer")
	ss.Supports = getStr(src, "supports")
	ss.Base, _ = src["base"].(bool)
	ss.None, _ = src["none"].(bool)
	if n, ok := src["shared"].(float64); ok {
		ss.Shared = int(n)
	}
	if n, ok := src["unreadable"].(float64); ok {
		ss.Unreadable = int(n)
	}
	if hrefs, ok := src["unreadableHrefs"].([]interface{}); ok {
		for _, value := range hrefs {
			if href, ok := value.(string); ok && href != "" {
				ss.UnreadableHrefs = append(ss.UnreadableHrefs, href)
			}
		}
	}
	return ss
}

func parseStyleChanges(changesRaw []interface{}) []styleChange {
	var out []styleChange
	for _, c := range changesRaw {
		cm, ok := c.(map[string]interface{})
		if !ok {
			continue
		}
		sc := styleChange{
			Kind:                  getStr(cm, "kind"),
			Property:              getStr(cm, "property"),
			Scope:                 getStr(cm, "scope"),
			Original:              getStr(cm, "original"),
			Current:               getStr(cm, "current"),
			Token:                 getStr(cm, "token"),
			ThreeDNote:            getStr(cm, "threeDNote"),
			TracksNote:            getStr(cm, "tracksNote"),
			FontNote:              getStr(cm, "fontNote"),
			Resize:                getStr(cm, "resize"),
			FixedNote:             getStr(cm, "fixedNote"),
			OverridesRuleEdit:     getStr(cm, "overridesRuleEdit"),
			OverridesRuleSelector: getStr(cm, "overridesRuleSelector"),
		}
		if tie, ok := cm["token"].(map[string]interface{}); ok {
			names, _ := tie["names"].([]interface{})
			for _, name := range names {
				if str, ok := name.(string); ok {
					sc.TokenNames = append(sc.TokenNames, str)
				}
			}
			definitions, _ := tie["definitions"].([]interface{})
			for _, raw := range definitions {
				site, _ := raw.(map[string]interface{})
				sc.TokenDefinitions = append(sc.TokenDefinitions, tokenDefinition{
					Evidence: getStr(site, "evidence"),
					Value:    getStr(site, "value"), Selector: getStr(site, "selector"), Sheet: getStr(site, "sheet"),
				})
			}
			count, _ := tie["count"].(float64)
			sc.TokenCount = int(count)
		}
		if m, ok := cm["sourceMap"].(map[string]interface{}); ok {
			var sm styleSourceMap
			if b, err := json.Marshal(m); err == nil && json.Unmarshal(b, &sm) == nil {
				sc.SourceMap = &sm
			}
		}
		if n, ok := cm["verifiedCount"].(float64); ok {
			v := int(n)
			sc.VerifiedCount = &v
		}
		if n, ok := cm["overriddenCount"].(float64); ok {
			sc.OverriddenCount = int(n)
		}
		if losses, ok := cm["overriddenBy"].([]interface{}); ok {
			for _, item := range losses {
				if loss, ok := item.(map[string]interface{}); ok {
					sc.OverriddenBy = append(sc.OverriddenBy, styleOverride{Element: getStr(loss, "element"), Selector: getStr(loss, "selector"), Sheet: getStr(loss, "sheet")})
				}
			}
		}
		sc.Box = getStr(cm, "box")
		sc.Rendered = getStr(cm, "rendered")
		sc.RestorePrevious, _ = cm["restorePrevious"].(bool)
		sc.MatchesSource, _ = cm["matchesSource"].(bool)
		sc.RenderedAt = getStr(cm, "renderedAt")
		sc.HiddenBase, _ = cm["hiddenBase"].(bool)
		sc.Widths = getStr(cm, "widths")
		sc.OverriddenAt = getStr(cm, "overriddenAt")
		if n, ok := cm["seenAt"].(float64); ok && n > 0 {
			sc.SeenAt = int(n)
		} else if n, ok := cm["seenAt"].(int); ok && n > 0 {
			sc.SeenAt = n
		}
		if loRaw, ok := cm["layersOff"].([]interface{}); ok {
			for _, item := range loRaw {
				lm, ok := item.(map[string]interface{})
				if !ok {
					continue
				}
				ol := offLayer{
					ID:  getStr(lm, "id"),
					CSS: getStr(lm, "css"),
				}
				if idx, ok := lm["index"].(float64); ok {
					ol.Index = int(idx)
				}
				if ol.CSS != "" {
					sc.LayersOff = append(sc.LayersOff, ol)
				}
			}
		}
		if src, ok := cm["source"].(map[string]interface{}); ok {
			sc.Source = parseStyleSource(src)
		}
		out = append(out, sc)
	}
	return out
}

// extractStyleEditData populates style-edit fields on attachmentInfo from raw data.
func extractStyleEditData(info *attachmentInfo, data map[string]interface{}) {
	if changesRaw, ok := data["changes"].([]interface{}); ok {
		info.StyleChanges = append(info.StyleChanges, parseStyleChanges(changesRaw)...)
	}
	info.StyleElementGone, _ = data["elementGone"].(bool)
	info.NarrowOnly, _ = data["narrowOnly"].(bool)
	if el, ok := data["element"].(map[string]interface{}); ok {
		se := parseStyleElement(el)
		if se.Tag != "" {
			info.StyleElement = &se
		}
	}
	if elsRaw, ok := data["elements"].([]interface{}); ok {
		for _, item := range elsRaw {
			em, ok := item.(map[string]interface{})
			if !ok {
				continue
			}
			se := parseStyleElement(em)
			if se.Tag != "" || se.Selector != "" {
				info.StyleElements = append(info.StyleElements, se)
			}
		}
	}
	if selRaw, ok := data["selection"].(map[string]interface{}); ok {
		if n, ok := selRaw["selected"].(float64); ok {
			info.StyleSelection.Selected = int(n)
		}
	}

	if rp, ok := data["reactProps"].(map[string]interface{}); ok {
		info.ReactComponent = getStr(rp, "component")
		info.ReactSource = getStr(rp, "source")
	}

	if ss, ok := data["screenshots"].(map[string]interface{}); ok {
		if before, ok := ss["before"].(string); ok {
			info.ScreenshotBefore = before
		}
		if after, ok := ss["after"].(string); ok {
			info.ScreenshotAfter = after
		}
	}
}

// extractStyleRuleEditData populates style-rule-edit fields on attachmentInfo from raw data.
func extractStyleRuleEditData(info *attachmentInfo, data map[string]interface{}) {
	re := &styleRuleEdit{
		Selector: getStr(data, "selector"),
		Scope:    getStr(data, "scope"),
	}
	if re.Selector == "" {
		re.Selector = info.Selector
	}
	if n, ok := data["unreadable"].(float64); ok {
		re.Unreadable = int(n)
	} else if n, ok := data["unreadable"].(int); ok {
		re.Unreadable = n
	}
	if n, ok := data["matches"].(float64); ok {
		re.Matches = int(n)
	} else if n, ok := data["matches"].(int); ok {
		re.Matches = n
	}
	if src, ok := data["source"].(map[string]interface{}); ok {
		re.Source = parseStyleSource(src)
	}
	key := "changes"
	if info.Type == "style-new-rule" || getStr(data, "type") == "style-new-rule" {
		re.NewRule = true
		key = "declarations"
		re.Placement = getStr(data, "placement")
	}
	if changesRaw, ok := data[key].([]interface{}); ok {
		re.Changes = parseStyleChanges(changesRaw)
	}
	if memsRaw, ok := data["members"].([]interface{}); ok {
		for _, item := range memsRaw {
			em, ok := item.(map[string]interface{})
			if !ok {
				continue
			}
			se := parseStyleElement(em)
			if se.Tag != "" || se.Selector != "" {
				re.Members = append(re.Members, se)
			}
		}
	}
	info.StyleRuleEdit = re
}

// parseStyleElement decodes one styleElement object from attachment JSON.
func parseStyleElement(el map[string]interface{}) styleElement {
	se := styleElement{
		Selector: getStr(el, "selector"),
		Tag:      getStr(el, "tag"),
		ID:       getStr(el, "id"),
		Text:     getStr(el, "text"),
	}
	if cl, ok := el["classes"].([]interface{}); ok {
		for _, c := range cl {
			if cs, ok := c.(string); ok && cs != "" {
				se.Classes = append(se.Classes, cs)
			}
		}
	}
	return se
}

// getStr safely extracts a string from a map.
func getStr(m map[string]interface{}, key string) string {
	v, _ := m[key].(string)
	return v
}

// truncateText truncates text to maxLen runes, adding "..." if truncated. It
// counts runes (not bytes) so multibyte content is measured by visible length
// and never sliced mid-rune into invalid UTF-8.
func truncateText(s string, maxLen int) string {
	return overlay.TruncateRunes(s, maxLen, "...")
}

func (o *Overlay) handleMessage(msg OverlayMessage) {
	switch msg.Type {
	case "type":
		var typeMsg TypeMessage
		if err := json.Unmarshal(msg.Payload, &typeMsg); err != nil {
			debug.Warn("overlay", "invalid type message: %v", err)
			return
		}
		o.typeText(typeMsg)

	case "key":
		var keyMsg KeyMessage
		if err := json.Unmarshal(msg.Payload, &keyMsg); err != nil {
			debug.Warn("overlay", "invalid key message: %v", err)
			return
		}
		o.sendKey(keyMsg)

	case "clear":
		// Send Ctrl+C to clear current input
		o.writeTopty("clear", "\x03")

	case "escape":
		// Send Escape key
		o.writeTopty("escape", "\x1b")

	default:
		debug.Warn("overlay", "unknown message type: %s", msg.Type)
	}
}

// sanitizeInjectedText is the trust-boundary guard for everything typeText
// writes into the agent's PTY stdin. Injected message bodies come from many
// sources that can carry invalid UTF-8 or embedded control bytes — a summarizer
// subprocess emitting a partial multibyte rune or a spinner, raw dev-server
// output scanned into an alert line, a browser payload with raw bytes. Injected
// verbatim, those either corrupt the agent's input parser (the "corrupt binary
// message" failure) or drive the terminal / its line editor (ESC, NUL, Ctrl-C).
// We coerce to valid UTF-8 — invalid runs become U+FFFD, kept so corruption
// stays visible rather than vanishing — and drop every control rune except the
// newline/tab whitespace an injected message legitimately uses. Keystrokes and
// control sequences (sendKey, Enter, Ctrl-C, ESC) bypass this by writing to
// writeTopty directly, so their control bytes are preserved.
func sanitizeInjectedText(s string) string {
	if s == "" {
		return s
	}
	if utf8.ValidString(s) && !strings.ContainsFunc(s, isStrippableControl) {
		return s
	}
	s = strings.ToValidUTF8(s, "�")
	return strings.Map(func(r rune) rune {
		if isStrippableControl(r) {
			return -1
		}
		return r
	}, s)
}

// isStrippableControl reports whether r is a control rune that must not reach
// the agent's stdin. Newline and tab are the only whitespace controls kept; the
// U+FFFD replacement rune is not a control rune, so mangled input stays visible.
func isStrippableControl(r rune) bool {
	if r == '\n' || r == '\t' {
		return false
	}
	return unicode.IsControl(r)
}

// maxTypedRunes is the longest text typed rune by rune; longer text is written
// in one go (see typeText).
const maxTypedRunes = 500

func (o *Overlay) typeText(msg TypeMessage) {
	// Single enforced sanitization point for injected content — see
	// sanitizeInjectedText. Every injection path funnels through here.
	msg.Text = sanitizeInjectedText(msg.Text)

	// Typing is 10ms a rune with injectMu held, which blocks every other
	// injection (alerts, the user's own sends). Long text goes as one write.
	if !msg.Instant && utf8.RuneCountInString(msg.Text) > maxTypedRunes {
		msg.Instant = true
	}

	o.injectMu.Lock()
	defer o.injectMu.Unlock()

	if msg.Instant {
		// Send full text as single write - large buffer triggers paste detection
		// in terminal input handlers without needing bracketed paste escape sequences.
		o.writeTopty("type", msg.Text)

		if msg.Enter {
			// Progressive enter key timing to ensure agent accepts the message.
			// This handles different AI agent input processing speeds.
			o.sendEntersUntilActivity(msg.Text)
		}
	} else {
		// Simulate typing character by character
		delay := 10 * time.Millisecond

		for _, ch := range msg.Text {
			o.writeTopty("type", string(ch))
			o.sleep(delay)
		}

		if msg.Enter {
			// Wait for Ink to process all characters before sending submit sequence
			o.sleep(100 * time.Millisecond)

			// Progressive enter key timing to ensure agent accepts the message.
			o.sendEntersUntilActivity(msg.Text)
		}
	}
}

// SetInputProbe installs the check sendEntersUntilActivity uses to see
// whether a typed message is still waiting in the agent's input box.
func (o *Overlay) SetInputProbe(fn func(tail string) (found, ok bool)) {
	if fn == nil {
		o.inputProbe.Store(nil)
		return
	}
	o.inputProbe.Store(&fn)
}

// inputTailRunes is how much of a message's end the input probe looks for.
const inputTailRunes = 12

// messageTail returns the last inputTailRunes letters and digits of text.
func messageTail(text string) string {
	r := []rune(overlay.AlnumOnly(text))
	if len(r) > inputTailRunes {
		r = r[len(r)-inputTailRunes:]
	}
	return string(r)
}

// inputShows asks the probe whether tail is still near the cursor. ok is
// false without a probe or when the probe cannot tell.
func (o *Overlay) inputShows(tail string) (found, ok bool) {
	p := o.inputProbe.Load()
	if p == nil {
		return false, false
	}
	return (*p)(tail)
}

// inputEchoWait bounds how long sendEntersUntilActivity waits for the typed
// text to appear on screen before its first Enter.
const inputEchoWait = 300 * time.Millisecond

// sendEntersUntilActivity sends enter keys until the agent accepts text.
// Sends the first Enter, waits for the echo to settle, then retries with
// increasing delays. Max 4 enters total.
//
// Output after the settle window means the agent is responding. Silence is
// not a refusal, though: an agent can accept a message and work without
// printing. So when the screen showed the message in the input box before the
// first Enter, a retry is sent only while it still does. When it never showed
// (no screen, or the agent folded a paste into a placeholder), silence is all
// there is to go on and every retry is sent.
func (o *Overlay) sendEntersUntilActivity(text string) {
	tail := messageTail(text)
	shown := false
	for waited := time.Duration(0); ; waited += 20 * time.Millisecond {
		found, ok := o.inputShows(tail)
		if !ok || found || waited >= inputEchoWait {
			shown = ok && found
			debug.Log("overlay", "enter: pre-submit probe shown=%v ok=%v waited=%v", shown, ok, waited)
			break
		}
		o.sleep(20 * time.Millisecond)
	}
	accepted := func() bool {
		if !shown {
			return false
		}
		found, ok := o.inputShows(tail)
		return ok && !found
	}

	// Send the first Enter — this must always happen regardless of any
	// activity signals from the text echo.
	o.writeTopty("enter-retry", "\r")

	// Wait for the text + first Enter echo to settle through the PTY
	// and ActivityMonitor before watching for real agent responses.
	// 1.1s covers the typical agent acknowledgement latency.
	settle := o.enterSettle
	if settle == 0 {
		settle = 1100 * time.Millisecond
	}
	o.sleep(settle)

	// Drain all echo-triggered activity signals
	for {
		select {
		case <-o.activityCh:
			continue
		default:
			goto drained
		}
	}
drained:

	// Retry with increasing delays: 1.5s, 2s, 3s
	retryDelays := o.enterRetryDelays
	if retryDelays[0] == 0 {
		retryDelays = [3]time.Duration{
			1500 * time.Millisecond,
			2000 * time.Millisecond,
			3000 * time.Millisecond,
		}
	}

	for _, delay := range retryDelays {
		if accepted() {
			return // The message left the input box
		}
		select {
		case <-o.activityCh:
			debug.Log("overlay", "enter: stopping retries, activity signal (shown=%v)", shown)
			return // Agent is responding — message was accepted
		case <-o.after(delay):
			if accepted() {
				debug.Log("overlay", "enter: stopping retries, input box no longer shows message")
				return
			}
			debug.Log("overlay", "enter: retry after %v", delay)
			o.writeTopty("enter-retry", "\r")
		}
	}
}

func (o *Overlay) sendKey(msg KeyMessage) {
	// If raw sequence is provided, use it directly
	if msg.Sequence != "" {
		o.writeTopty("key", msg.Sequence)
		return
	}

	// Build key sequence based on modifiers and key name
	seq := o.buildKeySequence(msg)
	if seq != "" {
		o.writeTopty("key", seq)
	}
}

func (o *Overlay) buildKeySequence(msg KeyMessage) string {
	// Handle special keys
	switch msg.Key {
	case "Enter", "Return":
		return "\r"
	case "Tab":
		return "\t"
	case "Escape", "Esc":
		return "\x1b"
	case "Backspace":
		return "\x7f"
	case "Delete":
		return "\x1b[3~"
	case "Up":
		return "\x1b[A"
	case "Down":
		return "\x1b[B"
	case "Right":
		return "\x1b[C"
	case "Left":
		return "\x1b[D"
	case "Home":
		return "\x1b[H"
	case "End":
		return "\x1b[F"
	case "PageUp":
		return "\x1b[5~"
	case "PageDown":
		return "\x1b[6~"
	case "Insert":
		return "\x1b[2~"
	}

	// Handle Ctrl+key combinations
	if msg.Ctrl && len(msg.Key) == 1 {
		ch := msg.Key[0]
		if ch >= 'a' && ch <= 'z' {
			return string(ch - 'a' + 1)
		}
		if ch >= 'A' && ch <= 'Z' {
			return string(ch - 'A' + 1)
		}
	}

	// Handle Alt+key combinations (send ESC then key)
	if msg.Alt && len(msg.Key) == 1 {
		return "\x1b" + msg.Key
	}

	// Regular key
	if len(msg.Key) == 1 {
		if msg.Shift && msg.Key[0] >= 'a' && msg.Key[0] <= 'z' {
			return string(msg.Key[0] - 32)
		}
		return msg.Key
	}

	return ""
}

func (o *Overlay) writeTopty(source, s string) {
	o.mu.Lock()
	defer o.mu.Unlock()
	if o.ptmx == nil {
		debug.Log("overlay", "writeTopty: ptmx is nil, dropping %d bytes", len(s))
		return
	}
	// The write is bounded and reported by AgentTTY; see its doc comment
	// for the deadline that used to live here.
	if n, err := overlay.WriteTagged(o.ptmx, source, []byte(s)); err != nil {
		debug.Log("overlay", "writeTopty error: %v (wrote %d/%d bytes)", err, n, len(s))
	}
}

// Broadcast sends a message to all connected WebSocket clients.
func (o *Overlay) Broadcast(msgType string, payload interface{}) {
	data, err := json.Marshal(payload)
	if err != nil {
		return
	}

	msg, err := json.Marshal(OverlayMessage{
		Type:    msgType,
		Payload: data,
	})
	if err != nil {
		return
	}

	o.clients.Range(func(key, value interface{}) bool {
		conn, ok := key.(*websocket.Conn)
		if !ok {
			return true
		}
		// gorilla/websocket forbids concurrent writes to a single conn.
		// Broadcast is reachable from /event, /toast, and the read loop, so
		// serialize writes per connection with its dedicated mutex.
		if wmu, ok := value.(*sync.Mutex); ok {
			wmu.Lock()
			_ = conn.SetWriteDeadline(time.Now().Add(overlayWSWriteWait))
			err := conn.WriteMessage(websocket.TextMessage, msg)
			wmu.Unlock()
			if err != nil {
				// Dead conn: evict so later broadcasts skip it and the read
				// loop unwinds instead of writing to a corpse forever.
				o.clients.Delete(conn)
				conn.Close()
			}
		} else {
			_ = conn.WriteMessage(websocket.TextMessage, msg)
		}
		return true
	})
}
