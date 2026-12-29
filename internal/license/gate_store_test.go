package license

import (
	"errors"
	"strings"
	"testing"
	"time"
)

func TestStoreRoundTrip(t *testing.T) {
	t.Setenv("XDG_STATE_HOME", t.TempDir())

	if _, err := Load(); !errors.Is(err, ErrNoLicense) {
		t.Errorf("Load empty: want ErrNoLicense, got %v", err)
	}
	blob := "SOME-LICENSE-BLOB"
	if err := Save(blob); err != nil {
		t.Fatalf("Save: %v", err)
	}
	got, err := Load()
	if err != nil {
		t.Fatalf("Load: %v", err)
	}
	if got != blob {
		t.Errorf("Load: got %q want %q", got, blob)
	}
	if err := Remove(); err != nil {
		t.Fatalf("Remove: %v", err)
	}
	if _, err := Load(); !errors.Is(err, ErrNoLicense) {
		t.Errorf("Load after Remove: want ErrNoLicense, got %v", err)
	}
	// Remove on absent file is not an error.
	if err := Remove(); err != nil {
		t.Errorf("Remove absent: %v", err)
	}
}

func TestManagerCheck(t *testing.T) {
	t.Setenv("XDG_STATE_HOME", t.TempDir())
	priv := testKeypair(t)

	// Freeze clock for deterministic grace evaluation.
	fixed := time.Date(2026, 6, 8, 12, 0, 0, 0, time.UTC)
	prevNow := now
	now = func() time.Time { return fixed }
	t.Cleanup(func() { now = prevNow })

	install := func(t *testing.T, expiry time.Time, caps []string) {
		t.Helper()
		p := samplePayload(expiry)
		p.Capabilities = caps
		blob, err := Mint(priv, p)
		if err != nil {
			t.Fatalf("Mint: %v", err)
		}
		if err := Save(blob); err != nil {
			t.Fatalf("Save: %v", err)
		}
	}

	t.Run("missing license blocks", func(t *testing.T) {
		_ = Remove()
		m := NewManager()
		_, err := m.Check(CapWholeSite)
		var ge *GateError
		if !errors.As(err, &ge) || ge.State != StateMissing {
			t.Errorf("want GateError/Missing, got %v", err)
		}
	})

	t.Run("valid grants capability", func(t *testing.T) {
		install(t, fixed.Add(30*24*time.Hour), []string{string(CapWholeSite)})
		m := NewManager()
		warn, err := m.Check(CapWholeSite)
		if err != nil {
			t.Fatalf("Check valid: %v", err)
		}
		if warn != "" {
			t.Errorf("valid should not warn, got %q", warn)
		}
	})

	t.Run("valid but capability not granted", func(t *testing.T) {
		install(t, fixed.Add(30*24*time.Hour), []string{string(CapWholeSite)})
		m := NewManager()
		_, err := m.Check(CapAdvancedTesting)
		var ge *GateError
		if !errors.As(err, &ge) || ge.State != StateValid {
			t.Errorf("want GateError/Valid, got %v", err)
		}
	})

	t.Run("grace allows with warning", func(t *testing.T) {
		install(t, fixed.Add(-2*24*time.Hour), []string{string(CapWholeSite)})
		m := NewManager()
		warn, err := m.Check(CapWholeSite)
		if err != nil {
			t.Fatalf("Check grace: %v", err)
		}
		if warn == "" {
			t.Error("grace should warn")
		}
	})

	t.Run("expired blocks", func(t *testing.T) {
		install(t, fixed.Add(-30*24*time.Hour), []string{string(CapWholeSite)})
		m := NewManager()
		_, err := m.Check(CapWholeSite)
		var ge *GateError
		if !errors.As(err, &ge) || ge.State != StateExpired {
			t.Errorf("want GateError/Expired, got %v", err)
		}
	})

	t.Run("invalid blob blocks", func(t *testing.T) {
		if err := Save("garbage-not-a-license"); err != nil {
			t.Fatalf("Save: %v", err)
		}
		m := NewManager()
		_, err := m.Check(CapWholeSite)
		var ge *GateError
		if !errors.As(err, &ge) || ge.State != StateInvalid {
			t.Errorf("want GateError/Invalid, got %v", err)
		}
	})

	t.Run("reload picks up new license", func(t *testing.T) {
		_ = Remove()
		m := NewManager()
		if _, err := m.Check(CapWholeSite); err == nil {
			t.Fatal("expected block before install")
		}
		install(t, fixed.Add(30*24*time.Hour), []string{string(CapWholeSite)})
		if err := m.Reload(); err != nil {
			t.Fatalf("Reload: %v", err)
		}
		if _, err := m.Check(CapWholeSite); err != nil {
			t.Errorf("after reload: %v", err)
		}
	})

	// `agnt activate` and `agnt license deactivate` run in another process,
	// so nothing calls Reload on the long-lived Manager inside the MCP
	// server. It has to notice the file changing by itself.
	t.Run("follows activate and deactivate without Reload", func(t *testing.T) {
		_ = Remove()
		m := NewManager()
		var ge *GateError
		if _, err := m.Check(CapWholeSite); !errors.As(err, &ge) || ge.State != StateMissing {
			t.Fatalf("before install: want GateError/Missing, got %v", err)
		}
		install(t, fixed.Add(30*24*time.Hour), []string{string(CapWholeSite)})
		if _, err := m.Check(CapWholeSite); err != nil {
			t.Fatalf("after activate, same Manager: %v", err)
		}
		if err := Remove(); err != nil {
			t.Fatalf("Remove: %v", err)
		}
		if _, err := m.Check(CapWholeSite); !errors.As(err, &ge) || ge.State != StateMissing {
			t.Errorf("after deactivate, same Manager: want GateError/Missing, got %v", err)
		}
	})

	t.Run("expiry is re-evaluated while loaded", func(t *testing.T) {
		install(t, fixed.Add(24*time.Hour), []string{string(CapWholeSite)})
		m := NewManager()
		if _, err := m.Check(CapWholeSite); err != nil {
			t.Fatalf("within term: %v", err)
		}
		// Same file, later clock: past expiry plus the grace period.
		now = func() time.Time { return fixed.Add(24*time.Hour + testGrace + time.Hour) }
		defer func() { now = func() time.Time { return fixed } }()
		var ge *GateError
		if _, err := m.Check(CapWholeSite); !errors.As(err, &ge) || ge.State != StateExpired {
			t.Errorf("after the term ran out: want GateError/Expired, got %v", err)
		}
	})
}

