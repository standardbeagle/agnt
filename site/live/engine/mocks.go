//go:build js && wasm

package main

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"syscall/js"
	"time"

	"github.com/standardbeagle/agnt/internal/mocks"
)

// appSpec is the sample shop's .agnt/mocks/app.json: how a playbook buys
// something and reads the order.
const appSpec = `{
  "checkout": { "method": "POST", "path": "/api/checkout" },
  "order_id": "order",
  "order": { "path": "/api/orders/{order}", "field": "status", "values": { "unpaid": ["waiting for payment"], "paid": ["paid"] }, "fulfilled": "boxes_sent" },
  "wait_seconds": 3
}`

// startMocks runs the Stripe mock as the daemon does for a project with a
// mocks block.
func startMocks(e *engine) (map[string]call, error) {
	file := filepath.Join(projectDir, mocks.AppFile)
	if err := os.MkdirAll(filepath.Dir(file), 0o755); err != nil {
		return nil, err
	}
	if err := os.WriteFile(file, []byte(appSpec), 0o644); err != nil {
		return nil, err
	}
	set, err := mocks.Open(mocks.Options{
		ProjectDir: projectDir,
		App:        "http://" + appAddr,
		Services:   []mocks.ServiceConfig{{Name: "stripe", Webhook: "http://" + appAddr + "/webhooks/stripe"}},
		OnChange:   func() { e.ps.BroadcastMocksState() },
		Advanced:   func() bool { return true },
	})
	if err != nil {
		return nil, err
	}
	e.ps.SetMocks(set)
	for _, kv := range set.Env() {
		e.app.env[kv[0]] = kv[1]
	}
	return map[string]call{"playbook": func(args []js.Value) (any, error) { return runPlaybook(set, args[0].String()) }}, nil
}

// runPlaybook answers with the report, as the mocks tool gives it to an AI.
func runPlaybook(set *mocks.Set, id string) (any, error) {
	if _, err := set.Start(id, "stripe", 1); err != nil {
		return nil, err
	}
	r := set.LastReport(time.Minute)
	if r == nil || r.Result == "running" {
		return nil, errors.New("the playbook did not finish")
	}
	b, err := json.MarshalIndent(r, "", " ")
	return string(b), err
}
