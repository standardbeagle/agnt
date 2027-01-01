package mocks

import (
	"encoding/json"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"sync"

	crand "crypto/rand"
	"encoding/binary"
)

// maxLogged caps a logged body.
const maxLogged = 8 << 10

var (
	liveKeyPatterns = map[string]*regexp.Regexp{
		"stripe": regexp.MustCompile(`\b(sk|rk|pk)_live_`),
		"paddle": regexp.MustCompile(`\bpdl_live_apikey_`),
		"mollie": regexp.MustCompile(`\blive_[A-Za-z0-9]{20,}`),
	}
	liveKeyRe      = requestKeyPattern()
	jsonByteEscape = regexp.MustCompile(`\\u00[0-9a-fA-F]{2}`)
	// secretRe finds credentials that can turn up in a body or a URL. The
	// prefix stays, so the log still says which kind of key was used. Each
	// prefix is specific enough not to eat ordinary words: a Resend key has
	// an inner underscore that a Stripe refund id (re_...) does not, and a
	// Mailgun key is 32 hex digits.
	secretRe = regexp.MustCompile(`\b((?:sk|rk)_(?:test|live)_|pk_live_|pdl_live_apikey_|whsec_|SG\.|A21AA)[A-Za-z0-9_\-.+/=]{4,}|\b(re_)[A-Za-z0-9]{4,}_[A-Za-z0-9]{8,}|\b(key-)[0-9a-f]{32}\b|\b(live_)[A-Za-z0-9]{20,}`)
	// digitsRe finds runs of digits, with single spaces or dashes between.
	digitsRe = regexp.MustCompile(`\d(?:[ -]?\d){12,60}`)
	cvcRe    = regexp.MustCompile(`(?i)("?(?:cvc|cvv|security_code|card%5Bcvc%5D|card\[cvc\])"?\s*[:=]\s*"?)\d{3,4}`)
)

// LiveKeyPattern finds a credential at a word boundary, or is nil for
// providers with no documented live shape.
func LiveKeyPattern(name string) *regexp.Regexp { return liveKeyPatterns[name] }

func requestKeyPattern() *regexp.Regexp {
	var parts []string
	for _, re := range liveKeyPatterns {
		parts = append(parts, re.String())
	}
	return regexp.MustCompile(`(?:` + strings.Join(parts, "|") + `)`)
}

// LiveKeyPrefix returns only the public portion of a matched live key.
func LiveKeyPrefix(s string) string {
	if match := liveKeyRe.FindString(s); match != "" {
		return livePrefix(match)
	}
	// A launch record already contains only the public prefix.
	return livePrefix(s)
}

// livePrefix keeps only the public prefix of a matched live key: the match
// itself can be the whole credential, which must never reach a reply, the
// log or a callback.
func livePrefix(m string) string {
	if m == "" {
		return ""
	}
	for _, p := range []string{"pdl_live_apikey_", "sk_live_", "rk_live_", "pk_live_", "live_"} {
		if strings.HasPrefix(m, p) {
			return p
		}
	}
	return "live key"
}

// liveKey returns the prefix of a live key found in a request, or "".
func liveKey(h http.Header, query string, body []byte) string {
	return livePrefix(findLiveKey(h, query, body))
}

// liveKeyMark is in every live key. Looking for it first spares a request
// without one the patterns, which are slow on a large body.
const liveKeyMark = "live_"

func matchLiveKey(s string) string {
	if !strings.Contains(s, liveKeyMark) {
		return ""
	}
	return liveKeyRe.FindString(s)
}

func findLiveKey(h http.Header, query string, body []byte) string {
	if user, pass, ok := (&http.Request{Header: h}).BasicAuth(); ok {
		if m := matchLiveKey(user + " " + pass); m != "" {
			return m
		}
	}
	for _, values := range h {
		for _, v := range values {
			if m := matchLiveKey(v); m != "" {
				return m
			}
		}
	}
	for i, s := range []string{query, string(body)} {
		if i == 1 && strings.Contains(s, `\u00`) {
			unescaped := jsonByteEscape.ReplaceAllStringFunc(s, func(v string) string {
				n, _ := strconv.ParseUint(v[4:], 16, 8)
				return string(rune(n))
			})
			if m := matchLiveKey(unescaped); m != "" {
				return m
			}
		}
		if decoded, err := url.QueryUnescape(s); err == nil {
			if m := matchLiveKey(decoded); m != "" {
				return m
			}
		}
		if m := matchLiveKey(s); m != "" {
			return m
		}
	}
	return ""
}

func luhn(digits string) bool {
	sum, alt := 0, false
	for i := len(digits) - 1; i >= 0; i-- {
		d := int(digits[i] - '0')
		if alt {
			if d *= 2; d > 9 {
				d -= 9
			}
		}
		sum += d
		alt = !alt
	}
	return sum%10 == 0
}

func onlyDigits(s string) string {
	return strings.Map(func(r rune) rune {
		if r >= '0' && r <= '9' {
			return r
		}
		return -1
	}, s)
}

// redact removes credentials, security codes, and anything that looks like a
// card number and is not a published test card.
//
// The patterns take seconds on a mail of some megabytes, so each runs only on
// a text that has what every match of it needs.
func redact(s string) string {
	if hasDigits(s, 13) {
		s = digitsRe.ReplaceAllStringFunc(s, func(m string) string {
			if cardIn(m) {
				return "[card number removed]"
			}
			return m
		})
	}
	if hasDigits(s, 3) {
		s = cvcRe.ReplaceAllString(s, "${1}***")
	}
	if hasSecretMark(s) {
		s = secretRe.ReplaceAllString(s, "${1}${2}${3}${4}…")
	}
	return s
}

