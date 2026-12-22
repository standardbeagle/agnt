//go:build !windows

package license

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"testing"

	"golang.org/x/sys/unix"
)

// A deactivate that lands while refresh is still reading the seat's record wins
// too. The record is a pipe here, which holds refresh at that point.
func TestRefresh_DeactivatedWhileReadingTheRecord(t *testing.T) {
	f := newInstallFixture(t)
	next := f.mint("team", "seat_a", 60)
	srv, _ := f.serve(&next, "")
	if err := Save(f.mint("team", "seat_a", 30)); err != nil {
		t.Fatal(err)
	}
	path := seatPath("seat_a")
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := unix.Mkfifo(path, 0o600); err != nil {
		t.Skip("no pipes here:", err)
	}
	d := Device{Server: srv.URL, Token: "t", SeatID: "seat_a"}
	done := make(chan error, 1)
	go func() {
		done <- func() error {
			w, err := os.OpenFile(path, os.O_WRONLY, 0) // waits until refresh reads
			if err != nil {
				return err
			}
			defer w.Close()
			// As deactivate leaves it when another license keeps the seat's token.
			if err := Remove(); err != nil {
				return err
			}
			if err := SaveDevice(d); err != nil { // an ordinary file from now on
				return err
			}
			return json.NewEncoder(w).Encode(d)
		}()
	}()
	_, err := Refresh(context.Background(), srv.Client(), "")
	if werr := <-done; werr != nil {
		t.Fatal(werr)
	}
	if err != errDeactivated {
		t.Fatalf("got %v", err)
	}
	if _, err := Load(); err != ErrNoLicense {
		t.Fatalf("a license is in use again: %v", err)
	}
}
