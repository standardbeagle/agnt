package mocks

import (
	"errors"
	"fmt"
	"slices"
	"strconv"
	"strings"
	"time"
)

// The mocks share one clock, Set.Now: real time plus whatever was added to it.
// A provider that has work due later (a subscription renewal, a payment retry,
// a trial ending) puts it in its service's schedule with Server.plan. Nothing
// in the schedule runs on its own: the advance_time event moves the clock and
// runs every job that falls due on the way, oldest first, with the clock
// pinned to the job's own time while it runs, so the objects and webhooks it
// makes carry that time. Playbooks run due work with pass (moveClock). Set.advance
// only changes the offset.
//
// A timeline other than "" is a clock of a provider's own, frozen until the
// provider advances it: a Stripe test clock is one (stripe_clock.go). Its jobs
// run only when that clock is advanced.

// job is work a provider has scheduled.
type job struct {
	at    int64  // unix seconds
	owner string // customer whose work can move to another timeline
	seq   int
	line  string
	name  string
	run   func()
}

// maxJobs bounds a service's schedule. Planning past it is refused, loudly:
// a job dropped silently would be a renewal that never happens.
var maxJobs = 20000

var maxDue = maxJobs

// maxAdvance is the furthest advance_time moves the shared clock in one step.
const maxAdvance = 5 * 366 * 24 * time.Hour

// errScheduleFull is plan's answer when the schedule is full.
var errScheduleFull = errors.New("agnt mock: the schedule is full; reset the mocks")

// plan schedules f at the unix time at on a timeline. The caller holds
// srv.mu, and f runs under it.
func (srv *Server) plan(line string, at int64, name string, f func()) error {
	if len(srv.jobs) >= maxJobs {
		return errScheduleFull
	}
	srv.jobSeq++
	srv.jobs = append(srv.jobs, &job{at: at, seq: srv.jobSeq, line: line, name: name, run: f})
	return nil
}

// next is the earliest job on a timeline due by to, or nil.
func (srv *Server) next(line string, to int64) *job {
	var best *job
	for _, j := range srv.jobs {
		if j.line == line && j.at <= to && (best == nil || j.at < best.at || j.at == best.at && j.seq < best.seq) {
			best = j
		}
	}
	return best
}

// runDue runs every job on a timeline due by to, in time order. A job may
// plan more; one due by to runs in this pass too. pin sets the timeline's time
// while a job runs. The caller holds srv.mu. It returns what ran, as
// "<RFC3339> <name>", and whether the run hit the cap.
func (srv *Server) runDue(line string, to int64, pin func(int64)) ([]string, bool) {
	var ran []string
	for n := 0; ; n++ {
		j := srv.next(line, to)
		if j == nil {
			return ran, false
		}
		if n >= maxDue {
			// Jobs that keep planning jobs due at once would never end.
			ran = append(ran, "stopped: more than "+strconv.Itoa(maxDue)+" jobs fell due in one advance")
			return ran, true
		}
		srv.jobs = slices.DeleteFunc(srv.jobs, func(x *job) bool { return x == j })
		pin(j.at)
		j.run()
		ran = append(ran, time.Unix(j.at, 0).UTC().Format(time.RFC3339)+" "+j.name)
	}
}

// dropLine forgets a timeline's jobs (a Stripe test clock was deleted).
func (srv *Server) dropLine(line string) {
	srv.jobs = slices.DeleteFunc(srv.jobs, func(j *job) bool { return j.line == line })
}

// pending lists a timeline's jobs, oldest first: what will happen when its
// clock moves.
func (srv *Server) pending(line string) []string {
	js := slices.Clone(srv.jobs)
	slices.SortFunc(js, func(a, b *job) int {
		if a.at != b.at {
			return int(a.at - b.at)
		}
		return a.seq - b.seq
	})
	var out []string
	for _, j := range js {
		if j.line == line {
			out = append(out, time.Unix(j.at, 0).UTC().Format(time.RFC3339)+" "+j.name)
		}
	}
	return out
}

var errAdvanceLimit = fmt.Errorf("by is at most %s (five years) in one step", maxAdvance)

