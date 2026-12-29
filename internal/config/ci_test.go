package config

import (
	"reflect"
	"strings"
	"testing"
)

const ciExample = `scripts {
 app {
  run "serve"
 }
}
mocks {
 app "http://localhost:4310/"
 services {
  stripe
 }
}
ci {
 scripts "app"
 ready "/healthz"
 ready-timeout 30
 playbooks {
  webhook-late seed=7
  card-declined service="stripe"
 }
 replays "checkout" "search"
}`

func TestCIConfig(t *testing.T) {
	c, err := ParseAgntConfig(ciExample)
	if err != nil {
		t.Fatal(err)
	}
	want := &CIConfig{
		Scripts: []string{"app"}, App: "http://localhost:4310", Ready: "/healthz", ReadyTimeout: 30,
		Playbooks: []CIPlaybook{{Name: "webhook-late", Seed: 7}, {Name: "card-declined", Service: "stripe", Seed: 1}},
		Replays:   []string{"checkout", "search"},
	}
	if !reflect.DeepEqual(c.CI, want) {
		t.Fatalf("got %+v\nwant %+v", c.CI, want)
	}
	if c, err := ParseAgntConfig(`ci {
 app "http://127.0.0.1:1"
}`); err != nil || c.CI.Ready != "/" || c.CI.ReadyTimeout != 60 {
		t.Fatalf("defaults: %+v, %v", c, err)
	}
}

func TestCIConfigRefuses(t *testing.T) {
	for _, tc := range [][3]string{
		{`scripts "app"`, `scripts "other"`, "declared script"},
		{`scripts "app"`, `script "app"`, "unknown key"},
		{`replays "checkout" "search"`, `replays "a" "a"`, "twice"},
		{`replays "checkout" "search"`, "replays \"a\"\n replays \"b\"", "twice"},
		{`replays "checkout" "search"`, `replays`, "takes values"},
		{`seed=7`, `seed=0`, "seed"},
		{`seed=7`, `seed=1.5`, "seed"},
		{`seed=7`, `seeds=7`, "takes only"},
		{`card-declined service="stripe"`, `webhook-late`, "twice"},
		{`ready "/healthz"`, `ready "healthz"`, "ready"},
		{`ready-timeout 30`, `ready-timeout 0`, "ready-timeout"},
		{`ready-timeout 30`, `ready-timeout "30"`, "ready-timeout"},
		{`ready-timeout 30`, `app "http://localhost:9"`, "must be the same"},
		{`app "http://localhost:4310/"`, ``, "app's address"},
		{"ci {", "ci {\n replays \"x\"\n}\nci {", "one block"},
	} {
		if !strings.Contains(ciExample, tc[0]) {
			t.Fatalf("premise broken: %q is not in the example", tc[0])
		}
		_, err := ParseAgntConfig(strings.Replace(ciExample, tc[0], tc[1], 1))
		if err == nil || !strings.Contains(err.Error(), tc[2]) {
			t.Errorf("%q instead of %q: %v, want %q", tc[1], tc[0], err, tc[2])
		}
	}
	if _, err := ParseAgntConfig("ci {\n app \"http://192.0.2.1\"\n}"); err == nil || !strings.Contains(err.Error(), "this machine") {
		t.Errorf("an app on another machine: %v", err)
	}
}
