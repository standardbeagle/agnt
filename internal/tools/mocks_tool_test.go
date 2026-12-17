package tools

import (
	"context"
	"strings"
	"testing"

	"github.com/standardbeagle/agnt/internal/license"
	"github.com/standardbeagle/agnt/internal/mocks"
	"github.com/standardbeagle/go-sdk/mcp"
)

func mocksText(r *mcp.CallToolResult) string {
	if r == nil || len(r.Content) == 0 {
		return ""
	}
	return r.Content[0].(*mcp.TextContent).Text
}

// Running a playbook is the Pro part; everything else, and the list of
// playbooks, is free.
func TestMocksToolGate(t *testing.T) {
	h := makeMocksHandler(license.NewManager(), nil)
	res, _, err := h(context.Background(), nil, MocksInput{Action: "run", ID: "webhook-late"})
	if err != nil || res == nil || !res.IsError || !strings.Contains(mocksText(res), "agnt Pro") {
		t.Fatalf("run without a license: %v %s", err, mocksText(res))
	}
	res, _, err = h(context.Background(), nil, MocksInput{Action: "fault", Service: "postmark", Fault: &mocks.FaultSpec{Type: "http_error", Status: []int{500}}})
	if err != nil || res == nil || !res.IsError || !strings.Contains(mocksText(res), "Injecting faults into a mock is part of agnt Pro") {
		t.Fatalf("fault without a license: %v %s", err, mocksText(res))
	}
	res, out, err := h(context.Background(), nil, MocksInput{Action: "playbooks"})
	if err != nil || res != nil || len(out.Playbooks) < 10 {
		t.Fatalf("playbooks: %v %s", err, mocksText(res))
	}
	res, out, _ = h(context.Background(), nil, MocksInput{Action: "coverage", Service: "stripe"})
	if res != nil || out.Coverage == nil || len(out.Coverage.Rows) != out.Coverage.Supported {
		t.Fatalf("coverage: %s", mocksText(res))
	}
	for _, r := range out.Coverage.Rows {
		if !r.Supported {
			t.Errorf("%s is listed as supported", r.Operation)
		}
	}
}

func TestMocksToolValidation(t *testing.T) {
	yes := true
	h := makeMocksHandler(license.NewManager(), nil)
	for want, in := range map[string]MocksInput{
		"unknown action":             {Action: "explode"},
		"id required":                {Action: "show"},
		"service":                    {Action: "coverage"},
		"current project":            {Action: "log", Global: &yes},
		"no mock called":             {Action: "coverage", Service: "no-such-service"},
		"service and fault required": {Action: "fault", Service: "postmark"},
		"not both":                   {Action: "fault", Clear: true, Fault: &mocks.FaultSpec{Type: "latency"}},
		"does not take service":      {Action: "reset", Service: "postmark"},
		"id is only for fault":       {Action: "fault", Service: "postmark", ID: "fault-1", Fault: &mocks.FaultSpec{Type: "latency", LatencyMs: 10}},
	} {
		res, _, err := h(context.Background(), nil, in)
		if err != nil || res == nil || !res.IsError || !strings.Contains(mocksText(res), want) {
			t.Errorf("%+v: %v %s", in, err, mocksText(res))
		}
	}
}
