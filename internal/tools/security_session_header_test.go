package tools

import "testing"

func TestParseSessionHeader(t *testing.T) {
	s, err := parseSessionHeader("Authorization: Bearer abc.def.ghi")
	if err != nil || s == nil || s.Header != "Authorization" || s.Value != "Bearer abc.def.ghi" {
		t.Fatalf("got %+v, %v", s, err)
	}
	if s, err := parseSessionHeader("  "); s != nil || err != nil {
		t.Fatalf("blank should mean no session, got %+v, %v", s, err)
	}
	for _, bad := range []string{"Bearer abc", "Authorization:", "Bad Name: x", "Cookie: a\r\nX-Evil: 1"} {
		if _, err := parseSessionHeader(bad); err == nil {
			t.Errorf("%q should be refused", bad)
		}
	}
}
