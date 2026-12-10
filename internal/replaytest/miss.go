package replaytest

import (
	"encoding/json"
	"fmt"
	"regexp"
	"sort"
	"strconv"
	"strings"
)

// Miss messages and GraphQL labels.
//
// A request replay cannot answer is named in the run's failures: its method
// and key, and, for a JSON body, how it differs from the closest recording of
// the same key. A GraphQL body (a JSON object with a "query" string) is named
// by its operation, and compared with the recordings of the same operation
// on its variables. Only field paths are reported, never values: a body may
// carry anything the page sent.

// graphQLOpRe reads a named operation from a GraphQL document.
var graphQLOpRe = regexp.MustCompile(`^(query|mutation|subscription)\s+([_A-Za-z][_0-9A-Za-z]*)`)

// graphQLFieldRe reads the first root field (after an optional alias).
var graphQLFieldRe = regexp.MustCompile(`^(?:[_A-Za-z][_0-9A-Za-z]*\s*:\s*)?([_A-Za-z][_0-9A-Za-z]*)`)

// GraphQLOperation labels a request body as a GraphQL operation: its
// operationName, else the name in its query ("query ClientList"), else, for
// an anonymous operation, its type and first root field
// ("query{time_entries}"). ok is false for a body that is not a GraphQL JSON
// request.
func GraphQLOperation(body string) (label string, ok bool) {
	b := strings.TrimSpace(body)
	if b == "" || b[0] != '{' {
		return "", false
	}
	var req struct {
		Query         *string `json:"query"`
		OperationName *string `json:"operationName"`
	}
	if json.Unmarshal([]byte(b), &req) != nil || req.Query == nil {
		return "", false
	}
	if req.OperationName != nil && *req.OperationName != "" {
		return *req.OperationName, true
	}
	q := stripGraphQLComments(*req.Query)
	if m := graphQLOpRe.FindStringSubmatch(q); m != nil {
		return m[2], true
	}
	kind := "query"
	for _, k := range []string{"mutation", "subscription", "query"} {
		if strings.HasPrefix(q, k) {
			kind = k
			break
		}
	}
	// The selection set starts at the first "{" outside the variable
	// definitions' parentheses.
	depth, start := 0, -1
	for i, r := range q {
		switch r {
		case '(':
			depth++
		case ')':
			depth--
		case '{':
			if depth == 0 {
				start = i
			}
		}
		if start >= 0 {
			break
		}
	}
	if start < 0 {
		return kind, true
	}
	if m := graphQLFieldRe.FindStringSubmatch(strings.TrimSpace(q[start+1:])); m != nil {
		return kind + "{" + m[1] + "}", true
	}
	return kind, true
}

// stripGraphQLComments drops "#" comments and leading space.
func stripGraphQLComments(q string) string {
	var b strings.Builder
	for _, line := range strings.Split(q, "\n") {
		if i := strings.IndexByte(line, '#'); i >= 0 {
			line = line[:i]
		}
		b.WriteString(line)
		b.WriteByte('\n')
	}
	return strings.TrimSpace(b.String())
}

// recordingOp is a recording's GraphQL operation label, or "".
func recordingOp(r Recording) string {
	if op, ok := GraphQLOperation(r.RequestBody); ok {
		return op
	}
	return ""
}

// labelledKey is the key `show` lists: recKey with the GraphQL operation
// before the body signature ("POST /graphql op=ClientList #ab12…").
func labelledKey(r Recording) string {
	key := recKey(r)
	op := recordingOp(r)
	if op == "" {
		return key
	}
	if r.RequestBodySig != "" {
		return strings.TrimSuffix(key, " #"+r.RequestBodySig) + " op=" + op + " #" + r.RequestBodySig
	}
	return key + " op=" + op
}

// opKey is a GraphQL recording's key by operation alone, without the body
// signature ("POST /graphql op=ClientList"): every recording of that
// operation, told apart by occurrence. "" for a recording that is not
// GraphQL.
func opKey(r Recording) string {
	op := recordingOp(r)
	if op == "" {
		return ""
	}
	key := recKey(r)
	if r.RequestBodySig != "" {
		key = strings.TrimSuffix(key, " #"+r.RequestBodySig)
	}
	return key + " op=" + op
}

// keyNames reports whether key names r: as show lists it, as recKey writes
// it (scenarios and scripts written before labels), or by operation alone.
func keyNames(r Recording, key string) bool {
	return key == recKey(r) || key == labelledKey(r) || (key != "" && key == opKey(r))
}

// maxMissFields bounds the field paths a miss message lists.
const maxMissFields = 5

