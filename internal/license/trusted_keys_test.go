package license

import (
	"crypto/ecdsa"
	"crypto/rand"
	"crypto/sha512"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"os"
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

// signStatement signs json as an offline root key does.
func signStatement(t *testing.T, rootB32, prefix, json string) string {
	t.Helper()
	priv, err := lk.PrivateKeyFromB32String(rootB32)
	if err != nil {
		t.Fatal(err)
	}
	sum := sha512.Sum384([]byte(prefix + json))
	sig, err := ecdsa.SignASN1(rand.Reader, (*ecdsa.PrivateKey)(priv), sum[:])
	if err != nil {
		t.Fatal(err)
	}
	return base64.RawURLEncoding.EncodeToString([]byte(json)) + "." + base64.RawURLEncoding.EncodeToString(sig)
}

// serviceKey is a throwaway day-to-day key with its certificate.
type serviceKey struct{ priv, cert, serial string }

func certify(t *testing.T, rootB32, name, serial string, notAfter time.Time, maxDays int) serviceKey {
	t.Helper()
	priv, pub := keypair(t)
	json := fmt.Sprintf(`{"v":1,"serial":%q,"name":%q,"pub":%q,"not_after":%q,"max_days":%d}`,
		serial, name, pub.ToB32String(), notAfter.Format(time.DateOnly), maxDays)
	return serviceKey{priv: priv, cert: signStatement(t, rootB32, keyCertPrefix, json), serial: serial}
}

// mint signs a seat license that carries the key's certificate.
func (k serviceKey) mint(t *testing.T, issued, expiry time.Time) string {
	t.Helper()
	blob, err := Mint(k.priv, &Payload{Email: "dev@example.com", IssuedAt: issued, Expiry: expiry, SeatID: "seat_1", KeyCert: k.cert})
	if err != nil {
		t.Fatal(err)
	}
	return blob
}

// rootAndService trusts a throwaway root and returns it with a key it certified.
func rootAndService(t *testing.T, notAfter time.Time) (rootPriv string, service serviceKey) {
	t.Helper()
	rootPriv, rootPub := keypair(t)
	t.Cleanup(SetVerifyKeyForTest(rootPub))
	return rootPriv, certify(t, rootPriv, "online-2027", "00000000000000a1", notAfter, 400)
}

func TestValidateKey_NamesTheKeyThatVerified(t *testing.T) {
	now := time.Date(2027, 3, 1, 0, 0, 0, 0, time.UTC)
	pinNow(t, now)
	rootPriv, service := rootAndService(t, time.Date(2027, 12, 31, 0, 0, 0, 0, time.UTC))
	for want, blob := range map[string]string{
		"root":        mint(t, rootPriv, now, now.Add(30*24*time.Hour)),
		"online-2027": service.mint(t, now, now.Add(30*24*time.Hour)),
	} {
		_, name, err := ValidateKey(blob)
		if err != nil {
			t.Fatalf("%s: %v", want, err)
		}
		if name != want {
			t.Errorf("verified by %q, want %q", name, want)
		}
	}
}

func TestValidateKey_RefusesAnUntrustedKey(t *testing.T) {
	now := time.Now()
	_, service := rootAndService(t, now.Add(365*24*time.Hour))
	strangerPriv, _ := keypair(t)
	if _, _, err := ValidateKey(mint(t, strangerPriv, now, now.Add(time.Hour))); !errors.Is(err, ErrInvalidLicense) {
		t.Fatalf("license from a key nobody trusts: want ErrInvalidLicense, got %v", err)
	}
	// Another key's certificate, and one from a root this version lacks.
	borrowed := serviceKey{priv: strangerPriv, cert: service.cert}
	if _, _, err := ValidateKey(borrowed.mint(t, now, now.Add(time.Hour))); !errors.Is(err, ErrInvalidLicense) || errors.Is(err, ErrUnknownKey) {
		t.Fatalf("license under another key's certificate: %v", err)
	}
	foreign := certify(t, strangerPriv, "online-2027", "00000000000000a1", now.Add(365*24*time.Hour), 400)
	if _, _, err := ValidateKey(foreign.mint(t, now, now.Add(time.Hour))); !errors.Is(err, ErrUnknownKey) {
		t.Fatalf("license under another root's certificate: %v", err)
	}
	// A certified key cannot certify another.
	chained := certify(t, service.priv, "online-2028", "00000000000000a2", now.Add(365*24*time.Hour), 400)
	if _, _, err := ValidateKey(chained.mint(t, now, now.Add(time.Hour))); !errors.Is(err, ErrUnknownKey) {
		t.Fatalf("license under a certificate a certified key signed: %v", err)
	}
	// Nor can a trusted key that is no root, as the dev key is in dev builds.
	devPriv, devPub := keypair(t)
	t.Cleanup(SetTrustedKeysForTest(append([]TrustedKey{{Name: "dev", Pub: devPub, NotAfter: now.Add(365 * 24 * time.Hour)}}, trustedKeys...)))
	if _, name, err := ValidateKey(mint(t, devPriv, now, now.Add(time.Hour))); err != nil || name != "dev" {
		t.Fatalf("premise broken: the bounded key is not trusted: %q, %v", name, err)
	}
	byDev := certify(t, devPriv, "online-2028", "00000000000000a3", now.Add(365*24*time.Hour), 400)
	if _, _, err := ValidateKey(byDev.mint(t, now, now.Add(time.Hour))); !errors.Is(err, ErrUnknownKey) {
		t.Fatalf("license under a certificate a trusted key that is no root signed: %v", err)
	}
}

// Several roots are accepted at once, each with the keys it certified, so the
// root can be replaced one day without stopping the licenses of the old one.
func TestSeveralRoots(t *testing.T) {
	at := time.Now()
	oldPriv, oldPub := keypair(t)
	newPriv, newPub := keypair(t)
	oldService := certify(t, oldPriv, "online-2027", "00000000000000a1", at.Add(500*24*time.Hour), 400)
	newService := certify(t, newPriv, "online-2028", "00000000000000a2", at.Add(500*24*time.Hour), 400)
	file := "# comment\n\nroot-2026 " + oldPub.ToB32String() + "\n" + newPub.ToB32String() + "\n"
	roots, err := parseRootKeys(file)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(SetTrustedKeysForTest(roots))
	end := at.Add(24 * time.Hour)
	for want, blob := range map[string]string{
		"root-2026":   mint(t, oldPriv, at, end),
		"root":        mint(t, newPriv, at, end),
		"online-2027": oldService.mint(t, at, end),
		"online-2028": newService.mint(t, at, end),
	} {
		if _, name, err := ValidateKey(blob); err != nil || name != want {
			t.Errorf("%s: verified by %q, %v", want, name, err)
		}
	}
}

func TestValidateKey_RefusesAnOversizedLicense(t *testing.T) {
	rootAndService(t, time.Now())
	if _, _, err := ValidateKey(strings.Repeat("A", maxLicenseText+8)); !errors.Is(err, ErrInvalidLicense) || !strings.Contains(err.Error(), "longer than") {
		t.Fatalf("got %v", err)
	}
}

// The bounds are what limit a stolen service key (design §3). Each case would
// pass if its own check were deleted, so each asserts the reason too.
func TestValidateKey_CertifiedKeyBounds(t *testing.T) {
	notAfter := time.Date(2027, 12, 31, 23, 59, 59, 0, time.UTC)
	issued := time.Date(2027, 6, 1, 0, 0, 0, 0, time.UTC)
	rootPriv, service := rootAndService(t, notAfter)
	pinNow(t, testNow)

	cases := []struct {
		name           string
		issued, expiry time.Time
		reason         string // "" = accepted
	}{
		{"within the cap", issued, notAfter, ""},
		{"expires after the key's not-after", issued, notAfter.Add(2 * time.Second), "after the key's limit 2027-12-31"},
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
			_, _, err := ValidateKey(service.mint(t, tc.issued, tc.expiry))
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

	// A certificate can allow less than 400 days.
	short := certify(t, rootPriv, "online-short", "00000000000000a3", notAfter, 30)
	if _, _, err := ValidateKey(short.mint(t, issued, issued.Add(31*24*time.Hour))); err == nil || !strings.Contains(err.Error(), "runs longer than 30 days") {
		t.Fatalf("a 31-day license under a 30-day certificate: %v", err)
	}

	// The root key is not bounded: a five-year hand-issued license stands.
	if _, name, err := ValidateKey(mint(t, rootPriv, issued, issued.Add(5*365*24*time.Hour))); err != nil || name != "root" {
		t.Fatalf("root key five-year license: name %q err %v", name, err)
	}
}

func TestParseRootKeys(t *testing.T) {
	_, pub := keypair(t)
	_, other := keypair(t)
	a, b := pub.ToB32String(), other.ToB32String()
	for _, bad := range []string{
		"", "# nothing\n", // no key
		"NOTAKEY",
		a + "\n" + b,             // two without a name
		"x " + a + "\nx " + b,    // one name twice
		"x " + a + "\ny " + a,    // one key twice
		"dev " + a,               // the dev key's name
		"X " + a,                 // not a name
		"x " + a + " 2027-01-01", // a third field
	} {
		if _, err := parseRootKeys(bad); err == nil {
			t.Errorf("parseRootKeys(%q): want an error", bad)
		}
	}
}

// What a lenient json or base64 reader would let through.
func TestKeyCertIsReadStrictly(t *testing.T) {
	rootPriv, rootPub := keypair(t)
	t.Cleanup(SetVerifyKeyForTest(rootPub))
	_, pub := keypair(t)
	good := `{"v":1,"serial":"00000000000000a1","name":"online-2027","pub":"` + pub.ToB32String() + `","not_after":"2029-07-06","max_days":400}`
	cert := signStatement(t, rootPriv, keyCertPrefix, good)
	if _, err := verifyKeyCert(cert); err != nil {
		t.Fatal(err)
	}
	for why, json := range map[string]string{
		"a field twice":           strings.Replace(good, `"v":1`, `"v":2,"v":1`, 1),
		"a field in another case": strings.Replace(good, `"v":1`, `"v":2,"V":1`, 1),
		"one brace too many":      good + "}",
		"two objects":             good + good,
		"a list":                  "[" + good + "]",
	} {
		if _, err := verifyKeyCert(signStatement(t, rootPriv, keyCertPrefix, json)); err == nil {
			t.Errorf("accepted: %s", why)
		}
	}
	if _, err := verifyKeyCert(cert[:40] + "\n" + cert[40:]); err == nil {
		t.Error("accepted: a line break")
	}
}

// testdata/keycert_vectors.json holds this package, the license service and the
// offline signing script to the same certificate format.
func TestKeyCertVectors(t *testing.T) {
	raw, err := os.ReadFile("testdata/keycert_vectors.json")
	if err != nil {
		t.Fatal(err)
	}
	var v struct {
		Root     string `json:"test_root_public_key_b32"`
		Key      string `json:"test_certified_public_key_b32"`
		Prefix   string
		Clock    time.Time
		Accepted struct{ JSON, Cert string }
		Refused  []struct{ Why, JSON, Cert string }
		License  struct{ Payload, Blob string }
		Other    struct{ Blob string } `json:"license_from_another_key"`
	}
	if err := json.Unmarshal(raw, &v); err != nil {
		t.Fatal(err)
	}
	if v.Prefix != keyCertPrefix || len(v.Refused) == 0 {
		t.Fatalf("prefix %q, %d refused", v.Prefix, len(v.Refused))
	}
	root, err := lk.PublicKeyFromB32String(v.Root)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(SetVerifyKeyForTest(root))
	pinNow(t, v.Clock)

	k, err := verifyKeyCert(v.Accepted.Cert)
	if err != nil {
		t.Fatal(err)
	}
	if k.Name != "online-2027" || k.Serial != "00112233445566aa" || k.Pub.ToB32String() != v.Key || k.MaxTerm != 400*24*time.Hour ||
		!k.NotAfter.Equal(time.Date(2029, 7, 6, 23, 59, 59, 999999999, time.UTC)) {
		t.Fatalf("certificate read as %+v", k)
	}
	for _, r := range v.Refused {
		if _, err := verifyKeyCert(r.Cert); err == nil {
			t.Errorf("accepted: %s", r.Why)
		}
	}
	p, name, err := ValidateKey(v.License.Blob)
	if err != nil || name != "online-2027" || p.SeatID != "seat_01" || p.graceDays() != 3 {
		t.Fatalf("license: %+v, %q, %v", p, name, err)
	}
	if _, _, err := ValidateKey(v.Other.Blob); !errors.Is(err, ErrInvalidLicense) {
		t.Fatalf("a license from a key its certificate does not name: %v", err)
	}
}
