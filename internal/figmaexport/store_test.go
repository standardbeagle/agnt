package figmaexport

import (
	"os"
	"path/filepath"
	"sync"
	"testing"

	"github.com/stretchr/testify/require"
)

func TestSave_ReexportAndRecovery(t *testing.T) {
	root, slug := saved(t, fixture(2))
	second, err := Save(root, request(fixture(2)))
	require.NoError(t, err)
	require.NotEqual(t, slug, second.Slug)
	list, err := List(root)
	require.NoError(t, err)
	require.Len(t, list, 2)
	require.Equal(t, second.Slug, list[0].Slug)
	e, err := Load(root, slug)
	require.NoError(t, err)
	r, err := directory(root, false, slug)
	require.NoError(t, err)
	defer r.Close()
	// Simulate an exit after the transaction was written but before publication.
	e.Discarding = true
	require.NoError(t, writeJSON(r, ".pending", transaction{e.State, []Limit{{Property: "position"}}}))
	recovered, err := Load(root, slug)
	require.NoError(t, err)
	require.True(t, recovered.Discarding)
	require.Len(t, recovered.Limits, 1)
	_, err = r.Stat(".pending")
	require.ErrorIs(t, err, os.ErrNotExist)
}

func TestRecord_Concurrent(t *testing.T) {
	root, slug := saved(t, fixture(2))
	raw := reply(t, root, slug, start())
	var wg sync.WaitGroup
	errs := make(chan error, 8)
	for range 4 {
		wg.Go(func() { errs <- Record(root, slug, "begin", raw) })
		wg.Go(func() { _, err := Next(root, slug); errs <- err })
	}
	wg.Wait()
	close(errs)
	for err := range errs {
		require.NoError(t, err)
	}
	e, err := Load(root, slug)
	require.NoError(t, err)
	require.Len(t, e.Steps, 1)
}

func TestSave_ImageSignatureAndPath(t *testing.T) {
	root, slug, p := scenario(t)
	req := request(p)
	req.Images = []ImageData{{ID: "img1", DataURL: "data:image/png;base64,AAAAAAAAAAA="}}
	_, err := Save(root, req)
	require.ErrorContains(t, err, "image bytes")
	e, err := Load(root, slug)
	require.NoError(t, err)
	im := e.Plan.Images["img1"]
	path := filepath.Join(e.dir, im.File)
	require.NoError(t, os.Remove(path))
	require.NoError(t, os.Symlink(filepath.Join(e.dir, "plan.json"), path))
	_, err = Next(root, slug)
	require.ErrorContains(t, err, "symlink")
}

func TestSave_OwnershipAndDisplayIDs(t *testing.T) {
	root, slug := saved(t, fixture(2))
	e, err := Load(root, slug)
	require.NoError(t, err)
	require.Regexp(t, "^card-[0-9a-f]{6}$", slug)
	require.Regexp(t, "^[0-9a-f]{32}$", e.ExportID)
	j, _, _, err := e.current()
	require.NoError(t, err)
	require.Equal(t, e.ExportID, j.payload["x"])
	require.Equal(t, slug[len(slug)-6:], j.payload["suffix"])
}

func TestLoad_RefusesChangedPlan(t *testing.T) {
	for _, field := range []string{"text", "image"} {
		t.Run(field, func(t *testing.T) {
			root, slug, _ := scenario(t)
			e, err := Load(root, slug)
			require.NoError(t, err)
			if field == "text" {
				e.Plan.Root.Children[0].Text.Chars = "New 🦊"
			} else {
				e.Plan.Images["img1"].W++
			}
			require.NoError(t, os.WriteFile(filepath.Join(e.dir, "plan.json"), []byte(ascii(e.Plan)), 0600))
			_, err = Next(root, slug)
			require.ErrorContains(t, err, "plan changed since save")
		})
	}
}

func TestLoad_RefusesChangedDestination(t *testing.T) {
	for _, field := range []string{"fileKey", "pageNode", "fileUrl"} {
		t.Run(field, func(t *testing.T) {
			root, slug := saved(t, fixture(2))
			e, err := Load(root, slug)
			require.NoError(t, err)
			switch field {
			case "fileKey":
				e.FileKey += "B"
			case "pageNode":
				e.PageNode = "1:2"
			case "fileUrl":
				e.FileURL += "?node-id=1-2"
			}
			require.NoError(t, os.WriteFile(filepath.Join(e.dir, "map.json"), []byte(ascii(e.State)), 0600))
			_, err = Load(root, slug)
			require.ErrorContains(t, err, "destination changed since save")
		})
	}
}
