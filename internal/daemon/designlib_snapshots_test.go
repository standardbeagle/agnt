package daemon

import (
	"context"
	"testing"
	"time"

	"github.com/stretchr/testify/require"

	"github.com/standardbeagle/agnt/internal/coverage/crawl"
	"github.com/standardbeagle/agnt/internal/coverage/designlib"
)

type visitFunc func(ctx context.Context, path string) ([]string, error)

func (f visitFunc) Visit(ctx context.Context, path string) ([]string, error) { return f(ctx, path) }

// A crawl canceled while its first page loads has an empty queue, so the walk
// says it is done. The pages it never reached must stay.
func TestPruneAfterWalk_CanceledOnTheFirstPageKeepsTheLibrary(t *testing.T) {
	for _, cancelIt := range []bool{true, false} {
		st, err := designlib.Open(t.TempDir())
		require.NoError(t, err)
		for _, u := range []string{"/", "/a", "/b"} {
			st.Add(designlib.PageObs{V: 1, URL: u}, time.Now())
		}
		start := []string{"/"}
		st.BeginCrawl(start, false)
		ctx, cancel := context.WithCancel(context.Background())
		defer cancel()
		res := crawl.Run(ctx, start, crawl.Budget{}, visitFunc(func(context.Context, string) ([]string, error) {
			if cancelIt {
				cancel()
				return nil, context.Canceled
			}
			st.Add(designlib.PageObs{V: 1, URL: "/"}, time.Now())
			return nil, nil
		}), func(crawl.Visit) {})
		require.Equal(t, "done", res.Stopped, "premise: the walk itself does not say it was cut short")
		pruneAfterWalk(ctx, st, start, res)
		if cancelIt {
			require.Len(t, st.Pages(), 3)
		} else {
			require.Len(t, st.Pages(), 1)
		}
	}
}
