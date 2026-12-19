package provenance

import (
	"context"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/stretchr/testify/require"
)

// Interrupt a single-threaded scanner at an exact checkpoint. A scheduler
// race or a fast machine cannot turn this into a before-start cancellation.
type checkpointContext struct {
	context.Context
	cancel    context.CancelFunc
	remaining int
}

func (c *checkpointContext) Err() error {
	c.remaining--
	if c.remaining == 0 {
		c.cancel()
	}
	return c.Context.Err()
}
func interruptAt(t *testing.T, n int) *checkpointContext {
	ctx, cancel := context.WithCancel(t.Context())
	t.Cleanup(cancel)
	return &checkpointContext{ctx, cancel, n}
}

func TestIndex_CancelMidFile(t *testing.T) {
	t.Run("lines", func(t *testing.T) {
		ctx := interruptAt(t, 2)
		d := new(document)
		require.False(t, d.indexText(ctx, "first\n"+strings.Repeat("\n", 9000)+"last", projectBytes))
		require.Len(t, d.tokens, 1)
	})
	t.Run("tokens", func(t *testing.T) {
		ctx := interruptAt(t, 2)
		d := new(document)
		require.False(t, d.indexText(ctx, strings.Repeat("lorem ", 9000)+"last", projectBytes))
		require.Len(t, d.tokens, 1)
	})
	t.Run("css", func(t *testing.T) {
		ctx := interruptAt(t, 4)
		// No rule is emitted. Entry and exit checks alone cannot trip
		// the fourth checkpoint.
		require.False(t, locateCSS(ctx, strings.Repeat(" ", 30000), func(cssRule) bool { return true }))
		require.ErrorIs(t, ctx.Context.Err(), context.Canceled)
	})
}

func TestIndex_CancelledBuildNotPublished(t *testing.T) {
	for _, op := range []Op{Template, CSS} {
		l := themeTree(t, map[string]string{"index.php": strings.Repeat("\n", 100000), "a.css": strings.Repeat(" ", 100000)})
		// There are only three files. The 16th check lands inside the long
		// file, after enumeration and the initial read.
		ctx := interruptAt(t, 16)
		s := l.index(ctx, op)
		require.ErrorIs(t, ctx.Err(), context.Canceled)
		require.False(t, s.search.Complete)
		require.Nil(t, indexFor(l.root).current[op].Load())
		fresh := l.index(t.Context(), op)
		require.True(t, fresh.search.Complete)
		require.Positive(t, fresh.search.Searched)
	}
}

func TestProvenanceLayoutCache(t *testing.T) {
	var calls atomic.Int32
	load := func() ProjectLayout { calls.Add(1); return ProjectLayout{Kind: "theme"} }
	now := time.Now()
	p := indexFor(t.TempDir())
	var wg sync.WaitGroup
	for range 20 {
		wg.Go(func() { p.cachedLayout(load, now) })
	}
	wg.Wait()
	require.EqualValues(t, 1, calls.Load())
	p.cachedLayout(load, now.Add(2*time.Second-time.Nanosecond))
	require.EqualValues(t, 1, calls.Load())
	p.cachedLayout(load, now.Add(2*time.Second))
	require.EqualValues(t, 2, calls.Load())
	indexFor(t.TempDir()).cachedLayout(load, now)
	require.EqualValues(t, 3, calls.Load())
}

func TestIndex_ExpiredDeadlineKeepsPreviousSnapshot(t *testing.T) {
	l := themeTree(t, map[string]string{"index.php": "<p id='lorem'>"})
	l.index(t.Context(), Template)
	expire(l, Template)
	p := indexFor(l.root)
	previous := p.current[Template].Load()
	ctx, cancel := context.WithDeadline(t.Context(), time.Now().Add(-time.Second))
	defer cancel()
	require.ErrorIs(t, ctx.Err(), context.DeadlineExceeded)
	require.False(t, l.index(ctx, Template).search.Complete)
	require.Same(t, previous, p.current[Template].Load())
	require.NotSame(t, previous, l.index(t.Context(), Template))
}

func TestIndex_PartialLayoutCached(t *testing.T) {
	l := themeTree(t, map[string]string{"a.php": "<p>"})
	l.partial = true
	a := l.index(t.Context(), Template)
	require.False(t, a.search.Complete)
	require.Same(t, a, l.index(t.Context(), Template))
	l.partial = false
	require.True(t, l.index(t.Context(), Template).search.Complete)
}

func TestIndex_BudgetReservation(t *testing.T) {
	for _, op := range []Op{Template, CSS} {
		p := new(projectIndex)
		first := p.budget(op)
		require.LessOrEqual(t, first, projectBytes*2/3)
		p.current[op].Store(&snapshot{bytes: first})
		require.GreaterOrEqual(t, p.budget(1-op), projectBytes/3)
		require.Equal(t, projectBytes, first+p.budget(1-op))
	}
}

func TestIndex_KeepActiveRoot(t *testing.T) {
	registry.Lock()
	defer registry.Unlock()
	old, bytes := registry.projects, registry.bytes
	defer func() { registry.projects = old; registry.bytes = bytes }()
	p := new(projectIndex)
	p.current[CSS].Store(&snapshot{bytes: processBytes + 1})
	registry.projects = map[string]*projectIndex{"active": p}
	registry.bytes = processBytes + 1
	trimRegistry("active")
	require.Same(t, p, registry.projects["active"])
}
