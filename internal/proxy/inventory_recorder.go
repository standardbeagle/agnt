package proxy

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/standardbeagle/agnt/internal/debug"
)

// UI inventory recording (Pro: whole_site) — see
// docs/design/2026-12-14-ui-inventory-pro.md.
//
// While one runs, the content-frame script (scripts/inventory.js) sends one
// inventory_capture per distinct state of each page the developer visits. The
// proxy keeps them as opaque JSON under counted budgets; validating, grouping
// and rendering them is internal/uiinventory's, reached through the
// InventoryBackend the daemon installs. A capture is never logged, never an
// incident and never typed to the AI.
//
// Readers: the `inventory` MCP tool and the panel (both through the backend's
// Save), which show every drop count.

const (
	// InventoryMaxCaptures caps the captures one recording holds.
	InventoryMaxCaptures = 500
	// InventoryMaxCapture caps one capture.
	InventoryMaxCapture = 256 * 1024
	// InventoryMaxTotal caps all captures together.
	InventoryMaxTotal = 8 * 1024 * 1024
	// inventoryRevealTTL is how long "show on the page" waits for the page.
	inventoryRevealTTL = 30 * time.Second
	// inventoryPrefix is where the catalogue is served.
	inventoryPrefix = "/__agnt/inventory/"
)

// InventoryRecording is a finished recording.
type InventoryRecording struct {
	Name      string            `json:"name"`
	ProxyID   string            `json:"proxy_id"`
	Origin    string            `json:"origin"`
	Start     time.Time         `json:"start"`
	End       time.Time         `json:"end"`
	Captures  []json.RawMessage `json:"captures"`
	Dropped   int               `json:"dropped,omitempty"`   // over the count or total budget
	TooLarge  int               `json:"too_large,omitempty"` // one capture over its own budget
	Skipped   int               `json:"skipped,omitempty"`   // page views past their capture limit
	TotalSize int64             `json:"total_size"`
}

// InventoryStatusInfo is a recording's progress.
type InventoryStatusInfo struct {
	Recording bool      `json:"recording"`
	Name      string    `json:"name,omitempty"`
	Start     time.Time `json:"start"`
	Captures  int       `json:"captures"`
	Pages     int       `json:"pages"`
	Dropped   int       `json:"dropped,omitempty"`
	TooLarge  int       `json:"too_large,omitempty"`
	Skipped   int       `json:"skipped,omitempty"`
}

// InventoryBackend is what the proxy needs from the daemon: the licence gate
// for the panel path, and the project's inventory store.
type InventoryBackend interface {
	// Authorize refuses when no licence grants the feature.
	Authorize() error
	// CheckName refuses a name the store cannot use.
	CheckName(name string) error
	// Save analyses and stores a recording, returning its summary.
	Save(rec *InventoryRecording) (any, error)
	// Request serves the panel's read actions (list, compare, findings).
	Request(action string, params map[string]any) (any, error)
	// Page renders one catalogue page. os.ErrNotExist-style errors are 404s.
	Page(name, file string) ([]byte, string, error)
	// Locate returns the page path and selector of a stored sample.
	Locate(name, id string) (path, selector string, err error)
}

// InventoryRecorder accumulates one recording. Safe for concurrent use.
type InventoryRecorder struct {
	mu     sync.Mutex
	rec    InventoryRecording
	pages  map[string]bool
	saving bool // one stop at a time
}

type inventoryReveal struct {
	ID       string `json:"id"`
	Path     string `json:"path"`
	Selector string `json:"selector"`
	expires  time.Time
}

// Errors of the recording lifecycle.
var (
	ErrInventoryActive = errors.New("a UI inventory is already recording on this proxy")
	ErrNoInventory     = errors.New("no UI inventory is recording on this proxy")
	// ErrInventoryStopping answers a second stop while the first one saves.
	ErrInventoryStopping = errors.New("this UI inventory is already being saved")
	// ErrInventoryEmpty ends a recording that measured nothing.
	ErrInventoryEmpty = errors.New("the UI inventory ended with nothing measured, so nothing was saved: start one again and open a page of your app through the proxy")
	// ErrInventoryUnreadable is Save's refusal of a recording in which no
	// capture can be read. No later stop could save it, so it ends.
	ErrInventoryUnreadable = errors.New("the UI inventory ended with no readable measurement, so nothing was saved")
	errNoInventoryBase     = errors.New("UI inventory is not available on this proxy")
)

