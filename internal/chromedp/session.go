package chromedp

import (
	"context"
	"fmt"
	"runtime"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/chromedp/chromedp"
)

// State represents the automation session state.
type State uint32

const (
	StateIdle State = iota
	StateStarting
	StateRunning
	StateStopping
	StateStopped
	StateFailed
)

func (s State) String() string {
	switch s {
	case StateIdle:
		return "idle"
	case StateStarting:
		return "starting"
	case StateRunning:
		return "running"
	case StateStopping:
		return "stopping"
	case StateStopped:
		return "stopped"
	case StateFailed:
		return "failed"
	default:
		return "unknown"
	}
}

// SessionConfig holds automation session configuration.
type SessionConfig struct {
	ExtraFlags map[string]string // Additional Chrome process flags, without leading dashes.
	ID         string            // Session instance ID
	URL        string            // Initial URL to navigate to
	Headless   bool              // Run in headless mode (default: true)
	ProxyURL   string            // Proxy server URL (required for agnt integration)
	Path       string            // Project path for session scoping
	WindowSize string            // Window size as "width,height" (default: "1920,1080")
	Timeout    time.Duration     // Default action timeout (default: 30s)
	// NoSandbox launches Chrome with --no-sandbox. Off unless a caller sets
	// it from an explicit opt-in: it exists for hosts where Chrome's sandbox
	// cannot start at all (Ubuntu 23.10+ with AppArmor restricting
	// unprivileged user namespaces, Chrome as root in a CI container).
	NoSandbox bool
	// ExecPath is the Chrome or Chromium binary to launch; empty lets
	// chromedp find one on PATH.
	ExecPath string
	// DisableFeatures names Chrome features to turn off (--disable-features).
	// Empty adds no flag, so a browsing session behaves as the user's Chrome.
	DisableFeatures []string
	// UserDataDir is the Chrome profile directory to launch with; empty lets
	// chromedp make a temporary one. A caller that needs a profile setting
	// (a Default/Preferences file written before launch) passes its own and
	// removes it after Stop.
	UserDataDir string
}

// SessionInfo contains information about an automation session.
type SessionInfo struct {
	ID        string `json:"id"`
	State     string `json:"state"`
	URL       string `json:"url,omitempty"`
	Headless  bool   `json:"headless"`
	ProxyURL  string `json:"proxy_url,omitempty"`
	Path      string `json:"path,omitempty"`
	StartedAt string `json:"started_at,omitempty"`
	Error     string `json:"error,omitempty"`
}

// AutomationSession represents a chromedp-controlled browser session.
// It wraps chromedp contexts with atomic state management for safe
// concurrent access.
type AutomationSession struct {
	config SessionConfig
	state  atomic.Uint32

	// chromedp contexts
	allocCtx    context.Context
	allocCancel context.CancelFunc
	taskCtx     context.Context
	taskCancel  context.CancelFunc

	// Completion signaling
	done chan struct{}

	// Error handling
	err   error
	errMu sync.RWMutex

	// Timestamps
	startedAt atomic.Pointer[time.Time]

	// startCancel cancels the startup navigation while Start is still running
	// it. Stop reads it from another goroutine (a session in Starting has no
	// other handle Stop may touch), hence the atomic pointer. Nil outside the
	// navigation.
	startCancel atomic.Pointer[context.CancelFunc]

	// launch and navigate are the two browser-touching steps of Start. They
	// default to the chromedp calls and are replaceable in tests so the
	// startup timeout and the Stop-during-Starting handoff can be exercised
	// without spawning Chrome.
	launch   func(ctx context.Context) error
	navigate func(ctx context.Context, url string) error
}

// NewSession creates a new automation session with the given configuration.
func NewSession(config SessionConfig) *AutomationSession {
	// Apply defaults
	if config.WindowSize == "" {
		config.WindowSize = "1920,1080"
	}
	if config.Timeout == 0 {
		config.Timeout = 30 * time.Second
	}

	return &AutomationSession{
		config: config,
		done:   make(chan struct{}),
		launch: func(ctx context.Context) error {
			return chromedp.Run(ctx)
		},
		navigate: func(ctx context.Context, url string) error {
			return chromedp.Run(ctx, chromedp.Navigate(url))
		},
	}
}

