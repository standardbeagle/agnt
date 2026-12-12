package replaytest

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"net/url"
	"strconv"
	"strings"
)

// Targeted edits to a recorded scenario, for the coding assistant driving
// replaytest: change a value in a recorded response, turn a recording into an
// edge case, follow another team's API change, without hand-editing JSON.
// The result is validated before anything is written; the caller keeps the
// pre-edit version and re-runs redaction (see the replaytest tool's edit).
//
// Fuzz presets mutate every response at replay time and are not saved; an
// edit changes one recording on disk, by name, and is reviewable in a diff.

// Edit operations.
const (
	EditSet           = "set"            // set the value at path (path "" = the whole body)
	EditRemove        = "remove"         // remove the key or element at path
	EditRepeat        = "repeat"         // grow or shrink the array at path to count elements
	EditSetStatus     = "set_status"     // set the recording's HTTP status
	EditDropRecording = "drop_recording" // remove the recording
	EditSetStep       = "set_step"       // change a step's selector and/or typed value
	// EditSetIgnoreBodyFields replaces the scenario's IgnoreBodyFields with
	// Fields (an empty list clears it).
	EditSetIgnoreBodyFields = "set_ignore_body_fields"
	// EditSetDOMSimilarity sets the skeleton similarity a step needs
	// (Value, above 0 and at most 1).
	EditSetDOMSimilarity = "set_dom_similarity"
	// EditSetIgnoreQuery replaces the scenario's IgnoreQuery with Fields:
	// query parameters whose values replay does not compare (an empty list
	// clears it).
	EditSetIgnoreQuery = "set_ignore_query"
	// EditSetIgnoreErrors replaces the scenario's IgnoreErrors with Fields:
	// substrings of page errors that do not fail a run (an empty list
	// clears it).
	EditSetIgnoreErrors = "set_ignore_errors"
)

// MaxRepeat bounds repeat, so an edit cannot write an unbounded fixture.
const MaxRepeat = 100000

// MaxEditedBody bounds an edited body (8 MiB).
const MaxEditedBody = 8 << 20

// EditOp is one targeted change.
type EditOp struct {
	Op string `json:"op"`
	// Recording names the recording by its key, as `show` lists it
	// ("GET /api/orders ?user", "POST https://pay.test/charge #ab12cd34ef56ab78").
	Recording string `json:"recording,omitempty"`
	// Occurrence picks one of several recordings with the same key (1-based).
	Occurrence int `json:"occurrence,omitempty"`
	// Path is a dot path into the JSON body: "items.0.email". "*" matches
	// every element or field at that level. "" is the whole body.
	Path string `json:"path,omitempty"`
	// Value is any JSON value: set's new value, set_status's status.
	Value any `json:"value,omitempty"`
	Count int `json:"count,omitempty"`
	// Step is the step index for set_step.
	Step *int `json:"step,omitempty"`
	// Selector and Input are set_step's new selector and typed value.
	Selector *string `json:"selector,omitempty"`
	Input    *string `json:"input,omitempty"`
	// Fields is set_ignore_body_fields' list: request-body field names, or
	// dot paths from the body's root ("*" for any key or index); and
	// set_ignore_query's: query parameter names; set_ignore_errors': substrings
	// of page errors.
	Fields []string `json:"fields,omitempty"`
}

// keepsBaselines reports whether op leaves rendered data alone, so the
// steps' DOM baselines stay valid.
func (op EditOp) keepsBaselines() bool {
	return op.Op == EditSetIgnoreBodyFields || op.Op == EditSetDOMSimilarity || op.Op == EditSetIgnoreQuery || op.Op == EditSetIgnoreErrors
}

