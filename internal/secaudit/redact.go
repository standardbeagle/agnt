package secaudit

import (
	"encoding/json"
	"regexp"
	"strings"
)

// jsonUnmarshalLenient unmarshals JSON into v, tolerating trailing data.
func jsonUnmarshalLenient(s string, v any) error {
	dec := json.NewDecoder(strings.NewReader(s))
	return dec.Decode(v)
}

// Redaction patterns for probe evidence. A finding's evidence is a short,
// human-readable proof — never a dump — and anything that looks like a
// credential is masked before it is stored, so a report can be shared.
var redactPatterns = []*regexp.Regexp{
	regexp.MustCompile(`(?i)\b(sk|pk|rk)_(live|test)_[A-Za-z0-9]{10,}`),                                                // stripe-style
	regexp.MustCompile(`\bAKIA[0-9A-Z]{16}\b`),                                                                         // aws key id
	regexp.MustCompile(`\bAIza[0-9A-Za-z\-_]{20,}\b`),                                                                  // google api key
	regexp.MustCompile(`(?i)bearer\s+[A-Za-z0-9\-._~+/]{16,}=*`),                                                       // bearer token
	regexp.MustCompile(`\beyJ[A-Za-z0-9\-_]{8,}\.[A-Za-z0-9\-_]{8,}\.[A-Za-z0-9\-_]*`),                                 // jwt
	regexp.MustCompile(`(?i)("?(?:password|passwd|secret|api[_-]?key|token|authorization)"?\s*[:=]\s*"?)[^",}\s]{6,}`), // name=value
}

// redactString masks credential-looking spans in s.
func redactString(s string) string {
	out := s
	for _, re := range redactPatterns {
		out = re.ReplaceAllStringFunc(out, func(m string) string {
			// Keep a short prefix so a human can still correlate, mask the rest.
			// For name=value patterns, keep the name and mask only the value.
			if idx := strings.IndexAny(m, ":="); idx >= 0 && !strings.HasPrefix(strings.ToLower(m), "bearer") {
				return m[:idx+1] + " [REDACTED]"
			}
			if len(m) > 8 {
				return m[:6] + "[REDACTED]"
			}
			return "[REDACTED]"
		})
	}
	return out
}

// redactBody trims a probe response body to a short evidence snippet and
// redacts credentials in it. The full body is never stored in a finding.
func redactBody(body string) string {
	const maxEvidence = 600
	b := redactString(body)
	if len(b) > maxEvidence {
		b = b[:maxEvidence] + "…"
	}
	return b
}

// snippet returns a one-line, redacted, length-bounded excerpt for evidence.
func snippet(s string, n int) string {
	s = redactString(strings.TrimSpace(s))
	s = strings.ReplaceAll(s, "\n", " ")
	s = strings.ReplaceAll(s, "\r", " ")
	if len(s) > n {
		s = s[:n] + "…"
	}
	return s
}
