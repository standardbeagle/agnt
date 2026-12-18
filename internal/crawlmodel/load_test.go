package crawlmodel

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/standardbeagle/agnt/internal/config"
	"github.com/standardbeagle/agnt/internal/statewalk"
)

const sample = `{
"version":1,"model":"shop",
"roles":{"buyer":{"persona":"member"},"guest":{"persona":"anon"}},
"fixtures":{"cart":{"seed":"prepare","start":"/cart"}},
"instants":{"later":{"after_reset":"P1D"}},
"machines":{"Order":{
"instances":{"one":{"scope":"#order","at":"/o/{{mockcall.stripe.POST /pay.$.id}}"}},
"states":{"Gone":{"absent":true},"Ready":{"beacon":"Ready","redux":{"path":"$.s","eq":"ready"},"dom":{"route":"/cart","present":"#buy","absent":["#pending"],"text":{"h1":"Ready$"}}}},
"fields":{"amount":{"dom":{"text":"#price","parse":"money-minor"}}},
"actions":{
"buy":{"steps":[{"control":"Buy","role":"button"},{"fill":"#a","value":"{{args.n}} {{test.stripe.card_visa}}"},{"select":"#b","option":"one"},{"check":"#c"},{"uncheck":"#c"},{"press":"Enter"},{"navigate":"/{{run.run_id}}"},{"open_link":{"to":"{{persona.member.email}}","subject":"Check","link":"/ok","as":"scanner"}},{"wait_idle":true}],"providers":["stripe"]},
"tick":{"clock":{"service":"stripe","default":"PT36H"}},
"hold":{"mock":{"event":{"service":"stripe","name":"hold"}}}
},
"refusals":{"denied":{"dom":{"present":"#alert"}}},
"reports":{"receipt":{"dom":{"text":"#receipt","parse":"string"}}}
}},
"unbound":[{"element":"Order.cancel","reason":"console only"}],
"exclusions":[{"item":"home","reason":"later","until":"2028-02-29"}]
}`

func declarations() (*statewalk.ContractInfo, LoadEnv) {
	c := &statewalk.ContractInfo{Model: "shop", Fixture: "cart", Actors: []statewalk.Actor{{Name: "g", Role: "guest"}},
		Machines: []statewalk.Machine{{
			Name: "Order", Instances: []string{"one"},
			States: []statewalk.State{{Name: "Gone"}, {Name: "Ready"}, {Name: "Draft", ObserveAs: "Ready"}},
			Fields: []statewalk.Field{{Name: "amount", Type: "int"}},
			Actions: []statewalk.Action{
				{Name: "buy", Roles: []string{"buyer"}, Params: []statewalk.Param{{Name: "n"}}, Refusals: []statewalk.Refusal{{Code: "denied"}}},
				{Name: "cancel"}, {Name: "hold", Environment: true}, {Name: "tick", Environment: true, Clock: &statewalk.Clock{To: "later"}},
			},
		}}}
	env := LoadEnv{
		Crawl:   config.CrawlConfig{Providers: []string{"stripe"}, Seeds: []string{"prepare"}, Adapters: []string{"redux"}},
		Scripts: []string{"prepare", "other"}, Personas: []string{"member"}, Services: []string{"stripe", "postmark"}, Outbox: true,
		KnownMock: func(s, k, n string) bool {
			return s == "stripe" && (k == "event" && n == "hold" || k == "playbook" && n == "retry")
		},
	}
	return c, env
}

func loadSample(t *testing.T, data string, env LoadEnv) (*Bindings, []Problem) {
	t.Helper()
	path := filepath.Join(t.TempDir(), "shop.agnt.json")
	if err := os.WriteFile(path, []byte(data), 0600); err != nil {
		t.Fatal(err)
	}
	c, _ := declarations()
	return Load(path, c, env)
}

func TestLoad(t *testing.T) {
	_, env := declarations()
	for _, data := range []string{sample,
		strings.Replace(sample, `"event":{"service":"stripe","name":"hold"}`, `"playbook":{"service":"stripe","name":"retry"}`, 1),
		strings.Replace(sample, `"event":{"service":"stripe","name":"hold"}`, `"fault":{"service":"stripe","spec":{"type":"latency","latency_ms":20}}`, 1),
		strings.Replace(sample, `"scope":"#order"`, `"redux":"$.one"`, 1),
	} {
		b, problems := loadSample(t, data, env)
		if len(problems) > 0 || b.Machines["Order"].States["Ready"].DOM.Present[0] != "#buy" {
			t.Fatal(problems)
		}
	}
}

