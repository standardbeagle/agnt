package secaudit

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
)

// Mutation-test outcomes. A test passes when the app refused or safely
// handled the mutation, fails when it accepted it, and is not tested when
// agnt could not send it or the answer cannot decide either way.
const (
	MutationPassed    = "passed"
	MutationFailed    = "failed"
	MutationNotTested = "not_tested"
)

// MutationResult is what one recommended mutation test did when run.
type MutationResult struct {
	TestID   string       `json:"test_id"`
	Kind     MutationKind `json:"kind"`
	Method   string       `json:"method"`
	Path     string       `json:"path"`
	Outcome  string       `json:"outcome"`
	Status   int          `json:"status,omitempty"`   // status of the mutated request
	Judged   string       `json:"judged"`             // the rule agnt applied, in words
	Reason   string       `json:"reason,omitempty"`   // why not tested, or what failed
	Evidence string       `json:"evidence,omitempty"` // redacted response snippet
}

// executableKinds says, for each kind, whether agnt can run it as a single
// deterministic request pattern, and if not, why. The free-form "mutation"
// text of a suggestion is never executed: agnt runs the kind's own pattern
// on the suggestion's observed endpoint and parameter.
var executableKinds = map[MutationKind]string{
	MutRemoveAuth: "", MutMethodChange: "", MutMassAssign: "", MutForceState: "",
	MutTypeConfusion: "", MutOversizedBody: "", MutMalformedBody: "", MutInjection: "",
	MutNegativeValue: "", MutReplayToken: "",
	MutOtherUser: "needs a second signed-in persona; agnt runs this as the other-users-objects check when the page has a session",
	MutSkipStep:  "needs the flow's step order, which one request cannot express; run it as a browser flow",
}

// runMutations runs each test through the run's single guarded client: the
// same target, consent, skip list, caps, rate and labelling as the baseline.
func runMutations(ctx context.Context, st *runState, tests []MutationTest, endpoints []Endpoint) []MutationResult {
	byKey := map[string]Endpoint{}
	for _, ep := range endpoints {
		m := strings.ToUpper(strings.TrimSpace(ep.Method))
		if m == "" {
			m = "GET"
		}
		byKey[m+" "+stripQuery(ep.Path)] = ep
		if _, ok := byKey["* "+stripQuery(ep.Path)]; !ok {
			byKey["* "+stripQuery(ep.Path)] = ep
		}
	}
	out := make([]MutationResult, 0, len(tests))
	for i, t := range tests {
		st.prog.set(func(p *Progress) { p.EndpointsDone, p.Current = i, t.Method+" "+t.Path })
		res := MutationResult{TestID: t.ID, Kind: t.Kind, Method: strings.ToUpper(t.Method), Path: stripQuery(t.Path)}
		if ctx.Err() != nil {
			res.Outcome, res.Reason = MutationNotTested, "the run stopped before this test"
			out = append(out, res)
			continue
		}
		ep, ok := byKey[res.Method+" "+res.Path]
		if !ok {
			ep, ok = byKey["* "+res.Path]
		}
		if !ok {
			res.Outcome, res.Reason = MutationNotTested, "the endpoint is not in the observed traffic any more; browse to it and run again"
			out = append(out, res)
			continue
		}
		if res.Method == "" {
			res.Method = strings.ToUpper(ep.Method)
		}
		if why, known := executableKinds[t.Kind]; !known || why != "" {
			if !known {
				why = "unknown mutation kind"
			}
			res.Outcome, res.Reason = MutationNotTested, why
			out = append(out, res)
			continue
		}
		if d := classifyRoute(res.Method, ep.Path, st.cfg.Consent); !d.Probe {
			res.Outcome, res.Reason = MutationNotTested, "skipped: "+d.Skipped
			out = append(out, res)
			continue
		}
		st.cl.destructive = looksDestructive(ep.Path)
		err := runOneMutation(ctx, st, t, ep, &res)
		if err != nil {
			res.Outcome, res.Status = MutationNotTested, 0
			res.Reason = mutationErrReason(err)
		}
		res.Evidence = snippet(res.Evidence, 160)
		res.Reason = redactString(res.Reason)
		out = append(out, res)
		if errors.Is(err, ErrServerDown) || errors.Is(err, ErrBudgetExhausted) {
			for _, rest := range tests[i+1:] {
				out = append(out, MutationResult{TestID: rest.ID, Kind: rest.Kind, Method: strings.ToUpper(rest.Method), Path: stripQuery(rest.Path),
					Outcome: MutationNotTested, Reason: "the run stopped: " + mutationErrReason(err)})
			}
			break
		}
	}
	return out
}

