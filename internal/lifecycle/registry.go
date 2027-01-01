// Package lifecycle holds what the browser, automation session and tunnel
// managers share: the registry of their running entries, with lookup, listing
// and the concurrent stopping of many entries at once.
package lifecycle

import (
	"context"
	"errors"
	"maps"
	"slices"
	"strings"
	"sync"

	"github.com/standardbeagle/agnt/internal/browserexit"
	"github.com/standardbeagle/agnt/internal/pathutil"
)

// Entry is what a Registry holds. I is what its listings report.
type Entry[I any] interface {
	comparable
	ID() string
	Path() string
	Info() I
}

// StopFunc stops one entry. It is the manager's own, so that each keeps its
// way of retiring what it stopped.
type StopFunc[T any] func(ctx context.Context, entry T) error

// Options is what differs between the managers' registries.
type Options[T comparable] struct {
	// NotFound and Ambiguous are the errors Find returns.
	NotFound, Ambiguous error
	// Ended holds the entries that ended without a requested stop. Nil for a
	// manager that keeps no such records.
	Ended *browserexit.Tombstones[T]
	// AwaitStops makes StopByProjectPath wait for every stop to return even
	// after its context has ended, instead of returning what stopped so far.
	AwaitStops bool
}

// Registry is a manager's running entries, keyed by id. The embedded sync.Map
// holds them (map[string]T): the manager stores an entry on start and deletes
// it once it is gone.
type Registry[T Entry[I], I any] struct {
	sync.Map
	opts Options[T]
}

// NewRegistry returns an empty registry.
func NewRegistry[T Entry[I], I any](opts Options[T]) *Registry[T, I] {
	return &Registry[T, I]{opts: opts}
}

func (r *Registry[T, I]) running() map[string]T {
	out := map[string]T{}
	r.Range(func(key, value any) bool {
		out[key.(string)] = value.(T)
		return true
	})
	return out
}

func (r *Registry[T, I]) ended() map[string]T {
	if r.opts.Ended == nil {
		return map[string]T{}
	}
	return r.opts.Ended.Snapshot()
}

func (r *Registry[T, I]) dropEnded(drop func(entry T) bool) {
	if r.opts.Ended != nil {
		r.opts.Ended.DeleteFunc(func(_ string, entry T) bool { return drop(entry) })
	}
}

// Find returns the entry with this id, or else the only one whose compound id
// ({project-hash}:{name}...) has id as a component. A non-empty pathFilter
// restricts the second, never the first, to entries of that project path.
//
// A running entry wins over the record of an ended one: the record must not
// hide it, nor make its short name ambiguous.
func (r *Registry[T, I]) Find(id, pathFilter string) (T, error) {
	found, err := r.match(r.running(), id, pathFilter)
	if errors.Is(err, r.opts.NotFound) {
		return r.match(r.ended(), id, pathFilter)
	}
	return found, err
}

func (r *Registry[T, I]) match(entries map[string]T, id, pathFilter string) (T, error) {
	var none T
	if found, ok := entries[id]; ok {
		return found, nil
	}

	filter := pathutil.NormalizeTrailingSlash(pathFilter)
	var matches []T
	for entryID, entry := range entries {
		if filter != "" && filter != "." && !inProject[I](entry, filter) {
			continue
		}
		if slices.Contains(strings.Split(entryID, ":"), id) {
			matches = append(matches, entry)
		}
	}

	switch len(matches) {
	case 0:
		return none, r.opts.NotFound
	case 1:
		return matches[0], nil
	default:
		return none, r.opts.Ambiguous
	}
}

// inProject reports whether entry belongs to the project at normalizedPath.
func inProject[I any, T Entry[I]](entry T, normalizedPath string) bool {
	return pathutil.NormalizeTrailingSlash(entry.Path()) == normalizedPath
}

// List reports every entry of the project path, or of all projects when
// pathFilter is empty, including the ended ones still on record. A running
// entry hides an ended record under the same id.
func (r *Registry[T, I]) List(pathFilter string) []I {
	entries := r.ended()
	maps.Copy(entries, r.running())

	filter := pathutil.NormalizeTrailingSlash(pathFilter)
	var infos []I
	for _, entry := range entries {
		if pathFilter == "" || inProject[I](entry, filter) {
			infos = append(infos, entry.Info())
		}
	}
	return infos
}

// StopByProjectPath stops the project's entries and drops its ended records.
// It returns the ids it stopped and every error, joined. When ctx ends first
// it returns what stopped so far, unless Options.AwaitStops is set.
func (r *Registry[T, I]) StopByProjectPath(ctx context.Context, projectPath string, stop StopFunc[T]) ([]string, error) {
	path := pathutil.NormalizeTrailingSlash(projectPath)
	r.dropEnded(func(entry T) bool { return inProject[I](entry, path) })

	var toStop []T
	for _, entry := range r.running() {
		if inProject[I](entry, path) {
			toStop = append(toStop, entry)
		}
	}
	if len(toStop) == 0 {
		return nil, nil
	}

	ids, errs, ctxErr := stopEach[I](ctx, toStop, stop, r.opts.AwaitStops)
	if ctxErr != nil {
		if len(errs) == 0 {
			return ids, ctxErr
		}
		errs = append(errs, ctxErr)
	}
	return ids, errors.Join(errs...)
}

// StopAll stops every entry and drops every ended record. It returns the ids
// it stopped and the first error, or ctx's own when ctx ends first.
func (r *Registry[T, I]) StopAll(ctx context.Context, stop StopFunc[T]) ([]string, error) {
	r.dropEnded(func(T) bool { return true })
	return r.stopRunning(ctx, stop)
}

// Shutdown stops every entry as StopAll does, and keeps the ended records.
func (r *Registry[T, I]) Shutdown(ctx context.Context, stop StopFunc[T]) error {
	_, err := r.stopRunning(ctx, stop)
	return err
}

func (r *Registry[T, I]) stopRunning(ctx context.Context, stop StopFunc[T]) ([]string, error) {
	running := slices.Collect(maps.Values(r.running()))
	ids, errs, ctxErr := stopEach[I](ctx, running, stop, false)
	if ctxErr != nil {
		return ids, ctxErr
	}
	if len(errs) > 0 {
		return ids, errs[0]
	}
	return ids, nil
}

// stopEach stops the entries at the same time. It returns the ids of those
// that stopped and the errors of the others, in the order they came. ctxErr is
// set when ctx ended before the last stop returned; the lists then hold what
// was known at that moment, or everything when awaitStops is set.
func stopEach[I any, T Entry[I]](ctx context.Context, entries []T, stop StopFunc[T], awaitStops bool) (ids []string, errs []error, ctxErr error) {
	var (
		wg      sync.WaitGroup
		mu      sync.Mutex // guards stopped and failed
		stopped []string
		failed  []error
	)
	for _, entry := range entries {
		wg.Add(1)
		go func() {
			defer wg.Done()
			err := stop(ctx, entry)
			mu.Lock()
			defer mu.Unlock()
			if err != nil {
				failed = append(failed, err)
			} else {
				stopped = append(stopped, entry.ID())
			}
		}()
	}

	done := make(chan struct{})
	go func() {
		wg.Wait()
		close(done)
	}()

	select {
	case <-done:
	case <-ctx.Done():
		ctxErr = ctx.Err()
		if awaitStops {
			<-done
		}
	}

	// Stops may still be in flight: copy the lists, so that a late append
	// cannot write into the slices the caller now holds.
	mu.Lock()
	defer mu.Unlock()
	return slices.Clone(stopped), slices.Clone(failed), ctxErr
}
