package chromedp

import (
	"errors"
	"testing"
)

// The record of an ended session must not hide a running one with the same
// short name, nor make that name ambiguous.
func TestSessionManager_RunningSessionWinsOverEndedRecord(t *testing.T) {
	m := NewSessionManagerWithMax(4)
	ended, running := NewSession(SessionConfig{Path: "/a"}), NewSession(SessionConfig{Path: "/b"})
	m.ended.Put("hashA:main", ended)
	if got, err := m.Get("main"); err != nil || got != ended {
		t.Fatalf("nothing runs: Get = %p, %v, want the ended record %p", got, err, ended)
	}
	m.sessions.Store("hashB:main", running)
	m.ended.Put("main", ended)
	if got, err := m.Get("main"); err != nil || got != running {
		t.Fatalf("Get = %p, %v, want the running session %p", got, err, running)
	}
	if got, err := m.GetWithPathFilter("main", "/a"); err != nil || got != ended {
		t.Fatalf("in the crashed one's project: Get = %p, %v, want its record %p", got, err, ended)
	}
	m.sessions.Store("hashC:main", NewSession(SessionConfig{Path: "/c"}))
	if _, err := m.Get("main"); !errors.Is(err, ErrSessionAmbiguous) {
		t.Fatalf("two running: err = %v, want ErrSessionAmbiguous", err)
	}
}
