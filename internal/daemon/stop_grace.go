package daemon

import (
	"context"
	"time"

	"github.com/standardbeagle/agnt/internal/config"
	"github.com/standardbeagle/go-cli-server/process"
)

// stopSlack is the time a stop has beyond the configured grace: for the kill of
// a process that ignored SIGTERM (ProcessManager gives that 5s), and for the
// bookkeeping after it.
const stopSlack = 10 * time.Second

// stopGrace is how long a managed program has between SIGTERM and SIGKILL
// (settings.graceful-timeout).
func (d *Daemon) stopGrace() time.Duration {
	if grace := d.config.ProcessConfig.GracefulTimeout; grace > 0 {
		return grace
	}
	return config.DefaultGracefulTimeout
}

// stopContext bounds a step that stops managed programs. ProcessManager kills
// at once when its context ends, so the bound is always past the grace, and
// neither the caller's shorter deadline nor its going away (a client that
// disconnects) cuts the grace short.
func (d *Daemon) stopContext(ctx context.Context) (context.Context, context.CancelFunc) {
	return context.WithTimeout(context.WithoutCancel(ctx), d.stopGrace()+stopSlack)
}

// stopPolitely is stopManaged in production: SIGTERM, the configured grace,
// then SIGKILL. A ctx that is over before the stop begins asks for the kill
// alone; that is how PROC STOP force says it.
func (d *Daemon) stopPolitely(ctx context.Context, proc *process.ManagedProcess) error {
	pm := d.hub.ProcessManager()
	if ctx.Err() != nil {
		return pm.StopProcess(ctx, proc)
	}
	stopCtx, cancel := d.stopContext(ctx)
	defer cancel()
	return pm.StopProcess(stopCtx, proc)
}
