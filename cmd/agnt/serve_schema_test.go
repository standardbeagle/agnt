package main

import (
	"encoding/json"
	"fmt"
	"testing"

	"github.com/google/jsonschema-go/jsonschema"
	"github.com/stretchr/testify/require"
)

// anyJSONParams are the input parameters whose value really is any JSON value.
// They must say so with an explicit type list, never by leaving the type out.
var anyJSONParams = map[string]bool{
	"replaytest.operations[].value": true, // what a recorded request is edited to
	"store.value":                   true,
	"store.metadata{}":              true, // a caller's own keys
	"mocks.params{}":                true, // whatever the mocked event carries
	"figma_export.result{}":         true, // Figma's own result, passed back as it came
	"figma_export.result[]{}":       true,
}

// TestListedInputSchemasTypeEveryParameter walks the input schema of every
// registered tool as a client receives it. A parameter without a type tells a
// model nothing: it guesses a shape, the handler refuses it, and the reason is
// only in an error message.
func TestListedInputSchemasTypeEveryParameter(t *testing.T) {
	seenAny := map[string]bool{}
	for name, tree := range listInputSchemas(t) {
		walkParams(tree, name, func(path string, schema map[string]any) {
			switch {
			case isByteList(schema):
				t.Errorf("%s is published as a list of bytes, which a json.RawMessage field infers; give it a paramShape", path)
			case !statesAShape(schema):
				t.Errorf("%s has no type: %v", path, schema)
			case acceptsEveryType(schema):
				seenAny[path] = true
				if !anyJSONParams[path] {
					t.Errorf("%s accepts any JSON value; publish the shape its handler decodes, or list it in anyJSONParams", path)
				}
			}
		})
	}
	for path := range anyJSONParams {
		if !seenAny[path] {
			t.Errorf("anyJSONParams lists %s, which is not published as any JSON value", path)
		}
	}
}

// listInputSchemas returns the input schema of every tool the server registers,
// as a client receives it.
func listInputSchemas(t *testing.T) map[string]map[string]any {
	t.Helper()
	schemas := map[string]map[string]any{}
	for tool, err := range inventoryClient(t).Tools(t.Context(), nil) {
		require.NoError(t, err)
		raw, err := json.Marshal(tool.InputSchema)
		require.NoError(t, err)
		var tree map[string]any
		require.NoError(t, json.Unmarshal(raw, &tree), tool.Name)
		schemas[tool.Name] = tree
	}
	return schemas
}