// SetInventoryBackend installs the daemon's store and licence gate.
func (ps *ProxyServer) SetInventoryBackend(b InventoryBackend) { ps.inventoryBackend.Store(&b) }

func (ps *ProxyServer) inventoryStore() (InventoryBackend, error) {
	if b := ps.inventoryBackend.Load(); b != nil {
		return *b, nil
	}
	return nil, errNoInventoryBase
}

// StartInventory begins a recording and tells the trusted browsers to measure.
func (ps *ProxyServer) StartInventory(name string) error {
	b, err := ps.inventoryStore()
	if err != nil {
		return err
	}
	if err := b.CheckName(name); err != nil {
		return err
	}
	ir := &InventoryRecorder{
		rec:   InventoryRecording{Name: name, ProxyID: ps.ID, Origin: ps.ListenerOrigin(), Start: time.Now()},
		pages: map[string]bool{},
	}
	if !ps.inventory.CompareAndSwap(nil, ir) {
		if cur := ps.inventory.Load(); cur != nil {
			return fmt.Errorf("%w: %q", ErrInventoryActive, cur.status().Name)
		}
		return ErrInventoryActive
	}
	ps.broadcastInventoryState()
	return nil
}

// StopInventory ends the recording, has the backend analyse and store it, and
// returns the stored summary. The recording holds its place until it is stored:
// if storing fails it is still running, with what was measured meanwhile. A
// successful stop keeps what had arrived when it was asked for; a page measured
// after that is not part of the inventory.
func (ps *ProxyServer) StopInventory() (any, error) {
	b, err := ps.inventoryStore()
	if err != nil {
		return nil, err
	}
	ir := ps.inventory.Load()
	if ir == nil {
		return nil, ErrNoInventory
	}
	rec, ok := ir.beginSave()
	if !ok {
		return nil, ErrInventoryStopping
	}
	defer ps.broadcastInventoryState()
	if len(rec.Captures) == 0 {
		ps.inventory.CompareAndSwap(ir, nil)
		return nil, ErrInventoryEmpty
	}
	sum, err := b.Save(&rec)
	if errors.Is(err, ErrInventoryUnreadable) {
		ps.inventory.CompareAndSwap(ir, nil)
		return nil, err
	}
	if err != nil {
		ir.mu.Lock()
		ir.saving = false
		ir.mu.Unlock()
		return nil, fmt.Errorf("%w (the recording is still running and nothing was lost: stop again, or discard it)", err)
	}
	ps.inventory.CompareAndSwap(ir, nil)
	return sum, nil
}

// DiscardInventory ends the recording without saving it: the way out when
// saving keeps failing.
func (ps *ProxyServer) DiscardInventory() error {
	ir := ps.inventory.Load()
	if ir == nil {
		return ErrNoInventory
	}
	if _, ok := ir.beginSave(); !ok {
		return ErrInventoryStopping
	}
	ps.inventory.CompareAndSwap(ir, nil)
	ps.broadcastInventoryState()
	return nil
}

// beginSave returns the recording as it stands, or false when another stop is
// saving it.
func (ir *InventoryRecorder) beginSave() (InventoryRecording, bool) {
	ir.mu.Lock()
	defer ir.mu.Unlock()
	if ir.saving {
		return InventoryRecording{}, false
	}
	ir.saving = true
	rec := ir.rec
	rec.End = time.Now()
	return rec, true
}

// InventoryStatus reports the running recording, Recording false when none.
func (ps *ProxyServer) InventoryStatus() InventoryStatusInfo {
	if ir := ps.inventory.Load(); ir != nil {
		return ir.status()
	}
	return InventoryStatusInfo{}
}