func mutationErrReason(err error) string {
	var pe *PolicyError
	switch {
	case errors.As(err, &pe):
		return pe.Error()
	case errors.Is(err, ErrServerDown):
		return "the dev server stopped responding"
	case errors.Is(err, ErrBudgetExhausted):
		return "request budget reached"
	default:
		return "request failed: " + err.Error()
	}
}

// mutationParam picks where the test's parameter lives: the query when the
// observed path carries it, otherwise a top-level JSON body field.
func mutationParam(t MutationTest, ep Endpoint) (inQuery bool, key string) {
	_, q, _ := reflectionPoints(ep.Path)
	if t.Parameter != "" {
		if _, ok := q[t.Parameter]; ok {
			return true, t.Parameter
		}
		return false, t.Parameter
	}
	for k := range q {
		return true, k
	}
	return false, ""
}

// withQueryValue returns the endpoint's path with key set to val.
func withQueryValue(ep Endpoint, key, val string) string {
	base, q, _ := reflectionPoints(ep.Path)
	return base + "?" + withParam(q, key, val)
}

// withBodyField returns the sample JSON body (or {}) with key set to val.
func withBodyField(ep Endpoint, key string, val any) (string, bool) {
	obj := map[string]any{}
	if strings.TrimSpace(ep.SampleBody) != "" {
		if err := json.Unmarshal([]byte(ep.SampleBody), &obj); err != nil {
			return "", false
		}
	}
	obj[key] = val
	b, err := json.Marshal(obj)
	if err != nil {
		return "", false
	}
	return string(b), true
}

func is2xx(s int) bool { return s >= 200 && s < 300 }
func is4xx(s int) bool { return s >= 400 && s < 500 }