// TestInputSchemasAcceptWhatTheHandlersTake pins the free-form parameters to the
// values their handlers are documented to take. A json.RawMessage field infers
// a list of integers, so publish refused every walkthrough object before its
// handler ran.
func TestInputSchemasAcceptWhatTheHandlersTake(t *testing.T) {
	schemas := listInputSchemas(t)
	for _, tc := range []struct {
		tool, args string
		want       bool
	}{
		{"publish", `{"action":"create","walkthrough":{"version":"v1","id":"w","title":"T","steps":[{"id":"s","title":"T","body":"B","advance":{"type":"auto","ms":100}}]}}`, true},
		{"publish", `{"action":"create","board":"checkout","walkthrough":{"title":"T"}}`, true},
		{"publish", `{"action":"create","walkthrough":"steps"}`, false},
		{"walkthrough", `{"action":"start","script":{"id":"demo","title":"T","steps":[{"title":"A","body":"B","advance":{"type":"auto","ms":4000}},{"title":"no advance"}]}}`, true},
		{"walkthrough", `{"action":"start","script":{"id":"demo","steps":["open the cart"]}}`, false},
		{"walkthrough", `{"action":"start","script":"demo"}`, true},
		{"walkthrough", `{"action":"status","script":null}`, true},
		{"walkthrough", `{"action":"load","script":{"id":"d","steps":[{"title":"A","target":null,"gesture":null,"gesture_label":null,"advance":null},{"title":"B","advance":{"type":"wait","when":"url-contains","value":42}}]}}`, true},
		{"walkthrough", `{"action":"load","script":{"id":1,"title":2024,"steps":[{"title":1,"body":2,"advance":{"type":"auto","ms":"4000"}}]}}`, true},
		{"publish", `{"action":"list","walkthrough":null}`, true},
		{"publish", `{"action":"create","walkthrough":{"version":"v1","id":"w","title":"T","steps":[{"id":"s","title":"T","body":"B","target":null,"advance":{"type":"auto"}}]}}`, true},
		{"crawl", `{"action":"verify","seed":"9007199254740993"}`, true},
		{"crawl", `{"action":"verify","seed":7}`, true},
		{"crawl", `{"action":"verify","seed":{"value":7}}`, false},
		{"design_library", `{"action":"recheck","finding":"f1"}`, true},
		{"design_library", `{"action":"recheck","finding":["f1","f2"]}`, true},
		{"design_library", `{"action":"recheck","finding":[1]}`, false},
		{"figma_export", `{"action":"record","result":"agnt.figma.result/1 a b c d"}`, true},
		{"figma_export", `{"action":"record","result":[{"imageHash":"x"}]}`, true},
		{"figma_export", `{"action":"record","result":{"result":"agnt.figma.result/1 a b c d"}}`, true},
		{"store", `{"action":"set","value":[1,"a",null],"metadata":{"a":1,"b":{"c":true}}}`, true},
	} {
		raw, err := json.Marshal(schemas[tc.tool])
		if err != nil {
			t.Fatal(err)
		}
		var schema jsonschema.Schema
		if err := json.Unmarshal(raw, &schema); err != nil {
			t.Fatalf("%s: %v", tc.tool, err)
		}
		resolved, err := schema.Resolve(nil)
		if err != nil {
			t.Fatalf("%s: %v", tc.tool, err)
		}
		var args map[string]any
		if err := json.Unmarshal([]byte(tc.args), &args); err != nil {
			t.Fatal(err)
		}
		if err := resolved.Validate(args); (err == nil) != tc.want {
			t.Errorf("%s %s: accepted = %v, want %v (%v)", tc.tool, tc.args, err == nil, tc.want, err)
		}
	}
}

// statesAShape reports whether a schema says what values it takes. An object
// must name its properties or what its values are; an array, its items.
// `not` any value is how "no other properties" is published.
func statesAShape(s map[string]any) bool {
	for _, k := range []string{"$ref", "enum", "const", "oneOf", "anyOf", "allOf", "not"} {
		if _, ok := s[k]; ok {
			return true
		}
	}
	types, ok := s["type"].([]any)
	if !ok {
		types = []any{s["type"]}
	}
	if acceptsEveryType(s) {
		return true
	}
	for _, typ := range types {
		switch typ {
		case nil:
			return false
		case "object":
			_, props := s["properties"]
			_, values := s["additionalProperties"]
			if !props && !values {
				return false
			}
		case "array":
			if s["items"] == nil {
				return false
			}
		}
	}
	return true
}

// isByteList reports the schema inferred for a []byte, which is also what a
// json.RawMessage is.
func isByteList(s map[string]any) bool {
	items, _ := s["items"].(map[string]any)
	return items["type"] == "integer" && items["minimum"] == 0.0 && items["maximum"] == 255.0
}

func acceptsEveryType(s map[string]any) bool {
	types, _ := s["type"].([]any)
	return len(types) >= 6
}

// walkParams calls visit for every schema below the root of an input schema.
func walkParams(s map[string]any, path string, visit func(string, map[string]any)) {
	child := func(v any, p string) {
		if m, ok := v.(map[string]any); ok {
			visit(p, m)
			walkParams(m, p, visit)
		}
	}
	for _, group := range []string{"properties", "$defs"} {
		if m, ok := s[group].(map[string]any); ok {
			for name, v := range m {
				child(v, path+"."+name)
			}
		}
	}
	child(s["items"], path+"[]")
	child(s["additionalProperties"], path+"{}")
	for _, group := range []string{"oneOf", "anyOf", "allOf"} {
		if l, ok := s[group].([]any); ok {
			for i, v := range l {
				child(v, fmt.Sprintf("%s.%s[%d]", path, group, i))
			}
		}
	}
}
