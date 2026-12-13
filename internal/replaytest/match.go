package replaytest

import (
	"sort"
	"strings"
)

// matchKey is recKeyFor without the body signature: the body is checked per
// candidate (requestBodyMatches).
func matchKey(method, origin, templatedPath string, queryKeys []string) string {
	keys := append([]string(nil), queryKeys...)
	sort.Strings(keys)
	key := strings.ToUpper(method) + " " + origin + templatedPath
	if len(keys) > 0 {
		key += " ?" + strings.Join(keys, ",")
	}
	return key
}

// recKey produces the canonical dedup key for a recording: uppercased method,
// origin (cross-origin recordings only) and templated path, sorted query-key
// names (values ignored), and body signature when present. The JS worker bundle (worker_bundle.go) mirrors this exact
// key format for live-request matching — keep the two in sync.
func recKey(r Recording) string { return recKeyFor(r, ScenarioVersion) }

// recKeyFor is recKey with the path templated by scenario version v's rule:
// replay matches a request against the recordings with the rule the scenario
// was saved with, so an old scenario is never re-templated.
func recKeyFor(r Recording, v int) string {
	key := matchKey(r.Match.Method, r.Match.Origin, TemplatePathFor(r.Match.Path, v), r.Match.QueryKeys)
	if r.RequestBodySig != "" {
		key += " #" + r.RequestBodySig
	}
	return key
}

// RecordingKeys lists a scenario's recording keys in order: the names the
// replaytest edit action takes. A GraphQL recording carries its operation
// ("POST /graphql op=ListWidgets #ab12…"); edit also takes it without the
// signature ("POST /graphql op=ListWidgets", with occurrence among that
// operation's recordings) or without the operation (the key before labels).
func RecordingKeys(sc *Scenario) []string {
	keys := make([]string, 0, len(sc.Recordings))
	for _, r := range sc.Recordings {
		keys = append(keys, labelledKey(r))
	}
	return keys
}
