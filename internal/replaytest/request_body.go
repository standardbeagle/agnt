package replaytest

import (
	"encoding/json"
	"net/url"
	"reflect"
	"regexp"
	"strconv"
	"strings"
)

// requestBodyMatches reports whether body is the request rec recorded. A
// recording with a stored body matches by content (bodyContentMatches); one
// with only a signature matches the same bytes; one with neither matches any
// body. ignore is the scenario's IgnoreBodyFields.
func requestBodyMatches(rec *Recording, body string, ignore []string) bool {
	if rec.Unreplayable == missingRequestBody {
		return false
	}
	switch {
	case rec.RequestBody != "":
		return bodyContentMatches(rec.RequestBody, body, ignore)
	case rec.RequestBodySig != "":
		return bodySig(body) == rec.RequestBodySig
	}
	return true
}

// isRedactedValue reports whether a recorded value is (or carries) a
// redaction placeholder: such a value matches whatever the page sends.
func isRedactedValue(v string) bool {
	return strings.Contains(v, "[redacted:") || strings.Contains(v, RedactedJWT)
}

// bodyContentMatches compares a recorded request body with a live one: a
// JSON body by value, a form body field by field, other text exactly. A
// recorded value redaction rewrote matches any value; so does a field the
// scenario ignores (ignore) or whose value is volatile on both sides
// (volatileBodyValue). Every field name must still be there.
func bodyContentMatches(recorded, actual string, ignore []string) bool {
	if recorded == actual {
		return true
	}
	rt, at := strings.TrimSpace(recorded), strings.TrimSpace(actual)
	if rt != "" && at != "" && (rt[0] == '{' || rt[0] == '[') && json.Valid([]byte(rt)) && json.Valid([]byte(at)) {
		var rv, av any
		if json.Unmarshal([]byte(rt), &rv) == nil && json.Unmarshal([]byte(at), &av) == nil {
			return jsonValueMatches(rv, av, nil, ignore)
		}
	}
	if isFormBody(rt) && isFormBody(at) {
		rq, err1 := url.ParseQuery(rt)
		aq, err2 := url.ParseQuery(at)
		if err1 == nil && err2 == nil {
			if len(rq) != len(aq) {
				return false
			}
			for k, rvs := range rq {
				avs, ok := aq[k]
				if !ok || len(avs) != len(rvs) {
					return false
				}
				if bodyFieldIgnored([]string{k}, ignore) {
					continue
				}
				for i := range rvs {
					if rvs[i] != avs[i] && !isRedactedValue(rvs[i]) && !volatileBodyValue(k, rvs[i], avs[i]) {
						return false
					}
				}
			}
			return true
		}
	}
	if isRedactedValue(recorded) {
		return placeholderPattern(recorded).MatchString(actual)
	}
	return false
}

// jsonValueMatches compares a recorded JSON value with a live one at path
// (the keys and indices from the body's root).
func jsonValueMatches(rec, act any, path []string, ignore []string) bool {
	if len(path) > 0 && bodyFieldIgnored(path, ignore) {
		return true
	}
	switch r := rec.(type) {
	case string:
		if isRedactedValue(r) {
			return true
		}
	case map[string]any:
		a, ok := act.(map[string]any)
		if !ok || len(a) != len(r) {
			return false
		}
		for k, rv := range r {
			av, ok := a[k]
			if !ok || !jsonValueMatches(rv, av, append(path[:len(path):len(path)], k), ignore) {
				return false
			}
		}
		return true
	case []any:
		a, ok := act.([]any)
		if !ok || len(a) != len(r) {
			return false
		}
		for i := range r {
			if !jsonValueMatches(r[i], a[i], append(path[:len(path):len(path)], strconv.Itoa(i)), ignore) {
				return false
			}
		}
		return true
	}
	if reflect.DeepEqual(rec, act) {
		return true
	}
	key := ""
	if len(path) > 0 {
		key = path[len(path)-1]
	}
	return volatileBodyValue(key, rec, act)
}

// bodyFieldIgnored reports whether the field at path is in the scenario's
// IgnoreBodyFields: a bare name matches the field at any depth, a dot path
// matches from the root ("*" for any one key or index).
func bodyFieldIgnored(path []string, ignore []string) bool {
	for _, f := range ignore {
		f = strings.TrimSpace(f)
		if f == "" {
			continue
		}
		if !strings.Contains(f, ".") {
			if path[len(path)-1] == f {
				return true
			}
			continue
		}
		segs := strings.Split(f, ".")
		if len(segs) != len(path) {
			continue
		}
		match := true
		for i, s := range segs {
			if s != "*" && s != path[i] {
				match = false
				break
			}
		}
		if match {
			return true
		}
	}
	return false
}

