//go:build !agntdev

package license

import (
	"errors"
	"testing"
	"time"
)

// A release build (no agntdev tag: make release, release.yml, go install)
// must refuse a license signed with the committed dev key. This is the whole
// safety argument for committing that key.
func TestReleaseBuildRejectsDevLicense(t *testing.T) {
	if DevTrust {
		t.Fatal("premise broken: DevTrust is true without the agntdev tag")
	}
	for _, k := range trustedKeys {
		if k.Name == "dev" {
			t.Fatal("a release build trusts a key named dev")
		}
	}
	at := time.Now()
	_, key, err := ValidateKey(devLicense(t, at, at.Add(30*24*time.Hour)))
	if !errors.Is(err, ErrInvalidLicense) {
		t.Fatalf("release build accepted a dev license (verified by key %q, err %v)", key, err)
	}
}