// Start initializes the chromedp session with the allocator configured
// to route through the agnt proxy.
func (s *AutomationSession) Start(ctx context.Context) error {
	if !s.compareAndSwapState(StateIdle, StateStarting) {
		return fmt.Errorf("session already started")
	}

	// Parse window size
	width, height := 1920, 1080
	if s.config.WindowSize != "" {
		if _, err := fmt.Sscanf(s.config.WindowSize, "%d,%d", &width, &height); err != nil {
			// Use defaults if parsing fails
			width, height = 1920, 1080
		}
	}

	// Build allocator options
	opts := s.buildAllocatorOpts(width, height)

	// Create allocator context
	s.allocCtx, s.allocCancel = chromedp.NewExecAllocator(ctx, opts...)

	// Create browser context with timeout
	s.taskCtx, s.taskCancel = chromedp.NewContext(s.allocCtx,
		chromedp.WithLogf(func(format string, args ...interface{}) {
			// Suppress chromedp logs for cleaner output
			// Could be made configurable in the future
		}),
	)

	// Start the browser by running a minimal task. This step runs on taskCtx
	// itself, never a derived deadline context: chromedp ties the browser
	// process to the context of the Run that allocates it, so a timeout
	// context here would kill the browser the moment it was released. The
	// launch is bounded by chromedp's own websocket-URL read timeout.
	if err := s.launch(s.taskCtx); err != nil {
		s.setState(StateFailed)
		s.setError(fmt.Errorf("failed to start chromedp session: %w", err))
		s.cleanup()
		close(s.done)
		return s.Error()
	}

	// Navigate to initial URL if specified. Bounded by the session's action
	// timeout and cancellable by Stop: navigation waits for the page's load
	// event, and a page that never finishes loading would otherwise hold
	// Start — and the session's slot, in a state Stop could not end — forever.
	if s.config.URL != "" && s.State() == StateStarting {
		navCtx, navCancel := context.WithTimeout(s.taskCtx, s.config.Timeout)
		s.startCancel.Store(&navCancel)
		// Stop may have claimed Starting→Stopping before the cancel was
		// published; it found nothing to cancel, so honour it here.
		if s.State() != StateStarting {
			navCancel()
		}
		err := s.navigate(navCtx, s.config.URL)
		timedOut := navCtx.Err() == context.DeadlineExceeded
		s.startCancel.Store(nil)
		navCancel()

		if err != nil && s.State() == StateStarting {
			s.setState(StateFailed)
			if timedOut {
				s.setError(fmt.Errorf("failed to navigate to %s: page did not finish loading within %s: %w",
					s.config.URL, s.config.Timeout, err))
			} else {
				s.setError(fmt.Errorf("failed to navigate to %s: %w", s.config.URL, err))
			}
			s.cleanup()
			close(s.done)
			return s.Error()
		}
		// err != nil with the state no longer Starting means Stop cancelled
		// the navigation; the CAS below takes the stopped-during-startup path.
	}

	// Publish Running with a CAS, not a store: Stop may have claimed
	// Starting→Stopping while the browser was launching. The CAS pair also
	// gives Stop happens-before visibility of the cancel fields written
	// above, so Stop's cleanup never observes them nil.
	if !s.compareAndSwapState(StateStarting, StateRunning) {
		// Stop won the race during startup — we own cleanup on this path
		// because Stop never touches cancel fields from Starting.
		s.cleanup()
		s.setState(StateStopped)
		close(s.done)
		return fmt.Errorf("session stopped during startup")
	}

	// Record start time
	now := time.Now()
	s.startedAt.Store(&now)

	// Monitor for context cancellation
	go func() {
		defer close(s.done)
		<-s.taskCtx.Done()
		if s.State() == StateRunning {
			// Context was cancelled externally
			s.setState(StateStopped)
		}
	}()

	return nil
}

// Stop gracefully stops the automation session.
func (s *AutomationSession) Stop(ctx context.Context) error {
	state := s.State()
	if state == StateStopped || state == StateFailed || state == StateIdle {
		return nil // Already stopped
	}

	if s.compareAndSwapState(StateRunning, StateStopping) {
		// The Running CAS pairs with Start's Starting→Running CAS, so the
		// cancel fields are guaranteed visible here.
		s.cleanup()
	} else if s.compareAndSwapState(StateStarting, StateStopping) {
		// Start is still launching the browser and owns its cancel fields;
		// it will observe Stopping, clean up, and close done itself. The one
		// thing Stop does reach for is the startup navigation's cancel, so a
		// page that never finishes loading cannot make the session
		// unstoppable.
		if cancel := s.startCancel.Load(); cancel != nil {
			(*cancel)()
		}
	} else {
		return nil // Already stopping or stopped
	}

	// Wait for done or context timeout
	select {
	case <-s.done:
	case <-ctx.Done():
		return ctx.Err()
	}

	s.setState(StateStopped)
	return nil
}

// cleanup releases chromedp resources.
func (s *AutomationSession) cleanup() {
	if s.taskCancel != nil {
		s.taskCancel()
	}
	if s.allocCancel != nil {
		s.allocCancel()
	}
}

