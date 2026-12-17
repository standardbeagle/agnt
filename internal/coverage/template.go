// Package coverage holds the application coverage map's shared, daemon-side
// building blocks (docs/design/2026-12-16-app-coverage-map-phase1.md, P1.2).
// This file is the one route normaliser every consumer uses: the coverage
// map's routes and regions, the crawl's visit budget and the design library's
// page list (P1.4) all key a path by Template, so "/orders/17" and
// "/orders/18" are one route everywhere.
package coverage

import (
	"math"
	"regexp"
	"strings"
)

var (
	digitsSeg = regexp.MustCompile(`^[0-9]+$`)
	uuidSeg   = regexp.MustCompile(`^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$`)
	hexSeg    = regexp.MustCompile(`^[0-9a-fA-F]{8,}$`)
	dateSeg   = regexp.MustCompile(`^(?:\d{4}-\d{2}-\d{2}|\d{8})$`)
	tokenSeg  = regexp.MustCompile(`^[0-9A-Za-z_-]{8,}$`)
	jwtSeg    = regexp.MustCompile(`^eyJ[A-Za-z0-9_-]{5,}\.eyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]*$`)
)

// tokenWords are path words whose next segment is a secret or a one-time
// token (/reset/<token>, /invite/<code>): that segment is always an id.
var tokenWords = map[string]bool{
	"reset": true, "invite": true, "verify": true, "share": true, "token": true,
	"magic": true, "confirm": true, "unsubscribe": true,
}

// IDSegment reports whether one path segment is an identifier rather than a
// route word (P1.2 § Normalisation): numeric, a UUID, hex of 8 or more, a
// date, anything with '@', a JWT, an opaque token mixing letters with two or
// more digits, or a long high-entropy string. "settings", "v2", "oauth2" and
// "post-2024-roundup" stay literal.
func IDSegment(seg string) bool {
	switch {
	case seg == "":
		return false
	case digitsSeg.MatchString(seg), uuidSeg.MatchString(seg), dateSeg.MatchString(seg), jwtSeg.MatchString(seg):
		return true
	case strings.Contains(seg, "@"):
		return true
	case hexSeg.MatchString(seg) && strings.ContainsAny(seg, "0123456789"):
		return true
	case isOpaqueID(seg):
		return true
	}
	return len(seg) >= 12 && entropy(seg) >= 3.5 && !strings.Contains(seg, "-")
}

// isOpaqueID matches replaytest's rule (internal/replaytest/scenario.go): 8 or
// more id characters with at least two digits and a letter. A slug that is
// mostly words ("post-2024-roundup") is not one: a dash-separated segment
// counts only when no part of it is a plain word of 3+ letters.
func isOpaqueID(seg string) bool {
	if !tokenSeg.MatchString(seg) {
		return false
	}
	digits, letters := 0, 0
	for _, r := range seg {
		switch {
		case r >= '0' && r <= '9':
			digits++
		case r >= 'a' && r <= 'z', r >= 'A' && r <= 'Z':
			letters++
		}
	}
	if digits < 2 || letters < 1 {
		return false
	}
	for _, part := range strings.FieldsFunc(seg, func(r rune) bool { return r == '-' || r == '_' }) {
		if len(part) >= 3 && strings.IndexFunc(part, func(r rune) bool { return r < 'a' || r > 'z' }) < 0 {
			return false
		}
	}
	return true
}

// entropy is the Shannon entropy of s in bits per character, over its own
// character frequencies.
func entropy(s string) float64 {
	counts := map[rune]int{}
	n := 0
	for _, r := range s {
		counts[r]++
		n++
	}
	h := 0.0
	for _, c := range counts {
		p := float64(c) / float64(n)
		h -= p * math.Log2(p)
	}
	return h
}

// Template turns a request path into its route: the query and fragment are
// dropped, every identifier segment becomes ":id", and the segment after a
// token word always does. A trailing slash is kept off except for "/".
func Template(rawPath string) string {
	if i := strings.IndexAny(rawPath, "?#"); i >= 0 {
		rawPath = rawPath[:i]
	}
	if rawPath == "" || rawPath[0] != '/' {
		rawPath = "/" + rawPath
	}
	segs := strings.Split(rawPath, "/")
	afterToken := false
	for i, seg := range segs {
		if seg == "" {
			continue
		}
		if afterToken || IDSegment(seg) {
			segs[i] = ":id"
		}
		afterToken = tokenWords[strings.ToLower(seg)]
	}
	out := strings.Join(segs, "/")
	if len(out) > 1 {
		out = strings.TrimRight(out, "/")
	}
	if out == "" {
		out = "/"
	}
	return out
}