func (ir *InventoryRecorder) status() InventoryStatusInfo {
	ir.mu.Lock()
	defer ir.mu.Unlock()
	return InventoryStatusInfo{Recording: true, Name: ir.rec.Name, Start: ir.rec.Start, Captures: len(ir.rec.Captures),
		Pages: len(ir.pages), Dropped: ir.rec.Dropped, TooLarge: ir.rec.TooLarge, Skipped: ir.rec.Skipped}
}

// add keeps one capture within the budgets, counting what does not fit.
func (ir *InventoryRecorder) add(raw []byte, page string) {
	ir.mu.Lock()
	defer ir.mu.Unlock()
	switch n := int64(len(raw)); {
	case n > InventoryMaxCapture:
		ir.rec.TooLarge++
	case len(ir.rec.Captures) >= InventoryMaxCaptures || ir.rec.TotalSize+n > InventoryMaxTotal:
		ir.rec.Dropped++
	default:
		ir.rec.Captures = append(ir.rec.Captures, raw)
		ir.rec.TotalSize += n
		ir.pages[page] = true
	}
}

// inventoryStateMessage is the push that starts and stops the page scripts and
// keeps the panel's count live.
func (ps *ProxyServer) inventoryStateMessage() map[string]any {
	return map[string]any{"type": "inventory_state", "payload": ps.InventoryStatus()}
}

func (ps *ProxyServer) broadcastInventoryState() {
	data, err := json.Marshal(ps.inventoryStateMessage())
	if err != nil {
		debug.Error("proxy", "inventory state: marshal failed: %v", err)
		return
	}
	ps.broadcastTrusted(data)
}

// greetInventory tells a browser that just connected whether an inventory is
// recording (a page that missed the stop must hear that none is) and about a
// pending "show on the page". An untrusted connection is told neither.
func (ps *ProxyServer) greetInventory(conn wsJSONWriter, trusted bool) {
	if !trusted {
		return
	}
	if err := conn.WriteJSON(ps.inventoryStateMessage()); err != nil {
		debug.Log("proxy", "inventory state not sent to a new connection: %v", err)
	}
	if r := ps.inventoryReveal.Load(); r != nil && time.Now().Before(r.expires) {
		if err := conn.WriteJSON(map[string]any{"type": "inventory_reveal", "payload": r}); err != nil {
			debug.Log("proxy", "inventory reveal not sent: %v", err)
		}
	}
}

// handleInventoryCapture keeps one page measurement. Refused to an untrusted
// caller: it is written into the project and read by the developer and the AI.
func (c *wsConnState) handleInventoryCapture(msg *wsMessage) {
	if c.refusePrivileged("inventory_capture") {
		return
	}
	ir := c.ps.inventory.Load()
	if ir == nil || getStringField(msg.Data, "name") != ir.status().Name {
		return // sent before the page heard that the recording ended
	}
	capture := getMapField(msg.Data, "capture")
	raw, err := json.Marshal(capture)
	if err != nil || capture == nil {
		return
	}
	ir.add(raw, getStringField(capture, "path"))
	c.ps.broadcastInventoryState()
}

// handleInventorySkipped counts a page state the script did not measure
// because the page view had reached its capture limit.
func (c *wsConnState) handleInventorySkipped(msg *wsMessage) {
	if c.refusePrivileged("inventory_skipped") {
		return
	}
	if ir := c.ps.inventory.Load(); ir != nil {
		ir.mu.Lock()
		ir.rec.Skipped++
		ir.mu.Unlock()
	}
}

// handleInventoryRevealed retires a "show on the page" the page has served.
func (c *wsConnState) handleInventoryRevealed(msg *wsMessage) {
	if c.refusePrivileged("inventory_revealed") {
		return
	}
	if r := c.ps.inventoryReveal.Load(); r != nil && r.ID == getStringField(msg.Data, "id") {
		c.ps.inventoryReveal.CompareAndSwap(r, nil)
	}
}

