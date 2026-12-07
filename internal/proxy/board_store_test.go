package proxy

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

const boardDoc = `{"version":1,"name":"Checkout","fidelity":"wireframe","root":{"id":"n1","kind":"frame","children":[]}}`

func TestBoardStore_SaveListGetDelete(t *testing.T) {
	root := t.TempDir()
	s := boardStore{root: root}

	list, err := s.list()
	require.NoError(t, err)
	assert.Empty(t, list, "no designs directory yet is an empty list, not an error")

	saved, err := s.save("checkout", json.RawMessage(boardDoc), "<!doctype html><title>x</title>", tinyPNGDataURL)
	require.NoError(t, err)
	assert.Equal(t, []string{".agnt/designs/checkout.json", ".agnt/designs/checkout.html", ".agnt/designs/checkout.png"}, saved.Files)

	onDisk, err := os.ReadFile(filepath.Join(root, ".agnt", "designs", "checkout.json"))
	require.NoError(t, err)
	assert.Contains(t, string(onDisk), "\n  \"name\": \"Checkout\"", "saved indented so it diffs well")

	list, err = s.list()
	require.NoError(t, err)
	require.Len(t, list, 1)
	assert.Equal(t, "checkout", list[0].Slug)
	assert.Equal(t, "Checkout", list[0].Name)
	assert.Equal(t, "wireframe", list[0].Fidelity)
	assert.True(t, list[0].HasPNG)

	doc, err := s.get("checkout")
	require.NoError(t, err)
	assert.JSONEq(t, boardDoc, string(doc))

	require.NoError(t, s.remove("checkout"))
	for _, ext := range []string{".json", ".html", ".png"} {
		_, err := os.Stat(filepath.Join(root, ".agnt", "designs", "checkout"+ext))
		assert.True(t, os.IsNotExist(err), ext+" removed")
	}
	_, err = s.get("checkout")
	assert.ErrorContains(t, err, "no board named")
}

func TestBoardStore_RefusesBadInput(t *testing.T) {
	root := t.TempDir()
	s := boardStore{root: root}
	for _, slug := range []string{"", "../x", "a/b", "Upper", "-lead", strings.Repeat("a", 65), "x.json"} {
		_, err := s.save(slug, json.RawMessage(boardDoc), "", "")
		assert.Error(t, err, "slug %q", slug)
		_, err = s.get(slug)
		assert.Error(t, err, "get slug %q", slug)
	}
	for name, doc := range map[string]string{
		"not json":     `nope`,
		"version 2":    `{"version":2,"root":{}}`,
		"no root":      `{"version":1}`,
		"root array":   `{"version":1,"root":[]}`,
		"bad fidelity": `{"version":1,"fidelity":"pixel","root":{}}`,
	} {
		_, err := s.save("x", json.RawMessage(doc), "", "")
		assert.Error(t, err, name)
	}
	_, err := s.save("x", json.RawMessage(boardDoc), "", "data:image/jpeg;base64,AAAA")
	assert.ErrorContains(t, err, "data:image/png")
	_, err = s.save("x", json.RawMessage(boardDoc), "", "data:image/png;base64,AAAA")
	assert.ErrorContains(t, err, "not a PNG")
	_, err = s.save("x", json.RawMessage(`{"version":1,"root":{},"pad":"`+strings.Repeat("a", maxBoardDocBytes)+`"}`), "", "")
	assert.ErrorContains(t, err, "limit")
	_, err = os.Stat(filepath.Join(root, ".agnt", "designs", "x.json"))
	assert.True(t, os.IsNotExist(err), "nothing written by a refused save")

	_, err = boardStore{}.list()
	assert.ErrorContains(t, err, "no project directory")
}

func TestBoardStore_ListSkipsFilesThatAreNotBoards(t *testing.T) {
	root := t.TempDir()
	dir := filepath.Join(root, ".agnt", "designs")
	require.NoError(t, os.MkdirAll(dir, 0o755))
	require.NoError(t, os.WriteFile(filepath.Join(dir, "notes.json"), []byte(`{"hello":1}`), 0o644))
	require.NoError(t, os.WriteFile(filepath.Join(dir, "Bad Name.json"), []byte(boardDoc), 0o644))
	require.NoError(t, os.WriteFile(filepath.Join(dir, "ok.json"), []byte(boardDoc), 0o644))
	list, err := boardStore{root: root}.list()
	require.NoError(t, err)
	require.Len(t, list, 1)
	assert.Equal(t, "ok", list[0].Slug)
	assert.False(t, list[0].HasPNG)
}