// A seat license renews with `agnt license refresh`, so its grace warning and
// its expiry refusal say that instead of asking for a new key.
func TestManagerCheck_SeatLicenseSaysRefresh(t *testing.T) {
	t.Setenv("XDG_STATE_HOME", t.TempDir())
	if err := SaveDevice(Device{Server: "https://x.example", Token: "t", SeatID: "seat_1"}); err != nil {
		t.Fatal(err)
	}
	now := time.Now()
	for _, tc := range []struct {
		name   string
		expiry time.Time
		seat   string
		want   string
		denied bool
	}{
		{"grace, seat", now.Add(-24 * time.Hour), "seat_1", "run `agnt license refresh`", false},
		{"grace, a seat's file", now.Add(-24 * time.Hour), "seat_2", "run `agnt activate <file>`", false},
		{"grace, hand-issued", now.Add(-24 * time.Hour), "", "Renew and run `agnt activate <key>`", false},
		{"expired, seat", now.Add(-30 * 24 * time.Hour), "seat_1", "run `agnt license refresh`", true},
		{"expired, a seat's file", now.Add(-30 * 24 * time.Hour), "seat_2", "run `agnt activate <file>`", true},
		{"expired, hand-issued", now.Add(-30 * 24 * time.Hour), "", "run `agnt activate <key>`", true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			p := &Payload{Email: "a@example.com", IssuedAt: tc.expiry.Add(-24 * time.Hour), Expiry: tc.expiry,
				SeatID: tc.seat, Capabilities: []string{string(CapAdvancedTesting)}}
			m := NewManagerForTest(Evaluate(p, now))
			warning, err := m.Check(CapAdvancedTesting)
			got := warning
			if tc.denied {
				if err == nil {
					t.Fatal("want denied")
				}
				got = err.Error()
			} else if err != nil {
				t.Fatalf("want allowed, got %v", err)
			}
			if !strings.Contains(got, tc.want) {
				t.Fatalf("%q does not say %q", got, tc.want)
			}
		})
	}
}

// A load publishes its status together with the stamp it read for: a load
// of an older file version that finishes last leaves a stamp that no longer
// matches the disk, so the next read reloads instead of serving it.
func TestManagerPublishesStampWithStatus(t *testing.T) {
	m := NewManager()
	old := diskStamp{license: fileStamp{exists: true, size: 1}}
	m.publish(Status{State: StateInvalid}, nil, old)
	m.mu.RLock()
	stamp, state := m.stamp, m.status.State
	m.mu.RUnlock()
	if stamp != old || state != StateInvalid {
		t.Fatalf("stamp and status published apart: %+v %v", stamp, state)
	}
}
