package replaytest

import (
	"fmt"
	"strings"
)

type replayQueued struct {
	rec  *Recording
	left int
	// used counts the requests this recording answered.
	used int
}

// replayRequest keys take's cursors. Only identical requests can safely skip
// the same prefix: redacted, ignored and volatile fields can make different
// requests share some but not all hits.
type replayRequest struct {
	kind                 requestKind
	method, rawURL, body string
}

// take finds and consumes the recording that answers a request, or explains
// why there is none.
func (rs *replayServer) take(kind requestKind, method, rawURL, body string) (*Recording, error) {
	origin := originOf(rawURL)
	if origin == rs.baseOrigin {
		origin = ""
	}
	path, keys := splitPathQuery(rawURL)
	query := queryValuesOf(rawURL)
	path = TemplatePathFor(path, rs.version)
	k := matchKey(method, origin, path, keys)
	rs.mu.Lock()
	defer rs.mu.Unlock()
	q := rs.queues[k]
	// queryMiss is the query keys whose values differ, for the closest
	// candidate that matched on everything else.
	var queryMiss []string
	// Recordings that match are used in recorded order, each for as many
	// requests as it was recorded for (Hits); once all are used up, the last
	// one keeps answering. A page that asks once more than it did while
	// recording (a refetch on focus, a retry) gets the latest answer, not a
	// miss. An identical request resumes at its cursor: every match before
	// it is used up. The cursors are bounded by recording count and request
	// size.
	req := replayRequest{kind, method, rawURL, body}
	cache := len(q) > 1 && len(rawURL)+len(body) <= 4096
	start := 0
	if cache {
		start = rs.cursors[req]
	}
	var last *replayQueued
	for i := start; i < len(q); i++ {
		c := q[i]
		isDoc := c.rec.Kind == KindDocument
		if isDoc != (kind == reqDocument) {
			continue
		}
		if !requestBodyMatches(c.rec, body, rs.ignoreFields) {
			continue
		}
		if d := queryDiff(c.rec, query, rs.ignoreQuery); len(d) > 0 {
			if queryMiss == nil || len(d) < len(queryMiss) {
				queryMiss = d
			}
			continue
		}
		last = c
		if c.left > 0 {
			c.left--
			// Revisit this hit for remaining uses or as the fallback.
			if cache && i > start && (start > 0 || len(rs.cursors) < len(rs.order)) {
				rs.cursors[req] = i
			}
			break
		}
	}
	if last != nil {
		last.used++
		m := last.rec.Match
		rs.served[servedKey(m.Method, m.Origin, m.Path)]++
		return last.rec, nil
	}
	rs.unmatched[servedKey(strings.ToUpper(method), origin, path)]++
	if queryMiss != nil {
		return nil, fmt.Errorf("no recording of %s has these query values; the closest differs in %s (edit set_ignore_query names parameters not to compare)", k, joinFew(queryMiss, maxMissFields))
	}
	return nil, rs.missError(k, q, kind, body)
}

// hasRecording reports whether the scenario has a recording an expected
// request names: one an edit dropped is not waited for.
func (rs *replayServer) hasRecording(e ExpectedRequest) bool {
	for _, q := range rs.order {
		m := q.rec.Match
		if servedKey(m.Method, m.Origin, m.Path) == e.key() {
			return true
		}
	}
	return false
}

// unmatchedCount is how many requests of key no recording answered.
func (rs *replayServer) unmatchedCount(key string) int {
	rs.mu.Lock()
	defer rs.mu.Unlock()
	return rs.unmatched[key]
}

// servedCount is how many requests were answered from recordings of key.
func (rs *replayServer) servedCount(key string) int {
	rs.mu.Lock()
	defer rs.mu.Unlock()
	return rs.served[key]
}