// hasDigits says whether s holds at least n digits, anywhere.
func hasDigits(s string, n int) bool {
	for i := 0; i < len(s); i++ {
		if s[i] >= '0' && s[i] <= '9' {
			if n--; n == 0 {
				return true
			}
		}
	}
	return false
}

// secretMarks holds, for each alternative of secretRe, a text every match has.
var secretMarks = []string{"_test_", "live_", "whsec_", "SG.", "A21AA", "re_", "key-"}

func hasSecretMark(s string) bool {
	for _, mark := range secretMarks {
		if strings.Contains(s, mark) {
			return true
		}
	}
	return false
}

// cardIn says whether a run of digits holds a card number that is not a
// published test card. A run written in groups ("4111 1111 1111 1111 12")
// is read group by group, so digits that follow the number, such as an
// expiry, do not hide it. An unbroken run is one number or none: a long id
// is not searched for a card inside it.
func cardIn(run string) bool {
	groups := strings.FieldsFunc(run, func(r rune) bool { return r == ' ' || r == '-' })
	var found, test bool
	for i := range groups {
		d := ""
		for j := i; j < len(groups); j++ {
			if d += groups[j]; len(d) > 19 {
				break
			}
			if len(d) < 13 {
				continue
			}
			if _, ok := testCards[d]; ok {
				test = true
			} else if luhn(d) {
				found = true
			}
		}
	}
	return found && !test
}

// redactMargin is how far past a log limit redactClip still redacts, so a
// credential or card number that starts before the cut is matched whole. It
// is far longer than any card number and than ordinary keys and tokens.
const redactMargin = 4 << 10

// redactClip is clip(redact(s), max) without running the redaction patterns
// over text the log never keeps: a megabyte request body cost seconds of
// regexp work per call to log 8 KB of it. s is cut at max+redactMargin first.
func redactClip(s string, max int) string {
	if cut := max + redactMargin; len(s) > cut {
		for cut > 0 && s[cut]&0xC0 == 0x80 {
			cut--
		}
		s = s[:cut]
	}
	return clip(redact(s), max)
}

func clip(s string, max int) string {
	if len(s) <= max {
		return s
	}
	for max > 0 && s[max]&0xC0 == 0x80 {
		max--
	}
	return s[:max] + "…"
}

// describe is the request body as the log keeps it.
func describe(q *Req) string {
	if len(q.Raw) == 0 {
		return ""
	}
	if len(q.Form) == 0 && len(q.List) == 0 {
		return redactClip(string(q.Raw), maxLogged)
	}
	var v any = q.Form
	if len(q.List) > 0 {
		v = q.List
	}
	return redactClip(string(jsonBytes(v)), maxLogged)
}

// idSource makes ids. With a seed they are the same every time.
type idSource struct {
	mu   sync.Mutex
	seed uint64
	n    uint64
}

func newIDs(seed uint64) *idSource {
	s := &idSource{}
	s.reseed(seed)
	return s
}

func (s *idSource) reseed(seed uint64) {
	if seed == 0 {
		var b [8]byte
		crand.Read(b[:])
		seed = binary.LittleEndian.Uint64(b[:])
	}
	s.mu.Lock()
	s.seed, s.n = seed, 0
	s.mu.Unlock()
}

// next is SplitMix64: a counter run through a mixer.
func (s *idSource) next() uint64 {
	s.mu.Lock()
	s.n++
	x := s.seed + s.n*0x9e3779b97f4a7c15
	s.mu.Unlock()
	x = (x ^ (x >> 30)) * 0xbf58476d1ce4e5b9
	x = (x ^ (x >> 27)) * 0x94d049bb133111eb
	return x ^ (x >> 31)
}

const (
	alnum = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz"
	upper = "0123456789ABCDEFGHJKLMNPRSTUVWXY"
	hexes = "0123456789abcdef"
)

func (s *idSource) str(alphabet string, n int) string {
	b := make([]byte, n)
	for i := range b {
		b[i] = alphabet[s.next()%uint64(len(alphabet))]
	}
	return string(b)
}

func (s *idSource) uuid() string {
	h := s.str(hexes, 32)
	return h[:8] + "-" + h[8:12] + "-4" + h[13:16] + "-a" + h[17:20] + "-" + h[20:]
}

// Small helpers for reading decoded bodies.

func str(v any) string {
	switch t := v.(type) {
	case string:
		return t
	case json.Number:
		return t.String()
	case float64:
		return strings.TrimSuffix(strings.TrimRight(jsonNum(t), "0"), ".")
	case bool:
		if t {
			return "true"
		}
		return "false"
	}
	return ""
}

func jsonNum(f float64) string {
	b, _ := json.Marshal(f)
	if !strings.Contains(string(b), ".") {
		return string(b) + ".0"
	}
	return string(b)
}

func asMap(v any) map[string]any { m, _ := v.(map[string]any); return m }
func asList(v any) []any {
	switch t := v.(type) {
	case []any:
		return t
	case nil:
		return nil
	}
	return []any{v}
}

// dig reads a path of keys.
func dig(v any, keys ...string) any {
	for _, k := range keys {
		m, ok := v.(map[string]any)
		if !ok {
			return nil
		}
		v = m[k]
	}
	return v
}

// clone copies a JSON-shaped value.
func clone(v any) any {
	switch t := v.(type) {
	case map[string]any:
		m := make(map[string]any, len(t))
		for k, c := range t {
			m[k] = clone(c)
		}
		return m
	case []any:
		l := make([]any, len(t))
		for i, c := range t {
			l[i] = clone(c)
		}
		return l
	}
	return v
}

func sameOrigin(a, b string) bool {
	ua, ea := url.Parse(a)
	ub, eb := url.Parse(b)
	return ea == nil && eb == nil && ua.Scheme == ub.Scheme && strings.EqualFold(ua.Host, ub.Host)
}
