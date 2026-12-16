package license

import (
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/hyperboloide/lk"
)

// GracePeriod is how long Pro features keep working past Expiry before they
// hard-block. Warnings surface throughout the window.
const GracePeriod = 14 * 24 * time.Hour

// State is the serving state of a stored license.
type State int

const (
	// StateMissing means no license blob is stored.
	StateMissing State = iota
	// StateInvalid means a blob is stored but failed signature/parse.
	StateInvalid
	// StateValid means the license is signed and within its paid term.
	StateValid
	// StateGrace means past Expiry but within GracePeriod — Pro still serves,
	// with a warning.
	StateGrace
	// StateExpired means past Expiry + GracePeriod — Pro blocks.
	StateExpired
)

func (s State) String() string {
	switch s {
	case StateMissing:
		return "missing"
	case StateInvalid:
		return "invalid"
	case StateValid:
		return "valid"
	case StateGrace:
		return "grace"
	case StateExpired:
		return "expired"
	default:
		return "unknown"
	}
}

// serving reports whether Pro features may run in this state.
func (s State) serving() bool { return s == StateValid || s == StateGrace }

// ErrInvalidLicense is returned by Validate when a blob fails verification.
var ErrInvalidLicense = errors.New("license: signature verification failed")

// Validate verifies a license blob against the trusted keys and decodes its
// payload. A tampered, wrong-key, or malformed blob, or one from an online key
// that breaks that key's cap, yields ErrInvalidLicense (wrapped). The blob is
// the base32 string handed to the customer.
func Validate(blob string) (*Payload, error) {
	p, _, err := ValidateKey(blob)
	return p, err
}

// ValidateKey is Validate that also names the trusted key that verified the
// blob ("root" or an online key's name).
func ValidateKey(blob string) (*Payload, string, error) {
	lic, err := lk.LicenseFromB32String(strings.TrimSpace(blob))
	if err != nil {
		return nil, "", errors.Join(ErrInvalidLicense, err)
	}
	if lic.R == nil || lic.S == nil {
		return nil, "", ErrInvalidLicense
	}
	for _, k := range trustedKeys {
		ok, err := lic.Verify(k.Pub)
		if err != nil || !ok {
			continue
		}
		payload, err := unmarshalPayload(lic.Data)
		if err != nil {
			return nil, "", errors.Join(ErrInvalidLicense, err)
		}
		if k.capped() {
			if err := checkOnlineCap(k, payload); err != nil {
				return nil, "", errors.Join(ErrInvalidLicense, err)
			}
		}
		return payload, k.Name, nil
	}
	return nil, "", ErrInvalidLicense
}

// checkOnlineCap enforces the bounds on a license signed by an online key
// (docs/design/2026-12-09-license-service.md §3): it must say when it was
// issued (not more than a day ahead of the clock), expire after that, by the
// key's NotAfter, and run at most MaxOnlineTerm unless the key lifts that
// (the dev key).
func checkOnlineCap(k TrustedKey, p *Payload) error {
	switch {
	case p.IssuedAt.IsZero():
		return fmt.Errorf("license from key %s has no issued_at", k.Name)
	case p.Expiry.IsZero() || !p.Expiry.After(p.IssuedAt):
		return fmt.Errorf("license from key %s does not expire after it was issued", k.Name)
	case p.IssuedAt.After(now().Add(maxIssuedAhead)):
		return fmt.Errorf("license from key %s is issued in the future (%s)", k.Name, p.IssuedAt.UTC().Format(time.RFC3339))
	case p.Expiry.After(k.NotAfter):
		return fmt.Errorf("license from key %s expires %s, after the key's limit %s",
			k.Name, p.Expiry.UTC().Format(time.DateOnly), k.NotAfter.UTC().Format(time.DateOnly))
	case !k.NoTermCap && p.Expiry.Sub(p.IssuedAt) > MaxOnlineTerm:
		return fmt.Errorf("license from key %s runs longer than %d days", k.Name, int(MaxOnlineTerm.Hours()/24))
	}
	return nil
}

// maxIssuedAhead tolerates clock skew between the service and this machine.
const maxIssuedAhead = 24 * time.Hour

// Status is the evaluated view of a license at a point in time.
type Status struct {
	State    State
	Payload  *Payload // nil when State is Missing or Invalid
	DaysLeft int      // days until block: to Expiry when Valid, to grace-end when Grace; 0 otherwise
}

// Evaluate computes serving state from a payload and the current time. A nil
// payload is StateMissing. Clock is trusted (good-faith compliance only).
func Evaluate(p *Payload, now time.Time) Status {
	if p == nil {
		return Status{State: StateMissing}
	}
	graceEnd := p.Expiry.Add(GracePeriod)
	switch {
	case now.Before(p.Expiry):
		return Status{State: StateValid, Payload: p, DaysLeft: daysBetween(now, p.Expiry)}
	case now.Before(graceEnd):
		return Status{State: StateGrace, Payload: p, DaysLeft: daysBetween(now, graceEnd)}
	default:
		return Status{State: StateExpired, Payload: p}
	}
}

// daysBetween returns whole days from now until t, rounded up, never negative.
func daysBetween(now, t time.Time) int {
	d := t.Sub(now)
	if d <= 0 {
		return 0
	}
	days := int(d / (24 * time.Hour))
	if d%(24*time.Hour) != 0 {
		days++
	}
	return days
}
