//go:build agntdev

package license

import (
	_ "embed"
	"fmt"
	"strings"
	"time"

	"github.com/hyperboloide/lk"
)

// Dev builds (make build / make install-local, tag agntdev) also trust the
// dev key. Its private half is committed in scripts/dev-license/ on purpose:
// dev licenses are disposable, minted and torn down by scripts on every dev
// machine. Release builds (make release, .github/workflows/release.yml, go
// install) are built without the tag and never trust it, so a dev license
// unlocks nothing in a shipped binary. TestReleaseBuildRejectsDevLicense
// pins that.
//
//go:embed dev_pubkey.b32
var embeddedDevPubKeyB32 string

// DevKeyName names the dev key in license status and errors.
const DevKeyName = "dev"

// devKeyNotAfter is the last day a dev license can run to. Dev licenses
// have no MaxOnlineTerm: the fleet's dev builds stay unlocked for good
// (scripts/dev-license.sh setup --forever), and anyone with a dev build can
// mint one from the committed key anyway, so a term cap protects nothing.
var devKeyNotAfter = time.Date(2099, 12, 31, 23, 59, 59, 0, time.UTC)

// DevTrust reports whether this binary trusts the dev key.
const DevTrust = true

// devTrustedKeys returns the dev key for key.go's init to append.
func devTrustedKeys() []TrustedKey {
	k, err := lk.PublicKeyFromB32String(strings.TrimSpace(embeddedDevPubKeyB32))
	if err != nil {
		panic(fmt.Sprintf("license: dev_pubkey.b32 is invalid: %v", err))
	}
	return []TrustedKey{{Name: DevKeyName, Pub: k, NotAfter: devKeyNotAfter, NoTermCap: true}}
}