// ApplyEdits returns a copy of sc with ops applied, a line per op saying what
// it changed, or an error naming the first op that cannot apply. sc is not
// modified. DOM baselines are cleared, since edited data renders
// differently, and the next replay captures new ones; an edit that only
// changes how replay matches (ignore_body_fields, ignore_query, ignore_errors,
// dom_similarity) keeps them.
func ApplyEdits(sc *Scenario, ops []EditOp) (*Scenario, []string, error) {
	if len(ops) == 0 {
		return nil, nil, fmt.Errorf("no operations given")
	}
	data, err := json.Marshal(sc)
	if err != nil {
		return nil, nil, err
	}
	var out Scenario
	if err := json.Unmarshal(data, &out); err != nil {
		return nil, nil, err
	}
	if out.Blobs == nil {
		out.Blobs = map[string]string{}
	}
	var notes []string
	clearBaselines := false
	for i, op := range ops {
		clearBaselines = clearBaselines || !op.keepsBaselines()
		note, err := applyEdit(&out, op)
		if err != nil {
			return nil, nil, fmt.Errorf("operation %d (%s): %w", i+1, op.Op, err)
		}
		notes = append(notes, note)
	}
	gcOrphanBlobs(&out)
	for i := range out.Steps {
		out.Steps[i].Index = i
		if clearBaselines {
			out.Steps[i].DOMSignature = ""
			out.Steps[i].DOMSkeleton = nil
		}
	}
	if err := ValidateScenario(&out); err != nil {
		return nil, nil, fmt.Errorf("the edited scenario is not valid: %w", err)
	}
	return &out, notes, nil
}

func applyEdit(sc *Scenario, op EditOp) (string, error) {
	switch op.Op {
	case EditSetStep:
		if op.Step == nil || *op.Step < 0 || *op.Step >= len(sc.Steps) {
			return "", fmt.Errorf("step must be an index from 0 to %d", len(sc.Steps)-1)
		}
		if op.Selector == nil && op.Input == nil {
			return "", fmt.Errorf("give selector and/or input")
		}
		st := &sc.Steps[*op.Step]
		if op.Selector != nil {
			if strings.TrimSpace(*op.Selector) == "" {
				return "", fmt.Errorf("selector is empty")
			}
			st.Selector = *op.Selector
		}
		if op.Input != nil {
			if st.Kind != StepInput {
				return "", fmt.Errorf("step %d is a %s step; only an input step has a typed value", *op.Step, st.Kind)
			}
			st.Value = *op.Input
		}
		return fmt.Sprintf("step %d updated", *op.Step), nil
	case EditSetIgnoreBodyFields:
		var fields []string
		for _, f := range op.Fields {
			f = strings.TrimSpace(f)
			if f == "" || strings.HasPrefix(f, ".") || strings.HasSuffix(f, ".") || strings.Contains(f, "..") {
				return "", fmt.Errorf("field %q is not a name or a dot path", f)
			}
			fields = append(fields, f)
		}
		sc.IgnoreBodyFields = fields
		if len(fields) == 0 {
			return "ignore_body_fields cleared", nil
		}
		return "ignore_body_fields: " + strings.Join(fields, ", "), nil
	case EditSetIgnoreQuery:
		var keys []string
		for _, f := range op.Fields {
			f = strings.TrimSpace(f)
			if f == "" || strings.ContainsAny(f, "&=?# ") {
				return "", fmt.Errorf("query parameter %q is not a parameter name", f)
			}
			keys = append(keys, f)
		}
		sc.IgnoreQuery = keys
		if len(keys) == 0 {
			return "ignore_query cleared", nil
		}
		return "ignore_query: " + strings.Join(keys, ", "), nil
	case EditSetIgnoreErrors:
		var subs []string
		for _, f := range op.Fields {
			if f = strings.TrimSpace(f); f != "" {
				subs = append(subs, f)
			}
		}
		if len(subs) < len(op.Fields) {
			return "", fmt.Errorf("an ignore_errors entry is empty; it would ignore every error")
		}
		sc.IgnoreErrors = subs
		if len(subs) == 0 {
			return "ignore_errors cleared", nil
		}
		return "ignore_errors: " + strings.Join(subs, "; "), nil
	case EditSetDOMSimilarity:
		v, ok := op.Value.(float64)
		if !ok {
			raw, _ := json.Marshal(op.Value)
			if err := json.Unmarshal(raw, &v); err != nil {
				return "", fmt.Errorf("value must be a number above 0 and at most 1")
			}
		}
		if !(v > 0 && v <= 1) {
			return "", fmt.Errorf("value must be a number above 0 and at most 1")
		}
		sc.DOMSimilarity = v
		return fmt.Sprintf("dom_similarity %.2f", v), nil
	}

	idx, err := findRecording(sc, op.Recording, op.Occurrence)
	if err != nil {
		return "", err
	}
	rec := &sc.Recordings[idx]
	key := recKey(*rec)
	switch op.Op {
	case EditDropRecording:
		sc.Recordings = append(sc.Recordings[:idx], sc.Recordings[idx+1:]...)
		return "dropped " + key, nil
	case EditSetStatus:
		var status int
		raw, _ := json.Marshal(op.Value)
		if err := json.Unmarshal(raw, &status); err != nil || status < 100 || status > 599 {
			return "", fmt.Errorf("value must be an HTTP status from 100 to 599")
		}
		rec.Status = status
		return fmt.Sprintf("%s status %d", key, status), nil
	case EditSet, EditRemove, EditRepeat:
		body := sc.Blobs[rec.BodyRef]
		nb, n, err := editBody(body, op)
		if err != nil {
			return "", err
		}
		if len(nb) > MaxEditedBody {
			return "", fmt.Errorf("the edited body is %d bytes, over the %d-byte limit", len(nb), MaxEditedBody)
		}
		// A body may be shared by coalesced recordings; give this one its own.
		ref := rec.BodyRef
		if blobShared(sc, ref) {
			ref = freshBlobRef(sc)
		}
		sc.Blobs[ref] = nb
		rec.BodyRef = ref
		rec.Truncated = false
		where := op.Path
		if where == "" {
			where = "the body"
		}
		return fmt.Sprintf("%s: %s %s (%d value(s))", key, op.Op, where, n), nil
	default:
		return "", fmt.Errorf("unknown op %q (set, remove, repeat, set_status, drop_recording, set_step, set_ignore_body_fields, set_ignore_query, set_ignore_errors, set_dom_similarity)", op.Op)
	}
}