// Run executes chromedp actions within the session.
// Returns error if session is not running.
func (s *AutomationSession) Run(actions ...chromedp.Action) error {
	if s.State() != StateRunning {
		return fmt.Errorf("session not running (state: %s)", s.State())
	}

	ctx, cancel := context.WithTimeout(s.taskCtx, s.config.Timeout)
	defer cancel()

	return chromedp.Run(ctx, actions...)
}

// RunWithTimeout executes chromedp actions with a custom timeout.
func (s *AutomationSession) RunWithTimeout(timeout time.Duration, actions ...chromedp.Action) error {
	if s.State() != StateRunning {
		return fmt.Errorf("session not running (state: %s)", s.State())
	}

	ctx, cancel := context.WithTimeout(s.taskCtx, timeout)
	defer cancel()

	return chromedp.Run(ctx, actions...)
}

// Context returns the chromedp task context for advanced usage.
// Returns nil if session is not running.
func (s *AutomationSession) Context() context.Context {
	if s.State() != StateRunning {
		return nil
	}
	return s.taskCtx
}

// State returns the current session state.
func (s *AutomationSession) State() State {
	return State(s.state.Load())
}

// ID returns the session ID.
func (s *AutomationSession) ID() string {
	return s.config.ID
}

// Path returns the project path for this session.
func (s *AutomationSession) Path() string {
	return s.config.Path
}

// Error returns the last error if any.
func (s *AutomationSession) Error() error {
	s.errMu.RLock()
	defer s.errMu.RUnlock()
	return s.err
}

// Done returns a channel that's closed when the session exits.
func (s *AutomationSession) Done() <-chan struct{} {
	return s.done
}

// Info returns information about the session.
func (s *AutomationSession) Info() SessionInfo {
	info := SessionInfo{
		ID:       s.config.ID,
		State:    s.State().String(),
		URL:      s.config.URL,
		Headless: s.config.Headless,
		ProxyURL: s.config.ProxyURL,
		Path:     s.config.Path,
	}

	if startedAt := s.startedAt.Load(); startedAt != nil {
		info.StartedAt = startedAt.Format(time.RFC3339)
	}

	s.errMu.RLock()
	if s.err != nil {
		info.Error = s.err.Error()
	}
	s.errMu.RUnlock()

	return info
}

// Config returns the session configuration.
func (s *AutomationSession) Config() SessionConfig {
	return s.config
}

// buildAllocatorOpts constructs the ExecAllocator options for a session.
// Extracted for testability.
func (s *AutomationSession) buildAllocatorOpts(width, height int) []chromedp.ExecAllocatorOption {
	opts := []chromedp.ExecAllocatorOption{
		chromedp.NoFirstRun,
		chromedp.NoDefaultBrowserCheck,
		chromedp.DisableGPU,
		chromedp.WindowSize(width, height),

		// Disable features that interfere with automation
		chromedp.Flag("disable-background-networking", true),
		chromedp.Flag("disable-default-apps", true),
		chromedp.Flag("disable-extensions", true),
		chromedp.Flag("disable-sync", true),
		chromedp.Flag("disable-dev-shm-usage", true), // Docker/container support

		// Prevent OS credential/keyring popups that freeze headless sessions
		chromedp.Flag("password-store", "basic"),
	}

	if runtime.GOOS == "darwin" {
		opts = append(opts, chromedp.Flag("use-mock-keychain", true))
	}

	if s.config.Headless {
		opts = append(opts, chromedp.Headless)
	}

	if s.config.NoSandbox {
		opts = append(opts, chromedp.NoSandbox)
	}

	if s.config.ExecPath != "" {
		opts = append(opts, chromedp.ExecPath(s.config.ExecPath))
	}

	if len(s.config.DisableFeatures) > 0 {
		opts = append(opts, chromedp.Flag("disable-features", strings.Join(s.config.DisableFeatures, ",")))
	}

	for name, value := range s.config.ExtraFlags {
		opts = append(opts, chromedp.Flag(name, value))
	}
	if s.config.UserDataDir != "" {
		opts = append(opts, chromedp.UserDataDir(s.config.UserDataDir))
	}

	// ProxyURL is not a Chrome --proxy-server: agnt's proxy is a reverse proxy,
	// and a browser-wide forward proxy would send every external request to the
	// app backend. Traffic goes through it by navigating to its URL.

	return opts
}

func (s *AutomationSession) setState(state State) {
	s.state.Store(uint32(state))
}

// CompareAndSwapState atomically compares and swaps the session state.
// Returns true if the swap was successful.
func (s *AutomationSession) CompareAndSwapState(old, new State) bool {
	return s.compareAndSwapState(old, new)
}

func (s *AutomationSession) compareAndSwapState(old, new State) bool {
	return s.state.CompareAndSwap(uint32(old), uint32(new))
}

func (s *AutomationSession) setError(err error) {
	s.errMu.Lock()
	s.err = err
	s.errMu.Unlock()
}
