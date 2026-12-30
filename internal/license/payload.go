// Package license implements offline, self-hosted license validation for
// agnt Pro features. Licenses are hyperboloide/lk blobs: an ECDSA (P-384)
// signature over a JSON [Payload]. The signing private key never ships; the
// binary embeds only the public key (see key.go) and validates fully offline.
package license

import (
	"encoding/json"
	"fmt"
	"time"
)

// Payload is the JSON document carried inside a signed license blob. It is the
// single source of truth for who a license is for, when it expires, and which
// Pro capabilities it grants. The signing server (Stripe webhook → issue.Mint)
// builds this from the customer record; the client only ever reads it.
type Payload struct {
	// Email identifies the licensee. Informational only — not an auth boundary.
	Email string `json:"email"`

	// CustomerID is the upstream (Stripe) customer reference, for support and
	// re-issue. Informational only.
	CustomerID string `json:"customer_id,omitempty"`

	// Plan is a human label for the tier (e.g. "team", "enterprise").
	Plan string `json:"plan,omitempty"`

	// IssuedAt records when the license was minted (UTC).
	IssuedAt time.Time `json:"issued_at"`

	// Expiry is when the paid term ends (UTC). After this, the license enters
	// the grace window (see Grace) before Pro features hard-block.
	Expiry time.Time `json:"expiry"`

	// GraceDays is how many whole days past Expiry Pro keeps working, 0 to
	// DefaultGraceDays; 0 means none. Absent means DefaultGraceDays, or none
	// for a trial. A license with any other value is invalid.
	GraceDays *int `json:"grace_days,omitempty"`

	// Capabilities lists the Pro capability keys this license grants. A Check
	// for a capability not present here fails even on a fully valid license.
	Capabilities []string `json:"capabilities,omitempty"`

	// TeamID and SeatID name the license service's team and seat this license
	// was issued to; `agnt license refresh` asks for that seat again. Empty on
	// hand-issued licenses. Older binaries ignore both fields.
	TeamID string `json:"team_id,omitempty"`
	SeatID string `json:"seat_id,omitempty"`

	// KeyID names the key that signed the license, for support. It is never
	// trusted: ValidateKey reports which embedded key actually verified it.
	KeyID string `json:"key_id,omitempty"`

	// KeyCert is the root's certificate for the key that signed the license
	// (keycert.go). Empty when a root key signed it.
	KeyCert string `json:"key_cert,omitempty"`

	// Revocations is the newest revocation notice, and Keep the hashes of this
	// seat's older licenses that keep working (revocation.go). Both are kept
	// raw: a wrong one is ignored and never makes the license invalid.
	Revocations json.RawMessage `json:"revocations,omitempty"`
	Keep        json.RawMessage `json:"keep,omitempty"`
}

// Grants reports whether the payload authorizes the given capability. A team CI
// key grants nothing else, whatever else it lists.
func (p *Payload) Grants(cap Capability) bool {
	if p.CI() {
		return cap == CapCIRun
	}
	for _, c := range p.Capabilities {
		if c == string(cap) {
			return true
		}
	}
	return false
}

// PlanTrial is the plan name the license service gives a free trial.
const PlanTrial = "trial"

// Trial reports whether this is a free trial's license.
func (p *Payload) Trial() bool { return p.Plan == PlanTrial }

// DefaultGraceDays is the grace of a license that does not state its own, and
// the most a license can state.
const DefaultGraceDays = 14

// graceDays is the license's grace in days.
func (p *Payload) graceDays() int {
	switch {
	case p.GraceDays != nil:
		return *p.GraceDays
	case p.Trial():
		return 0
	}
	return DefaultGraceDays
}

// ServesUntil is when Pro stops for this license: its expiry plus its grace.
func (p *Payload) ServesUntil() time.Time {
	return p.Expiry.Add(time.Duration(p.graceDays()) * 24 * time.Hour)
}

// checkGrace refuses a stated grace outside 0 to DefaultGraceDays.
func (p *Payload) checkGrace() error {
	if p.GraceDays != nil && (*p.GraceDays < 0 || *p.GraceDays > DefaultGraceDays) {
		return fmt.Errorf("license states %d days of grace; 0 to %d are possible", *p.GraceDays, DefaultGraceDays)
	}
	return nil
}

// marshal encodes the payload to the JSON bytes signed by lk.
func (p *Payload) marshal() ([]byte, error) {
	return json.Marshal(p)
}

// unmarshalPayload decodes the JSON bytes carried in a license blob.
func unmarshalPayload(b []byte) (*Payload, error) {
	var p Payload
	if err := json.Unmarshal(b, &p); err != nil {
		return nil, err
	}
	return &p, nil
}