// parseBy reads advance_time's by: seconds as a number, or a duration such as
// "36h", "3d" or "1d12h".
func parseBy(v any) (time.Duration, error) {
	switch x := v.(type) {
	case float64:
		if x > maxAdvance.Seconds() {
			return 0, errAdvanceLimit
		}
		if x <= 0 || x != float64(int64(x)) {
			return 0, errors.New("by is a whole number of seconds above 0, or a duration such as 36h or 3d")
		}
		return time.Duration(int64(x)) * time.Second, nil
	case string:
		t := strings.TrimSpace(x)
		var days int64
		if i := strings.IndexByte(t, 'd'); i > 0 {
			n, err := strconv.ParseInt(t[:i], 10, 64)
			if err != nil || n < 0 {
				return 0, fmt.Errorf("by %q is not a duration such as 36h, 3d or 1d12h", x)
			}
			if n > int64(maxAdvance/(24*time.Hour)) {
				return 0, errAdvanceLimit
			}
			days, t = n, t[i+1:]
		}
		var rest time.Duration
		if t != "" {
			d, err := time.ParseDuration(t)
			if err != nil || d < 0 {
				return 0, fmt.Errorf("by %q is not a duration such as 36h, 3d or 1d12h", x)
			}
			rest = d
		}
		if rest > maxAdvance-time.Duration(days)*24*time.Hour {
			return 0, errAdvanceLimit
		}
		d := time.Duration(days)*24*time.Hour + rest
		if d <= 0 {
			return 0, errors.New("by must move the clock forward")
		}
		return d, nil
	}
	return 0, errors.New("by is required: seconds as a number, or a duration such as 36h or 3d")
}

// advanceTime is the advance_time event: the shared clock moves forward by
// params.by, and every service's scheduled work that falls due on the way
// runs, oldest first. The mocks share one clock, so every service moves, not
// only the one named.
func (s *Set) advanceTime(params map[string]any) (any, error) {
	return s.advanceTimeFor("", params)
}

func (s *Set) advanceTimeFor(owner string, params map[string]any) (any, error) {
	if err := s.beginMutation(owner); err != nil {
		return nil, err
	}
	defer s.leaseMu.RUnlock()
	if !s.advanced() {
		return nil, fmt.Errorf("advance_time %s", proGate)
	}
	if s.State().Running != "" {
		return nil, errors.New("a playbook is running and moves the clock itself")
	}
	d, err := parseBy(params["by"])
	if err != nil {
		return nil, err
	}
	from, to, ran, err := s.moveClock(d)
	s.changed()
	if err != nil {
		return nil, err
	}
	out := map[string]any{"from": from.UTC().Format(time.RFC3339), "now": to.UTC().Format(time.RFC3339), "ran": ran,
		"note": "the mocks share one clock, so every service moved. Scheduled work runs on advance_time and playbook steps that call pass"}
	return out, nil
}

// moveClock moves the shared clock forward by d and runs every service's work
// that falls due on the way. A playbook uses it directly.
func (s *Set) moveClock(d time.Duration) (from, to time.Time, ran map[string][]string, err error) {
	s.moveMu.Lock()
	defer s.moveMu.Unlock()
	s.mu.Lock()
	from = time.Now().Add(s.offset)
	s.pin = from
	s.mu.Unlock()
	to = from.Add(d)
	ran = map[string][]string{}
	last := from
	for n := 0; ; n++ {
		srv, j := s.nextShared(to.Unix())
		if j == nil {
			break
		}
		if n >= maxDue {
			srv.mu.Unlock()
			to = last
			err = fmt.Errorf("agnt mock: stopped at %s after %d scheduled jobs; the remaining work did not run", to.UTC().Format(time.RFC3339), n)
			break
		}
		if at := time.Unix(j.at, 0); at.After(last) {
			last = at
		}
		s.mu.Lock()
		s.pin = last
		s.mu.Unlock()
		srv.jobs = slices.DeleteFunc(srv.jobs, func(x *job) bool { return x == j })
		j.run()
		name := srv.cfg.Name
		ran[name] = append(ran[name], last.UTC().Format(time.RFC3339)+" "+j.name)
		srv.mu.Unlock()
	}
	s.mu.Lock()
	s.pin = time.Time{}
	if err != nil {
		// Time spent processing jobs must not carry the clock past the stop.
		s.offset = to.Sub(time.Now())
	} else {
		s.offset += d
	}
	s.mu.Unlock()
	return
}

// nextShared takes a consistent view of all schedules in service order.
// Only the winning service stays locked for the callback.
func (s *Set) nextShared(to int64) (*Server, *job) {
	var winner *Server
	var best *job
	for _, name := range s.order {
		srv := s.servers[name]
		srv.mu.Lock()
		if j := srv.next("", to); j != nil && (best == nil || j.at < best.at) {
			winner, best = srv, j
		}
	}
	for _, name := range s.order {
		if srv := s.servers[name]; srv != winner {
			srv.mu.Unlock()
		}
	}
	return winner, best
}
