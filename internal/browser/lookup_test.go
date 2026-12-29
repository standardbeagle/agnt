package browser

import (
	"errors"
	"testing"
)

// The record of an ended browser must not hide a running one with the same
// short name, nor make that name ambiguous.
func TestManager_RunningBrowserWinsOverEndedRecord(t *testing.T) {
	m := NewManager()
	ended, running := New(Config{Path: "/a"}), New(Config{Path: "/b"})
	m.ended.Put("hashA:main", ended)
	if got, err := m.Get("main"); err != nil || got != ended {
		t.Fatalf("nothing runs: Get = %p, %v, want the ended record %p", got, err, ended)
	}
	m.browsers.Store("hashB:main", running)
	m.ended.Put("main", ended)
	if got, err := m.Get("main"); err != nil || got != running {
		t.Fatalf("Get = %p, %v, want the running browser %p", got, err, running)
	}
	if got, err := m.GetWithPathFilter("main", "/a"); err != nil || got != ended {
		t.Fatalf("in the crashed one's project: Get = %p, %v, want its record %p", got, err, ended)
	}
	m.browsers.Store("hashC:main", New(Config{Path: "/c"}))
	if _, err := m.Get("main"); !errors.Is(err, ErrBrowserAmbiguous) {
		t.Fatalf("two running: err = %v, want ErrBrowserAmbiguous", err)
	}
}