func findRecording(sc *Scenario, key string, occurrence int) (int, error) {
	if key == "" {
		return 0, fmt.Errorf("recording is required: the key as show lists it")
	}
	var hits []int
	for i, r := range sc.Recordings {
		if keyNames(r, key) {
			hits = append(hits, i)
		}
	}
	switch {
	case len(hits) == 0:
		keys := RecordingKeys(sc)
		return 0, fmt.Errorf("no recording %q; the scenario has: %s", key, strings.Join(keys, "; "))
	case occurrence == 0 && len(hits) > 1:
		return 0, fmt.Errorf("%d recordings have key %q; pick one with occurrence 1..%d", len(hits), key, len(hits))
	case occurrence == 0:
		return hits[0], nil
	case occurrence < 1 || occurrence > len(hits):
		return 0, fmt.Errorf("occurrence must be 1..%d for %q", len(hits), key)
	}
	return hits[occurrence-1], nil
}

func blobShared(sc *Scenario, ref string) bool {
	n := 0
	for _, r := range sc.Recordings {
		if r.BodyRef == ref {
			n++
		}
	}
	return n > 1
}

func freshBlobRef(sc *Scenario) string {
	for i := len(sc.Blobs); ; i++ {
		ref := "blob:" + strconv.Itoa(i)
		if _, ok := sc.Blobs[ref]; !ok {
			return ref
		}
	}
}

// editBody applies a set/remove/repeat to a body and returns the new body and
// how many values the path reached.
func editBody(body string, op EditOp) (string, int, error) {
	var raw []byte
	if op.Op == EditSet {
		if op.Value == nil {
			return "", 0, fmt.Errorf("set needs a value (to drop a field, use remove)")
		}
		var err error
		if raw, err = json.Marshal(op.Value); err != nil {
			return "", 0, fmt.Errorf("value is not JSON: %v", err)
		}
	}
	if op.Path == "" {
		if op.Op != EditSet {
			return "", 0, fmt.Errorf("%s needs a path", op.Op)
		}
		if s, ok := op.Value.(string); ok {
			return s, 1, nil // a string sets a text body as is
		}
		return string(raw), 1, nil
	}
	doc, err := parseOrdered(body)
	if err != nil {
		return "", 0, fmt.Errorf("the recorded body is not JSON, so a path cannot address it (use path \"\" to replace the whole body): %v", err)
	}
	var val any
	if op.Op == EditSet {
		if val, err = parseOrdered(string(raw)); err != nil {
			return "", 0, fmt.Errorf("value is not JSON: %v", err)
		}
	}
	if op.Op == EditRepeat && (op.Count < 0 || op.Count > MaxRepeat) {
		return "", 0, fmt.Errorf("count must be 0..%d", MaxRepeat)
	}
	segs := strings.Split(op.Path, ".")
	n := 0
	doc, err = walkEdit(doc, segs, op, val, &n)
	if err != nil {
		return "", 0, err
	}
	if n == 0 {
		return "", 0, fmt.Errorf("path %q matches nothing in the body", op.Path)
	}
	var b bytes.Buffer
	writeOrdered(&b, doc)
	return b.String(), n, nil
}

