package daemon

import (
	"context"
	"errors"
	"fmt"

	"github.com/standardbeagle/agnt/internal/config"
	"github.com/standardbeagle/agnt/internal/debug"
	"github.com/standardbeagle/agnt/internal/platform"
)

var errPortCleanupDeclined = errors.New("port cleanup declined")

func (d *Daemon) ownsPortHolders(processID string, pids []int) bool {
	want := d.launchMarker(processID)
	for _, pid := range pids {
		if marker, ok := platform.ProcessEnv(pid, launchMarkerEnv); !ok || marker != want {
			return false
		}
	}
	return true
}

// launchPortOps applies policy only after the guard has excluded protected
// listeners. Under WSL, Windows PIDs are outside the local kill's reach.
func (d *Daemon) launchPortOps(ctx context.Context, projectPath, processID string, port int) portKillOps {
	ops := hostPortKillOps(d.hub.ProcessManager())
	// KillProcessByPort would rediscover listeners after the policy check.
	ops.exact = true
	ops.refuse = func(linux, windows []int) error {
		if !windowsPIDsAreLocal {
			windows = nil
		}
		holders := append(linux, windows...)
		if len(holders) == 0 || d.ownsPortHolders(processID, holders) {
			return nil
		}
		name := stripProcessPrefix(processID)
		if cfg, err := d.loadExecutionConfig(ctx, projectPath); err == nil && cfg != nil {
			switch cfg.EffectivePortConflictPolicy() {
			case "auto-kill":
				return nil
			case "skip":
				d.portKillDeclined.Store(processID, struct{}{})
				return errPortCleanupDeclined
			}
		}
		details := formatPortHolders(describeHolderPIDs(ctx, linux, windows), holders)
		msg := fmt.Sprintf(`Port %d is held by
%s
agnt cannot show that it started this for %q, so it stopped nothing and did not start the script.
Ask the user what to do. To stop the program, run proc {action: "cleanup_port", port: %d}, then start the script again. Or use another port, or set port-conflict "auto-kill" or "skip" in .agnt.kdl and have the user run agnt allow.`, port, details, name, port)
		// PROC RESTART and auto-restart bypass StartScript's error logging.
		d.recordStartupEntry(processID, name, "error", "port_held", msg, port)
		return &StartupError{ProcessID: processID, Port: port, ErrorType: "port_held", Message: msg}
	}
	return ops
}

func (d *Daemon) recordPortDecline(processID string, port int) string {
	msg := fmt.Sprintf("port %d is already in use. Port cleanup was declined, so the holders were left running.", port)
	d.recordStartupEntry(processID, stripProcessPrefix(processID), "warning", "port_cleanup_declined", msg, port)
	return msg
}

// checkLaunchPorts returns whether cleanup must also be skipped on a bind failure.
func (d *Daemon) checkLaunchPorts(ctx context.Context, projectPath, processID string, expectedPorts []int) (bool, *StartupError) {
	_, killDeclined := d.portKillDeclined.Load(processID)
	if !killDeclined && len(expectedPorts) > 1 {
		// A refusal on a later port must leave earlier listeners alone.
		// Each kill below still checks a fresh scan.
		for _, port := range expectedPorts {
			if port <= 0 {
				continue
			}
			_, _, err := d.launchPortOps(ctx, projectPath, processID, port).check(ctx, port)
			if refusal, ok := err.(*StartupError); ok {
				return false, refusal
			}
			if err == errPortCleanupDeclined {
				killDeclined = true
				break
			}
		}
	}

	for _, port := range expectedPorts {
		if killDeclined {
			linux, windows := config.FindPIDsByPortTagged(ctx, port)
			if len(linux)+len(windows) > 0 {
				d.recordPortDecline(processID, port)
			}
			continue
		}
		killedPIDs, err := d.preflightPortCleanup(ctx, projectPath, processID, port)
		if refusal, ok := err.(*StartupError); ok {
			return false, refusal
		}
		switch {
		case err == errPortCleanupDeclined:
			killDeclined = true
			d.recordPortDecline(processID, port)
		case err != nil:
			debug.Warn("daemon", "Pre-flight cleanup failed for port %d: %v", port, err)
			d.recordStartupEntry(processID, "", "warning", "port_cleanup_failed",
				fmt.Sprintf("pre-flight cleanup failed for port %d: %v", port, err), port)
		case len(killedPIDs) > 0:
			debug.Info("daemon", "Cleaned up port %d before starting %s", port, processID)
			d.recordStartupEntry(processID, stripProcessPrefix(processID), "info", "port_cleanup",
				fmt.Sprintf("killed %d process(es) on port %d", len(killedPIDs), port), port)
		}
	}
	return killDeclined, nil
}
