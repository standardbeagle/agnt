package daemon

import (
	"fmt"
	"testing"

	"github.com/chromedp/cdproto/css"
	"github.com/standardbeagle/agnt/internal/coverage/designlib"
	"github.com/stretchr/testify/require"
)

func TestResolveSheetRefs_AgainstSheetURL(t *testing.T) {
	const cdn = "https://cdn.test/css/a.css"
	const app = "http://127.0.0.1:1234"
	const local = app + "/cdn/s.css"
	refs := resolveSheetRefs(cdn, app, `@import "b.css"; @font-face{src:url(../fonts/f.woff2)}
 .btn{background:url('/img/x.png'),url(data:image/png;base64,xxx);filter:url(#shadow)}
 /* url(ignore.png) */ .btn:after{content:"url(ignored)"}`)
	require.Equal(t, []designlib.SheetRef{
		{Sheet: cdn, Authored: "b.css", Resolved: "https://cdn.test/css/b.css"},
		{Sheet: cdn, Authored: "../fonts/f.woff2", Resolved: "https://cdn.test/fonts/f.woff2"},
		{Sheet: cdn, Authored: "/img/x.png", Resolved: "https://cdn.test/img/x.png"},
	}, refs)
	require.Equal(t, []designlib.SheetRef{{Sheet: local, Authored: "./a.png", Resolved: app + "/cdn/a.png", SameOrigin: true}}, resolveSheetRefs(local, app, `a{background:url(./a.png)}`))
}

func TestStateSheetImports(t *testing.T) {
	const source = `/* @import 'skip.css'; */ @import /* gap */ "a.css" layer(ui) supports(display: grid) screen and (min-width: 30em);
 @import url(/* before */ "a.css" /* after */) (hover: hover); @import 'b.css' print;
 a {content:"@import 'fake.css'; url(fake.png)";background:url(real.png)}`
	var imports, assets []string
	walkSheetRefs("https://example.test/site.css", "", source, func(ref designlib.SheetRef, imported bool) {
		if imported {
			imports = append(imports, ref.Authored)
		} else {
			assets = append(assets, ref.Authored)
		}
	})
	require.Equal(t, []string{"a.css", "a.css", "b.css"}, imports)
	require.Equal(t, []string{"real.png"}, assets)
}

func TestStateSheetDuplicateHeaders(t *testing.T) {
	for _, order := range [][]css.StyleSheetID{{"z", "a"}, {"a", "z"}} {
		h := newStateSheets()
		for _, id := range order {
			h.add(&css.StyleSheetHeader{FrameID: "content", StyleSheetID: id, SourceURL: "sheet"})
		}
		h.add(&css.StyleSheetHeader{FrameID: "other", StyleSheetID: "0", SourceURL: "sheet"})
		byURL, cut := h.snapshot("content")
		require.Zero(t, cut)
		var ids []css.StyleSheetID
		budget := 100
		text, err := readStateSheet(byURL["sheet"], &budget, func(id css.StyleSheetID) (string, error) { ids = append(ids, id); return "same", nil })
		require.NoError(t, err)
		require.Equal(t, "same", text)
		require.Equal(t, []css.StyleSheetID{"a", "z"}, ids)
		text, err = readStateSheet(byURL["sheet"], &budget, func(id css.StyleSheetID) (string, error) { return string(id), nil })
		require.ErrorIs(t, err, errAmbiguousSheet)
		require.Empty(t, text)
	}
}

func TestStateSheetHeaderCapPerFrame(t *testing.T) {
	h := newStateSheets()
	for i := range maxHeadersPerFrame + 1 {
		h.add(&css.StyleSheetHeader{FrameID: "other", StyleSheetID: css.StyleSheetID(fmt.Sprint(i)), SourceURL: "other"})
	}
	h.add(&css.StyleSheetHeader{FrameID: "content", StyleSheetID: "main", SourceURL: "main"})
	headers, cut := h.snapshot("content")
	require.Len(t, headers["main"], 1)
	require.Zero(t, cut)
	headers, cut = h.snapshot("other")
	require.Len(t, headers["other"], maxHeadersPerFrame)
	require.Equal(t, 1, cut)
	h.remove("0")
	h.add(&css.StyleSheetHeader{FrameID: "other", StyleSheetID: "replacement", SourceURL: "new"})
	headers, _ = h.snapshot("other")
	require.Len(t, headers["new"], 1)
}

func TestStateRuleReservation(t *testing.T) {
	indexed := designlib.MaxStateRules - 2
	rules := designlib.StateRuleIndex{"known": true}
	reservation := reserveStateRules(&indexed)
	require.Equal(t, designlib.MaxStateRules, indexed)
	require.Equal(t, 2, reservation.limit)
	require.NoError(t, reservation.settle(&indexed, rules, []string{"known", "first"}, 1))
	require.Equal(t, designlib.MaxStateRules-1, indexed)
	for _, spent := range []int{-1, 0, 2} {
		reservation = reserveStateRules(&indexed)
		require.Error(t, reservation.settle(&indexed, rules, []string{"second"}, spent))
		require.Equal(t, designlib.MaxStateRules-1, indexed)
		require.False(t, rules["second"])
	}
	reservation = reserveStateRules(&indexed)
	require.NoError(t, reservation.settle(&indexed, rules, []string{"second"}, 1))
	reservation = reserveStateRules(&indexed)
	require.Zero(t, reservation.limit)
	require.NoError(t, reservation.settle(&indexed, rules, []string{"known"}, 0))
	require.Equal(t, designlib.MaxStateRules, indexed)
}
