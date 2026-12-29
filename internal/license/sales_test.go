package license

import (
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"os"
	"testing"
)

// oldRootSHA256 is the hash of the root public key every release before the new root
// trusts (its base32 text). Licenses are sold under a new root only.
const oldRootSHA256 = "befb97e6ec8a58eab90c62c8745490be4ac18d3a7e38ccbd7ebb68e80113f8e3"

// sellingRootProblem says why a build with these roots must not go on sale.
func sellingRootProblem(salesOpen bool, roots []TrustedKey) error {
	if !salesOpen {
		return nil
	}
	for _, k := range roots {
		if sum := sha256.Sum256([]byte(k.Pub.ToB32String())); hex.EncodeToString(sum[:]) == oldRootSHA256 {
			return errors.New("SalesOpen is on, and pubkey.b32 still holds the old root key: put the new root's public key in its place")
		}
	}
	return nil
}

// This is the release check: release.yml runs the tests before it builds.
func TestASellingReleaseDoesNotTrustTheOldRoot(t *testing.T) {
	roots, err := parseRootKeys(embeddedPubKeyB32)
	if err != nil {
		t.Fatal(err)
	}
	if err := sellingRootProblem(SalesOpen, roots); err != nil {
		t.Fatal(err)
	}
}

// Messages of a selling release must name somebody who can help.
func TestASellingReleaseHasASupportAddress(t *testing.T) {
	if SalesOpen && SupportAddress == "" {
		t.Fatal("SalesOpen is on, and SupportAddress is empty")
	}
}

// A selling release needs the tools that go with these messages: without them
// the flow tool sends every customer to "agnt activate".
func TestASellingReleaseHasTheToolsForIt(t *testing.T) {
	if !SalesOpen {
		return
	}
	if _, err := os.Stat("../tools/pro_gate.go"); err != nil {
		t.Fatal("SalesOpen is on, and the tools do not use the license's messages (internal/tools/pro_gate.go)")
	}
}

func TestSellingRootProblem(t *testing.T) {
	old, err := parseRootKeys("ASJUTVINRZL55CW3LXFXYWFVVWWVR7XBTG2QSOX47BN7BCXT2CDLDEGUMN2KWQLSNEPMXMOEVQKFA5L56E3F6LCYTDV2QUNG4AUJZC7Q6FCSR4MTJX5ZFRTORXTVKZW6YF4D2EEJC3VZEWQRSQGN4MXD6VUQ====")
	if err != nil {
		t.Fatal(err)
	}
	_, pub := keypair(t)
	fresh := TrustedKey{Name: "root", Pub: pub}
	if err := sellingRootProblem(true, []TrustedKey{fresh}); err != nil {
		t.Errorf("a new root alone: %v", err)
	}
	if err := sellingRootProblem(true, []TrustedKey{fresh, old[0]}); err == nil {
		t.Error("the old root beside a new one went on sale")
	}
	if err := sellingRootProblem(false, old); err != nil {
		t.Errorf("before sales open: %v", err)
	}
}
