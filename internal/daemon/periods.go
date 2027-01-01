package daemon

import (
	"time"

	"github.com/standardbeagle/agnt/internal/overlay"
)

// periods is how often the daemon looks at what sends no event, and how long
// it gives what should take a moment. A zero field is the shipped value;
// NewForTest shortens them, so that a test does not wait out a whole period.
type periods struct {
	urlScan      time.Duration // process output, for a server's URL
	socketCheck  time.Duration // the daemon's own socket file
	idleCheck    time.Duration // idle exit
	swallowSweep time.Duration // chaos faults nobody showed
	crashCheck   time.Duration // output of a process in its startup watch
	starting     time.Duration // a process in its spawn window, before a stop gives up
	autoRestart  time.Duration // before the first automatic restart of a crashed script
	alertBatch   time.Duration // process alerts, where .agnt.kdl does not say
}

func (p periods) withDefaults(idleExit time.Duration) periods {
	def := func(d *time.Duration, v time.Duration) {
		if *d == 0 {
			*d = v
		}
	}
	def(&p.urlScan, DefaultURLTrackerConfig().ScanInterval)
	def(&p.socketCheck, 5*time.Second)
	def(&p.idleCheck, idleCheckInterval(idleExit))
	def(&p.swallowSweep, 500*time.Millisecond)
	def(&p.crashCheck, 100*time.Millisecond)
	def(&p.starting, 5*time.Second)
	def(&p.autoRestart, DefaultAutoRestartConfig().RestartDelay)
	def(&p.alertBatch, overlay.DefaultBatchWindow)
	return p
}
