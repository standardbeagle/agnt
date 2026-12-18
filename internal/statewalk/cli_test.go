package statewalk

import (
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

func TestCheckVersion(t *testing.T) {
	for _, v := range []string{"1.1.0", "1.1.0+build", "1.2.1-dev.1", "2.0.0-alpha"} {
		if err := CheckVersion(VersionInfo{Version: v, Protocol: 1}); err != nil {
			t.Error(err)
		}
	}
	for _, v := range []string{"0.9.1", "1.0.99", "1.1.0-beta", "1.2", "1.2.3-01", "1.2.3"} {
		p := 1
		if v == "1.2.3" {
			p = 2
		}
		if err := CheckVersion(VersionInfo{Version: v, Protocol: p}); err == nil || !strings.Contains(err.Error(), "dotnet tool install -g Statewalk") || !strings.Contains(err.Error(), "dotnet tool update -g Statewalk") {
			t.Error(v, err)
		}
	}
}

func TestCLI(t *testing.T) {
	exe := filepath.Join(t.TempDir(), "walk")
	if err := os.WriteFile(exe, []byte(`#!/bin/sh
case "$*" in
"--version --json") echo '{"schema":"statewalk.version/1","version":"1.1.1","protocol":1}' ;;
"contract my model --json") echo '{"schema":"statewalk.contract/1","model":"x","machines":[{"fields":[{"name":"n","type":"int"}],"actions":[{"environment":true,"clock":{"to":"end"},"moves":[{"surface":["api"]}],"params":[{"name":"n"}],"controls":[{"names":["Pay"]}],"refusals":[{"code":"bad"}],"noRoute":["guest"]}]}]}' ;;
"contract wrong --json") echo '{"schema":"other"}' ;;
*) echo diagnostic >&2; echo '{"schema":"statewalk.error/1","problems":["first","second"]}'; exit "$2" ;;
esac
`), 0700); err != nil {
		t.Fatal(err)
	}
	v, err := Version(t.Context(), exe)
	if err != nil || v.Version != "1.1.1" || v.Protocol != 1 {
		t.Fatal(v, err)
	}
	c, err := Contract(t.Context(), exe, "my model")
	if err != nil {
		t.Fatal(err)
	}
	a := c.Machines[0].Actions[0]
	if c.Machines[0].Fields[0].Type != "int" || !a.Environment || a.Clock.To != "end" || a.Moves[0].Surface[0] != "api" || a.Params[0].Name != "n" || a.Controls[0].Names[0] != "Pay" || a.Refusals[0].Code != "bad" || a.NoRoute[0] != "guest" {
		t.Fatal(a)
	}
	for _, code := range []string{"2", "3"} {
		_, err = Contract(t.Context(), exe, code)
		if err == nil || !strings.Contains(err.Error(), "first; second") || !strings.Contains(err.Error(), "diagnostic") {
			t.Fatal(err)
		}
	}
	if _, err = Contract(t.Context(), exe, "wrong"); err == nil || !strings.Contains(err.Error(), "$.schema") {
		t.Fatal(err)
	}
}

func TestRealStatewalk(t *testing.T) {
	exe, err := exec.LookPath("statewalk")
	if err != nil {
		t.Skip("statewalk not on PATH: " + err.Error())
	}
	v, err := Version(t.Context(), exe)
	if err != nil {
		t.Fatal(err)
	}
	if err = CheckVersion(v); err != nil {
		t.Fatal(err)
	}
	model := filepath.Join(t.TempDir(), "order.kdl")
	if err = os.WriteFile(model, []byte(`
model "order"
fixture "empty-store"
actor "cara" role="customer"
actor "max" role="manager"
machine "Order" {
    state "None" unborn=#true
    state "Draft" initial=#true
    state "Submitted"
    state "Approved" terminal=#true
    instance "o1" initial="None"
    action "draft" creates=#true { move from="None" to="Draft"; roles "customer"; }
    action "submit" { move from="Draft" to="Submitted"; roles "customer"; }
    action "approve" { move from="Submitted" to="Approved"; roles "manager"; }
}
invariant "bounded" "count(Order, Approved) <= 2"
`), 0600); err != nil {
		t.Fatal(err)
	}
	c, err := Contract(t.Context(), exe, model)
	if err != nil {
		t.Fatal(err)
	}
	m := c.Machines[0]
	if c.Model != "order" || c.Fixture != "empty-store" || c.Actors[0].Role != "customer" || m.Name != "Order" || m.Instances[0] != "o1" || !m.States[0].Unborn || !m.States[3].Terminal || m.States[1].ObserveAs != "Draft" || !m.Actions[0].Creates || m.Actions[2].Roles[0] != "manager" {
		t.Fatal(c)
	}
}
