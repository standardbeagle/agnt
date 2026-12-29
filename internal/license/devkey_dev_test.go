//go:build agntdev

package license

import (
	"errors"
	"testing"
	"time"
)

func TestDevBuildAcceptsDevLicense(t *testing.T) {
	if !DevTrust {
		t.Fatal("premise broken: DevTrust is false with the agntdev tag")
	}
	at := time.Now()
	p, key, err := ValidateKey(devLicense(t, at, at.Add(90*24*time.Hour)))
	if err != nil {
		t.Fatalf("dev build refused a dev license: %v", err)
	}
	if key != "dev" || p.Plan != "dev" {
		t.Fatalf("verified by %q with plan %q, want dev/dev", key, p.Plan)
	}
}

// Dev licenses have no 400-day term cap: they run to the dev key's limit,
// and no further.
func TestDevBuildDevLicenseRunsToKeyLimit(t *testing.T) {
	at := time.Now()
	if _, _, err := ValidateKey(devLicense(t, at, devKeyNotAfter)); err != nil {
		t.Fatalf("a dev license to %s was refused: %v", devKeyNotAfter.Format(time.DateOnly), err)
	}
	_, _, err := ValidateKey(devLicense(t, at, devKeyNotAfter.Add(24*time.Hour)))
	if !errors.Is(err, ErrInvalidLicense) {
		t.Fatalf("a dev license past the key's limit was accepted: %v", err)
	}
}

// The term cap still holds for a certified key.
func TestCertifiedKeyTermCapUnchanged(t *testing.T) {
	k := TrustedKey{Name: "online-x", NotAfter: time.Now().Add(1000 * 24 * time.Hour), MaxTerm: maxCertDays * 24 * time.Hour}
	at := time.Now()
	p := &Payload{IssuedAt: at, Expiry: at.Add(401 * 24 * time.Hour)}
	if err := checkBounds(k, p); err == nil {
		t.Fatal("a 401-day license from a certified key passed the cap")
	}
}
