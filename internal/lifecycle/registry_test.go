package lifecycle

import (
	"context"
	"errors"
	"slices"
	"testing"
	"time"

	"github.com/standardbeagle/agnt/internal/browserexit"
)

var (
	errNotFound  = errors.New("not found")
	errAmbiguous = errors.New("ambiguous")
)

type entry struct{ id, path string }

func (e *entry) ID() string   { return e.id }
func (e *entry) Path() string { return e.path }
func (e *entry) Info() string { return e.id }

func newRegistry(awaitStops bool, entries ...*entry) (*Registry[*entry, string], *browserexit.Tombstones[*entry]) {
	ended := browserexit.NewTombstones[*entry](time.Hour, 10)
	r := NewRegistry(Options[*entry]{NotFound: errNotFound, Ambiguous: errAmbiguous, Ended: ended, AwaitStops: awaitStops})
	for _, e := range entries {
		r.Store(e.id, e)
	}
	return r, ended
}

func sorted(ids []string) []string {
	slices.Sort(ids)
	return ids
}

func TestRegistry_Find(t *testing.T) {
	webA, webB, api := &entry{"a:web", "/a"}, &entry{"b:web", "/b/"}, &entry{"a:api", "/a"}
	r, ended := newRegistry(false, webA, webB, api)
	goneAPI, goneDB := &entry{"c:api", "/c"}, &entry{"c:db", "/c"}
	ended.Put(goneAPI.id, goneAPI)
	ended.Put(goneDB.id, goneDB)

	for _, tt := range []struct {
		name, id, path string
		want           *entry
		err            error
	}{
		{"exact", "a:web", "", webA, nil},
		{"exact ignores the path", "a:web", "/b", webA, nil},
		{"component", "api", "", api, nil},
		{"part of a component is no match", "ap", "", nil, errNotFound},
		{"two running", "web", "", nil, errAmbiguous},
		{"path settles it, trailing slash or not", "web", "/b", webB, nil},
		{"dot is no path filter", "web", ".", nil, errAmbiguous},
		{"ended record", "db", "", goneDB, nil},
		{"ended record in its project", "api", "/c", goneAPI, nil},
		{"nothing", "nope", "", nil, errNotFound},
	} {
		t.Run(tt.name, func(t *testing.T) {
			got, err := r.Find(tt.id, tt.path)
			if got != tt.want || err != tt.err {
				t.Errorf("Find(%q, %q) = %v, %v, want %v, %v", tt.id, tt.path, got, err, tt.want, tt.err)
			}
		})
	}
}

func TestRegistry_List(t *testing.T) {
	r, ended := newRegistry(false, &entry{"a:web", "/a"}, &entry{"b:web", "/b"})
	ended.Put("a:web", &entry{"hidden", "/a"})
	ended.Put("a:db", &entry{"a:db", "/a/"})

	if got, want := sorted(r.List("")), []string{"a:db", "a:web", "b:web"}; !slices.Equal(got, want) {
		t.Errorf("List() = %v, want %v", got, want)
	}
	if got, want := sorted(r.List("/a")), []string{"a:db", "a:web"}; !slices.Equal(got, want) {
		t.Errorf("List(/a) = %v, want %v", got, want)
	}
	if got := r.List("/none"); got != nil {
		t.Errorf("List(/none) = %v, want nil", got)
	}
}

// A manager that keeps no ended records passes none.
func TestRegistry_WithoutEndedRecords(t *testing.T) {
	r := NewRegistry(Options[*entry]{NotFound: errNotFound, Ambiguous: errAmbiguous})
	r.Store("a:web", &entry{"a:web", "/a"})
	if _, err := r.Find("db", ""); err != errNotFound {
		t.Errorf("Find = %v, want errNotFound", err)
	}
	if got := r.List(""); len(got) != 1 {
		t.Errorf("List = %v, want one entry", got)
	}
	stop := func(context.Context, *entry) error { return nil }
	if ids, err := r.StopByProjectPath(t.Context(), "/a", stop); len(ids) != 1 || err != nil {
		t.Errorf("StopByProjectPath = %v, %v", ids, err)
	}
	if ids, err := r.StopAll(t.Context(), stop); len(ids) != 1 || err != nil {
		t.Errorf("StopAll = %v, %v", ids, err)
	}
}

func TestRegistry_StopErrors(t *testing.T) {
	err1, err2 := errors.New("one"), errors.New("two")
	r, _ := newRegistry(false, &entry{"a:1", "/a"}, &entry{"a:2", "/a"}, &entry{"a:ok", "/a"}, &entry{"b:ok", "/b"})
	stop := func(_ context.Context, e *entry) error {
		switch e.id {
		case "a:1":
			return err1
		case "a:2":
			return err2
		}
		return nil
	}

	ids, err := r.StopByProjectPath(t.Context(), "/a/", stop)
	if !slices.Equal(ids, []string{"a:ok"}) || !errors.Is(err, err1) || !errors.Is(err, err2) {
		t.Errorf("StopByProjectPath = %v, %v, want [a:ok] and both errors", ids, err)
	}
	if ids, err := r.StopByProjectPath(t.Context(), "/none", stop); ids != nil || err != nil {
		t.Errorf("StopByProjectPath(/none) = %v, %v, want nil, nil", ids, err)
	}

	ids, err = r.StopAll(t.Context(), stop)
	if !slices.Equal(sorted(ids), []string{"a:ok", "b:ok"}) || (err != err1 && err != err2) {
		t.Errorf("StopAll = %v, %v, want both ok ids and one bare error", ids, err)
	}

	if err := r.Shutdown(t.Context(), stop); err != err1 && err != err2 {
		t.Errorf("Shutdown = %v, want one bare stop error", err)
	}
}

