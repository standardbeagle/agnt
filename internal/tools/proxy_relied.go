package tools

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"strings"
	"sync"

	goclient "github.com/standardbeagle/go-cli-server/client"

	"github.com/standardbeagle/agnt/internal/daemonclient"
	"github.com/standardbeagle/agnt/internal/debug"
)

// reliedProxies are the proxies this MCP server started for its agent, which
// the agent holds the addresses of. After the daemon restarts or is replaced
// the daemon restores them, but one can still be gone (it could not be
// restored, or was reaped before this client came back): the agent is told,
// rather than finding out from a dead address (models/tla/DaemonProtocol.tla,
// TellOnReconnect).
type reliedProxies struct {
	mu     sync.Mutex
	ids    map[string]bool
	lost   []string // told once, on the next proxy tool result
	notify func(ctx context.Context, message string)
}

func (r *reliedProxies) add(id string) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.ids == nil {
		r.ids = map[string]bool{}
	}
	r.ids[id] = true
}

func (r *reliedProxies) remove(id string) {
	r.mu.Lock()
	defer r.mu.Unlock()
	delete(r.ids, id)
}

func (r *reliedProxies) list() []string {
	r.mu.Lock()
	defer r.mu.Unlock()
	ids := make([]string, 0, len(r.ids))
	for id := range r.ids {
		ids = append(ids, id)
	}
	slices.Sort(ids)
	return ids
}

// takeLost returns the proxies found gone since the last call, and forgets them.
func (r *reliedProxies) takeLost() []string {
	r.mu.Lock()
	defer r.mu.Unlock()
	lost := r.lost
	r.lost = nil
	return lost
}

// check asks the daemon about every relied proxy. One the daemon answers not
// found is lost: it is no longer relied on, the agent is notified at once when
// a notifier is set, and the next proxy tool result names it.
func (r *reliedProxies) check(ctx context.Context, status func(id string) error) []string {
	var lost []string
	for _, id := range r.list() {
		err := status(id)
		if err == nil {
			continue
		}
		if !isNotFound(err) {
			// The daemon could not say; ask again on the next reconnect.
			debug.Log("daemon-tools", "relied proxy %s: status unknown after reconnect: %v", id, err)
			continue
		}
		lost = append(lost, id)
	}
	if len(lost) == 0 {
		return nil
	}
	r.mu.Lock()
	for _, id := range lost {
		delete(r.ids, id)
	}
	r.lost = append(r.lost, lost...)
	notify := r.notify
	r.mu.Unlock()
	if notify != nil {
		notify(ctx, lostProxiesMessage(lost))
	}
	return lost
}

func lostProxiesMessage(ids []string) string {
	return fmt.Sprintf("agnt: the daemon restarted and proxy %s this session started did not come back; its address no longer answers. Start it again with proxy {action: start} if you still need it",
		strings.Join(ids, ", "))
}

// isNotFound reports whether a daemon reply is a not-found refusal.
func isNotFound(err error) bool {
	return errors.Is(err, goclient.ErrServerError) && strings.Contains(err.Error(), "[not_found]")
}

// SetLossNotifier sets how the agent is told, as it happens, that a proxy it
// relied on is gone (the MCP server sends it as a log notification).
func (dt *DaemonTools) SetLossNotifier(fn func(ctx context.Context, message string)) {
	dt.relied.mu.Lock()
	defer dt.relied.mu.Unlock()
	dt.relied.notify = fn
}

// checkReliedProxies runs on a connection the ResilientClient just
// re-established (reattach), after the session is registered again.
func (dt *DaemonTools) checkReliedProxies(client *daemonclient.Client) {
	dt.relied.check(context.Background(), func(id string) error {
		_, err := client.ProxyStatus(id)
		return err
	})
}