// missError explains why no recording of key k answers a request: there is
// none, or none whose body matches. It names the request, and for a JSON
// body lists the fields that differ from the closest recording of the same
// key (for GraphQL, of the same operation, on its variables).
func (rs *replayServer) missError(k string, q []*replayQueued, kind requestKind, body string) error {
	var cands []*Recording
	for _, c := range q {
		if (c.rec.Kind == KindDocument) == (kind == reqDocument) {
			cands = append(cands, c.rec)
		}
	}
	op, isGQL := GraphQLOperation(body)
	what := k
	if isGQL {
		what = k + " (GraphQL " + op + ")"
	}
	if len(cands) == 0 {
		return fmt.Errorf("no recording of %s", what)
	}
	if isGQL {
		var same []*Recording
		var ops []string
		seen := map[string]bool{}
		for _, r := range cands {
			rop := recordingOp(*r)
			if rop == op {
				same = append(same, r)
			} else if rop != "" && !seen[rop] {
				seen[rop] = true
				ops = append(ops, rop)
			}
		}
		if len(same) == 0 {
			sort.Strings(ops)
			msg := fmt.Sprintf("no recording of %s: the recording has no %s operation on this endpoint", what, op)
			if len(ops) > 0 {
				msg += "; it has " + joinFew(ops, 8)
			}
			return fmt.Errorf("%s", msg)
		}
		cands = same
	}
	best, diff := closestRecording(cands, body, rs.ignoreFields)
	msg := fmt.Sprintf("no recording of %s matches this request body (%d recorded with other bodies)", what, len(cands))
	if best != nil && len(diff) > 0 {
		msg += fmt.Sprintf("; closest is %s, which differs at %s", labelledKey(*best), joinFew(diff, maxMissFields))
	}
	return fmt.Errorf("%s", msg)
}

// closestRecording picks the candidate whose JSON request body differs from
// body at the fewest fields, and returns those fields. For a body that is not
// JSON it returns nil.
func closestRecording(cands []*Recording, body string, ignore []string) (*Recording, []string) {
	var act any
	if json.Unmarshal([]byte(strings.TrimSpace(body)), &act) != nil {
		return nil, nil
	}
	var best *Recording
	var bestDiff []string
	for _, r := range cands {
		var rec any
		if r.RequestBody == "" || json.Unmarshal([]byte(strings.TrimSpace(r.RequestBody)), &rec) != nil {
			continue
		}
		var d []string
		jsonDiff(rec, act, nil, ignore, &d)
		if best == nil || len(d) < len(bestDiff) {
			best, bestDiff = r, d
		}
	}
	if best == nil {
		return nil, nil
	}
	sort.Strings(bestDiff)
	return best, bestDiff
}

// jsonDiff lists the paths where a live JSON value differs from a recorded
// one, by the same rules replay matches with (jsonValueMatches): redacted,
// ignored and volatile values match. Each path is marked with how it
// differs, never with a value.
func jsonDiff(rec, act any, path []string, ignore []string, out *[]string) {
	name := func() string {
		if len(path) == 0 {
			return "(body)"
		}
		return strings.Join(path, ".")
	}
	if jsonValueMatches(rec, act, path, ignore) {
		return
	}
	switch r := rec.(type) {
	case map[string]any:
		a, ok := act.(map[string]any)
		if !ok {
			*out = append(*out, name()+" (an object in the recording, "+jsonKind(act)+" in the request)")
			return
		}
		for k, rv := range r {
			p := append(path[:len(path):len(path)], k)
			av, ok := a[k]
			if !ok {
				*out = append(*out, strings.Join(p, ".")+" (only in the recording)")
				continue
			}
			jsonDiff(rv, av, p, ignore, out)
		}
		for k := range a {
			if _, ok := r[k]; !ok {
				*out = append(*out, strings.Join(append(path[:len(path):len(path)], k), ".")+" (only in the request)")
			}
		}
		return
	case []any:
		a, ok := act.([]any)
		if !ok {
			*out = append(*out, name()+" (an array in the recording, "+jsonKind(act)+" in the request)")
			return
		}
		if len(a) != len(r) {
			*out = append(*out, fmt.Sprintf("%s (%d items recorded, %d in the request)", name(), len(r), len(a)))
			return
		}
		for i := range r {
			jsonDiff(r[i], a[i], append(path[:len(path):len(path)], strconv.Itoa(i)), ignore, out)
		}
		return
	}
	if jsonKind(rec) != jsonKind(act) {
		*out = append(*out, name()+" ("+jsonKind(rec)+" in the recording, "+jsonKind(act)+" in the request)")
		return
	}
	*out = append(*out, name()+" (value differs)")
}

func jsonKind(v any) string {
	switch v.(type) {
	case nil:
		return "null"
	case string:
		return "a string"
	case float64:
		return "a number"
	case bool:
		return "a boolean"
	case map[string]any:
		return "an object"
	case []any:
		return "an array"
	}
	return "a value"
}
