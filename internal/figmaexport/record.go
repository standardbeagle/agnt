package figmaexport

import (
	"encoding/json"
	"errors"
	"fmt"
	"regexp"
	"strings"
	"time"
)

type result struct {
	Resources Resources         `json:"resources"`
	Fonts     []Resolved        `json:"fonts"`
	Nodes     map[string]string `json:"nodes"`
	Errors    [][]string        `json:"errors"`
	Rows      [][]any           `json:"rows"`
	IDs       map[string]string `json:"ids"`
	Component string            `json:"component"`
	Notes     string            `json:"notes"`
	Recovered bool              `json:"recovered"`
	Discarded bool              `json:"discarded"`
	Finished  bool              `json:"finished"`
}

var nodeID = regexp.MustCompile("^I?[0-9]+:[0-9]+$")
var ambiguous = errors.New("ambiguous ownership: missing, invalid or duplicated Figma ids. Nothing was recorded")
var invalid = errors.New("invalid Figma result. Call next and send the result exactly as returned")

func unwrap(v any) (string, error) {
	for range 5 {
		switch s := v.(type) {
		case string:
			s = strings.TrimSpace(s)
			if strings.HasPrefix(s, "agnt.figma.result/1 ") {
				return s, nil
			}
			if len(s) > 1<<20 || json.Unmarshal([]byte(s), &v) != nil {
				return "", invalid
			}
		case object:
			if inner, ok := s["result"]; ok {
				v = inner
				continue
			}
			b, err := json.Marshal([]any{s})
			return string(b), err
		default:
			b, err := json.Marshal(v)
			if err != nil {
				return "", invalid
			}
			if len(b) > 0 && b[0] == '[' {
				return string(b), nil
			}
			if json.Unmarshal(b, &v) != nil {
				return "", invalid
			}
		}
	}
	return "", invalid
}

// Record accepts an exact retry or validates the current result before publication.
func Record(root, slug, step string, value any) error {
	raw, err := unwrap(value)
	if err != nil {
		return err
	}
	if len(raw) > 64000 {
		return invalid
	}
	return locked(root, slug, func(e *Export) (bool, error) {
		if receipt, ok := e.Steps[step]; ok && receipt.Digest == digest([]byte(raw)) {
			return false, nil
		}
		if e.Status != "building" {
			return false, errors.New("export is no longer building")
		}
		j, _, _, err := e.current()
		if err != nil {
			return false, err
		}
		if j.key != step {
			return false, fmt.Errorf("expected %s, got %s", j.key, step)
		}
		sum := j.sum()
		var data result
		if j.kind == "images" {
			var bodies []struct{ ImageHash string }
			if json.Unmarshal([]byte(raw), &bodies) != nil || len(bodies) != len(j.images) {
				return false, invalid
			}
			for i, id := range j.images {
				if bodies[i].ImageHash != e.Plan.Images[id].SHA1 {
					return false, fmt.Errorf("upload hash mismatch for %s", e.Plan.Images[id].File)
				}
			}
		} else {
			parts := strings.SplitN(raw, " ", 5)
			if len(parts) != 5 || parts[0] != "agnt.figma.result/1" || parts[1] != step {
				return false, invalid
			}
			if parts[2] != sum {
				return false, errors.New("unknown runner checksum. Call next again")
			}
			if checksum(parts[4]) != parts[3] || !uniqueResultKeys(json.NewDecoder(strings.NewReader(parts[4])), 0) || decode([]byte(parts[4]), &data) != nil {
				return false, invalid
			}
			if j.kind == "discard" && data.Finished {
				// The finish step ran and only its result was lost. Go back to it.
				e.Discarding = false
				return true, nil
			}
			if err = e.accept(j, data); err != nil {
				return false, err
			}
		}
		e.Steps[step] = Receipt{sum, time.Now().UTC(), data.Recovered, digest([]byte(raw))}
		return true, nil
	})
}

