package crawlmodel

import (
	"reflect"
	"strings"
	"testing"
)

func TestJSONPath(t *testing.T) {
	instance := map[string]any{"item.name": "x", "zero": 0}
	root := map[string]any{"items": []any{instance}}
	for _, tc := range []struct {
		path string
		want any
	}{
		{"$", root}, {"@", instance}, {"$.items[0]['item.name']", "x"}, {"@.zero", 0}, {"$.items[1]", nil}, {"$.missing.x", nil}, {"@.zero[0]", nil},
	} {
		v, ok, err := JSONPath(tc.path, root, instance)
		if err != nil || ok != (tc.want != nil) || !reflect.DeepEqual(v, tc.want) {
			t.Errorf("%s: %v %v %v", tc.path, v, ok, err)
		}
	}
	for _, path := range []string{"", "x", "$.", "$..a", "$.missing[*]", "@[-1]", "$['a'", "$[999999999999999999999]"} {
		if _, _, err := JSONPath(path, root, instance); err == nil {
			t.Errorf("accepted %s", path)
		}
	}
}

func TestResolve(t *testing.T) {
	ctx := PlaceholderCtx{
		TestValues: func() map[string]map[string]string {
			return map[string]map[string]string{"sandbox": {"name": "example"}}
		},
		Personas: map[string]map[string]string{"dev": {"email": "dev@example.invalid"}},
		Run:      map[string]string{"run_id": "r", "seed": "0"},
		Args:     map[string]string{"n": "{{run.seed}}", "empty": ""},
		Calls: func(service string) []MockCall {
			if service != "store" {
				return nil
			}
			return []MockCall{
				{"POST", "/other", "{}"},
				{"GET", "/items/two", "{}"},
				{"POST", "/items/two", `{"id":9007199254740993}`},
				{"POST", "/items/one", `{"id":1,"older":true}`},
				{"POST", "/form", "metadata%5Border%5D=a+b&other=3"},
			}
		},
	}
	for s, want := range map[string]string{
		"{{test.sandbox.name}}": "example", "{{persona.dev.email}}": "dev@example.invalid", "/{{run.run_id}}/{{run.seed}}": "/r/0", "{{args.n}}": "{{run.seed}}", "a{{args.empty}}b": "ab",
		"{{mockcall.store.POST /items/:id.$.id}}":        "9007199254740993",
		"{{mockcall.store.POST /form.$.metadata.order}}": "a b",
	} {
		if got, err := Resolve(s, ctx); err != nil || got != want {
			t.Errorf("%q: %q %v", s, got, err)
		}
	}
	for _, name := range []string{"test.sandbox.unknown", "persona.dev.missing", "args.other", "mockcall.store.POST /items/:id.$.older", "mockcall.store.POST /none.$.id", "mockcall.store.POST /items/:id.$.*", "run.missing", "unknown.x", "run.seed"} {
		s := "{{" + name + "}}"
		local := ctx
		if name == "run.seed" {
			local.Run = nil
		}
		if _, err := Resolve(s, local); err == nil || !strings.Contains(err.Error(), s) {
			t.Errorf("%s: %v", s, err)
		}
	}
	for _, s := range []string{"{{args.n", "}}", "{{}}"} {
		if _, err := Resolve(s, ctx); err == nil {
			t.Error(s)
		}
	}
}

func TestPublishedPlaceholder(t *testing.T) {
	value, err := Resolve("{{test.stripe.pm_card_visa}}", PlaceholderCtx{})
	if err != nil || value != "pm_card_visa" {
		t.Fatal(value, err)
	}
}