func TestLoadRules(t *testing.T) {
	const m = "$.machines.Order."
	const a = m + "actions."
	const steps = a + "buy.steps"
	const ready = m + "states.Ready"
	for _, tc := range []struct{ name, old, replacement, path, why string }{
		{"01-version", `"version":1`, `"version":2`, "$.version", "version 1"},
		{"01-model", "shop", "other", "$.model", "expected model"},
		{"02-actor", `,"guest":{"persona":"anon"}`, "", "$.roles.guest", "missing role"},
		{"02-action", `"buyer":{"persona":"member"},`, "", "$.roles.buyer", "missing role"},
		{"02-persona", `"member"`, `"other"`, "$.roles.buyer.persona", "unknown persona"},
		{"03-fixture", `"cart":`, `"other":`, "$.fixtures.cart", "missing binding"},
		{"03-seed", `"prepare"`, `"other"`, "$.fixtures.cart.seed", "crawl.seeds"},
		{"03-script", "", "", "$.fixtures.cart.seed", "declared script"},
		{"03-start", `"/cart"`, `"cart"`, "$.fixtures.cart.start", "starting with /"},
		{"04-fixture", `"cart":`, `"other":`, "$.fixtures.other", "unknown contract fixture"},
		{"04-instant", `"later":`, `"other":`, "$.instants.other", "unknown contract instant"},
		{"04-machine", `"Order":`, `"Other":`, "$.machines.Order", "missing binding"},
		{"04-state", `"Gone":`, `"Lost":`, m + "states.Gone", "missing binding"},
		{"04-action", "Order.cancel", "Order.other", a + "cancel", "missing binding"},
		{"04-code", `"denied":`, `"other":`, m + "refusals.denied", "missing binding"},
		{"04-unknown", `"Gone":`, `"Lost":`, m + "states.Lost", "unknown contract state"},
		{"04-reason", "console only", " ", "$.unbound[0].reason", "missing reason"},
		{"05-layer", `"absent":true`, `"absent":false`, m + "states.Gone", "requires a layer"},
		{"05-locator", `"scope":"#order",`, "", m + "instances.one.scope", "requires a scope"},
		{"05-alias", `"Ready":`, `"Draft":`, m + "states.Draft", "canonical state Ready"},
		{"05-both", `"Ready":`, `"Draft":{"beacon":"Ready"},"Ready":`, m + "states.Draft", "canonical state Ready"},
		{"06-adapter", `"redux":`, `"xstate":`, ready + ".xstate", "not enabled"},
		{"06-path", "$.s", "$.*", ready + ".redux.path", "JSONPath"},
		{"07-route", `"route":"/cart"`, `"route":"cart"`, ready + ".dom.route", "route template"},
		{"07-regexp", "Ready$", "[", ready + ".dom.text.h1", "invalid regex"},
		{"07-scalar", `"#buy"`, `"["`, ready + ".dom.present", "invalid CSS"},
		{"07-selector", `"#buy"`, "42", ready + ".dom.present", "expected array"},
		{"07-parser", "money-minor", "dollars", m + "fields.amount.dom.parse", "unknown parser"},
		{"08-duplicate", `"control":"Buy"`, `"control":"Bad","control":"Buy"`, steps + "[0].control", "duplicate key"},
		{"08-kind", `"fill":`, `"fil":`, steps + "[1].fil", "unknown field"},
		{"08-two", `"press":`, `"control":"Go","press":`, steps + "[5]", "exactly one"},
		{"08-companion", `,"option":"one"`, "", steps + "[2].option", "required"},
		{"08-extra", `"press":`, `"role":"link","press":`, steps + "[5].role", "requires control"},
		{"08-outbox", "", "", steps + "[7].open_link", "no outbox block"},
		{"08-as", "scanner", "other", steps + "[7].open_link.as", "unknown device"},
		{"09-one", `"buy":{`, `"buy":{"clock":{"service":"stripe","default":"P1D"},`, a + "buy", "exactly one"},
		{"09-person", `"buy":{"steps":`, `"buy":{"other":`, a + "buy.steps", "requires nonempty steps"},
		{"09-clock", `"clock":{"service":"stripe","default":"PT36H"}`, `"steps":[{"wait_idle":true}]`, a + "tick.clock", "requires clock"},
		{"09-environment", `"mock":{"event":{"service":"stripe","name":"hold"}}`, `"steps":[{"wait_idle":true}]`, a + "hold.mock", "requires mock"},
		{"09-event", `"name":"hold"`, `"name":"missing"`, a + "hold.mock.event.name", "unknown event"},
		{"09-playbook", `"event":`, `"playbook":`, a + "hold.mock.playbook.name", "unknown playbook"},
		{"09-fault", `"event":{"service":"stripe","name":"hold"}`, `"fault":{"service":"other","spec":{"type":"latency"}}`, a + "hold.mock.fault.service", "unknown mock"},
		{"09-service", `"clock":{"service":"stripe"`, `"clock":{"service":"bad"`, a + "tick.clock.service", "unknown mock"},
		{"09-default", "PT36H", "P1M", a + "tick.clock.default", "ISO 8601"},
		{"09-provider", `["stripe"]`, `["postmark"]`, a + "buy.providers[0]", "crawl.providers"},
		{"10-duration", "P1D", "bad", "$.instants.later.after_reset", "ISO 8601"},
		{"10-to", `"later":`, `"other":`, "$.instants.later", "missing binding"},
		{"11-param", "args.n", "args.m", steps + "[1].value", "unknown parameter"},
		{"11-test", "card_visa", "unknown", steps + "[1].value", "unknown test value"},
		{"11-persona", "persona.member", "persona.other", steps + "[7].open_link.to", "unknown persona"},
		{"11-run", "run.run_id", "run.other", steps + "[6].navigate", "invalid placeholder"},
		{"11-call", "mockcall.stripe", "mockcall.other", m + "instances.one.at", "unknown mock"},
		{"11-jsonpath", "$.id", "$.*", m + "instances.one.at", "JSONPath"},
		{"12-date", "2028-02-29", "2027-02-29", "$.exclusions[0].until", "ISO date"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			_, env := declarations()
			data := strings.Replace(sample, tc.old, tc.replacement, 1)
			switch tc.name {
			case "03-script":
				env.Scripts = nil
			case "08-outbox":
				env.Outbox = false
			default:
				if data == sample {
					t.Fatal("ineffective input change")
				}
			}
			b, ps := loadSample(t, data, env)
			if b != nil {
				t.Fatal("accepted invalid bindings")
			}
			for _, problem := range ps {
				if problem.Path == tc.path && strings.Contains(problem.Message, tc.why) {
					return
				}
			}
			t.Fatalf("want %s (%s), got %+v", tc.path, tc.why, ps)
		})
	}
}

