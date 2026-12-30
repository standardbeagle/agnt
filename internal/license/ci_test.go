package license

import (
	"errors"
	"strings"
	"testing"
	"time"
)

func ciPayload(expiry time.Time) *Payload {
	p := samplePayload(expiry)
	p.IssuedAt = time.Now().Add(-time.Hour)
	p.Capabilities = []string{string(CapCIRun)}
	return p
}

func mintPayload(t *testing.T, priv string, p *Payload) string {
	t.Helper()
	blob, err := Mint(priv, p)
	if err != nil {
		t.Fatal(err)
	}
	return blob
}

func noLicense(t *testing.T) *Manager {
	t.Helper()
	t.Setenv("XDG_STATE_HOME", t.TempDir())
	return NewManager()
}

func TestCheckCI(t *testing.T) {
	priv := testKeypair(t)
	other, _, err := GenerateKeypair()
	if err != nil {
		t.Fatal(err)
	}
	const day = 24 * time.Hour
	at := time.Now()
	seat := samplePayload(at.Add(90 * day))
	seat.Capabilities = []string{string(CapAdvancedTesting)}
	good := mintPayload(t, priv, ciPayload(at.Add(90*day)))
	for _, tc := range []struct {
		name, key      string
		notice, reason string
	}{
		{"good", good, "", ""},
		{"ends soon", mintPayload(t, priv, ciPayload(at.Add(5*day))), "ends on", ""},
		{"grace", mintPayload(t, priv, ciPayload(at.Add(-day))), "13 more day", ""},
		{"expired", mintPayload(t, priv, ciPayload(at.Add(-20*day))), "", "has expired"},
		{"empty secret", "", "", "is empty"},
		{"damaged", good[:len(good)/2], "", "damaged"},
		{"wrong key", mintPayload(t, other, ciPayload(at.Add(90*day))), "", "no key this version"},
		{"a seat's license", mintPayload(t, priv, seat), "", "not a team CI key"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			m := noLicense(t)
			// An installed license that would do must not hide a bad key.
			if _, err := Activate(mintPayload(t, priv, seat), false); err != nil {
				t.Fatal(err)
			}
			notice, err := CheckCI(tc.key, true, m)
			if (err != nil) != (tc.reason != "") {
				t.Fatalf("CheckCI = %q, %v", notice, err)
			}
			text := notice
			if err != nil {
				text = err.Error()
			}
			if !strings.Contains(text, tc.notice+tc.reason) || tc.name == "good" && text != "" {
				t.Fatalf("got %q, want %q", text, tc.notice+tc.reason)
			}
			for _, secret := range []string{seat.Email, "example.com", seat.CustomerID, tc.key} {
				if secret != "" && strings.Contains(text, secret) {
					t.Fatalf("the text shows %q: %s", secret, text)
				}
			}
		})
	}
}

func TestCheckCIWithoutKeyUsesInstalledLicense(t *testing.T) {
	priv := testKeypair(t)
	m := noLicense(t)
	if _, err := CheckCI("", false, m); err == nil || !strings.Contains(err.Error(), CIKeyEnv) {
		t.Fatalf("no license at all: %v", err)
	}
	seat := samplePayload(time.Now().Add(90 * 24 * time.Hour))
	seat.Capabilities = []string{string(CapAdvancedTesting)}
	if _, err := Activate(mintPayload(t, priv, seat), false); err != nil {
		t.Fatal(err)
	}
	if _, err := CheckCI("", false, m); err != nil {
		t.Fatalf("an installed license with advanced_testing was refused: %v", err)
	}
}

// A CI key grants nothing outside CheckCI, not even when it lists more or when
// an older agnt has installed it.
func TestCIKeyGrantsNothingElse(t *testing.T) {
	priv := testKeypair(t)
	all := []Capability{CapWholeSite, CapAnalysisReport, CapComponentExtract, CapAdvancedTesting}
	p := ciPayload(time.Now().Add(90 * 24 * time.Hour))
	blob := mintPayload(t, priv, p)
	m := noLicense(t)
	if err := Save(blob); err != nil {
		t.Fatal(err)
	}
	mixed := *p
	mixed.Capabilities = []string{string(CapCIRun)}
	for _, c := range all {
		mixed.Capabilities = append(mixed.Capabilities, string(c))
	}
	for _, c := range all {
		if _, err := m.Check(c); err == nil {
			t.Errorf("an installed CI key grants %s", c)
		}
		if mixed.Grants(c) {
			t.Errorf("a CI key that also lists %s grants it", c)
		}
	}
	if _, err := CheckCI("", false, m); err == nil {
		t.Error("an installed CI key runs agnt ci run; only the variable may")
	}
	if _, err := Mint(priv, &mixed); err == nil {
		t.Error("Mint signed a CI key with other capabilities")
	}
	p.SeatID = "seat_1"
	if _, err := Mint(priv, p); err == nil {
		t.Error("Mint signed a CI key with a seat")
	}
}

func TestActivateRefusesCIKey(t *testing.T) {
	priv := testKeypair(t)
	noLicense(t)
	for _, replace := range []bool{false, true} {
		_, err := Activate(mintPayload(t, priv, ciPayload(time.Now().Add(90*24*time.Hour))), replace)
		if !errors.Is(err, ErrCIKey) || strings.Contains(err.Error(), "example.com") {
			t.Fatalf("Activate(replace=%v) = %v, want ErrCIKey", replace, err)
		}
	}
	if _, err := Load(); !errors.Is(err, ErrNoLicense) {
		t.Fatalf("something was installed: %v", err)
	}
	if saved, err := List(); err != nil || len(saved) != 0 {
		t.Fatalf("something was set aside: %v, %v", saved, err)
	}
}
