package proxy

import (
	"context"
	"errors"
	"net/http"
	"time"

	"github.com/standardbeagle/agnt/internal/secaudit"
)

var _ secaudit.PageExecutor = (*SecAuditPageExecutor)(nil)

// SecAuditPage returns the page sender for the security baseline: it runs one
// generated script in this proxy's trusted page over ExecuteJavaScript, which
// sends only to trusted connections and accepts the answer only from one of
// them. The script is one same-origin fetch built by secaudit.PageTransport,
// so the browser attaches the app's cookies and Go never sees them.
func (ps *ProxyServer) SecAuditPage() *SecAuditPageExecutor {
	return &SecAuditPageExecutor{ps: ps}
}

// SecAuditPageExecutor implements secaudit.PageExecutor.
type SecAuditPageExecutor struct{ ps *ProxyServer }

// ExecInPage runs script in a trusted page and waits for its result, giving
// up when ctx ends.
func (e *SecAuditPageExecutor) ExecInPage(ctx context.Context, script string) (string, error) {
	id, ch, err := e.ps.ExecuteJavaScript(script)
	if err != nil {
		return "", err
	}
	select {
	case <-ctx.Done():
		e.ps.CancelExecution(id)
		return "", ctx.Err()
	case r, ok := <-ch:
		if !ok || r == nil {
			return "", errors.New("the page did not answer")
		}
		if r.Error != "" {
			return "", errors.New(r.Error)
		}
		return r.Result, nil
	}
}

// isSecurityProbe reports whether r carries the label of this proxy's running
// security probe.
func (ps *ProxyServer) isSecurityProbe(r *http.Request) bool {
	return secaudit.IsProbeLabel(ps.ID, r.Header.Get(secaudit.ProbeLabelHeader))
}

// LastAppRequestAt is when the proxy last forwarded a request that was neither
// agnt's own nor the security probe's. The daemon uses it to tell whether
// server output during a probe could have come from real traffic.
func (ps *ProxyServer) LastAppRequestAt() time.Time {
	n := ps.lastAppRequest.Load()
	if n == 0 {
		return time.Time{}
	}
	return time.Unix(0, n)
}
