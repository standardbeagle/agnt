package license

import (
	_ "embed"
	"fmt"
	"strings"
	"time"

	"github.com/hyperboloide/lk"
)

// embeddedPubKeyB32 is the base32-encoded ECDSA public key shipped in the
// binary. The matching private key is the signing key and never ships — see
// docs/design/2026-06-08-self-hosted-licensing-design.md.
//
//go:embed pubkey.b32
var embeddedPubKeyB32 string

// MaxOnlineTerm caps how long a license signed by an online key may run,
// from issued_at to expiry. The root key is not capped.
const MaxOnlineTerm = 400 * 24 * time.Hour

// TrustedKey is one public key the binary accepts licenses from.
//
// The root key (pubkey.b32) signs by hand, offline, and is uncapped. Each
// online key (online_keys.txt) belongs to the license service, which keeps
// its private half on a public server; a license it signs must expire by the
// key's NotAfter and run at most MaxOnlineTerm. A stolen online key can
// therefore mint nothing that outlives its NotAfter, even on a binary that is
// never upgraded. See docs/design/2026-12-09-license-service.md §3.
type TrustedKey struct {
	Name     string
	Pub      *lk.PublicKey
	NotAfter time.Time // zero for the root key: uncapped
	// NoTermCap lifts MaxOnlineTerm: licenses may run to NotAfter. Only the
	// dev key sets it (devkey_on.go), and only dev builds trust that key.
	NoTermCap bool
}

// capped reports whether licenses from this key are bounded (online keys).
func (k TrustedKey) capped() bool { return !k.NotAfter.IsZero() }

//go:embed online_keys.txt
var embeddedOnlineKeys string

// trustedKeys are tried in order. Defaults to root + online keys, plus the
// dev key in dev builds (devkey_on.go); tests swap
// them via SetVerifyKeyForTest / SetTrustedKeysForTest.
var trustedKeys []TrustedKey

func init() {
	k, err := lk.PublicKeyFromB32String(strings.TrimSpace(embeddedPubKeyB32))
	if err != nil {
		// A malformed embedded key is a build-time mistake, not a runtime
		// condition — fail loud so it is caught before shipping.
		panic(fmt.Sprintf("license: embedded public key is invalid: %v", err))
	}
	online, err := parseOnlineKeys(embeddedOnlineKeys)
	if err != nil {
		panic(fmt.Sprintf("license: online_keys.txt is invalid: %v", err))
	}
	trustedKeys = append(append([]TrustedKey{{Name: "root", Pub: k}}, online...), devTrustedKeys()...)
}

// parseOnlineKeys reads online_keys.txt: one "name not-after base32-pubkey"
// per line, not-after as YYYY-MM-DD (end of that day, UTC). Blank lines and
// lines starting with # are ignored.
func parseOnlineKeys(text string) ([]TrustedKey, error) {
	var keys []TrustedKey
	seen := map[string]bool{"root": true, DevKeyName: true}
	for i, line := range strings.Split(text, "\n") {
		line = strings.TrimSpace(line)
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		f := strings.Fields(line)
		if len(f) != 3 {
			return nil, fmt.Errorf("line %d: want \"name not-after pubkey\"", i+1)
		}
		if seen[f[0]] {
			return nil, fmt.Errorf("line %d: duplicate key name %q", i+1, f[0])
		}
		seen[f[0]] = true
		day, err := time.Parse("2006-01-02", f[1])
		if err != nil {
			return nil, fmt.Errorf("line %d: not-after: %w", i+1, err)
		}
		pub, err := lk.PublicKeyFromB32String(f[2])
		if err != nil {
			return nil, fmt.Errorf("line %d: public key: %w", i+1, err)
		}
		keys = append(keys, TrustedKey{Name: f[0], Pub: pub, NotAfter: day.Add(24*time.Hour - time.Nanosecond)})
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
