package crawl

import (
	"context"
	"errors"
	"fmt"
	"reflect"
	"sort"
	"testing"
	"time"
)

// site is a fake app: path -> links on it.
type site map[string][]string

func (s site) Visit(_ context.Context, p string) ([]string, error) {
	links, ok := s[p]
	if !ok {
		return nil, errors.New("404")
	}
	return links, nil
}

func paths(r Result) []string {
	var out []string
	for _, v := range r.Visits {
		out = append(out, v.Path)
	}
	return out
}

func TestRun_BreadthFirstOneVisitPerRoute(t *testing.T) {
	s := site{
		"/":           {"/products", "/about", "https://other.example/x", "//cdn.example/y"},
		"/products":   {"/products/1", "/products/2", "/products/3", "/"},
		"/about":      {"/about?tab=team", "/about#top"},
		"/products/1": {"/cart"},
		"/cart":       {},
	}
	r := Run(context.Background(), []string{"/"}, Budget{}, s, nil)
	want := []string{"/", "/products", "/about", "/products/1", "/cart"}
	if got := paths(r); !reflect.DeepEqual(got, want) {
		t.Fatalf("visits %v, want %v", got, want)
	}
	if r.Skipped["same_route"] != 2 {
		t.Errorf("same_route skips = %d, want 2 (/products/2, /products/3)", r.Skipped["same_route"])
	}
	if r.Skipped["not_same_origin_path"] != 2 {
		t.Errorf("cross-origin skips = %d, want 2", r.Skipped["not_same_origin_path"])
	}
	if r.Stopped != "done" || r.UnvisitedCount != 0 {
		t.Errorf("stopped %q, unvisited %v: a route read once is not unvisited", r.Stopped, r.Unvisited)
	}
}

func TestRun_NeverFollowsUnsafeLinks(t *testing.T) {
	s := site{"/": {"/logout", "/account/sign-out", "/items/7/delete", "/__agnt/x", "/report.pdf", "/ok"}, "/ok": {}}
	r := Run(context.Background(), []string{"/"}, Budget{}, s, nil)
	if got := paths(r); !reflect.DeepEqual(got, []string{"/", "/ok"}) {
		t.Fatalf("visits %v", got)
	}
	if r.Skipped["unsafe"] != 3 || r.Skipped["agnt_route"] != 1 || r.Skipped["not_a_page"] != 1 {
		t.Errorf("skips %v", r.Skipped)
	}
}

func TestRun_SiblingCapBoundsSlugRoutes(t *testing.T) {
	links := []string{}
	s := site{}
	for _, slug := range []string{"alpha", "beta", "gamma", "delta", "epsilon", "zeta"} {
		p := "/blog/" + slug
		links = append(links, p)
		s[p] = nil
	}
	s["/"] = []string{"/blog"}
	s["/blog"] = links
	r := Run(context.Background(), []string{"/"}, Budget{MaxPerParent: 3}, s, nil)
	if len(r.Visits) != 5 { // "/", "/blog", 3 posts
		t.Fatalf("visits %v", paths(r))
	}
	if r.Skipped["sibling_cap"] != 3 {
		t.Errorf("sibling_cap = %d", r.Skipped["sibling_cap"])
	}
	// Those three posts are routes the budget kept the walk from: said so.
	if r.UnvisitedCount != 3 || !reflect.DeepEqual(r.Unvisited, []string{"/blog/delta", "/blog/epsilon", "/blog/zeta"}) {
		t.Errorf("unvisited %d %v", r.UnvisitedCount, r.Unvisited)
	}
}

func TestRun_MaxPagesAndDepth(t *testing.T) {
	s := site{"/": {"/a"}, "/a": {"/b"}, "/b": {"/c"}, "/c": {"/d"}, "/d": {}}
	r := Run(context.Background(), []string{"/"}, Budget{MaxDepth: 2}, s, nil)
	if got := paths(r); !reflect.DeepEqual(got, []string{"/", "/a", "/b"}) || r.Skipped["max_depth"] != 1 {
		t.Fatalf("depth: visits %v skipped %v", got, r.Skipped)
	}
	if r.UnvisitedCount != 1 || r.Unvisited[0] != "/c" {
		t.Errorf("depth: unvisited %v", r.Unvisited)
	}
	r = Run(context.Background(), []string{"/"}, Budget{MaxPages: 2}, s, nil)
	if len(r.Visits) != 2 || r.Stopped != "max_pages" {
		t.Fatalf("max pages: %v %q", paths(r), r.Stopped)
	}
	if r.UnvisitedCount != 1 || r.Unvisited[0] != "/b" {
		t.Errorf("max pages: unvisited %v", r.Unvisited)
	}
}

func TestRun_ErrorsRecordedAndWalkContinues(t *testing.T) {
	s := site{"/": {"/missing", "/ok"}, "/ok": {}}
	r := Run(context.Background(), []string{"/"}, Budget{}, s, nil)
	var errs []string
	for _, v := range r.Visits {
		if v.Error != "" {
			errs = append(errs, v.Path)
		}
	}
	sort.Strings(errs)
	if !reflect.DeepEqual(errs, []string{"/missing"}) || len(r.Visits) != 3 {
		t.Fatalf("visits %v errors %v", paths(r), errs)
	}
}

type slow struct{}

func (slow) Visit(ctx context.Context, p string) ([]string, error) {
	select {
	case <-time.After(30 * time.Millisecond):
	case <-ctx.Done():
	}
	return []string{p + "x"}, nil
}

func TestRun_Timeout(t *testing.T) {
	r := Run(context.Background(), []string{"/"}, Budget{Timeout: 50 * time.Millisecond, MaxDepth: 50, MaxPages: 200}, slow{}, nil)
	if r.Stopped != "timeout" {
		t.Fatalf("stopped %q after %d visits", r.Stopped, len(r.Visits))
	}
}

func TestBudget_Ceilings(t *testing.T) {
	b := Budget{MaxPages: 10_000, Timeout: 10 * time.Hour}.Normalize()
	if b.MaxPages != CeilingMaxPages || b.Timeout != CeilingTimeout {
		t.Fatalf("not clamped: %+v", b)
	}
}

func TestSkipReason_StateChangingLinks(t *testing.T) {
	for _, p := range []string{"/logout", "/%6cogout", "/account/sign_out", "/users/logOut", "/deleteAccount",
		"/items/delete_item", "/cart/add/3", "/orders/5/cancel", "/posts/7/approve", "/me/unsubscribe.html", "/log-off", "/%zz"} {
		if SkipReason(p) != "unsafe" {
			t.Errorf("%s would be followed", p)
		}
	}
	// Near misses: words that only contain an unsafe word.
	for _, p := range []string{"/address", "/payments", "/clearance", "/blog/likes-and-dislikes", "/checkout", "/settings/logs", "/cancellation-policy"} {
		if why := SkipReason(p); why != "" {
			t.Errorf("%s skipped as %s", p, why)
		}
	}
}

type declining struct{ site }

func (d declining) Visit(ctx context.Context, p string) ([]string, error) {
	if p == "/members" {
		return nil, fmt.Errorf("%w: refused", ErrSkipped)
	}
	return d.site.Visit(ctx, p)
}

// A page the visitor declines for safety is neither read nor failed.
func TestRun_SkippedVisitIsNotAFailure(t *testing.T) {
	r := Run(context.Background(), []string{"/"}, Budget{}, declining{site{"/": {"/members", "/ok"}, "/ok": {}}}, nil)
	if len(r.Visits) != 2 || r.Skipped["blocked"] != 1 {
		t.Fatalf("visits %v skipped %v", paths(r), r.Skipped)
	}
}