var (
	// isoTimestamp is a full ISO 8601 date-time with seconds and a zone, as
	// Date.prototype.toISOString writes it ("2026-12-10T14:17:37.284Z"). A
	// date alone, or a datetime-local value with no zone, is something a
	// user typed and stays exact.
	isoTimestamp = regexp.MustCompile(`^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:?\d{2})$`)
	uuidValue    = regexp.MustCompile(`^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$`)
	// randomToken is the shape client id generators write (nanoid, the AI
	// SDK's generateId: "Hq7vTnW2pLs9KdXe"): 10-64 URL-safe characters.
	// randomIDToken also requires both upper and lower case letters: a
	// server id (cuid "cmxhn5oh7001xh9c7h5c2xz4b", a slug, a number) is
	// single-case and still compares exactly, since replay serves it back
	// from the recording.
	randomToken = regexp.MustCompile(`^[A-Za-z0-9_-]{10,64}$`)
	hasUpper    = regexp.MustCompile(`[A-Z]`)
	hasLower    = regexp.MustCompile(`[a-z]`)
	// timeFieldName: "lastEditedAt", "created_at", "timestamp", "sentTime",
	// "ts", "epochMs".
	timeFieldName = regexp.MustCompile(`(?i:time|stamp|date|epoch|millis|^ts$|_ts$|_at$)|[a-z]At$`)
	// idFieldName: "requestId", "clientId", "uuid", "idempotencyKey",
	// "nonce", "cid".
	idFieldName = regexp.MustCompile(`(?i)(id|uuid|guid|nonce|key)$`)
)

// volatileBodyValue reports whether a recorded and a live value of the
// request-body field key are both values a page generates afresh on each
// run, so they are not compared:
//
//   - ISO 8601 timestamps with a zone, in any field;
//   - epoch numbers (seconds or milliseconds, 2001-2286) in a field whose
//     name says time (lastEditedAt, created_at, timestamp, ts);
//   - UUIDs, random client tokens (nanoid-style, 10-64 URL-safe characters
//     in mixed case), or any non-empty string in a field named for
//     a nonce, in a field whose name says id (id, requestId, clientId, nonce,
//     idempotencyKey).
//
// Both sides must have the volatile shape: a timestamp that became null, or
// an id that became a name, still fails the match.
func volatileBodyValue(key string, rec, act any) bool {
	rs, rok := rec.(string)
	as, aok := act.(string)
	if rok && aok {
		if isoTimestamp.MatchString(rs) && isoTimestamp.MatchString(as) {
			return true
		}
		if idFieldName.MatchString(key) {
			if uuidValue.MatchString(rs) && uuidValue.MatchString(as) {
				return true
			}
			if randomIDToken(rs) && randomIDToken(as) {
				return true
			}
			if strings.Contains(strings.ToLower(key), "nonce") && rs != "" && as != "" {
				return true
			}
		}
		if timeFieldName.MatchString(key) {
			rn, e1 := strconv.ParseFloat(rs, 64)
			an, e2 := strconv.ParseFloat(as, 64)
			return e1 == nil && e2 == nil && isEpoch(rn) && isEpoch(an)
		}
		return false
	}
	rn, rok := rec.(float64)
	an, aok := act.(float64)
	return rok && aok && timeFieldName.MatchString(key) && isEpoch(rn) && isEpoch(an)
}

// randomIDToken: a generated client id (mixed-case random token), not a
// server id, a word or a number.
func randomIDToken(v string) bool {
	return randomToken.MatchString(v) && hasUpper.MatchString(v) && hasLower.MatchString(v)
}

// isEpoch: seconds or milliseconds since 1970, between 2001 and 2286.
func isEpoch(v float64) bool {
	return (v >= 1e9 && v < 1e10) || (v >= 1e12 && v < 1e13)
}

var placeholderRe = regexp.MustCompile(`\[redacted:[^\]]*\]|` + regexp.QuoteMeta(RedactedJWT))

// placeholderPattern is recorded text as a pattern in which each redaction
// placeholder matches any run of characters.
func placeholderPattern(recorded string) *regexp.Regexp {
	parts := placeholderRe.Split(recorded, -1)
	for i, p := range parts {
		parts[i] = regexp.QuoteMeta(p)
	}
	return regexp.MustCompile(`^(?s)` + strings.Join(parts, `.*?`) + `$`)
}