func TestLoadCollectsProblems(t *testing.T) {
	_, env := declarations()
	_, ps := loadSample(t, strings.Replace(sample, `"version":1`, `"bad":1,"version":2,"extra":true`, 1), env)
	if len(ps) != 3 || ps[0].Path != "$.bad" || ps[1].Path != "$.extra" || ps[2].Path != "$.version" {
		t.Fatal(ps)
	}
}

func TestLoadSelectorSyntax(t *testing.T) {
	_, env := declarations()
	for _, sel := range []string{"[data-order-slot='1']", "button:not([disabled])", "a, div > .buy", "[title='[']"} {
		if !selectorSyntax(sel) {
			t.Error(sel)
		}
	}
	for _, sel := range []string{"[", "button:not(", "div >", "a,,b", " "} {
		_, ps := loadSample(t, strings.Replace(sample, "#pending", sel, 1), env)
		if len(ps) != 1 || ps[0].Path != "$.machines.Order.states.Ready.dom.absent[0]" {
			t.Errorf("%s: %+v", sel, ps)
		}
	}
}

func TestLoadUnbound(t *testing.T) {
	_, env := declarations()
	data := strings.NewReplacer(`"cart":{"seed":"prepare","start":"/cart"}`, "", `"later":{"after_reset":"P1D"}`, "", `"unbound":[`, `"unbound":[{"element":"cart","reason":"external"},{"element":"later","reason":"external"},`).Replace(sample)
	if _, ps := loadSample(t, data, env); len(ps) != 0 {
		t.Fatal(ps)
	}
}

func TestLoadClient(t *testing.T) {
	_, env := declarations()
	data := strings.Replace(sample, `"version":1`, `"version":1,"client":"shop"`, 1)
	if _, p := loadSample(t, data, env); len(p) != 1 || p[0].Path != "$.client" {
		t.Fatal(p)
	}
	env.Clients = []string{"shop", "other"}
	if b, p := loadSample(t, data, env); len(p) != 0 || b.Client != "shop" {
		t.Fatal(p)
	}
}
