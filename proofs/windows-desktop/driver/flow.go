package main

import (
	"encoding/json"
	"fmt"
	"os"
	"regexp"
	"sort"
	"strings"
)

// Step is one thing a person did, named as UI Automation names the control.
type Step struct {
	Action string `json:"action"`
	ID     string `json:"id"`
	Name   string `json:"name,omitempty"`
	Type   string `json:"type,omitempty"`
	Value  string `json:"value,omitempty"`
	Secret bool   `json:"secret,omitempty"` // typed into a password box; the value was never sent
}

// Flow is a recording: what was done and what the window then said.
type Flow struct {
	Steps []Step            `json:"steps"`
	Texts map[string]string `json:"texts"`
}

// Winapp runs one winapp command and returns its stdout.
type Winapp func(args ...string) (string, error)

// Replay does the steps with winapp and nothing else, then compares the texts.
func Replay(winapp Winapp, app string, f Flow) error {
	for i, s := range f.Steps {
		args := []string{"ui", "invoke", s.ID, "-a", app, "--action", s.Action}
		if s.Action == "set-value" {
			value := s.Value
			if s.Secret {
				var ok bool
				if value, ok = os.LookupEnv("FLOW_SECRET_" + strings.ToUpper(s.ID)); !ok {
					return fmt.Errorf("step %d types a password that was not recorded: set FLOW_SECRET_%s", i+1, strings.ToUpper(s.ID))
				}
			}
			args = []string{"ui", "set-value", s.ID, value, "-a", app}
		}
		if out, err := winapp(args...); err != nil {
			return fmt.Errorf("step %d (%s %s): %w: %s", i+1, s.Action, s.ID, err, out)
		}
	}
	ids := make([]string, 0, len(f.Texts))
	for id := range f.Texts {
		ids = append(ids, id)
	}
	sort.Strings(ids)
	for _, id := range ids {
		if _, err := winapp("ui", "wait-for", id, "-a", app, "--value", f.Texts[id], "--timeout", "5000"); err != nil {
			now, _ := winapp("ui", "get-value", id, "-a", app)
			return fmt.Errorf("%s says %q, the recording said %q", id, strings.TrimSpace(now), f.Texts[id])
		}
	}
	return nil
}

// A selector winapp made up itself ends in a hash of this run and names nothing in the next.
var slug = regexp.MustCompile(`^[a-z]{2,3}-(.*-)?[0-9a-f]{4}$`)

// Texts reads the labels of the app's windows that have a name of their own.
func Texts(winapp Winapp, app string) (map[string]string, error) {
	out, err := winapp("ui", "inspect", "-a", app, "--json")
	if err != nil {
		return nil, err
	}
	var tree any
	if err := json.Unmarshal([]byte(out), &tree); err != nil {
		return nil, err
	}
	texts := map[string]string{}
	var walk func(any)
	walk = func(n any) {
		switch n := n.(type) {
		case []any:
			for _, c := range n {
				walk(c)
			}
		case map[string]any:
			id, _ := n["selector"].(string)
			name, _ := n["name"].(string)
			if n["type"] == "Text" && id != "" && name != "" && !slug.MatchString(id) {
				texts[id] = name
			}
			for _, c := range n {
				walk(c)
			}
		}
	}
	walk(tree)
	return texts, nil
}
