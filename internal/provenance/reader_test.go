package provenance

import (
	"context"
	"github.com/stretchr/testify/require"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestProvenanceReader_SymlinkOutsideRoot(t *testing.T) {
	l := themeTree(t, nil)
	outside := t.TempDir()
	put(t, outside, "card.php", "lorem")
	if err := os.Symlink(filepath.Join(outside, "card.php"), filepath.Join(l.root, "card.php")); err != nil {
		t.Skipf("symlinks unavailable: %v", err)
	}
	_, err := l.reader().Stat("card.php", Template)
	require.ErrorIs(t, err, ErrOutsideProject)
	put(t, l.root, "other.json", "{}")
	require.NoError(t, os.Symlink("other.json", filepath.Join(l.root, "theme.json")))
	_, err = l.reader().ReadNamed("theme.json")
	require.ErrorIs(t, err, ErrNotEligible)
}
func TestProvenanceReader_PageSuppliedPathOutside(t *testing.T) {
	l := themeTree(t, map[string]string{"index.php": "<p id='x'>"})
	for _, name := range []string{"../other.php", "/index.php", "a/../index.php", `..\index.php`} {
		_, err := l.reader().Stat(name, Template)
		require.ErrorIs(t, err, ErrOutsideProject)
		c := l.TextMatch(Tokens{ID: "x"}, []string{name})
		require.Equal(t, NotFound, c.Status)
	}
}
func TestProvenanceReader_WrongExtension(t *testing.T) {
	l := themeTree(t, map[string]string{"a.css": "", "index.php": "", "vendor/a.php": "", "tmp/a.css": "", "other/index.html": ""})
	for _, tc := range []struct {
		name string
		op   Op
	}{{"a.css", Template}, {"index.php", CSS}, {"vendor/a.php", Template}, {"tmp/a.css", CSS}, {"other/index.html", Template}} {
		_, err := l.reader().Stat(tc.name, tc.op)
		require.ErrorIs(t, err, ErrNotEligible)
	}
}
func TestProvenanceReader_ConfigNotAllowlisted(t *testing.T) {
	l := themeTree(t, map[string]string{"other.json": "{}", "styles/sub/extra.json": "{}", "styles/dark.json": "{}"})
	for _, name := range []string{"other.json", "styles/sub/extra.json", "wp-config.php", ".env", "config/database.yml"} {
		_, err := l.reader().ReadNamed(name)
		require.ErrorIs(t, err, ErrNotEligible)
	}
	b, err := l.reader().ReadNamed("styles/dark.json")
	require.NoError(t, err)
	require.Equal(t, "{}", string(b))
}
func TestProvenanceReader_AggregateCap(t *testing.T) {
	l := themeTree(t, map[string]string{"a.php": "12", "b.php": "34", "theme.json": strings.Repeat("x", 1<<20+1)})
	r := l.reader()
	_, err := r.ReadNamed("theme.json")
	require.ErrorIs(t, err, ErrCap)
	for _, cap := range []limits{{1, 20, 10}, {5, 3, 10}, {5, 20, 1}} {
		r.limit = &cap
		files, s := r.ListTemplates(nil)
		require.False(t, s.Complete)
		require.LessOrEqual(t, len(files), 1)
		if cap.entries == 1 {
			require.Nil(t, s.Total)
		} else {
			require.Equal(t, 2, *s.Total)
		}
	}
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	_, s := r.list(ctx, nil, Template)
	require.False(t, s.Complete)
	require.Nil(t, s.Total)
}

func TestReader_DeadlineDuringEnumeration(t *testing.T) {
	l := themeTree(t, map[string]string{"page.php": "body"})
	r := l.reader()
	// Expire after filtering the only file, before its stat. No timer races.
	ctx, cancel := context.WithDeadline(t.Context(), time.Unix(1, 0))
	defer cancel()
	require.ErrorIs(t, ctx.Err(), context.DeadlineExceeded)
	_, err := r.stat(ctx, "page.php", Template)
	require.ErrorIs(t, err, ErrCap)
	_, err = r.readNamed(ctx, "style.css")
	require.ErrorIs(t, err, ErrCap)
	mid := &switchContext{t.Context()}
	files, s := r.enumerate(mid, nil, Template, func(string) bool { mid.Context = ctx; return true })
	require.Empty(t, files)
	require.False(t, s.Complete)
	require.Nil(t, s.Total)
	require.Equal(t, "timed out after 5 s", partialClaim("wp-hierarchy", nil, s).Reason)
}

type switchContext struct{ context.Context }
