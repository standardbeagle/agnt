package license

import (
	"encoding/json"
	"errors"
	"fmt"
	"regexp"
	"strings"
	"time"

	"github.com/hyperboloide/lk"
)

// State is the serving state of a stored license.
type State int

const (
	// StateMissing means no license blob is stored.
	StateMissing State = iota
	// StateInvalid means a blob is stored but failed signature/parse.
	StateInvalid
	// StateValid means the license is signed and within its paid term.
	StateValid
	// StateGrace means past Expiry but within the license's grace
	// (Payload.ServesUntil) — Pro still serves, with a warning.
	StateGrace
	// StateExpired means past Expiry and any grace — Pro blocks.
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

// ErrUnknownKey is wrapped by ErrInvalidLicense errors when no key this version
// trusts, directly or through a certificate, signed the license.
var ErrUnknownKey = errors.New("no key this version of agnt trusts signed it")

// errNotALicense is the error for a text that cannot be decoded.
var errNotALicense = errors.New("the text cannot be decoded")

// maxLicenseText bounds a license's text. One with a certificate and a
// revocation notice is a few thousand characters.
const maxLicenseText = 32 << 10

// Validate verifies a license blob against the trusted keys and decodes its
// payload. A tampered, wrong-key, or malformed blob, or one that breaks the
// bounds of the key that signed it, yields ErrInvalidLicense (wrapped). The
// blob is the base32 string handed to the customer.
func Validate(blob string) (*Payload, error) {
	p, _, err := ValidateKey(blob)
	return p, err
}

// ValidateKey is Validate that also names the key that signed the blob: a root
// key's name, or the name in the certificate.
func ValidateKey(blob string) (*Payload, string, error) {
	p, k, err := verify(blob, loadRevocations())
	if err != nil {
		return nil, "", err
	}
	return p, k.Name, nil
}

// verify is ValidateKey against what is known of revoked keys. The error wraps
// ErrInvalidLicense.
func verify(blob string, known revocations) (*Payload, TrustedKey, error) {
	p, k, err := verifySigned(blob)
	if err == nil {
		err = known.check(blob, p, k)
	}
	if err != nil {
		return nil, TrustedKey{}, errors.Join(ErrInvalidLicense, err)
	}
	return p, k, nil
}

// verifySigned checks everything but revocation: the signature, the
// certificate, and the bounds of the key.
func verifySigned(blob string) (*Payload, TrustedKey, error) {
	p, k, err := openLicense(blob)
	if err != nil {
		return nil, TrustedKey{}, err
	}
	if err := p.checkGrace(); err != nil {
		return nil, TrustedKey{}, err
	}
	if !k.root() {
		if err := checkBounds(k, p); err != nil {
			return nil, TrustedKey{}, err
		}
	}
	return p, k, nil
}

// openLicense returns the payload of a license whose signature holds, and the
// key that signed it.
func openLicense(blob string) (*Payload, TrustedKey, error) {
	var none TrustedKey
	blob = strings.TrimSpace(blob)
	if len(blob) > maxLicenseText {
		return nil, none, fmt.Errorf("license is longer than %d characters", maxLicenseText)
	}
	lic, err := lk.LicenseFromB32String(blob)
	if err != nil {
		// Not the decoder's own words: they quote what the text holds, and nobody
		// signed that.
		return nil, none, errNotALicense
	}
	if lic.R == nil || lic.S == nil {
		return nil, none, errors.New("license has no signature")
	}
	k, err := signer(lic)
	if err != nil {
		return nil, none, err
	}
	p, err := unmarshalPayload(lic.Data)
	if err != nil {
		return nil, none, err
	}
	return p, k, nil
}

// seatPattern is what a seat id may look like before anything vouches for it: it
// ends up in commands the user is told to type.
var seatPattern = regexp.MustCompile(`^[A-Za-z0-9_-]{1,64}$`)

// claimedSeat returns the seat a license names, whether or not it verifies: to
// find this machine's own record of that seat, and for nothing else.
func claimedSeat(blob string) string {
	if len(blob) > maxLicenseText {
		return ""
	}
	lic, err := lk.LicenseFromB32String(strings.TrimSpace(blob))
	if err != nil {
		return ""
	}
	var p struct {
		SeatID string `json:"seat_id"`
	}
	if json.Unmarshal(lic.Data, &p) != nil || !seatPattern.MatchString(p.SeatID) {
		return ""
	}
	return p.SeatID
}

// signer returns the key whose signature the license carries: a trusted key, or
// the one its certificate vouches for. Until that signature holds, the payload
// is read for nothing but the certificate.
func signer(lic *lk.License) (TrustedKey, error) {
	for _, k := range trustedKeys {
		if ok, err := lic.Verify(k.Pub); err == nil && ok {
			return k, nil
		}
	}
	var claimed struct {
		KeyCert string `json:"key_cert"`
	}
	if err := json.Unmarshal(lic.Data, &claimed); err != nil || claimed.KeyCert == "" {
		if ok, err := lic.Verify(formerRoot); err == nil && ok {
			return TrustedKey{}, ErrFormerRoot // named, not trusted
		}
		return TrustedKey{}, ErrUnknownKey
	}
	k, err := verifyKeyCert(claimed.KeyCert)
	if err != nil {
		return TrustedKey{}, err
	}
	if ok, err := lic.Verify(k.Pub); err != nil || !ok {
		return TrustedKey{}, errors.New("the signature is not from the key its certificate names")
	}
	return k, nil
}

// checkBounds enforces a key's bounds on a license it signed: the license must
// say when it was issued (not more than a day ahead of the clock), expire after
// that, by the key's NotAfter, and run at most its MaxTerm.
func checkBounds(k TrustedKey, p *Payload) error {
	switch {
	case p.IssuedAt.IsZero():
		return fmt.Errorf("license from key %s has no issued_at", k.Name)
	case p.Expiry.IsZero() || !p.Expiry.After(p.IssuedAt):
		return fmt.Errorf("license from key %s does not expire after it was issued", k.Name)
	case p.IssuedAt.After(now().Add(maxIssuedAhead)):
		return &ClockError{Issued: p.IssuedAt, Now: now()}
	case p.Expiry.After(k.NotAfter):
		return fmt.Errorf("license from key %s expires %s, after the key's limit %s",
			k.Name, p.Expiry.UTC().Format(time.DateOnly), k.NotAfter.UTC().Format(time.DateOnly))
	case k.MaxTerm > 0 && p.Expiry.Sub(p.IssuedAt) > k.MaxTerm:
		return fmt.Errorf("license from key %s runs longer than %d days", k.Name, int(k.MaxTerm.Hours()/24))
	}
	return nil
}

// fromFuture reports whether a license with a certificate was issued more than
// a day after now. A hand-issued one is not held to that.
func (p *Payload) fromFuture() bool {
	return p != nil && p.KeyCert != "" && p.IssuedAt.After(now().Add(maxIssuedAhead))
}

// maxIssuedAhead tolerates clock skew between the service and this machine.
const maxIssuedAhead = 24 * time.Hour

// Status is the evaluated view of a license at a point in time.
type Status struct {
	State    State
	Payload  *Payload // nil when State is Missing or Invalid
	Problem  error    // why the license does not verify, when State is Invalid
	DaysLeft int      // days until block: to Expiry when Valid, to grace-end when Grace; 0 otherwise
}

// Evaluate computes serving state from a payload and the current time. A nil
// payload is StateMissing. Clock is trusted (good-faith compliance only).
func Evaluate(p *Payload, now time.Time) Status {
	if p == nil {
		return Status{State: StateMissing}
	}
	graceEnd := p.ServesUntil()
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
