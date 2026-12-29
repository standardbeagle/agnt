package progresume

import (
	"slices"
	"strings"
	"testing"
)

// However the output is cut into reads, the terminal gets the same bytes and
// the same reports are found.
func TestFilterAtEverySplit(t *testing.T) {
	in := "a\x1b[1mé\x1b]7577;one\x1b\\b\x1b]0;title\x07\x1b]7501;state=working\x1b\\" +
		"\x1b]7577;two\x07\x1b]757;x\x07\x1bP+q\x1b\\\x1b]7577;cut\x18c\x1b]7577;off\x1b[0m\x1b]7577;\x1b]7577;three\x07日z"
	want := "a\x1b[1mé" + "b\x1b]0;title\x07\x1b]7501;state=working\x1b\\" + "\x1b]757;x\x07\x1bP+q\x1b\\c\x1b[0m日z"
	bodies := []string{"one", "two", "three"}
	check := func(chunks ...string) {
		t.Helper()
		var f Filter
		var got strings.Builder
		var found []string
		for _, c := range chunks {
			out, b := f.Next([]byte(c))
			got.Write(out)
			found = append(found, b...)
		}
		if got.String() != want || !slices.Equal(found, bodies) {
			t.Fatalf("split %q:\n got %q %q\nwant %q %q", chunks, got.String(), found, want, bodies)
		}
		if !f.AtBoundary() {
			t.Fatalf("split %q: the end is a boundary", chunks)
		}
	}
	check(in)
	bytewise := make([]string, len(in))
	for i := 0; i < len(in); i++ {
		bytewise[i] = in[i : i+1]
		for j := i; j <= len(in); j++ {
			check(in[:i], in[i:j], in[j:])
		}
	}
	check(bytewise...)
}

func TestFilterIsBounded(t *testing.T) {
	var f Filter
	f.Next(introducer)
	for range 100 {
		out, bodies := f.Next([]byte(strings.Repeat("x", 1000)))
		if len(out) != 0 || len(bodies) != 0 || cap(f.body) > 2*MaxBody {
			t.Fatalf("%d bytes let through, %d bodies, %d bytes kept", len(out), len(bodies), cap(f.body))
		}
	}
	out, bodies := f.Next([]byte("\x07after"))
	if string(out) != "after" || len(bodies) != 0 {
		t.Fatalf("got %q and %d bodies: an oversized sequence is dropped whole", out, len(bodies))
	}
}

func TestFilterBoundary(t *testing.T) {
	for in, want := range map[string]bool{
		"": true, "text": true, "\x1b[1m": true, "\x1b]0;t\x07": true, "\x1b]0;t\x1b\\": true, "\x1b(B": true, "é": true,
		"\x1b]7577;par": true, "\x1b": false, "\x1b[1": false, "\x1b]0;t": false, "\x1b(": false, "\xc3": false, "\xe6\x97": false,
	} {
		var f Filter
		f.Next([]byte(in))
		if f.AtBoundary() != want {
			t.Errorf("after %q: AtBoundary = %v, want %v", in, !want, want)
		}
	}
}