func (e *Export) accept(j job, d result) error {
	seen := map[string]bool{}
	claim := func(id string) bool {
		if len(id) > 40 || !nodeID.MatchString(id) || seen[id] {
			return false
		}
		seen[id] = true
		return true
	}
	r := e.Resources
	if j.kind == "begin" {
		r = d.Resources
	}
	if j.kind != "discard" {
		for _, id := range []string{r.Notes, r.StatusLine, r.Staging, r.Holder} {
			if !claim(id) {
				return ambiguous
			}
		}
		for _, id := range r.Images {
			if !claim(id) {
				return ambiguous
			}
		}
		for _, n := range e.Nodes {
			if !claim(n.FigmaNodeID) {
				return ambiguous
			}
		}
		for _, id := range e.NoteIDs {
			if !claim(id) {
				return ambiguous
			}
		}
		// The Plugin API prefixes variable and collection ids, unlike layer ids.
		if r.Collection != "" && !claimResource(seen, r.Collection, "VariableCollectionId:") {
			return ambiguous
		}
		for _, id := range r.Vars {
			if !claimResource(seen, id, "VariableID:") {
				return ambiguous
			}
		}
	}
	if j.kind != "build" && len(d.Nodes) > 0 || j.kind != "notes" && len(d.IDs) > 0 || j.kind != "check" && len(d.Rows) > 0 {
		return invalid
	}
	switch j.kind {
	case "begin":
		if len(r.Images) != len(e.Plan.Images) || len(r.Vars) != len(e.Plan.Vars) || (len(r.Vars) > 0) != (r.Collection != "") {
			return ambiguous
		}
		for id := range e.Plan.Images {
			if r.Images[id] == "" {
				return ambiguous
			}
		}
		for _, v := range e.Plan.Vars {
			if r.Vars[v.DeclID] == "" {
				return ambiguous
			}
		}
		e.Resources = r
		return e.recordFonts(d.Fonts)
	case "build":
		if len(d.Nodes) != len(j.nodes) {
			return ambiguous
		}
		layers := map[string]*Node{}
		for _, n := range j.nodes {
			id := d.Nodes[n.ID]
			if !claim(id) || e.Nodes[n.ID].FigmaNodeID != "" {
				return ambiguous
			}
			layers[n.ID] = n
			e.Nodes[n.ID] = Correspondence{id, j.key, n.Role, n.SnapshotNodes, n.Inv}
		}
		// The last fragment can also finish frames created in earlier steps.
		if len(d.Errors) > 0 {
			byID := map[string]*Node{}
			for _, n := range flatten(e.Plan.Root) {
				byID[n.ID] = n
			}
			for _, close := range j.payload["close"].([]object) {
				id := close["id"].(string)
				layers[id] = byID[id]
			}
		}
		for _, entry := range d.Errors {
			if len(entry) != 3 || layers[entry[0]] == nil || !validName(entry[1]) || entry[2] == "" {
				return invalid
			}
			e.limit(layers[entry[0]], entry[1], "", "Figma refused "+entry[1]+".", entry[2], "does not map")
		}
	case "check":
		return e.compare(j.nodes, d.Rows)
	case "notes":
		blocks := j.payload["blocks"].([]block)
		if len(d.IDs) != len(blocks) {
			return ambiguous
		}
		for _, b := range blocks {
			id := d.IDs[b[0].(string)]
			if !claim(id) {
				return ambiguous
			}
			e.NoteIDs = append(e.NoteIDs, id)
		}
	case "finish":
		if d.Component != e.Nodes[e.Plan.Root.ID].FigmaNodeID || d.Notes != r.Notes {
			return ambiguous
		}
		e.Status = "complete"
	case "discard":
		if !d.Discarded {
			return invalid
		}
		e.Status = "discarded"
	default:
		return invalid
	}
	return nil
}

func claimResource(seen map[string]bool, id, prefix string) bool {
	if !nodeID.MatchString(strings.TrimPrefix(id, prefix)) || seen[id] {
		return false
	}
	seen[id] = true
	return true
}

// encoding/json otherwise accepts the last of two results for a plan id.
func uniqueResultKeys(dec *json.Decoder, depth int) bool {
	if depth > 12 {
		return false
	}
	tok, err := dec.Token()
	if err != nil {
		return false
	}
	if tok != json.Delim('{') && tok != json.Delim('[') {
		return true
	}
	seen := map[string]bool{}
	for dec.More() {
		if tok == json.Delim('{') {
			key, err := dec.Token()
			if err != nil {
				return false
			}
			name, ok := key.(string)
			if !ok || seen[name] {
				return false
			}
			seen[name] = true
		}
		if !uniqueResultKeys(dec, depth+1) {
			return false
		}
	}
	_, err = dec.Token()
	return err == nil
}