// walkEdit applies op at the end of segs under node and returns the new node.
func walkEdit(node any, segs []string, op EditOp, val any, n *int) (any, error) {
	seg, last := segs[0], len(segs) == 1
	switch v := node.(type) {
	case *orderedObject:
		var names []string
		if seg == "*" {
			names = append(names, v.keys...)
		} else {
			names = []string{seg}
		}
		for _, name := range names {
			cur, ok := v.get(name)
			if last {
				switch op.Op {
				case EditSet:
					v.set(name, val)
					*n++
				case EditRemove:
					if ok {
						v.remove(name)
						*n++
					}
				case EditRepeat:
					if !ok {
						continue
					}
					arr, isArr := cur.([]any)
					if !isArr {
						return nil, fmt.Errorf("%q is not an array", name)
					}
					v.set(name, repeatArray(arr, op.Count))
					*n++
				}
				continue
			}
			if !ok {
				if seg == "*" {
					continue
				}
				return nil, fmt.Errorf("no field %q", name)
			}
			nv, err := walkEdit(cur, segs[1:], op, val, n)
			if err != nil {
				return nil, err
			}
			v.set(name, nv)
		}
		return v, nil
	case []any:
		var idxs []int
		if seg == "*" {
			for i := range v {
				idxs = append(idxs, i)
			}
		} else {
			i, err := strconv.Atoi(seg)
			if err != nil || i < 0 || i >= len(v) {
				return nil, fmt.Errorf("index %q is not in 0..%d", seg, len(v)-1)
			}
			idxs = []int{i}
		}
		if last && op.Op == EditRemove {
			drop := map[int]bool{}
			for _, i := range idxs {
				drop[i] = true
			}
			out := v[:0:0]
			for i, e := range v {
				if !drop[i] {
					out = append(out, e)
				}
			}
			*n += len(idxs)
			return out, nil
		}
		for _, i := range idxs {
			if last {
				switch op.Op {
				case EditSet:
					v[i] = val
					*n++
				case EditRepeat:
					arr, isArr := v[i].([]any)
					if !isArr {
						return nil, fmt.Errorf("element %d is not an array", i)
					}
					v[i] = repeatArray(arr, op.Count)
					*n++
				}
				continue
			}
			nv, err := walkEdit(v[i], segs[1:], op, val, n)
			if err != nil {
				return nil, err
			}
			v[i] = nv
		}
		return v, nil
	default:
		return nil, fmt.Errorf("cannot descend into a %T at %q", node, seg)
	}
}

func repeatArray(arr []any, count int) []any {
	out := make([]any, 0, count)
	if len(arr) == 0 {
		return out
	}
	for i := 0; i < count; i++ {
		out = append(out, arr[i%len(arr)])
	}
	return out
}

// ValidateScenario rejects a scenario replay could not run as written.
func ValidateScenario(sc *Scenario) error {
	if err := ValidateName(sc.Name); err != nil {
		return err
	}
	if len(sc.Steps) == 0 {
		return fmt.Errorf("a scenario needs at least one step")
	}
	for i, st := range sc.Steps {
		switch st.Kind {
		case StepNavigate, StepClick, StepInput, StepSubmit:
		default:
			return fmt.Errorf("step %d: unknown kind %q", i, st.Kind)
		}
		if st.Kind != StepNavigate && strings.TrimSpace(st.Selector) == "" {
			return fmt.Errorf("step %d: a %s step needs a selector", i, st.Kind)
		}
		for _, a := range st.Assertions {
			if a.Type != AssertText && a.Type != AssertPresent {
				return fmt.Errorf("step %d: unknown assertion type %q", i, a.Type)
			}
			if a.Selector == "" {
				return fmt.Errorf("step %d: an assertion needs a selector", i)
			}
		}
	}
	for _, r := range sc.Recordings {
		key := recKey(r)
		if r.Match.Method == "" || strings.ContainsAny(r.Match.Method, " /") {
			return fmt.Errorf("%s: bad method", key)
		}
		if !strings.HasPrefix(r.Match.Path, "/") {
			return fmt.Errorf("%s: path must start with /", key)
		}
		if r.Match.Origin != "" {
			u, err := url.Parse(r.Match.Origin)
			if err != nil || u.Scheme == "" || u.Host == "" || (u.Path != "" && u.Path != "/") {
				return fmt.Errorf("%s: origin must be scheme://host[:port]", key)
			}
		}
		if r.Status < 100 || r.Status > 599 {
			return fmt.Errorf("%s: status %d is not an HTTP status", key, r.Status)
		}
		if r.Hits < 1 {
			return fmt.Errorf("%s: hits must be at least 1", key)
		}
		if _, ok := sc.Blobs[r.BodyRef]; !ok {
			return fmt.Errorf("%s: body %q is missing", key, r.BodyRef)
		}
	}
	return validateBodies(sc)
}

