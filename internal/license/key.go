package license

import (
	_ "embed"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/hyperboloide/lk"
)

// embeddedPubKeyB32 holds the root public keys shipped in the binary, one per
// line. The matching private keys sign offline and never ship.
//
//go:embed pubkey.b32
var embeddedPubKeyB32 string

// rootKeyName names a root key whose line gives it no name.
const rootKeyName = "root"

// maxCertDays is the longest term a key certificate may allow a license, from
// issued_at to expiry.
const maxCertDays = 400

// TrustedKey is one public key the binary accepts licenses from.
//
// A root key (pubkey.b32) signs by hand, offline, and is not bounded. The
// license service signs with a key that a root key certified (keycert.go):
// such a license must expire by the certificate's not_after and run at most its
// max_days, so a license minted with a stolen service key ends with the
// certificate, plus the grace every license may have (DefaultGraceDays), even on
// a binary that is never upgraded.
type TrustedKey struct {
	Name     string
	Pub      *lk.PublicKey
	NotAfter time.Time     // zero for a root key: not bounded
	MaxTerm  time.Duration // zero: a license may run to NotAfter (the dev key)
	Serial   string        // the certificate's serial; empty without one
}

// root reports whether the key is a root key: it may certify others, and its
// own licenses are not bounded.
func (k TrustedKey) root() bool { return k.NotAfter.IsZero() }

// trustedKeys are the root keys, plus the dev key in dev builds
// (devkey_on.go); tests swap them via SetVerifyKeyForTest /
// SetTrustedKeysForTest.
var trustedKeys []TrustedKey

func init() {
	roots, err := parseRootKeys(embeddedPubKeyB32)
	if err != nil {
		// A malformed embedded key is a build-time mistake, not a runtime
		// condition — fail loud so it is caught before shipping.
		panic(fmt.Sprintf("license: pubkey.b32 is invalid: %v", err))
	}
	trustedKeys = append(roots, devTrustedKeys()...)
	if builtIn.notice, builtIn.keep, err = parseBuiltIn(embeddedNotice, embeddedKept); err != nil {
		panic(fmt.Sprintf("license: revoked/ is invalid: %v", err))
	}
}

// parseRootKeys reads pubkey.b32: one "[name] base32-pubkey" per line. Blank
// lines and lines starting with # are ignored.
func parseRootKeys(text string) ([]TrustedKey, error) {
	var keys []TrustedKey
	names, pubs := map[string]bool{DevKeyName: true}, map[string]bool{}
	for i, line := range strings.Split(text, "\n") {
		line = strings.TrimSpace(line)
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		f := strings.Fields(line)
		if len(f) == 1 {
			f = []string{rootKeyName, f[0]}
		}
		if len(f) != 2 || !keyNamePattern.MatchString(f[0]) {
			return nil, fmt.Errorf("line %d: want \"[name] pubkey\"", i+1)
		}
		pub, err := lk.PublicKeyFromB32String(f[1])
		if err != nil {
			return nil, fmt.Errorf("line %d: public key: %w", i+1, err)
		}
		if names[f[0]] || pubs[pub.ToB32String()] {
			return nil, fmt.Errorf("line %d: key %q is a duplicate; give each root its own name and line", i+1, f[0])
		}
		names[f[0]], pubs[pub.ToB32String()] = true, true
		keys = append(keys, TrustedKey{Name: f[0], Pub: pub})
	}
	if len(keys) == 0 {
		return nil, errors.New("no root key")
	}
	return keys, nil
}

// SetVerifyKeyForTest makes k the only trusted key, as the uncapped root, and
// returns a restore func. Test-only: production code never calls it.
func SetVerifyKeyForTest(k *lk.PublicKey) (restore func()) {
	return SetTrustedKeysForTest([]TrustedKey{{Name: "root", Pub: k}})
}

// SetTrustedKeysForTest replaces the trusted key list and returns a restore
// func. Test-only.
func SetTrustedKeysForTest(keys []TrustedKey) (restore func()) {
	prev := trustedKeys
	trustedKeys = keys
	return func() { trustedKeys = prev }
}
