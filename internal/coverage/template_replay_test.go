// An external test package: replaytest imports the proxy, which imports the
// design library, which imports coverage, so an in-package test may not.
package coverage_test

import (
	"testing"

	"github.com/standardbeagle/agnt/internal/coverage"
	"github.com/standardbeagle/agnt/internal/replaytest"
)

// TestTemplate_AgreesWithReplay: wherever replaytest templates a segment to
// :id, so does the coverage normaliser. Replay's JWT form (:jwt) is an id
// here; a dashed slug of words ("post-2024-roundup") is a route here and an
// id to replay. That one difference is recorded in the P1.4 addendum.
func TestTemplate_AgreesWithReplay(t *testing.T) {
	for _, p := range []string{
		"/orders/17", "/o/123e4567-e89b-12d3-a456-426614174000", "/x/a1b2c3d4e5",
		"/c/cmxhexhxv001toth0dwgijga1", "/u/64b7f0c2e1a9d3f4b5c6d7e8", "/settings", "/v2/oauth2",
	} {
		if got, want := coverage.Template(p), replaytest.TemplatePath(p); got != want {
			t.Errorf("Template(%q) = %q, replay %q", p, got, want)
		}
	}
}
