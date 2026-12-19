package provenance

import (
	"encoding/json"
	"math"
	"os"
	"strings"
	"testing"

	"github.com/stretchr/testify/require"
)

// Interpret the actual schema independently of Validate. Unknown keywords
// fail the test so adding a constraint cannot silently weaken this check.
func schemaAccepts(root, rule, value any) bool {
	obj, _ := value.(map[string]any)
	arr, _ := value.([]any)
	n, num := value.(float64)
	str, isString := value.(string)
	for k, v := range rule.(map[string]any) {
		switch k {
		case "$schema", "$defs":
		case "$ref":
			target := root
			for _, part := range strings.Split(strings.TrimPrefix(v.(string), "#/"), "/") {
				target = target.(map[string]any)[part]
			}
			if !schemaAccepts(root, target, value) {
				return false
			}
		case "type":
			_, boolean := value.(bool)
			if !map[string]bool{"object": obj != nil, "array": arr != nil, "string": isString, "boolean": boolean, "integer": num && math.Trunc(n) == n, "null": value == nil}[v.(string)] {
				return false
			}
		case "const":
			if v != value {
				return false
			}
		case "required":
			for _, key := range v.([]any) {
				if _, ok := obj[key.(string)]; !ok {
					return false
				}
			}
		case "properties":
			for name, r := range v.(map[string]any) {
				if x, ok := obj[name]; ok && !schemaAccepts(root, r, x) {
					return false
				}
			}
		case "additionalProperties":
			if v == false {
				for name := range obj {
					if _, ok := rule.(map[string]any)["properties"].(map[string]any)[name]; !ok {
						return false
					}
				}
			}
		case "minimum":
			if n < v.(float64) {
				return false
			}
		case "minLength":
			if len(str) < int(v.(float64)) {
				return false
			}
		case "minItems":
			if len(arr) < int(v.(float64)) {
				return false
			}
		case "maxItems":
			if len(arr) > int(v.(float64)) {
				return false
			}
		case "items":
			for _, x := range arr {
				if !schemaAccepts(root, v, x) {
					return false
				}
			}
		case "not":
			if schemaAccepts(root, v, value) {
				return false
			}
		case "anyOf", "allOf":
			count := 0
			for _, r := range v.([]any) {
				if schemaAccepts(root, r, value) {
					count++
				}
			}
			if count == 0 || k == "allOf" && count != len(v.([]any)) {
				return false
			}
		default:
			panic("untested schema keyword " + k)
		}
	}
	return true
}

func TestMarkupSnapshot(t *testing.T) {
	b, err := os.ReadFile("testdata/markup-snapshot.json")
	require.NoError(t, err)
	var nodes []Markup
	var schema any
	require.NoError(t, json.Unmarshal(b, &nodes))
	require.Len(t, nodes, 3)
	require.NoError(t, json.Unmarshal(MarkupSchema, &schema))
	check := func(t *testing.T, m Markup, valid bool) {
		t.Helper()
		data, err := json.Marshal(m)
		require.NoError(t, err)
		var v any
		require.NoError(t, json.Unmarshal(data, &v))
		require.Equal(t, valid, schemaAccepts(schema, schema, v), string(data))
		require.Equal(t, valid, m.Validate() == nil, string(data))
	}
	var raw []any
	require.NoError(t, json.Unmarshal(b, &raw))
	for i, m := range nodes {
		require.True(t, schemaAccepts(schema, schema, raw[i]))
		data, err := json.Marshal(m)
		require.NoError(t, err)
		var roundTrip any
		require.NoError(t, json.Unmarshal(data, &roundTrip))
		require.Equal(t, raw[i], roundTrip)
		check(t, m, true)
	}
	check(t, Markup{File: &Claim{Status: NotFound, Method: "text-match", Reason: "no template match"}}, true)
	for name, breakIt := range map[string]func([]Markup){
		"mapped":     func(m []Markup) { m[0].File.Path = "" },
		"method":     func(m []Markup) { m[0].File.Method = "" },
		"inferred":   func(m []Markup) { m[1].ComponentFile.Reason = "" },
		"enclosing":  func(m []Markup) { m[0].Enclosing.Chain = nil },
		"component":  func(m []Markup) { m[1].Component.Name = "" },
		"content":    func(m []Markup) { m[2].Content.Source.Kind = "" },
		"not_found":  func(m []Markup) { m[0].File = &Claim{Status: NotFound, Method: "text-match"} },
		"unknown":    func(m []Markup) { m[0].File.Status = "unknown" },
		"candidates": func(m []Markup) { m[0].Line.Items = nil },
		"count":      func(m []Markup) { m[0].Line.Items = append(m[0].Line.Items, m[0].Line.Items[0]) },
		"six": func(m []Markup) {
			for range 5 {
				m[0].Line.Items = append(m[0].Line.Items, m[0].Line.Items[0])
			}
			m[0].Line.Count = 6
		},
		"partial": func(m []Markup) { m[0].File.Search = &Search{} },
	} {
		t.Run(name, func(t *testing.T) {
			var copy []Markup
			require.NoError(t, json.Unmarshal(b, &copy))
			breakIt(copy)
			broken := 0
			for i, m := range copy {
				before, _ := json.Marshal(nodes[i])
				after, _ := json.Marshal(m)
				if string(before) != string(after) {
					broken++
					check(t, m, false)
				}
			}
			require.Equal(t, 1, broken)
		})
	}
}

func TestPartialClaim_CauseOnly(t *testing.T) {
	for _, tc := range []struct {
		s      Search
		reason string
	}{
		{Search{unreadable: 1}, "1 file unreadable"},
		{Search{unreadable: 2}, "2 files unreadable"},
		{Search{cause: "capped at " + grouped(defaults[Template].files) + " files"}, "capped at 5,000 files"},
	} {
		tc.s.Searched = 12
		tc.s.Total = new(50)
		for _, items := range [][]Candidate{nil, {{Path: "page.php"}}} {
			c := partialClaim("wp-hierarchy", items, tc.s)
			require.NoError(t, c.Validate())
			require.Equal(t, tc.reason, c.Reason)
			require.Equal(t, 12, c.Search.Searched)
			require.Equal(t, 50, *c.Search.Total)
		}
	}
}
