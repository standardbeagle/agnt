package license

import (
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/hyperboloide/lk"
)

// keypair returns a fresh lk keypair: the private key in base32 (for Mint)
// and the public key.
func keypair(t *testing.T) (string, *lk.PublicKey) {
	t.Helper()
	priv, err := lk.NewPrivateKey()
	if err != nil {
		t.Fatalf("NewPrivateKey: %v", err)
	}
	b32, err := priv.ToB32String()
	if err != nil {
		t.Fatalf("ToB32String: %v", err)
	}
	return b32, priv.GetPublicKey()
}

func mint(t *testing.T, privB32 string, issued, expiry time.Time) string {
	t.Helper()
	blob, err := Mint(privB32, &Payload{Email: "dev@example.com", IssuedAt: issued, Expiry: expiry, SeatID: "seat_1"})
	if err != nil {
		t.Fatalf("Mint: %v", err)
	}
	return blob
}

// testNow is the clock the cap tests run at.
var testNow = time.Date(2027, 7, 1, 0, 0, 0, 0, time.UTC)

// pinNow fixes the package clock for one test.
func pinNow(t *testing.T, at time.Time) {
	t.Helper()
	prev := now
	now = func() time.Time { return at }
	t.Cleanup(func() { now = prev })
}

// twoKeys trusts a root key and one online key whose not-after is notAfter.
func twoKeys(t *testing.T, notAfter time.Time) (rootPriv, onlinePriv string) {
	t.Helper()
	rootPriv, rootPub := keypair(t)
	onlinePriv, onlinePub := keypair(t)
	t.Cleanup(SetTrustedKeysForTest([]TrustedKey{
		{Name: "root", Pub: rootPub},
		{Name: "online-2027", Pub: onlinePub, NotAfter: notAfter},
	}))
	return rootPriv, onlinePriv
}

func TestValidateKey_NamesTheKeyThatVerified(t *testing.T) {
	now := time.Date(2027, 3, 1, 0, 0, 0, 0, time.UTC)
	pinNow(t, now)
	rootPriv, onlinePriv := twoKeys(t, time.Date(2027, 12, 31, 23, 59, 59, 0, time.UTC))

	for _, tc := range []struct{ priv, want string }{{rootPriv, "root"}, {onlinePriv, "online-2027"}} {
		_, name, err := ValidateKey(mint(t, tc.priv, now, now.Add(30*24*time.Hour)))
		if err != nil {
			t.Fatalf("%s: %v", tc.want, err)
		}
		if name != tc.want {
			t.Errorf("verified by %q, want %q", name, tc.want)
		}
	}
}

func TestValidateKey_RefusesAnUntrustedKey(t *testing.T) {
	now := time.Now()
	twoKeys(t, now.Add(365*24*time.Hour))
	strangerPriv, _ := keypair(t)
	if _, _, err := ValidateKey(mint(t, strangerPriv, now, now.Add(time.Hour))); !errors.Is(err, ErrInvalidLicense) {
		t.Fatalf("license from a key nobody trusts: want ErrInvalidLicense, got %v", err)
	}
}

// The caps are what bound a stolen online key (design §3). Each case would
// pass if its own check were deleted, so each asserts the reason too.
func TestValidateKey_OnlineKeyCaps(t *testing.T) {
	notAfter := time.Date(2027, 12, 31, 23, 59, 59, 0, time.UTC)
	issued := time.Date(2027, 6, 1, 0, 0, 0, 0, time.UTC)
	rootPriv, onlinePriv := twoKeys(t, notAfter)
	pinNow(t, testNow)

	cases := []struct {
		name           string
		issued, expiry time.Time
		reason         string // "" = accepted
	}{
		{"within the cap", issued, notAfter, ""},
		{"expires after the key's not-after", issued, notAfter.Add(time.Second), "after the key's limit 2027-12-31"},
		{"runs longer than 400 days", notAfter.Add(-401 * 24 * time.Hour), notAfter, "runs longer than 400 days"},
		{"exactly 400 days", notAfter.Add(-400 * 24 * time.Hour), notAfter, ""},
		{"no issued_at", time.Time{}, notAfter, "has no issued_at"},
		{"no expiry", issued, time.Time{}, "does not expire after it was issued"},
		{"expires before it was issued", issued, issued.Add(-time.Hour), "does not expire after it was issued"},
		{"issued more than a day ahead", testNow.Add(25 * time.Hour), notAfter, "issued in the future"},
		{"issued less than a day ahead", testNow.Add(23 * time.Hour), notAfter, ""},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			_, _, err := ValidateKey(mint(t, onlinePriv, tc.issued, tc.expiry))
			if tc.reason == "" {
				if err != nil {
					t.Fatalf("want accepted, got %v", err)
				}
				return
			}
			if !errors.Is(err, ErrInvalidLicense) || !strings.Contains(err.Error(), tc.reason) {
				t.Fatalf("want ErrInvalidLicense naming %q, got %v", tc.reason, err)
			}
		})
	}

	// The root key is not capped: a five-year hand-issued license stands.
	if _, name, err := ValidateKey(mint(t, rootPriv, issued, issued.Add(5*365*24*time.Hour))); err != nil || name != "root" {
		t.Fatalf("root key five-year license: name %q err %v", name, err)
	}
}

func TestParseOnlineKeys(t *testing.T) {
	_, pub := keypair(t)
	pubB32 := pub.ToB32String()

	keys, err := parseOnlineKeys("# comment\n\nonline-2027 2027-12-31 " + pubB32 + "\n")
	if err != nil {
		t.Fatalf("parse: %v", err)
	}
	if len(keys) != 1 || keys[0].Name != "online-2027" {
		t.Fatalf("keys: %+v", keys)
	}
	// Not-after is the end of that day, UTC.
	if want := time.Date(2027, 12, 31, 23, 59, 59, 999999999, time.UTC); !keys[0].NotAfter.Equal(want) {
		t.Errorf("not-after %v, want %v", keys[0].NotAfter, want)
	}

	for _, bad := range []string{
		"online-2027 " + pubB32,                               // missing not-after
		"online-2027 31-12-2027 " + pubB32,                    // wrong date format
		"online-2027 2027-12-31 NOTAKEY",                      // bad key
		"root 2027-12-31 " + pubB32,                           // collides with the root key's name
		"a 2027-12-31 " + pubB32 + "\na 2028-12-31 " + pubB32, // duplicate name
	} {
		if _, err := parseOnlineKeys(bad); err == nil {
			t.Errorf("parseOnlineKeys(%q): want error", bad)
		}
	}
}

func TestEmbeddedOnlineKeysParse(t *testing.T) {
	if _, err := parseOnlineKeys(embeddedOnlineKeys); err != nil {
		t.Fatalf("online_keys.txt: %v", err)
	}
}
