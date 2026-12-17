package tools

import (
	"strings"
	"testing"
)

func TestOutboxInput_Check(t *testing.T) {
	if err := validateOutboxInput(OutboxInput{Action: "check"}); err == nil || !strings.Contains(err.Error(), "id required for check") {
		t.Errorf("check without an id: %v", err)
	}
	if err := validateOutboxInput(OutboxInput{Action: "check", ID: "m1"}); err != nil {
		t.Errorf("check with an id: %v", err)
	}
	g := true
	if err := validateOutboxInput(OutboxInput{Action: "check", ID: "m1", Global: &g}); err == nil {
		t.Error("check works on the current project only")
	}
	if err := validateOutboxInput(OutboxInput{Action: "audit"}); err == nil || !strings.Contains(err.Error(), "check") {
		t.Errorf("the unknown-action error lists check: %v", err)
	}
	out := outboxOutput("check", map[string]interface{}{"report": map[string]interface{}{"id": "m1"}, "note": "no dev proxy"})
	if out.Check["id"] != "m1" || out.Note != "no dev proxy" {
		t.Errorf("the report reaches the AI: %+v", out)
	}
}