// validateBodies checks what replay serves from: every referenced body exists
// and decodes. LoadScenario runs only this, so scenarios saved by older
// versions that predate the edit rules still load.
func validateBodies(sc *Scenario) error {
	for _, r := range sc.Recordings {
		if r.BodyRef == "" {
			continue
		}
		b, ok := sc.Blobs[r.BodyRef]
		if !ok {
			return fmt.Errorf("%s: body %q is missing", recKey(r), r.BodyRef)
		}
		switch r.BodyEncoding {
		case "":
		case "base64":
			if _, err := base64.StdEncoding.DecodeString(b); err != nil {
				return fmt.Errorf("%s: invalid base64 body: %w", recKey(r), err)
			}
		default:
			return fmt.Errorf("%s: unknown body encoding %q", recKey(r), r.BodyEncoding)
		}
	}
	return nil
}

// --- order-preserving JSON ---------------------------------------------------

type orderedObject struct {
	keys []string
	vals map[string]any
}

func (o *orderedObject) get(k string) (any, bool) { v, ok := o.vals[k]; return v, ok }

func (o *orderedObject) set(k string, v any) {
	if _, ok := o.vals[k]; !ok {
		o.keys = append(o.keys, k)
	}
	o.vals[k] = v
}

func (o *orderedObject) remove(k string) {
	delete(o.vals, k)
	for i, key := range o.keys {
		if key == k {
			o.keys = append(o.keys[:i], o.keys[i+1:]...)
			return
		}
	}
}

func parseOrdered(s string) (any, error) {
	dec := json.NewDecoder(strings.NewReader(s))
	dec.UseNumber()
	v, err := readOrdered(dec)
	if err != nil {
		return nil, err
	}
	if _, err := dec.Token(); err != io.EOF {
		return nil, fmt.Errorf("trailing data after the JSON value")
	}
	return v, nil
}

func readOrdered(dec *json.Decoder) (any, error) {
	tok, err := dec.Token()
	if err != nil {
		return nil, err
	}
	switch t := tok.(type) {
	case json.Delim:
		switch t {
		case '{':
			o := &orderedObject{vals: map[string]any{}}
			for dec.More() {
				kt, err := dec.Token()
				if err != nil {
					return nil, err
				}
				k, _ := kt.(string)
				v, err := readOrdered(dec)
				if err != nil {
					return nil, err
				}
				o.set(k, v)
			}
			if _, err := dec.Token(); err != nil {
				return nil, err
			}
			return o, nil
		case '[':
			arr := []any{}
			for dec.More() {
				v, err := readOrdered(dec)
				if err != nil {
					return nil, err
				}
				arr = append(arr, v)
			}
			if _, err := dec.Token(); err != nil {
				return nil, err
			}
			return arr, nil
		}
		return nil, fmt.Errorf("unexpected %v", t)
	default:
		return t, nil
	}
}

func writeOrdered(b *bytes.Buffer, v any) {
	switch t := v.(type) {
	case *orderedObject:
		b.WriteByte('{')
		for i, k := range t.keys {
			if i > 0 {
				b.WriteByte(',')
			}
			b.Write(jsonString(k))
			b.WriteByte(':')
			writeOrdered(b, t.vals[k])
		}
		b.WriteByte('}')
	case []any:
		b.WriteByte('[')
		for i, e := range t {
			if i > 0 {
				b.WriteByte(',')
			}
			writeOrdered(b, e)
		}
		b.WriteByte(']')
	case string:
		b.Write(jsonString(t))
	default:
		raw, _ := json.Marshal(t)
		b.Write(raw)
	}
}
