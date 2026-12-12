package replaytest

import (
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func TestLoadScenarioRejectsBrokenFixture(t *testing.T) {
	store := NewStore(t.TempDir())
	sc := captureScenario(t)
	r := &sc.Recordings[0]
	r.BodyEncoding = "base64"
	for _, problem := range []string{"invalid base64", "missing"} {
		require.NoError(t, store.SaveScenario(sc))
		_, err := store.LoadScenario(sc.Name)
		assert.ErrorContains(t, err, problem)
		assert.ErrorContains(t, err, recKey(*r))
		delete(sc.Blobs, r.BodyRef)
	}
}

func TestStoreSaveLoadList(t *testing.T) {
	dir := t.TempDir()
	st := NewStore(dir)
	s := &Scenario{Name: "alpha", Version: 1}
	require.NoError(t, st.SaveScenario(s))
	assert.FileExists(t, filepath.Join(dir, ".agnt", "replaytests", "alpha.json"))

	got, err := st.LoadScenario("alpha")
	require.NoError(t, err)
	assert.Equal(t, "alpha", got.Name)

	names, err := st.List()
	require.NoError(t, err)
	assert.Equal(t, []string{"alpha"}, names)

	_, err = st.LoadScenario("missing")
	assert.Error(t, err)
}

// TestStoreRejectsTraversalNames pins path containment: a caller-supplied name
// must never read or write outside .agnt/replaytests.
func TestStoreRejectsTraversalNames(t *testing.T) {
	dir := t.TempDir()
	st := NewStore(dir)
	victim := filepath.Join(dir, "victim.json")
	require.NoError(t, os.WriteFile(victim, []byte("original"), 0o644))

	for _, name := range []string{
		"../../victim", `..\..\victim`, "/abs", `C:\abs`, "a/b", `a\b`,
		"..", ".hidden", "", "x.report", strings.Repeat("a", 129),
	} {
		assert.Error(t, st.SaveScenario(&Scenario{Name: name}), "save %q", name)
		_, err := st.LoadScenario(name)
		assert.Error(t, err, "load %q", name)
		assert.Error(t, st.SaveReport(name, []byte("{}")), "report %q", name)
	}

	got, err := os.ReadFile(victim)
	require.NoError(t, err)
	assert.Equal(t, "original", string(got), "a file outside the store was overwritten")
}

// Scenarios, reports, comparisons and pre-edit copies are owner-only.
func TestStoreWritesOwnerOnly(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("POSIX file modes")
	}
	dir := t.TempDir()
	st := NewStore(dir)
	sc := &Scenario{Name: "widgets", Version: ScenarioVersion}
	require.NoError(t, st.SaveScenario(sc))
	require.NoError(t, st.SaveReport("widgets", []byte("{}")))
	require.NoError(t, st.SaveComparison("widgets", []byte("{}")))
	require.NoError(t, st.SavePrevious(sc))
	store := filepath.Join(dir, ".agnt", "replaytests")
	fi, err := os.Stat(store)
	require.NoError(t, err)
	assert.Equal(t, os.FileMode(0o700), fi.Mode().Perm(), "the store directory")
	for _, f := range []string{"widgets.json", "widgets.report.json", "widgets.compare.json", "widgets.prev.json"} {
		fi, err := os.Stat(filepath.Join(store, f))
		require.NoError(t, err)
		assert.Equal(t, os.FileMode(0o600), fi.Mode().Perm(), f)
	}
}
