package browser

import (
	"context"
	"errors"
	"fmt"
	"sync/atomic"

	"github.com/standardbeagle/agnt/internal/browserexit"
	"github.com/standardbeagle/agnt/internal/lifecycle"
)

var (
	// ErrBrowserExists is returned when trying to create a browser with an existing ID.
	ErrBrowserExists = errors.New("browser already exists")
	// ErrBrowserNotFound is returned when a browser ID is not found.
	ErrBrowserNotFound = errors.New("browser not found")
	// ErrBrowserAmbiguous is returned when a fuzzy lookup matches multiple browsers.
	ErrBrowserAmbiguous = errors.New("browser ID is ambiguous - multiple matches")
)

// Manager manages browser instances.
type Manager struct {
	browsers     *lifecycle.Registry[*Browser, Info]
	active       atomic.Int32
	totalStarted atomic.Int64
	shuttingDown atomic.Bool

	// ended holds browsers that exited without a requested stop, keyed by id,
	// for browserexit.DefaultTombstoneTTL (at most DefaultTombstoneMax). Read
	// by Get/GetWithPathFilter, List and ListByPath, so BROWSER STATUS and
	// LIST — user-visible — report "crashed: …" instead of "not found".
	// Retired by Stop (dismissal), a new Start under the same id, the
	// project's teardown (StopByProjectPath) and StopAll.
	ended *browserexit.Tombstones[*Browser]

	// onUnexpectedExit is called once for every browser that exits without a
	// requested stop, after its entry has moved to ended.
	onUnexpectedExit atomic.Pointer[func(*Browser)]
}

// NewManager creates a new browser manager.
func NewManager() *Manager {
	ended := browserexit.NewTombstones[*Browser](browserexit.DefaultTombstoneTTL, browserexit.DefaultTombstoneMax)
	return &Manager{
		browsers: lifecycle.NewRegistry(lifecycle.Options[*Browser]{
			NotFound:  ErrBrowserNotFound,
			Ambiguous: ErrBrowserAmbiguous,
			Ended:     ended,
		}),
		ended: ended,
	}
}

// OnUnexpectedExit registers fn to be called for each browser that exits
// without a requested stop (a crash, or the process quitting on its own).
// b.Exit() describes how it ended. fn runs on the browser's reaper goroutine
// and must not block.
func (m *Manager) OnUnexpectedExit(fn func(b *Browser)) {
	m.onUnexpectedExit.Store(&fn)
}

// Start starts a browser with the given configuration.
func (m *Manager) Start(ctx context.Context, id string, config Config) (*Browser, error) {
	if m.shuttingDown.Load() {
		return nil, fmt.Errorf("browser manager is shutting down")
	}

	// Check if browser already exists
	if _, loaded := m.browsers.Load(id); loaded {
		return nil, ErrBrowserExists
	}

	// Ensure ID is set in config
	config.ID = id

	browser := New(config)

	// Store before starting to prevent race. The entry is listed from here
	// on, so it is counted from here on too: List and ActiveCount must agree
	// during startup.
	if _, loaded := m.browsers.LoadOrStore(id, browser); loaded {
		return nil, ErrBrowserExists
	}
	m.active.Add(1)

	if err := browser.Start(ctx); err != nil {
		m.browsers.CompareAndDelete(id, browser)
		m.active.Add(-1)
		return nil, err
	}

	m.totalStarted.Add(1)
	// A new browser under this id replaces the record of an earlier one.
	m.ended.Delete(id)

	// Clean up when browser exits. Retire this browser's own entry only. One
	// that ended on its own is recorded in ended first, so there is no moment
	// at which STATUS finds nothing.
	go func() {
		<-browser.Done()
		unexpected := browser.Exit() != nil
		if unexpected {
			m.ended.Put(id, browser)
		}
		m.browsers.CompareAndDelete(id, browser)
		m.active.Add(-1)
		if unexpected {
			if fn := m.onUnexpectedExit.Load(); fn != nil {
				(*fn)(browser)
			}
		}
	}()

	return browser, nil
}

// Stop stops a browser by ID. Stopping a browser that already ended on its
// own dismisses its exit record.
func (m *Manager) Stop(ctx context.Context, id string) error {
	value, ok := m.browsers.Load(id)
	if !ok {
		if b, ok := m.ended.Get(id); ok {
			m.ended.CompareAndDelete(id, b)
			return nil
		}
		return ErrBrowserNotFound
	}

	browser := value.(*Browser)
	return browser.Stop(ctx)
}

// Get returns a browser by ID with fuzzy matching support.
// First tries exact match, then looks for browsers where the ID contains
// the search string as a component (for compound IDs).
func (m *Manager) Get(id string) (*Browser, error) {
	return m.GetWithPathFilter(id, "")
}

// GetWithPathFilter retrieves a browser by ID with fuzzy matching, filtered by path.
// If pathFilter is non-empty, only browsers with matching Path are considered for fuzzy lookup.
// Exact matches are always returned regardless of path filter.
func (m *Manager) GetWithPathFilter(id, pathFilter string) (*Browser, error) {
	return m.browsers.Find(id, pathFilter)
}

// List returns information about all browsers, including those that ended on
// their own and are still on record.
func (m *Manager) List() []Info {
	return m.browsers.List("")
}

// ListByPath returns browsers filtered by project path.
// If pathFilter is empty, returns all browsers.
func (m *Manager) ListByPath(pathFilter string) []Info {
	return m.browsers.List(pathFilter)
}

// StopByProjectPath stops all browsers for a specific project path.
// This is used for session-scoped cleanup when a client disconnects.
// Returns the list of stopped browser IDs.
func (m *Manager) StopByProjectPath(ctx context.Context, projectPath string) ([]string, error) {
	return m.browsers.StopByProjectPath(ctx, projectPath, func(ctx context.Context, b *Browser) error {
		return m.Stop(ctx, b.ID())
	})
}

// ActiveCount returns the number of active browsers.
func (m *Manager) ActiveCount() int {
	return int(m.active.Load())
}

// TotalStarted returns the total number of browsers started.
func (m *Manager) TotalStarted() int64 {
	return m.totalStarted.Load()
}

// StopAll stops all running browsers.
// Unlike Shutdown, this does NOT set shuttingDown flag, allowing new browsers
// to be started afterward. This is used for cleanup when the last client disconnects.
func (m *Manager) StopAll(ctx context.Context) ([]string, error) {
	return m.browsers.StopAll(ctx, func(ctx context.Context, b *Browser) error {
		if err := b.Stop(ctx); err != nil {
			return err
		}
		// Wait for the browser's done channel to ensure cleanup goroutine
		// has decremented the active count before we return
		select {
		case <-b.Done():
		case <-ctx.Done():
		}
		return nil
	})
}

// Shutdown stops all browsers.
func (m *Manager) Shutdown(ctx context.Context) error {
	m.shuttingDown.Store(true)
	return m.browsers.Shutdown(ctx, func(ctx context.Context, b *Browser) error { return b.Stop(ctx) })
}
