package config

import (
	"fmt"
	"regexp"
	"strings"
)

// ReplaytestConfig is the `replaytest` block of .agnt.kdl.
type ReplaytestConfig struct {
	Redact *ReplaytestRedactConfig `kdl:"redact"`
}

// ReplaytestRedactConfig adds redaction rules to the built-in ones, which
// always cover credentials (auth and cookie headers, URL query credentials,
// JWTs, secret-named JSON and form fields):
//
//	replaytest {
//	    redact {
//	        fields "email" "full_name"          // JSON/form field names, case-insensitive
//	        patterns {
//	            email "[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\\.[A-Za-z]{2,}"
//	        }
//	        keep-query "build" "page_id"         // query parameters the long-token rule leaves alone
//	        defaults "off"                       // turns the built-in rules off; never quiet
//	    }
//	}
type ReplaytestRedactConfig struct {
	// Fields are extra field names whose values are redacted wherever they
	// appear in a recorded JSON or form body.
	Fields []string `kdl:"fields"`
	// Patterns are named regular expressions; every match in a recorded body,
	// header value or URL is replaced by [redacted:<name>].
	Patterns map[string]string `kdl:"patterns"`
	// KeepQuery names URL query parameters whose long token-shaped values
	// the built-in long-token rule leaves in clear (a content hash or id
	// the page needs as it was). It does not exempt a parameter with a
	// credential name (token, code, sig, ...).
	KeepQuery []string `kdl:"keep-query"`
	// Defaults is "on" (or absent) or "off". Off disables the built-in
	// credential rules; stop and edit then say so on every call.
	Defaults string `kdl:"defaults"`
}

var validRedactDefaults = []string{"on", "off"}

var redactNameRe = regexp.MustCompile(`^[A-Za-z0-9_-]{1,40}$`)

// Validate rejects a redact block whose rules could not run: an unknown
// defaults value, an empty field name, or a pattern that is empty, does not
// compile, or matches the empty string (it would redact between every byte).
func (c *ReplaytestConfig) Validate() error {
	if c == nil || c.Redact == nil {
		return nil
	}
	r := c.Redact
	if r.Defaults != "" && !containsString(validRedactDefaults, r.Defaults) {
		return fmt.Errorf("replaytest.redact: unknown defaults %q (accepted: %s)", r.Defaults, strings.Join(validRedactDefaults, ", "))
	}
	for _, f := range r.Fields {
		if strings.TrimSpace(f) == "" {
			return fmt.Errorf("replaytest.redact.fields: a field name is empty")
		}
	}
	for _, k := range r.KeepQuery {
		if strings.TrimSpace(k) == "" {
			return fmt.Errorf("replaytest.redact.keep-query: a parameter name is empty")
		}
	}
	for _, name := range sortedKeys(r.Patterns) {
		if !redactNameRe.MatchString(name) {
			return fmt.Errorf("replaytest.redact.patterns.%s: a pattern name is 1-40 letters, digits, - or _", name)
		}
		expr := r.Patterns[name]
		if expr == "" {
			return fmt.Errorf("replaytest.redact.patterns.%s: empty pattern", name)
		}
		re, err := regexp.Compile(expr)
		if err != nil {
			return fmt.Errorf("replaytest.redact.patterns.%s: %v", name, err)
		}
		if re.MatchString("") {
			return fmt.Errorf("replaytest.redact.patterns.%s: the pattern matches an empty string", name)
		}
	}
	return nil
}

// DefaultsOff reports whether the built-in redaction rules are turned off.
func (c *ReplaytestConfig) DefaultsOff() bool {
	return c != nil && c.Redact != nil && c.Redact.Defaults == "off"
}
