package coverage

import "testing"

func TestTemplate_Vectors(t *testing.T) {
	cases := map[string]string{
		"/":                            "/",
		"":                             "/",
		"/orders":                      "/orders",
		"/orders/":                     "/orders",
		"/orders/17":                   "/orders/:id",
		"/orders/17?tab=open#x":        "/orders/:id",
		"/users/jane@example.com/edit": "/users/:id/edit",
		"/reset/abcdefghij":            "/reset/:id",
		"/invite/team":                 "/invite/:id",
		"/blog/post-2024-roundup":      "/blog/post-2024-roundup",
		"/x/a1b2c3d4e5":                "/x/:id",
		"/archive/2026-12-16":          "/archive/:id",
		"/archive/20261216":            "/archive/:id",
		"/o/123e4567-e89b-12d3-a456-426614174000":     "/o/:id",
		"/settings/profile":                           "/settings/profile",
		"/settings/billing":                           "/settings/billing",
		"/api/v2/oauth2":                              "/api/v2/oauth2",
		"/f/deadbeef99":                               "/f/:id",
		"/t/eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.sig": "/t/:id",
		"/k/Xq7PzLm2Rt9Wv":                            "/k/:id",
		"/conversations":                              "/conversations",
	}
	for in, want := range cases {
		if got := Template(in); got != want {
			t.Errorf("Template(%q) = %q, want %q", in, got, want)
		}
	}
}
