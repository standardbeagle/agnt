package provenance

import (
	"fmt"
	"github.com/stretchr/testify/require"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestTextMatch_TieListsAll(t *testing.T) {
	files := map[string]string{}
	for i := range 7 {
		files[fmt.Sprintf("%d.php", i)] = `<div class="one {{ extra }} two">`
	}
	c := themeTree(t, files).TextMatch(Tokens{Classes: []string{"one", "two"}}, nil)
	require.Equal(t, Candidates, c.Status)
	require.Equal(t, 7, c.Count)
	require.Len(t, c.Items, 5)
}
func TestTextMatch_AbstainsOnGenericDiv(t *testing.T) {
	l := themeTree(t, nil)
	for _, q := range []Tokens{{Tag: "div"}, {Classes: []string{"one", "one"}}, {Phrases: []string{"two words"}}} {
		c := l.TextMatch(q, nil)
		require.Equal(t, NotFound, c.Status)
		require.Contains(t, c.Reason, "too little")
	}
}
func TestTextMatch_IdAloneQualifies(t *testing.T) {
	l := themeTree(t, map[string]string{"index.php": "\n<div id='card'>", "other.php": "<p id='card-more'>"})
	c := l.TextMatch(Tokens{ID: "card"}, nil)
	require.Equal(t, []Candidate{{"index.php", 2, 3}}, c.Items)
}
func TestTextMatch_TwoClassesQualify(t *testing.T) {
	l := themeTree(t, map[string]string{"index.php": "<p class='one'>\n\n<span class='two'>", "other.php": "<div class='one two'>"})
	c := l.TextMatch(Tokens{Classes: []string{"one", "two", "one"}, Tag: "div"}, nil)
	require.Equal(t, []Candidate{{"other.php", 1, 2}}, c.Items)
	c = l.TextMatch(Tokens{Classes: []string{"one", "two"}}, []string{"index.php"})
	require.Equal(t, []Candidate{{"index.php", 1, 2}}, c.Items)
	require.Equal(t, 1, c.Search.Searched)
}
func TestTextMatch_MinimumScore(t *testing.T) {
	l := themeTree(t, map[string]string{"card.php": "<p class='one'>lorem ipsum\n dolor sit amet</p>\n\n\n<p class='two'>", "other.php": "lorem ipsum dolor"})
	for _, q := range []Tokens{{Classes: []string{"one", "two"}}, {Phrases: []string{"lorem ipsum dolor"}}, {Phrases: []string{"lorem ipsum dolores"}, Classes: []string{"one"}}} {
		require.Equal(t, NotFound, l.TextMatch(q, nil).Status)
	}
	c := l.TextMatch(Tokens{Phrases: []string{"lorem ipsum dolor"}, Classes: []string{"one"}}, nil)
	require.Equal(t, []Candidate{{"card.php", 1, 3}}, c.Items)
}
func TestTextMatch_CapIsPartial(t *testing.T) {
	l := themeTree(t, map[string]string{"a.php": "<div id='x'>", "b.php": "<div id='x'>"})
	r := l.reader()
	r.limit = &limits{1, 500, 20}
	s := build(t.Context(), r, Template, nil, projectBytes)
	c := s.match(t.Context(), prepare(Tokens{ID: "x"}), nil)
	require.False(t, c.Search.Complete)
	require.Equal(t, Candidates, c.Status)
	require.Equal(t, 1, c.Count)
}
func expire(l ProjectLayout, op Op) {
	p := indexFor(l.root)
	s := *p.current[op].Load()
	s.listed = time.Time{}
	p.current[op].Store(&s)
}
func TestIndex_NewFileSeen(t *testing.T) {
	l := themeTree(t, map[string]string{"index.php": "<p>"})
	q := Tokens{ID: "x"}
	require.Equal(t, NotFound, l.TextMatch(q, nil).Status)
	put(t, l.root, "new.php", "<p id='x'>")
	expire(l, Template)
	require.Equal(t, Candidates, l.TextMatch(q, nil).Status)
	put(t, l.root, "new.php", "<p>")
	expire(l, Template)
	require.Equal(t, NotFound, l.TextMatch(q, nil).Status)
}
func TestIndex_DeletedFileDropped(t *testing.T) {
	l := themeTree(t, map[string]string{"a.php": "<p id='x'>"})
	q := Tokens{ID: "x"}
	require.Equal(t, Candidates, l.TextMatch(q, nil).Status)
	require.NoError(t, os.Remove(filepath.Join(l.root, "a.php")))
	expire(l, Template)
	require.Equal(t, NotFound, l.TextMatch(q, nil).Status)
}
func TestIndex_MemoryCapMarksPartial(t *testing.T) {
	l := themeTree(t, map[string]string{"a.php": "<p id='x'>"})
	s := build(t.Context(), l.reader(), Template, nil, 8)
	require.False(t, s.search.Complete)
	require.Zero(t, s.search.Searched)
}

func TestIndex_PostingsWithoutCachedText(t *testing.T) {
	l := themeTree(t, map[string]string{"index.php": strings.Repeat(" ", 2000) + "<p class='one'>Lorem ipsum dolor</p>"})
	s := build(t.Context(), l.reader(), Template, nil, 1800)
	require.True(t, s.search.Complete)
	require.Nil(t, s.docs[0].lines)
	q := prepare(Tokens{Classes: []string{"one"}, Phrases: []string{"lorem ipsum dolor"}})
	c := s.match(t.Context(), q, nil)
	require.Equal(t, []Candidate{{"index.php", 1, 3}}, c.Items)
	put(t, l.root, "index.php", "changed")
	c = s.match(t.Context(), q, nil)
	require.False(t, c.Search.Complete)
	require.Equal(t, NotFound, c.Status)
}

func TestIndex_ConcurrentReaders(t *testing.T) {
	l := cssTree(t, map[string]string{"index.php": "<p id='one'>", "a.css": style})
	results := make(chan bool, 16)
	for i := range 16 {
		go func() {
			if i%2 == 0 {
				results <- l.TextMatch(Tokens{ID: "one"}, nil).Status == Candidates
			} else {
				results <- l.RuleSearch(request("a.css")).Status == Mapped
			}
		}()
	}
	for range 16 {
		require.True(t, <-results)
	}
}
