package crawlsafe

import "fmt"

type State string

const (
	StatePreflight State = "preflight"
	Guarded        State = "guarded"
	Verifying      State = "verifying"
	Breakable      State = "breakable"
	Stopping       State = "stopping"
	Done           State = "done"
)

type Action int

const (
	ReadConfig Action = iota
	BrowserSafeMethod
	BrowserOtherMethod
	Hooks
	MockMutate
	MockReset
	PersonaSignIn
	RunScript
	// Narrow exceptions. A general method or hook grant would also
	// authorize non-canary navigation or seeding.
	CanaryGET
	ResetHook
)

func Allowed(s State, a Action) bool {
	switch s {
	case StatePreflight:
		return a == ReadConfig
	case Guarded:
		return a == BrowserSafeMethod
	case Verifying:
		return a == CanaryGET || a == MockReset
	case Breakable:
		switch a {
		case BrowserSafeMethod, BrowserOtherMethod, Hooks, MockMutate, MockReset, PersonaSignIn, RunScript, CanaryGET, ResetHook:
			return true
		}
	case Stopping:
		return a == ResetHook || a == MockReset
	}
	return false
}

const ResidualRisk = "- server-to-server calls to services that are **not** declared providers;\n- credentials the app reads from places other than its env and `.env*` files, such as a secrets manager or a config file;\n- a database that is not disposable."

type Report struct {
	State        State
	Results      []Result
	Pins         Pins
	ResidualRisk string
}

// Transition records a legal edge. The risk disclosure survives shutdown.
func (r *Report) Transition(next State) error {
	switch {
	case r.State == StatePreflight && (next == Guarded || next == Verifying):
	case r.State == Verifying && (next == Guarded || next == Breakable):
	case r.State == Breakable && next == Stopping:
	case (r.State == Stopping || r.State == Guarded || r.State == Verifying) && next == Done:
	default:
		return fmt.Errorf("invalid crawl transition %s to %s", r.State, next)
	}
	r.State = next
	if next == Breakable {
		r.ResidualRisk = ResidualRisk
	}
	if next == Guarded {
		r.ResidualRisk = "a GET handler that writes on the server"
	}
	return nil
}
