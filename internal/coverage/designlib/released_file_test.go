package designlib

import (
	"os"
	"path/filepath"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// libraryV0190 is a library.json as agnt v0.19.0 wrote it: no fonts, boxes,
// owners, widths or walk.
const libraryV0190 = `{"version":1,"pages":{"/":{"route":"/","path":"/","visited_at":"2026-12-18T10:00:00Z","gen":1,
"obs":{"v":1,"url":"/","title":"Home","w":1280,"h":800,"doc_h":900,"nodes":12,"elements_total":14,"components_total":1,"links_total":0,
"tokens":{"color":{"#111827":{"n":9,"ex":["p"]}},"font_family":{"Inter":{"n":9,"ex":["p"]}}},
"components":[{"fp":"a0000001","family":"fa000001","kind":"button","name":"buy-now","style":{"bg":"#2563eb","color":"#ffffff","border":"","radius":"8px","padding":"8px 16px","font":"Inter 16px 600","shadow":""},"n":3,"sel":".buy-now"}]}}},
"shots":{},"crawl":{"states_rendered":false,"started_at":"2026-12-18T10:00:00Z","ended_at":"2026-12-18T10:00:05Z","visited":1,"failed":0,"stopped":"done","start":["/"]}}`

func TestOpen_ReadsALibraryOfTheReleasedVersion(t *testing.T) {
	project := t.TempDir()
	require.NoError(t, os.MkdirAll(Dir(project), 0o700))
	require.NoError(t, os.WriteFile(filepath.Join(Dir(project), "library.json"), []byte(libraryV0190), 0o600))

	store, err := Open(project)
	require.NoError(t, err)
	sum := store.Summary()
	assert.Equal(t, 1, sum.Pages)
	require.Len(t, sum.Components, 1)
	assert.Equal(t, "buy-now", sum.Components[0].Name)
	assert.Empty(t, sum.Fonts, "fonts were not read then, and are not made up now")
	page, err := RenderView(sum, "app", NewNonce())
	require.NoError(t, err)
	assert.Contains(t, string(page), "buy-now")
}
