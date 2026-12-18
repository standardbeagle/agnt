package crawlmodel

import (
	"encoding/json"
	"fmt"
	"net/url"
	"regexp"
	"strings"

	"github.com/standardbeagle/agnt/internal/mocks"
)

// MockCall carries only the recorded request. Supply newest first, using
// CallByID to hydrate the body omitted from the mocks call list.
type MockCall struct{ Method, Path, Request string }

// CallsFunc returns the request history of one service, newest first.
type CallsFunc func(service string) []MockCall

// TestValuesFunc defaults to mocks.TestValues for both Load and Resolve.
type TestValuesFunc func() map[string]map[string]string
type PlaceholderCtx struct {
	Calls      CallsFunc
	TestValues TestValuesFunc
	Personas   map[string]map[string]string
	Run, Args  map[string]string
}

type placeholder struct{ kind, name, key, method, path string }

var simple = regexp.MustCompile(`^(?:(test|persona)\.([\w-]+)\.([\w-]+)|(run|args)\.([\w-]+))$`)
var callPattern = regexp.MustCompile(`^mockcall\.([\w-]+)\.([A-Z]+) (/\S*?)\.([$@].*)$`)

func parsePlaceholder(s string) (placeholder, error) {
	if m := simple.FindStringSubmatch(s); m != nil {
		if m[1] != "" {
			return placeholder{kind: m[1], name: m[2], key: m[3]}, nil
		}
		if m[4] == "args" || m[5] == "seed" || m[5] == "run_id" {
			return placeholder{kind: m[4], key: m[5]}, nil
		}
	}
	if m := callPattern.FindStringSubmatch(s); m != nil {
		_, _, err := JSONPath(m[4], nil, nil)
		return placeholder{kind: "mockcall", name: m[1], method: m[2], path: m[3], key: m[4]}, err
	}
	return placeholder{}, fmt.Errorf("invalid placeholder syntax")
}

// Expand once. A value supplied by the app is never a second template.
func expand(s string, lookup func(placeholder) (string, error)) (string, error) {
	var out strings.Builder
	for {
		before, tail, ok := strings.Cut(s, "{{")
		if strings.Contains(before, "}}") {
			return "", fmt.Errorf("unexpected }} in %q", s)
		}
		out.WriteString(before)
		if !ok {
			return out.String(), nil
		}
		name, after, ok := strings.Cut(tail, "}}")
		if !ok {
			return "", fmt.Errorf("unterminated placeholder {{%s", tail)
		}
		p, err := parsePlaceholder(name)
		if err != nil {
			return "", fmt.Errorf("{{%s}}: %w", name, err)
		}
		value, err := lookup(p)
		if err != nil {
			return "", fmt.Errorf("{{%s}}: %w", name, err)
		}
		out.WriteString(value)
		s = after
	}
}

// Resolve fails on a missing value but preserves explicitly supplied empty strings.
func Resolve(s string, ctx PlaceholderCtx) (string, error) {
	return expand(s, func(p placeholder) (string, error) {
		var values map[string]string
		switch p.kind {
		case "test":
			if ctx.TestValues == nil {
				ctx.TestValues = mocks.TestValues
			}
			values = ctx.TestValues()[p.name]
		case "persona":
			values = ctx.Personas[p.name]
		case "args":
			values = ctx.Args
		case "run":
			values = ctx.Run
		case "mockcall":
			if ctx.Calls != nil {
				for _, call := range ctx.Calls(p.name) {
					if call.Method == p.method && matchesPath(p.path, call.Path) {
						return requestValue(call.Request, p.key)
					}
				}
			}
			return "", fmt.Errorf("no matching call")
		}
		v, ok := values[p.key]
		if !ok {
			return "", fmt.Errorf("missing value")
		}
		return v, nil
	})
}

func matchesPath(pattern, path string) bool {
	a, b := strings.Split(pattern, "/"), strings.Split(path, "/")
	if len(a) != len(b) {
		return false
	}
	for i, part := range a {
		if part != b[i] && !(part == ":id" && b[i] != "") {
			return false
		}
	}
	return true
}

func requestValue(body, path string) (string, error) {
	var root any
	if json.Valid([]byte(body)) {
		dec := json.NewDecoder(strings.NewReader(body))
		dec.UseNumber()
		if err := dec.Decode(&root); err != nil {
			return "", err
		}
	} else {
		obj, err := formBody(body)
		if err != nil {
			return "", err
		}
		root = obj
	}
	v, ok, err := JSONPath(path, root, root)
	if err != nil {
		return "", err
	}
	if !ok {
		return "", fmt.Errorf("missing request value at %s", path)
	}
	switch v.(type) {
	case string, bool, json.Number:
		return fmt.Sprint(v), nil
	}
	return "", fmt.Errorf("expected scalar request value at %s", path)
}

var formKey = regexp.MustCompile(`^[^\[\]]+(?:\[[^\[\]]+\])*$`)

func formBody(body string) (map[string]any, error) {
	form, err := url.ParseQuery(body)
	if err != nil || !strings.Contains(body, "=") || strings.HasPrefix(strings.TrimSpace(body), "{") {
		return nil, fmt.Errorf("invalid JSON or form request")
	}
	obj := map[string]any{}
	for key, vs := range form {
		if len(vs) != 1 || !formKey.MatchString(key) {
			return nil, fmt.Errorf("ambiguous form key %q", key)
		}
		parts := strings.Split(strings.ReplaceAll(key, "]", ""), "[")
		cur := obj
		for _, part := range parts[:len(parts)-1] {
			if cur[part] == nil {
				cur[part] = map[string]any{}
			}
			cur, _ = cur[part].(map[string]any)
			if cur == nil {
				return nil, fmt.Errorf("conflicting form key %q", key)
			}
		}
		last := parts[len(parts)-1]
		if cur[last] != nil {
			return nil, fmt.Errorf("conflicting form key %q", key)
		}
		cur[last] = vs[0]
	}
	return obj, nil
}
