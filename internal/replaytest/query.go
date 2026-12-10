package replaytest

import (
	"net/url"
	"sort"
	"strings"
)

// Query values.
//
// A recording made before query values were kept (Match.Query empty, only
// Match.QueryKeys) matches any request with the same query keys, as it always
// did. One made since also keeps each value (after redaction), and replay
// compares them: an endpoint that takes its operation in the query
// (admin-ajax.php?action=save_draft and ?action=load_list, a REST
// ?page=2) is many endpoints, and matching on the keys alone answered one
// with another's recording.
//
// Not compared: a value redaction rewrote (a nonce, a token: the page sends
// back what it was served, and that was redacted too); a key in
// volatileQueryKeys (cache-busters and asset versions); a key named for a
// nonce; values volatileBodyValue treats as generated per run (an epoch in a
// time-named key, a UUID or random id in an id-named key); and the keys the
// scenario's IgnoreQuery names (edit set_ignore_query).

// volatileQueryKeys are query parameters whose value changes on every load
// without changing what is asked for.
var volatileQueryKeys = map[string]bool{
	"_": true, "ver": true, "_t": true, "_ts": true, "ts": true, "timestamp": true,
	"nocache": true, "cachebuster": true, "cache_buster": true, "cb": true, "_dc": true,
}

// queryValuesOf returns rawURL's query as a map, without the "_" cache-buster
// splitPathQuery also drops. nil when there is no query.
func queryValuesOf(rawURL string) map[string][]string {
	q := ""
	if u, err := url.Parse(rawURL); err == nil && (u.Path != "" || u.Host != "" || u.RawQuery != "") {
		q = u.RawQuery
	} else if i := strings.IndexByte(rawURL, '?'); i >= 0 {
		q = rawURL[i+1:]
	}
	if q == "" {
		return nil
	}
	vals, err := url.ParseQuery(q)
	if err != nil {
		return nil
	}
	delete(vals, "_")
	if len(vals) == 0 {
		return nil
	}
	return vals
}

// queryIgnored reports whether key's value is not compared.
func queryIgnored(key string, ignore []string) bool {
	k := strings.ToLower(key)
	if volatileQueryKeys[k] || strings.Contains(k, "nonce") {
		return true
	}
	for _, f := range ignore {
		if strings.EqualFold(strings.TrimSpace(f), key) {
			return true
		}
	}
	return false
}

// queryDiff returns the query keys whose values differ between a recording
// and a request's query (actual), sorted; empty when they match. A recording
// without kept values matches on keys alone (the caller matched those).
func queryDiff(rec *Recording, actual map[string][]string, ignore []string) []string {
	if len(rec.Match.Query) == 0 {
		return nil
	}
	var diff []string
	for k, rvs := range rec.Match.Query {
		if queryIgnored(k, ignore) {
			continue
		}
		avs := actual[k]
		if len(avs) != len(rvs) {
			diff = append(diff, k)
			continue
		}
		for i := range rvs {
			if rvs[i] != avs[i] && !isRedactedValue(rvs[i]) && !volatileBodyValue(k, rvs[i], avs[i]) {
				diff = append(diff, k)
				break
			}
		}
	}
	sort.Strings(diff)
	return diff
}

// sameQuery reports whether two recordings keep the same query values.
func sameQuery(a, b map[string][]string) bool {
	if len(a) != len(b) {
		return false
	}
	for k, av := range a {
		bv, ok := b[k]
		if !ok || len(av) != len(bv) {
			return false
		}
		for i := range av {
			if av[i] != bv[i] {
				return false
			}
		}
	}
	return true
}
