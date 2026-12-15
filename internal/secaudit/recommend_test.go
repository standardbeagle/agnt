package secaudit

import (
	"strings"
	"testing"
)

func TestRecommendProcedural_DerivesFromObservedTraffic(t *testing.T) {
	eps := []Endpoint{
		{Method: "GET", Path: "/api/account"},
		{Method: "GET", Path: "/api/items/42"},
		{Method: "POST", Path: "/api/items", SampleBody: `{"name":"x","qty":1}`, ContentType: "application/json"},
		{Method: "GET", Path: "/api/search?q=phone"},
	}
	tests := RecommendProcedural(eps, nil, false)
	if len(tests) == 0 {
		t.Fatal("expected procedural tests")
	}
	kinds := map[MutationKind]bool{}
	for _, mt := range tests {
		if mt.Source != "procedural" {
			t.Errorf("expected procedural source, got %q", mt.Source)
		}
		if mt.Status != "not_run" {
			t.Errorf("recommendation should start not_run, got %q", mt.Status)
		}
		kinds[mt.Kind] = true
	}
	for _, want := range []MutationKind{MutRemoveAuth, MutOtherUser, MutMassAssign, MutTypeConfusion, MutInjection, MutMethodChange} {
		if !kinds[want] {
			t.Errorf("expected a %q recommendation from the observed endpoints", want)
		}
	}
}

func TestRecommendProcedural_IDORNotRunWithoutPersonas(t *testing.T) {
	eps := []Endpoint{{Method: "GET", Path: "/api/items/42"}}
	tests := RecommendProcedural(eps, nil, false)
	var found bool
	for _, mt := range tests {
		if mt.Kind == MutOtherUser {
			found = true
			if !strings.Contains(strings.ToLower(mt.ExpectSafe), "persona") {
				t.Errorf("IDOR recommendation without personas must say personas are needed: %q", mt.ExpectSafe)
			}
		}
	}
	if !found {
		t.Fatal("expected an other-user recommendation for an id-bearing path")
	}
}

func TestBuildAIBrief_RedactsAndMarksUntrusted(t *testing.T) {
	eps := []Endpoint{
		{Method: "POST", Path: "/api/login", SampleBody: `{"username":"bob","password":"hunter2","token":"sk_live_abcdef123456"}`},
	}
	brief := BuildAIBrief(eps)
	if len(brief.Endpoints) != 1 {
		t.Fatalf("expected 1 endpoint in brief, got %d", len(brief.Endpoints))
	}
	be := brief.Endpoints[0]
	if !be.Untrusted {
		t.Error("brief endpoint must be marked untrusted")
	}
	// Body fields are keys only — no secret values.
	joined := strings.Join(be.BodyFields, ",")
	if strings.Contains(joined, "hunter2") || strings.Contains(joined, "sk_live") {
		t.Errorf("brief leaked a secret value: %q", joined)
	}
	if brief.UntrustedNote == "" {
		t.Error("brief must carry an untrusted note")
	}
	if len(brief.MutationKinds) == 0 {
		t.Error("brief must list allowed mutation kinds")
	}
}

func TestValidateSuggestions_RejectsUnobservedPathAndUnknownKind(t *testing.T) {
	observed := []Endpoint{{Method: "POST", Path: "/api/checkout"}}
	suggestions := []SuggestedMutation{
		{Kind: MutNegativeValue, Path: "/api/checkout", Mutation: "qty = -1", ExpectSafe: "400", Why: "negative qty", Risk: SeverityHigh, ChangesData: true},
		{Kind: MutNegativeValue, Path: "/api/evil-endpoint", Mutation: "x", ExpectSafe: "400", Why: "y"},
		{Kind: "exfiltrate-everything", Path: "/api/checkout", Mutation: "x", ExpectSafe: "y", Why: "z"},
		{Kind: MutSkipStep, Path: "https://evil.com/api/checkout", Mutation: "x", ExpectSafe: "y", Why: "z"},
	}
	accepted, rejected := ValidateSuggestions(suggestions, observed)
	if len(accepted) != 1 {
		t.Fatalf("expected 1 accepted, got %d", len(accepted))
	}
	if accepted[0].Source != "ai-suggested" || accepted[0].Status != "not_run" || accepted[0].Trusted {
		t.Errorf("accepted suggestion has wrong metadata: %+v", accepted[0])
	}
	if len(rejected) != 3 {
		t.Fatalf("expected 3 rejected, got %d: %+v", len(rejected), rejected)
	}
}

// Mutation guard: if the observed-path check were dropped, a suggestion for an
// unseen endpoint would be accepted. This asserts the check is load-bearing.
func TestValidateSuggestions_ObservedPathCheckIsLoadBearing(t *testing.T) {
	observed := []Endpoint{{Method: "GET", Path: "/api/a"}}
	accepted, _ := ValidateSuggestions([]SuggestedMutation{
		{Kind: MutInjection, Path: "/api/b", Mutation: "x", ExpectSafe: "y", Why: "z"},
	}, observed)
	if len(accepted) != 0 {
		t.Fatal("a suggestion targeting an unobserved path must never be accepted")
	}
}
