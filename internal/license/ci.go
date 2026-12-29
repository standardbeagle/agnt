package license

import (
	"errors"
	"fmt"
	"slices"
	"time"
)

// A team CI key lets a build job run `agnt ci run`, which needs
// advanced_testing, on machines that keep nothing and so cannot hold a seat.
// It is an ordinary signed license whose capability is CapCIRun. It is read
// from CIKeyEnv, never installed, and never shown: a build log may be public,
// so no text here names the email, the customer or the key.

const (
	// CapCIRun is the one capability of a team CI key. Only CheckCI accepts it.
	CapCIRun Capability = "ci_run"
	// CIKeyEnv holds the team CI key in a build job.
	CIKeyEnv = "AGNT_CI_LICENSE"
)

// ErrCIKey is returned for a team CI key given to a command that installs licenses.
var ErrCIKey = errors.New("this is a team CI key, which is not installed on a machine. Store it as a secret of your CI service and give it to `agnt ci run` in " + CIKeyEnv)

// CI reports whether this is a team CI key.
func (p *Payload) CI() bool { return slices.Contains(p.Capabilities, string(CapCIRun)) }

// checkCI refuses to sign a team CI key that is also something else.
func (p *Payload) checkCI() error {
	if p.CI() && (len(p.Capabilities) != 1 || p.SeatID != "") {
		return fmt.Errorf("a team CI key has the capability %s alone, and no seat", CapCIRun)
	}
	return nil
}

// CheckCI authorizes `agnt ci run`. key is the value of CIKeyEnv and set
// whether the variable exists. A key that is set decides alone: an installed
// license would hide that the secret has expired. Without one, m must grant
// advanced_testing. The notice, when there is one, is for the build log.
func CheckCI(key string, set bool, m *Manager) (notice string, err error) {
	if !set {
		notice, err = m.Check(CapAdvancedTesting)
		if err != nil {
			return "", fmt.Errorf("%w\nIn a build job, set %s to your team CI key", err, CIKeyEnv)
		}
		return notice, nil
	}
	if key == "" {
		return "", fmt.Errorf("%s is empty. The CI service has no such secret, or did not give it to this job: most give none to a pull request from a fork", CIKeyEnv)
	}
	p, err := Validate(key)
	if err != nil {
		return "", errors.New("the team CI key in " + CIKeyEnv + " cannot be used: " + explainCI(err))
	}
	if !p.CI() {
		return "", fmt.Errorf("the license in %s is not a team CI key. A seat's license belongs to one person's machine; store the team CI key there instead", CIKeyEnv)
	}
	const replace = "Store the next one in the CI service's secret"
	switch s := Evaluate(p, now()); {
	case !s.State.serving():
		return "", fmt.Errorf("the team CI key in %s has expired. %s", CIKeyEnv, replace)
	case s.State == StateGrace:
		return fmt.Sprintf("the team CI key has expired and works for %d more day(s). %s.", s.DaysLeft, replace), nil
	case s.DaysLeft <= earlySeatDays:
		return fmt.Sprintf("the team CI key ends on %s. %s.", p.Expiry.UTC().Format(time.DateOnly), replace), nil
	}
	return "", nil
}

// explainCI is Explain for a build log: it names the kind of problem and quotes
// nothing from the key.
func explainCI(err error) string {
	var clock *ClockError
	switch {
	case errors.As(err, &clock):
		return "it was issued after what this machine's clock says. Set the clock"
	case errors.Is(err, ErrKeyRevoked):
		return "the key that signed it was withdrawn. Ask whoever gave it to you for a new one"
	case errors.Is(err, ErrFormerRoot):
		return "it was made for earlier versions of agnt. Ask whoever gave it to you for a new one"
	case errors.Is(err, ErrNewerFormat):
		return "it is signed in a way this version of agnt does not know. Use a newer agnt in the job"
	case errors.Is(err, ErrUnknownKey):
		return "no key this version of agnt trusts signed it. Copy it into the secret again in one piece, or use a newer agnt in the job"
	}
	return "it is damaged or not an agnt license. Copy it into the secret again in one piece"
}
