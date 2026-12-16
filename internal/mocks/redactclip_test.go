package mocks

import (
	"strings"
	"testing"
)

// redactClip must redact exactly what clip(redact(s)) would show: a secret or
// card number that starts before the log limit is caught even though the text
// past limit+margin is never scanned.
func TestRedactClipMatchesFullRedaction(t *testing.T) {
	card := withLuhnDigit("4532" + "0151" + "1283" + "036") // not a published test card
	if !cardIn(card) {
		t.Fatalf("premise broken: %s is not treated as a real card number", card)
	}
	secret := "sk_" + "live_" + strings.Repeat("Ab3", 12)
	if strings.Contains(redact("key="+secret), secret) {
		t.Fatalf("premise broken: redact does not remove %s", secret)
	}
	for _, at := range []int{0, maxLogged - 30, maxLogged - 5, maxLogged + 10} {
		for name, needle := range map[string]string{"card": card, "secret": "key=" + secret} {
			s := strings.Repeat("x ", at/2) + needle + " " + strings.Repeat("y ", 600000)
			got, want := redactClip(s, maxLogged), clip(redact(s), maxLogged)
			if got != want {
				t.Errorf("%s at %d: redactClip differs from clip(redact(s))", name, at)
			}
			if strings.Contains(got, card) || strings.Contains(got, secret) {
				t.Errorf("%s at %d leaked into the log: %q", name, at, got[max(0, len(got)-200):])
			}
		}
	}
	if got := redactClip(strings.Repeat("é", maxLogged), 100); !strings.HasSuffix(got, "…") || strings.ContainsRune(got, '�') {
		t.Errorf("a cut inside a multi-byte rune: %q", got)
	}
}

// withLuhnDigit appends the check digit that makes base pass the Luhn check.
func withLuhnDigit(base string) string {
	for d := '0'; d <= '9'; d++ {
		if luhn(base + string(d)) {
			return base + string(d)
		}
	}
	panic("no Luhn digit for " + base)
}
