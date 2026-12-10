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

// Dev licenses are capped like online-key licenses: at most 400 days.
func TestDevBuildCapsDevLicenseTerm(t *testing.T) {
	at := time.Now()
	_, _, err := ValidateKey(devLicense(t, at, at.Add(401*24*time.Hour)))
	if !errors.Is(err, ErrInvalidLicense) {
		t.Fatalf("a 401-day dev license was accepted: %v", err)
	}
}
