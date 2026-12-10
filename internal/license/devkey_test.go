package license

import (
	"os"
	"strings"
	"testing"
	"time"

	"github.com/hyperboloide/lk"
)

// devSigningKey reads the committed dev private key (scripts/dev-license).
func devSigningKey(t *testing.T) string {
	t.Helper()
	b, err := os.ReadFile("../../scripts/dev-license/dev-signing-key.b32")
	if err != nil {
		t.Fatalf("read dev signing key: %v", err)
	}
	return strings.TrimSpace(string(b))
}

func devLicense(t *testing.T, issued, expiry time.Time) string {
	t.Helper()
	blob, err := Mint(devSigningKey(t), &Payload{Email: "dev@agnt.local", Plan: "dev", IssuedAt: issued, Expiry: expiry,
		Capabilities: []string{string(CapAdvancedTesting)}})
	if err != nil {
		t.Fatalf("Mint: %v", err)
	}
	return blob
}

// The committed dev private key and dev_pubkey.b32 must be a pair, or every
// dev license the scripts mint is refused even by dev builds.
func TestDevKeyPairMatches(t *testing.T) {
	priv, err := lk.PrivateKeyFromB32String(devSigningKey(t))
	if err != nil {
		t.Fatalf("dev signing key: %v", err)
	}
	got := priv.GetPublicKey().ToB32String()
	b, err := os.ReadFile("dev_pubkey.b32")
	if err != nil {
		t.Fatal(err)
	}
	if got != strings.TrimSpace(string(b)) {
		t.Fatal("scripts/dev-license/dev-signing-key.b32 does not match internal/license/dev_pubkey.b32")
	}
}

// The dev key must never be the root key or an online key, or a release
// build would trust what the repo publishes.
func TestDevKeyIsNotAShippedKey(t *testing.T) {
	b, err := os.ReadFile("dev_pubkey.b32")
	if err != nil {
		t.Fatal(err)
	}
	dev := strings.TrimSpace(string(b))
	if dev == strings.TrimSpace(embeddedPubKeyB32) {
		t.Fatal("dev_pubkey.b32 is the root public key")
	}
	if strings.Contains(embeddedOnlineKeys, dev) {
		t.Fatal("dev_pubkey.b32 is listed in online_keys.txt")
	}
}
