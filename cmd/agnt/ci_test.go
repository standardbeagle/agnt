package main

import (
	"bytes"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/hyperboloide/lk"
	"github.com/standardbeagle/agnt/internal/config"
	"github.com/standardbeagle/agnt/internal/license"
)

// A build log and its artifacts may be public: whatever becomes of the key,
// neither it nor whom it is for is in them.
func TestCIRunKeepsTheKeyToItself(t *testing.T) {
	priv, err := lk.NewPrivateKey()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(license.SetVerifyKeyForTest(priv.GetPublicKey()))
	signing, err := priv.ToB32String()
	if err != nil {
		t.Fatal(err)
	}
	key := func(expiry time.Duration, cap license.Capability) string {
		at := time.Now()
		blob, err := license.Mint(signing, &license.Payload{Email: "buyer@example.com", CustomerID: "cus_buyer", TeamID: "team_buyer", Plan: "team",
			IssuedAt: at.Add(-90 * 24 * time.Hour), Expiry: at.Add(expiry), Capabilities: []string{string(cap)}})
		if err != nil {
			t.Fatal(err)
		}
		return blob
	}
	const day = 24 * time.Hour
	good := key(90*day, license.CapCIRun)
	for _, tc := range []struct{ name, key, want string }{
		// The app of this project is not there, which is as far as a good key gets.
		{"good key", good, "did not come up"},
		{"ends soon", key(3*day, license.CapCIRun), "ends on"},
		{"expired", key(-30*day, license.CapCIRun), "has expired"},
		{"seat license", key(90*day, license.CapAdvancedTesting), "not a team CI key"},
		{"damaged", good[:80], "damaged"},
		{"empty", "", "is empty"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			dir := t.TempDir()
			t.Chdir(dir)
			t.Setenv("XDG_STATE_HOME", t.TempDir())
			t.Setenv(license.CIKeyEnv, tc.key)
			kdl := "ci {\n app \"http://127.0.0.1:1\"\n ready-timeout 1\n replays \"checkout\"\n}\n"
			if err := os.WriteFile(config.AgntConfigFileName, []byte(kdl), 0o600); err != nil {
				t.Fatal(err)
			}
			if err := config.SetProjectAllowed(dir, true); err != nil {
				t.Fatal(err)
			}
			var out bytes.Buffer
			if code := runCI(t.Context(), false, &out, &out); code != 2 {
				t.Errorf("exit %d, want 2", code)
			}
			if _, set := os.LookupEnv(license.CIKeyEnv); set {
				t.Error("the key is still in the environment that scripts inherit")
			}
			shown := out.String()
			if !strings.Contains(shown, tc.want) {
				t.Errorf("%q is not in: %s", tc.want, shown)
			}
			err := filepath.WalkDir(dir, func(path string, e fs.DirEntry, err error) error {
				if err != nil || e.IsDir() {
					return err
				}
				b, err := os.ReadFile(path)
				shown += string(b)
				return err
			})
			if err != nil {
				t.Fatal(err)
			}
			for _, secret := range []string{"buyer", "example.com", tc.key} {
				if secret != "" && strings.Contains(shown, secret) {
					t.Errorf("%q is in the output or the report", secret)
				}
			}
		})
	}
}

func TestCIRunWithoutKeyOrLicense(t *testing.T) {
	dir := t.TempDir()
	t.Chdir(dir)
	t.Setenv("XDG_STATE_HOME", t.TempDir())
	t.Setenv(license.CIKeyEnv, "")
	os.Unsetenv(license.CIKeyEnv)
	if err := os.WriteFile(config.AgntConfigFileName, []byte("ci {\n app \"http://127.0.0.1:1\"\n replays \"checkout\"\n}\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := config.SetProjectAllowed(dir, true); err != nil {
		t.Fatal(err)
	}
	var out bytes.Buffer
	if code := runCI(t.Context(), false, &out, &out); code != 2 || !strings.Contains(out.String(), license.CIKeyEnv) {
		t.Fatalf("exit %d: %s", code, out.String())
	}
}

// run shares the ci command with the ones that watch a build elsewhere.
func TestCIRunKeepsTheOtherCICommands(t *testing.T) {
	for name, want := range map[string]string{"run": "agnt ci run", "exec": "agnt ci exec", "github": "agnt ci github"} {
		cmd, _, err := rootCmd.Find([]string{"ci", name})
		if err != nil || !strings.HasPrefix(cmd.CommandPath(), want) {
			t.Errorf("agnt ci %s finds %q, %v", name, cmd.CommandPath(), err)
		}
	}
}
