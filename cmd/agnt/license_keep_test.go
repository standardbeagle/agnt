package main

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/hyperboloide/lk"

	"github.com/standardbeagle/agnt/internal/license"
)

// The commands a user types never replace a better license: activating a
// shorter one, or redeeming a trial, leaves the paid license in use.
func TestLicenseCommandsKeepABetterLicense(t *testing.T) {
	t.Setenv("XDG_STATE_HOME", t.TempDir())
	priv, pub, err := license.GenerateKeypair()
	if err != nil {
		t.Fatal(err)
	}
	key, err := lk.PublicKeyFromB32String(pub)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(license.SetVerifyKeyForTest(key))
	mint := func(plan, seat string, days int) string {
		at := time.Now().UTC()
		blob, err := license.Mint(priv, &license.Payload{Email: "dev@example.com", Plan: plan, SeatID: seat, IssuedAt: at,
			Expiry: at.Add(time.Duration(days) * 24 * time.Hour), Capabilities: []string{string(license.CapWholeSite)}})
		if err != nil {
			t.Fatal(err)
		}
		return blob
	}
	paid, trial := mint("team", "", 300), mint("trial", "seat_trial", 14)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_ = json.NewEncoder(w).Encode(map[string]string{"license": trial, "device_token": "tok"})
	}))
	defer srv.Close()
	t.Setenv(license.ServerEnv, srv.URL)

	if err := activateCmd.RunE(activateCmd, []string{paid}); err != nil {
		t.Fatal(err)
	}
	stillPaid := func(after string) {
		t.Helper()
		if got, err := license.Load(); err != nil || got != paid {
			t.Errorf("%s replaced the paid license (%v)", after, err)
			if err := license.Save(paid); err != nil {
				t.Fatal(err)
			}
		}
	}
	if err := activateCmd.RunE(activateCmd, []string{mint("team", "", 30)}); err != nil {
		t.Fatal(err)
	}
	stillPaid("activating a shorter license")
	if err := licenseRedeemCmd.RunE(licenseRedeemCmd, []string{"code"}); err != nil {
		t.Fatal(err)
	}
	stillPaid("redeeming a trial")
	if err := licenseRefreshCmd.RunE(licenseRefreshCmd, nil); err != nil {
		t.Fatalf("the redeemed seat cannot be refreshed: %v", err)
	}
	stillPaid("refreshing the trial seat")
}