// runOneMutation sends one test's request pattern and judges the answer. A
// returned error means the request could not be sent; the caller records it.
func runOneMutation(ctx context.Context, st *runState, t MutationTest, ep Endpoint, res *MutationResult) error {
	cl := st.cl
	method := res.Method
	hdrs := jsonHdr(ep)
	if ep.SampleBody == "" && ep.ContentType == "" {
		delete(hdrs, "Content-Type")
	}
	body := ep.SampleBody
	if method == "GET" || method == "HEAD" || method == "OPTIONS" {
		body = ""
	}
	set := func(r *probeResponse) { res.Status, res.Evidence = r.Status, r.Body }

	switch t.Kind {
	case MutRemoveAuth:
		res.Judged = "the request without its credential must be refused (401/403) where the credentialed one succeeded"
		var base *probeResponse
		var err error
		switch {
		case ep.BearerToken != "":
			base, err = cl.send(ctx, method, ep.Path, hdrs, body)
		case cl.hasPage():
			// The credential is the page's session: send once from the page
			// with it, then directly without it.
			base, err = cl.sendPage(ctx, method, ep.Path, hdrs, body)
			if errors.Is(err, ErrPageUnavailable) {
				res.Outcome, res.Reason = MutationNotTested, "no trusted page with the app's session is connected"
				return nil
			}
			if base != nil {
				res.Judged = "the request without the page's session must be refused (401/403) where the signed-in one succeeded"
			}
		default:
			res.Outcome, res.Reason = MutationNotTested, "no credential to remove: the request carried no Authorization header agnt can read, and no trusted page with the app's session is connected"
			return nil
		}
		if err != nil {
			return err
		}
		if !is2xx(base.Status) {
			res.Outcome, res.Reason = MutationNotTested, "the credentialed request itself was not accepted (status "+itoa(base.Status)+"), so there is nothing to compare"
			return nil
		}
		delete(hdrs, "Authorization")
		r, err := cl.send(ctx, method, ep.Path, hdrs, body)
		if err != nil {
			return err
		}
		set(r)
		switch {
		case r.Status == 401 || r.Status == 403:
			res.Outcome = MutationPassed
		case is2xx(r.Status) && substantiveBody(r.Body):
			res.Outcome, res.Reason = MutationFailed, "served without the credential"
		default:
			res.Outcome, res.Reason = MutationNotTested, "answered "+itoa(r.Status)+" without the credential, which neither refuses nor serves the data"
		}

	case MutMethodChange:
		alt := "GET"
		if method == "GET" || method == "HEAD" {
			alt = "PUT"
		}
		res.Judged = "the endpoint must refuse " + alt + " (405/404/400/401/403) when it was observed as " + method
		r, err := cl.send(ctx, alt, stripQuery(ep.Path), hdrs, body)
		if err != nil {
			return err
		}
		set(r)
		switch {
		case is4xx(r.Status):
			res.Outcome = MutationPassed
		case is2xx(r.Status):
			res.Outcome, res.Reason = MutationFailed, alt+" was accepted"
		default:
			res.Outcome, res.Reason = MutationFailed, alt+" gave a server error ("+itoa(r.Status)+")"
		}

	case MutMassAssign, MutForceState:
		key := t.Parameter
		if key == "" {
			key = "role"
		}
		val := "agnt-admin-" + shortNonce()
		res.Judged = "a field the client should not set (" + key + ") must be refused or ignored, never stored and echoed back"
		b, ok := withBodyField(ep, key, val)
		if !ok {
			res.Outcome, res.Reason = MutationNotTested, "the observed body is not a JSON object to add a field to"
			return nil
		}
		hdrs["Content-Type"] = "application/json"
		r, err := cl.send(ctx, method, stripQuery(ep.Path), hdrs, b)
		if err != nil {
			return err
		}
		set(r)
		switch {
		case is2xx(r.Status) && strings.Contains(r.Body, val):
			res.Outcome, res.Reason = MutationFailed, "the server accepted the field and echoed its value back"
		case is4xx(r.Status):
			res.Outcome = MutationPassed
		case is2xx(r.Status) && echoesRecord(r.Body, ep.SampleBody, key):
			res.Outcome = MutationPassed // the record came back without the field: ignored
		case is2xx(r.Status):
			res.Outcome, res.Reason = MutationNotTested, "accepted without echoing the record; read it back to see whether the field was stored"
		default:
			res.Outcome, res.Reason = MutationFailed, "a server error ("+itoa(r.Status)+")"
		}

	case MutTypeConfusion, MutNegativeValue, MutInjection:
		inQuery, key := mutationParam(t, ep)
		if key == "" {
			res.Outcome, res.Reason = MutationNotTested, "no parameter to change: name one in the suggestion, or use an endpoint with a query or JSON body"
			return nil
		}
		var val any
		canary := "agnt" + shortNonce() + `<b>'"`
		switch t.Kind {
		case MutTypeConfusion:
			val = map[string]any{"agnt": []int{1}}
			res.Judged = "a wrong type for " + key + " must be refused (4xx), never crash the handler (5xx)"
		case MutNegativeValue:
			val = -1
			res.Judged = "a negative " + key + " must be refused (4xx)"
		default:
			val = canary
			res.Judged = "a markup canary in " + key + " must not come back unescaped, nor crash the handler"
		}
		p, b := stripQuery(ep.Path), body
		if inQuery {
			s, _ := json.Marshal(val)
			sv := string(s)
			if str, ok := val.(string); ok {
				sv = str
			}
			p = withQueryValue(ep, key, sv)
		} else {
			var ok bool
			if b, ok = withBodyField(ep, key, val); !ok || method == "GET" || method == "HEAD" {
				res.Outcome, res.Reason = MutationNotTested, "the parameter is not in the query and the request has no JSON body to put it in"
				return nil
			}
			hdrs["Content-Type"] = "application/json"
		}
		r, err := cl.send(ctx, method, p, hdrs, b)
		if err != nil {
			return err
		}
		set(r)
		switch {
		case r.Status >= 500:
			res.Outcome, res.Reason = MutationFailed, "a server error ("+itoa(r.Status)+")"
		case t.Kind == MutInjection && strings.Contains(r.Body, canary):
			res.Outcome, res.Reason = MutationFailed, "the canary came back unescaped"
		case t.Kind == MutInjection:
			res.Outcome = MutationPassed
		case is4xx(r.Status):
			res.Outcome = MutationPassed
		case t.Kind == MutNegativeValue:
			res.Outcome, res.Reason = MutationFailed, "a negative value was accepted ("+itoa(r.Status)+")"
		default:
			res.Outcome, res.Reason = MutationNotTested, "accepted the wrong type ("+itoa(r.Status)+"); check whether it was coerced"
		}

	case MutOversizedBody, MutMalformedBody:
		var b string
		if t.Kind == MutOversizedBody {
			res.Judged = "a body at agnt's size cap must be refused (413/400) or handled, never crash the handler"
			b = `{"agnt":"` + strings.Repeat("A", st.cfg.Budget.MaxBodyBytes-12) + `"}`
		} else {
			res.Judged = "a syntactically broken body must be refused (400), never crash the handler or be accepted"
			b = `{"agnt":`
		}
		if method == "GET" || method == "HEAD" || method == "OPTIONS" {
			res.Outcome, res.Reason = MutationNotTested, method+" carries no body"
			return nil
		}
		hdrs["Content-Type"] = "application/json"
		r, err := cl.send(ctx, method, stripQuery(ep.Path), hdrs, b)
		if err != nil {
			return err
		}
		set(r)
		switch {
		case r.Status >= 500:
			res.Outcome, res.Reason = MutationFailed, "a server error ("+itoa(r.Status)+")"
		case is4xx(r.Status):
			res.Outcome = MutationPassed
		case t.Kind == MutMalformedBody:
			res.Outcome, res.Reason = MutationFailed, "a broken body was accepted ("+itoa(r.Status)+")"
		default:
			res.Outcome = MutationPassed // handled a cap-sized body without error
		}

	case MutReplayToken:
		res.Judged = "the same one-time request sent twice must be refused the second time"
		if method == "GET" || method == "HEAD" || method == "OPTIONS" {
			res.Outcome, res.Reason = MutationNotTested, "a replay test needs a state-changing request"
			return nil
		}
		first, err := cl.send(ctx, method, ep.Path, hdrs, body)
		if err != nil {
			return err
		}
		if !is2xx(first.Status) {
			res.Status = first.Status
			res.Outcome, res.Reason = MutationNotTested, "the first request was not accepted ("+itoa(first.Status)+"), so there is nothing to replay"
			return nil
		}
		r, err := cl.send(ctx, method, ep.Path, hdrs, body)
		if err != nil {
			return err
		}
		set(r)
		switch {
		case is4xx(r.Status):
			res.Outcome = MutationPassed
		case is2xx(r.Status):
			res.Outcome, res.Reason = MutationFailed, "the replay was accepted too"
		default:
			res.Outcome, res.Reason = MutationFailed, "a server error on replay ("+itoa(r.Status)+")"
		}
	}
	return nil
}

// echoesRecord reports whether resp is a JSON object that returns at least
// one of the sample body's own fields (other than key): the server echoes the
// record it stored, so the injected value (already known not to be in the
// response) was dropped or overwritten.
func echoesRecord(resp, sample, key string) bool {
	var got, sent map[string]any
	if json.Unmarshal([]byte(resp), &got) != nil || json.Unmarshal([]byte(sample), &sent) != nil {
		return false
	}
	for k := range sent {
		if _, ok := got[k]; ok && k != key {
			return true
		}
	}
	return false
}
