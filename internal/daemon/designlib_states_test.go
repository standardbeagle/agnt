package daemon

import (
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"testing"

	"github.com/chromedp/cdproto/cdp"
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
		budget := stateReadBudget{100, 100}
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
	require.Contains(t, headers, "other")
	require.Nil(t, headers["other"], "same URL was omitted after the frame cap")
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

func TestStateSheetGlobalHeaderCap(t *testing.T) {
	h := newStateSheets()
	for i := range maxStateHeaders {
		h.add(&css.StyleSheetHeader{StyleSheetID: css.StyleSheetID(fmt.Sprint(i)), FrameID: cdp.FrameID(fmt.Sprint(i)), SourceURL: "shared"})
	}
	h.add(&css.StyleSheetHeader{StyleSheetID: "extra", FrameID: "0", SourceURL: "shared"})
	require.Len(t, h.headers, maxStateHeaders)
	byURL, cut := h.snapshot("0")
	require.Equal(t, 1, cut)
	require.Contains(t, byURL, "shared")
	remaining := stateReadBudget{100, 100}
	_, err := readStateSheet(byURL["shared"], &remaining, func(css.StyleSheetID) (string, error) { t.Fatal("read ambiguous URL"); return "", nil })
	require.ErrorIs(t, err, errAmbiguousSheet)
	byURL, cut = h.snapshot("1")
	require.Zero(t, cut)
	require.Len(t, byURL["shared"], 1)
}

func TestStateSheetReadBudgetTransactional(t *testing.T) {
	for _, tc := range []struct {
		second string
		err    error
		want   int
	}{
		{"same", nil, 0}, {"diff", nil, 4}, {"larger", nil, 4}, {"", errors.New("CDP failed"), 4},
	} {
		remaining := stateReadBudget{4, 8}
		_, err := readStateSheet([]*css.StyleSheetHeader{{StyleSheetID: "a"}, {StyleSheetID: "b"}}, &remaining, func(id css.StyleSheetID) (string, error) {
			if id == "a" {
				return "same", nil
			}
			return tc.second, tc.err
		})
		if tc.want == 0 {
			require.NoError(t, err)
		} else {
			require.Error(t, err)
		}
		require.Equal(t, tc.want, remaining.retain)
		require.Equal(t, 4-max(1, len(tc.second)), remaining.work)
	}
}

func TestStateSheetLookupAndReferenceBounds(t *testing.T) {
	full := strings.Repeat("a", 2048)
	raw, _ := json.Marshal(stateLookup{URLs: []string{full, full + "a", "ok"}})
	lookup, err := parseStateLookup(raw)
	require.NoError(t, err)
	require.Equal(t, []string{full, "ok"}, lookup.URLs)
	require.Equal(t, 1, lookup.Cut)
	raw, _ = json.Marshal(stateLookup{URLs: []string{strings.Repeat("x", 256<<10)}})
	_, err = parseStateLookup(raw)
	require.Error(t, err)
	var s designlib.StateSheets
	used := 0
	for _, ref := range []designlib.SheetRef{{Sheet: full + "x"}, {Resolved: full + "x"}, {Authored: full + "x"}} {
		s.AppendRef(ref, &used, 200)
	}
	require.Empty(t, s.Refs)
	require.Equal(t, 3, s.RefsCut)
	for range 200 {
		s.AppendRef(designlib.SheetRef{Sheet: full, Authored: full, Resolved: full}, &used, 200)
	}
	raw, err = json.Marshal(s.Refs)
	require.NoError(t, err)
	require.LessOrEqual(t, len(raw), 256<<10)
	require.NotEmpty(t, s.Refs)
	require.Equal(t, 203, len(s.Refs)+s.RefsCut)

	p := &designlib.StatesPage{Sheets: s, Counts: map[string]int{}, Variants: []designlib.VariantStates{}, Unresolved: []string{strings.Repeat("x", designlib.MaxStatesBytes-512)}}
	require.Greater(t, boundStoredStates(p), designlib.MaxStatesBytes)
	require.Empty(t, p.Failure)
	require.Equal(t, 203, p.Sheets.RefsCut)
	p.Unresolved = append(p.Unresolved, full)
	require.Greater(t, boundStoredStates(p), designlib.MaxStatesBytes)
	require.NotEmpty(t, p.Failure)
	raw, err = json.Marshal(p)
	require.NoError(t, err)
	require.LessOrEqual(t, len(raw), designlib.MaxStatesBytes)
}

func TestStateInvalidKeyRefundsReservation(t *testing.T) {
	for _, key := range []string{"", "bad\u0001", strings.Repeat("x", 201)} {
		indexed := 42
		keys := designlib.StateRuleIndex{}
		r := reserveStateRules(&indexed)
		require.Error(t, r.settle(&indexed, keys, []string{"valid", key}, 2))
		require.Equal(t, 42, indexed)
		require.Empty(t, keys)
	}
}

func TestStateSheetEscapedImport(t *testing.T) {
	refs := resolveSheetRefs("https://example.test/a/b.css", "", `@import "../\63 hild.css";`)
	require.Len(t, refs, 1)
	require.Equal(t, "https://example.test/child.css", refs[0].Resolved)
	require.Equal(t, `../\63 hild.css`, refs[0].Authored)
}

func TestStateSheetReferenceOmissions(t *testing.T) {
	var imports []string
	cut := walkSheetRefs("https://example.test/main.css", "", `@import url(\63 hild.css); a { background:url(%xx),url(`+strings.Repeat("a", 2049)+`); } @import "late.css";`, func(ref designlib.SheetRef, imported bool) {
		if imported {
			imports = append(imports, ref.Resolved)
		}
	})
	require.Equal(t, 2, cut)
	require.Equal(t, []string{"https://example.test/child.css"}, imports)
}

func TestStateSheetHeaderReconciliation(t *testing.T) {
	h := newStateSheets()
	for _, item := range []css.StyleSheetHeader{
		{StyleSheetID: "1", FrameID: "content", SourceURL: "shared.css"},
		{StyleSheetID: "2", FrameID: "content", SourceURL: "shared.css"},
		{StyleSheetID: "3", FrameID: "content", SourceURL: "app", IsInline: true},
		{StyleSheetID: "4", FrameID: "content", IsConstructed: true},
		{StyleSheetID: "5", FrameID: "other", SourceURL: "other.css"},
		{StyleSheetID: "6", FrameID: "content", SourceURL: "gone.css"},
	} {
		h.add(&item)
	}
	h.remove("6")
	require.Equal(t, []string{"shared.css", "shared.css", "inline:style", "inline:constructed"}, h.headerKeys("content"))
	lookup, cut := h.snapshot("content")
	require.Zero(t, cut)
	require.Len(t, lookup, 1)
	require.Len(t, lookup["shared.css"], 2)
}

func TestDecodeCSSURLInvalidEscapes(t *testing.T) {
	require.Equal(t, "���x", decodeCSSURL(`\0 \D800 \ffffff x`))
}

func TestDecodeCSSURLCRLF(t *testing.T) {
	require.Equal(t, "child.css", decodeCSSURL("\\63\r\nhild.css"))
	for _, text := range []string{"@import url(\\63\r\nhild.css);", "@import \"\\63\r\nhild.css\";", "@import \"chi\\\r\nld.css\";"} {
		refs := resolveSheetRefs("https://cdn.test/a.css", "", text)
		require.Len(t, refs, 1)
		require.Equal(t, "https://cdn.test/child.css", refs[0].Resolved)
	}
}

func TestStateSheetTotalWork(t *testing.T) {
	budget := stateReadBudget{4, 8}
	var reads int
	_, err := readStateSheet([]*css.StyleSheetHeader{{}, {}, {}}, &budget, func(css.StyleSheetID) (string, error) {
		reads++
		return "same", nil
	})
	require.ErrorContains(t, err, "budget")
	require.Equal(t, 2, reads)
	require.Equal(t, stateReadBudget{4, 0}, budget)
}

func TestStateOptionsSerializedLimit(t *testing.T) {
	raw, err := marshalStateOptions(map[string]any{"texts": strings.Repeat("<", maxStateOptions/6+1)})
	require.ErrorContains(t, err, "exceed")
	require.Empty(t, raw)
}

func TestStateSheetOverflowStaysInFrame(t *testing.T) {
	h := newStateSheets()
	for i := range maxHeadersPerFrame + maxStateHeaders + 2 {
		h.add(&css.StyleSheetHeader{FrameID: "other", StyleSheetID: css.StyleSheetID(fmt.Sprint(i)), SourceURL: fmt.Sprint(i)})
	}
	h.add(&css.StyleSheetHeader{FrameID: "content", StyleSheetID: "main", SourceURL: "main"})
	headers, cut := h.snapshot("content")
	require.Zero(t, cut)
	require.Len(t, headers["main"], 1)
	h.add(&css.StyleSheetHeader{FrameID: "content", StyleSheetID: "large", SourceURL: strings.Repeat("x", designlib.MaxSheetFieldBytes+1)})
	headers, cut = h.snapshot("content")
	require.Equal(t, 1, cut)
	require.Len(t, headers["main"], 1)
	headers, cut = h.snapshot("other")
	require.Equal(t, maxStateHeaders+2, cut)
	require.Nil(t, headers["0"])
}

func TestStates_HeaderMetadataBudget(t *testing.T) {
	h := newStateSheets()
	h.add(&css.StyleSheetHeader{FrameID: "f", StyleSheetID: "1", SourceURL: "a.css", SourceMapURL: strings.Repeat("x", 1<<20), Title: "unneeded", Length: 20})
	got, _ := h.snapshot("f")
	require.Equal(t, []*css.StyleSheetHeader{{FrameID: "f", StyleSheetID: "1", SourceURL: "a.css", Length: 20}}, got["a.css"])
	h.add(&css.StyleSheetHeader{FrameID: "f", StyleSheetID: css.StyleSheetID(strings.Repeat("x", 257)), SourceURL: "b.css"})
	_, cut := h.snapshot("f")
	require.Equal(t, 1, cut)
	_, err := marshalStateOptions(map[string]any{"texts": map[string]string{"a.css": strings.Repeat("&", maxStateOptions/6+1)}})
	require.ErrorContains(t, err, "exceed")
}

func readStateSheet(headers []*css.StyleSheetHeader, budget *stateReadBudget, read func(css.StyleSheetID) (string, error)) (text string, err error) {
	readStateSheets([]string{"sheet"}, map[string][]*css.StyleSheetHeader{"sheet": headers}, budget, read, func(_ string, s string, e error, _ func(string)) { text, err = s, e })
	return
}

func TestStates_SheetReadOrderAndVariantPreflight(t *testing.T) {
	h := newStateSheets()
	for id, href := range map[css.StyleSheetID]string{"a": "first", "d": "first", "b": "second", "c": "import"} {
		h.add(&css.StyleSheetHeader{FrameID: "content", StyleSheetID: id, SourceURL: href})
	}
	byURL, _ := h.snapshot("content")
	var order []css.StyleSheetID
	results := map[string]string{}
	budget := stateReadBudget{2, 4}
	readStateSheets([]string{"second", "first"}, byURL, &budget, func(id css.StyleSheetID) (string, error) {
		order = append(order, id)
		return "x", nil
	}, func(href, text string, err error, enqueue func(string)) {
		if href == "second" {
			enqueue("import")
		}
		if err != nil {
			require.Equal(t, "first", href)
			require.ErrorContains(t, err, "budget")
			return
		}
		results[href] = text
	})
	require.Equal(t, []css.StyleSheetID{"a", "b", "c", "d"}, order)
	require.Equal(t, map[string]string{"second": "x", "import": "x"}, results)
	_, err := marshalStateOptions(map[string]any{"variants": []*stateVariant{{Examples: []string{strings.Repeat(">", maxStateOptions/6+1)}}}})
	require.EqualError(t, err, fmt.Sprintf("CSS state options exceed %d bytes", maxStateOptions))
}
