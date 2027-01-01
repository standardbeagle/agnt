package tunnel

import (
	"context"
	"errors"
	"fmt"
	"sync/atomic"

	"github.com/standardbeagle/agnt/internal/lifecycle"
)

var (
	// ErrTunnelExists is returned when trying to create a tunnel with an existing ID.
	ErrTunnelExists = errors.New("tunnel already exists")
	// ErrTunnelNotFound is returned when a tunnel ID is not found.
	ErrTunnelNotFound = errors.New("tunnel not found")
	// ErrTunnelAmbiguous is returned when a fuzzy lookup matches multiple tunnels.
	ErrTunnelAmbiguous = errors.New("tunnel ID is ambiguous - multiple matches")
)

// Manager manages tunnel instances.
type Manager struct {
	tunnels      *lifecycle.Registry[*Tunnel, TunnelInfo]
	active       atomic.Int32
	shuttingDown atomic.Bool
}

// NewManager creates a new tunnel manager.
func NewManager() *Manager {
	return &Manager{
		tunnels: lifecycle.NewRegistry(lifecycle.Options[*Tunnel]{
			NotFound:   ErrTunnelNotFound,
			Ambiguous:  ErrTunnelAmbiguous,
			AwaitStops: true,
		}),
	}
}

// Start starts a tunnel for the given proxy.
func (m *Manager) Start(ctx context.Context, id string, config Config) (*Tunnel, error) {
	if m.shuttingDown.Load() {
		return nil, fmt.Errorf("tunnel manager is shutting down")
	}

	// Check if tunnel already exists
	if _, loaded := m.tunnels.Load(id); loaded {
		return nil, ErrTunnelExists
	}

	// Ensure ID is set in config
	config.ID = id

	tunnel := New(config)

	// Store before starting to prevent race. The entry is listed (its Info
	// reports it starting) from here on, so it is counted from here on too:
	// List and ActiveCount must agree during startup.
	if _, loaded := m.tunnels.LoadOrStore(id, tunnel); loaded {
		return nil, ErrTunnelExists
	}
	m.active.Add(1)

	// Re-check after the store: a Shutdown that set the flag between the entry
	// check and the store may have swept the registry already and missed this
	// tunnel, which would then start and outlive the shutdown.
	if m.shuttingDown.Load() {
		m.retire(tunnel)
		return nil, fmt.Errorf("tunnel manager is shutting down")
	}

	if err := tunnel.Start(ctx); err != nil {
		m.retire(tunnel)
		return nil, err
	}

	// Clean up when tunnel exits. Retire this tunnel's own entry only.
	go func() {
		<-tunnel.Done()
		m.retire(tunnel)
	}()

	return tunnel, nil
}

// retire removes t's own registry entry, never a same-id replacement, and
// uncounts it. Whichever caller deletes the entry uncounts it, so the count
// drops exactly once however many paths retire the same tunnel.
func (m *Manager) retire(t *Tunnel) {
	if m.tunnels.CompareAndDelete(t.ID(), t) {
		m.active.Add(-1)
	}
}

// StopExact stops exactly t and, once its process is gone, retires t's own
// registry entry before returning, so a caller that reports the stop (or
// retries the same id) never finds the stopped tunnel still listed. A tunnel
// that cannot be stopped stays registered and the error is returned.
func (m *Manager) StopExact(ctx context.Context, t *Tunnel) error {
	if err := t.Stop(ctx); err != nil {
		return err
	}
	m.retire(t)
	return nil
}

// Stop stops the tunnel registered under id and retires that entry before it
// returns (see StopExact).
func (m *Manager) Stop(ctx context.Context, id string) error {
	value, ok := m.tunnels.Load(id)
	if !ok {
		return ErrTunnelNotFound
	}

	return m.StopExact(ctx, value.(*Tunnel))
}

// Get returns a tunnel by ID with fuzzy matching support.
// First tries exact match, then looks for tunnels where the ID contains
// the search string as a component (for compound IDs).
func (m *Manager) Get(id string) (*Tunnel, error) {
	return m.GetWithPathFilter(id, "")
}

// GetWithPathFilter retrieves a tunnel by ID with fuzzy matching, filtered by path.
// If pathFilter is non-empty, only tunnels with matching Path are considered for fuzzy lookup.
// Exact matches are always returned regardless of path filter.
func (m *Manager) GetWithPathFilter(id, pathFilter string) (*Tunnel, error) {
	return m.tunnels.Find(id, pathFilter)
}

// List returns information about all tunnels.
func (m *Manager) List() []TunnelInfo {
	return m.tunnels.List("")
}

// ListByPath returns tunnels filtered by project path.
// If pathFilter is empty, returns all tunnels.
func (m *Manager) ListByPath(pathFilter string) []TunnelInfo {
	return m.tunnels.List(pathFilter)
}

// StopByProjectPath stops all tunnels for a specific project path.
// This is used for session-scoped cleanup when a client disconnects.
// Returns the list of stopped tunnel IDs.
func (m *Manager) StopByProjectPath(ctx context.Context, projectPath string) ([]string, error) {
	return m.tunnels.StopByProjectPath(ctx, projectPath, m.StopExact)
}

// ActiveCount returns the number of active tunnels.
func (m *Manager) ActiveCount() int {
	return int(m.active.Load())
}

// StopAll stops all running tunnels.
// Unlike Shutdown, this does NOT set shuttingDown flag, allowing new tunnels
// to be started afterward. This is used for cleanup when the last client disconnects.
func (m *Manager) StopAll(ctx context.Context) error {
	_, err := m.tunnels.StopAll(ctx, m.StopExact)
	return err
}

// Shutdown stops all tunnels.
func (m *Manager) Shutdown(ctx context.Context) error {
	m.shuttingDown.Store(true)
	return m.tunnels.Shutdown(ctx, m.StopExact)
}