// handleInventoryRequestMsg serves the panel: start, stop, status and the
// backend's read actions.
func (c *wsConnState) handleInventoryRequestMsg(msg *wsMessage) {
	id := getStringField(msg.Data, "request_id")
	if c.refusePrivileged("inventory_request") {
		writeControlResponse(c.asyncConn, "inventory_response", id, nil, privilegedRefusalMessage)
		return
	}
	c.spawnHandler(func() {
		res, err := c.ps.inventoryRequest(getStringField(msg.Data, "action"), getMapField(msg.Data, "params"))
		text := ""
		if err != nil {
			text = err.Error()
		}
		writeControlResponse(c.asyncConn, "inventory_response", id, res, text)
	})
}

// inventoryRequest runs one panel action. The licence is checked here for
// start only, as the MCP tool does for its own path: stop would strand a
// recording started under a licence, and what was saved stays readable.
func (ps *ProxyServer) inventoryRequest(action string, params map[string]any) (any, error) {
	b, err := ps.inventoryStore()
	if err != nil {
		return nil, err
	}
	switch action {
	case "status":
		return ps.InventoryStatus(), nil
	case "stop":
		return ps.StopInventory()
	case "discard":
		if err := ps.DiscardInventory(); err != nil {
			return nil, err
		}
		return ps.InventoryStatus(), nil
	case "list", "compare", "findings":
		return b.Request(action, params)
	case "start":
		if err := b.Authorize(); err != nil {
			return nil, err
		}
		if err := ps.StartInventory(getStringField(params, "name")); err != nil {
			return nil, err
		}
		return ps.InventoryStatus(), nil
	}
	return nil, fmt.Errorf("unknown inventory action %q (want start, stop, discard, status, list, compare or findings)", action)
}

// serveInventory serves the catalogue to the developer: pages at
// /__agnt/inventory/<name>/<file>, and /__agnt/inventory/<name>/goto?e=<id>,
// which opens the sample's page in the app and outlines it.
func (ps *ProxyServer) serveInventory(w http.ResponseWriter, r *http.Request) {
	// The catalogue describes the developer's app and names its source files.
	if !ps.httpCallerTrusted(r) {
		http.Error(w, "The UI inventory is only served to the developer's own browser.", http.StatusForbidden)
		return
	}
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	b, err := ps.inventoryStore()
	if err != nil {
		http.NotFound(w, r)
		return
	}
	name, file, ok := strings.Cut(strings.TrimPrefix(r.URL.Path, inventoryPrefix), "/")
	if name == "" {
		http.NotFound(w, r)
		return
	}
	if !ok {
		http.Redirect(w, r, inventoryPrefix+name+"/", http.StatusFound)
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Referrer-Policy", "no-referrer")
	if file == "goto" {
		id := r.URL.Query().Get("e")
		path, sel, err := b.Locate(name, id)
		if err != nil || !LocalPath(path) {
			http.Error(w, "That element's page was not recorded.", http.StatusNotFound)
			return
		}
		page, _, _ := strings.Cut(path, "#")
		ps.inventoryReveal.Store(&inventoryReveal{ID: id, Path: page, Selector: sel, expires: time.Now().Add(inventoryRevealTTL)})
		w.Header().Set("Location", path)
		w.WriteHeader(http.StatusFound)
		return
	}
	body, csp, err := b.Page(name, file)
	if err != nil {
		http.Error(w, "No such inventory page.", http.StatusNotFound)
		return
	}
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.Header().Set("Content-Security-Policy", csp)
	w.Header().Set("X-Frame-Options", "DENY")
	if r.Method == http.MethodGet {
		_, _ = w.Write(body)
	}
}

// LocalPath reports whether p is an absolute path on this origin: never
// "//host", a backslash spelling of it, or one with control characters.
func LocalPath(p string) bool {
	if !strings.HasPrefix(p, "/") || strings.HasPrefix(p, "//") || strings.ContainsRune(p, '\\') {
		return false
	}
	for _, c := range p {
		if c < 0x20 || c == 0x7f {
			return false
		}
	}
	return true
}