func TestRegistry_StopDropsEndedRecords(t *testing.T) {
	stop := func(context.Context, *entry) error { return nil }
	r, ended := newRegistry(false)
	put := func() {
		ended.Put("a:db", &entry{"a:db", "/a/"})
		ended.Put("b:db", &entry{"b:db", "/b"})
	}

	put()
	if err := r.Shutdown(t.Context(), stop); err != nil || len(ended.Snapshot()) != 2 {
		t.Errorf("Shutdown: err %v, %d records left, want all 2", err, len(ended.Snapshot()))
	}
	if _, err := r.StopByProjectPath(t.Context(), "/a", stop); err != nil {
		t.Fatal(err)
	}
	if got := r.List(""); !slices.Equal(got, []string{"b:db"}) {
		t.Errorf("after StopByProjectPath(/a): %v, want [b:db]", got)
	}
	put()
	if _, err := r.StopAll(t.Context(), stop); err != nil || len(ended.Snapshot()) != 0 {
		t.Errorf("StopAll: err %v, %d records left, want none", err, len(ended.Snapshot()))
	}
}

// counted is an entry that reports when its id is read. The registry reads it
// while it records the entry as stopped, so a context ended there ends with
// exactly that stop on record.
type counted struct {
	id     string
	onRead func()
}

func (c *counted) ID() string   { c.onRead(); return c.id }
func (c *counted) Path() string { return "/a" }
func (c *counted) Info() string { return c.id }

// stuckRegistry holds one entry that stops, which ends the returned context,
// and one whose stop blocks until release is closed.
func stuckRegistry(t *testing.T, awaitStops bool) (r *Registry[*counted, string], ctx context.Context, release chan struct{}, stop StopFunc[*counted]) {
	ctx, cancel := context.WithCancel(t.Context())
	t.Cleanup(cancel)
	r = NewRegistry(Options[*counted]{NotFound: errNotFound, Ambiguous: errAmbiguous, AwaitStops: awaitStops})
	r.Store("a:ok", &counted{"a:ok", cancel})
	r.Store("a:stuck", &counted{"a:stuck", func() {}})
	release = make(chan struct{})
	return r, ctx, release, func(_ context.Context, c *counted) error {
		if c.id == "a:stuck" {
			<-release
		}
		return nil
	}
}

// The stuck stop never returns while these calls run, so each must come back
// with what had stopped when the context ended.
func TestRegistry_ContextEndsBeforeStops(t *testing.T) {
	t.Run("StopByProjectPath", func(t *testing.T) {
		r, ctx, release, stop := stuckRegistry(t, false)
		defer close(release)
		ids, err := r.StopByProjectPath(ctx, "/a", stop)
		if !slices.Equal(ids, []string{"a:ok"}) || err != context.Canceled {
			t.Errorf("= %v, %v, want [a:ok] and a bare context.Canceled", ids, err)
		}
	})
	t.Run("StopByProjectPath joins a stop error", func(t *testing.T) {
		stopErr := errors.New("stop failed")
		ctx, cancel := context.WithCancel(t.Context())
		defer cancel()
		r, _ := newRegistry(true, &entry{"a:bad", "/a"})
		_, err := r.StopByProjectPath(ctx, "/a", func(context.Context, *entry) error {
			cancel()
			return stopErr
		})
		// The stop and the context end together; the stop's error is never lost.
		if !errors.Is(err, stopErr) {
			t.Errorf("err = %v, want the stop error", err)
		}
	})
	t.Run("StopAll", func(t *testing.T) {
		r, ctx, release, stop := stuckRegistry(t, false)
		defer close(release)
		ids, err := r.StopAll(ctx, stop)
		if !slices.Equal(ids, []string{"a:ok"}) || err != context.Canceled {
			t.Errorf("= %v, %v, want [a:ok] and a bare context.Canceled", ids, err)
		}
	})
	t.Run("Shutdown", func(t *testing.T) {
		r, ctx, release, stop := stuckRegistry(t, false)
		defer close(release)
		if err := r.Shutdown(ctx, stop); err != context.Canceled {
			t.Errorf("= %v, want a bare context.Canceled", err)
		}
	})
}

func TestRegistry_AwaitStops(t *testing.T) {
	r, ctx, release, stop := stuckRegistry(t, true)
	type result struct {
		ids []string
		err error
	}
	returned := make(chan result, 1)
	go func() {
		ids, err := r.StopByProjectPath(ctx, "/a", stop)
		returned <- result{ids, err}
	}()

	<-ctx.Done()
	select {
	case got := <-returned:
		t.Fatalf("returned %v, %v with a stop still in flight", got.ids, got.err)
	case <-time.After(20 * time.Millisecond): // negative check: nothing to await
	}
	close(release)
	got := <-returned
	if !slices.Equal(sorted(got.ids), []string{"a:ok", "a:stuck"}) || got.err != context.Canceled {
		t.Errorf("= %v, %v, want both ids and a bare context.Canceled", got.ids, got.err)
	}
}
