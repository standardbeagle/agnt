//go:build js && wasm

package main

import (
	"net"

	"github.com/standardbeagle/agnt/internal/outbox"
)

// startOutbox catches the sample app's mail as the daemon does for a project
// with an outbox block.
func startOutbox(e *engine) (map[string]call, error) {
	box := outbox.New(e.ps.BroadcastOutboxState)
	srv, err := outbox.ListenSMTP(box, 0)
	if err != nil {
		return nil, err
	}
	box.SetSMTPAddr(srv.Addr())
	e.ps.SetOutbox(box, false)
	host, port, err := net.SplitHostPort(srv.Addr())
	if err != nil {
		return nil, err
	}
	e.app.env["SMTP_HOST"], e.app.env["SMTP_PORT"] = host, port
	return nil, nil
}
