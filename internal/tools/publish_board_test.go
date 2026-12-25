package tools

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/standardbeagle/agnt/internal/publish"
)

const boardExport = "<!doctype html>\n<html lang=\"en\">\n<head>\n<meta charset=\"utf-8\">\n<title>Checkout</title>\n" +
	"<style>\nbody{margin:0}\n.agb [data-b=\"root\"]{display:grid;}\n</style>\n</head>\n<body>\n" +
	"<div data-b=\"root\" data-k=\"frame\" class=\"agb wf\"><p onclick=\"x()\">Pay</p></div>\n</body>\n</html>\n"

func TestBoardArtifactFromTheSavedExport(t *testing.T) {
	root := t.TempDir()
	dir := filepath.Join(root, ".agnt", "designs")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "checkout.html"), []byte(boardExport), 0o644); err != nil {
		t.Fatal(err)
	}

	raw, _, err := boardArtifact(root, "checkout", nil)
	if err != nil {
		t.Fatalf("boardArtifact: %v", err)
	}
	// What the daemon will do with it: decode (sanitize) and validate.
	pw, err := publish.DecodePublishedWalkthrough(raw)
	if err != nil {
		t.Fatalf("the daemon refuses the artifact: %v\n%s", err, raw)
	}
	if pw.ID != "checkout" || pw.Title != "Checkout" || len(pw.Steps) != 0 {
		t.Fatalf("id=%q title=%q steps=%d", pw.ID, pw.Title, len(pw.Steps))
	}
	if pw.Board.CSS != `.agb [data-b="root"]{display:grid;}` {
		t.Fatalf("css = %q", pw.Board.CSS)
	}
	if pw.Board.HTML != `<div data-b="root" data-k="frame" class="agb wf"><p>Pay</p></div>` {
		t.Fatalf("html = %q", pw.Board.HTML)
	}

	// A walkthrough given alongside keeps its title and steps.
	wt := json.RawMessage(`{"title":"Checkout tour","steps":[{"id":"s1","title":"Pay","body":"Press pay","target":"[data-b=\"root\"]","advance":{"type":"auto","ms":3000}}]}`)
	raw, _, err = boardArtifact(root, "checkout", wt)
	if err != nil {
		t.Fatal(err)
	}
	pw, err = publish.DecodePublishedWalkthrough(raw)
	if err != nil {
		t.Fatalf("board with steps refused: %v", err)
	}
	if pw.Title != "Checkout tour" || len(pw.Steps) != 1 || pw.Board == nil {
		t.Fatalf("title=%q steps=%d board=%v", pw.Title, len(pw.Steps), pw.Board != nil)
	}
}

func TestBoardArtifactTakesANullWalkthroughAsNone(t *testing.T) {
	root := t.TempDir()
	dir := filepath.Join(root, ".agnt", "designs")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "checkout.html"), []byte(boardExport), 0o644); err != nil {
		t.Fatal(err)
	}
	if _, _, err := boardArtifact(root, "checkout", []byte("null")); err != nil {
		t.Fatalf("boardArtifact: %v", err)
	}
}

func TestBoardArtifactRefusesBadSlugsAndMissingBoards(t *testing.T) {
	root := t.TempDir()
	for _, slug := range []string{"../etc/passwd", "Checkout", "", "a/b"} {
		if _, _, err := boardArtifact(root, slug, nil); err == nil || !strings.Contains(err.Error(), "not a board name") {
			t.Fatalf("slug %q: %v", slug, err)
		}
	}
	if _, _, err := boardArtifact(root, "missing", nil); err == nil || !strings.Contains(err.Error(), "save the board in the editor first") {
		t.Fatalf("missing board: %v", err)
	}
	if _, _, err := boardArtifact("", "checkout", nil); err == nil {
		t.Fatal("no project path must fail")
	}
}

func TestBoardArtifactCarriesItsImages(t *testing.T) {
	root := t.TempDir()
	dir := filepath.Join(root, ".agnt", "designs")
	if err := os.MkdirAll(filepath.Join(dir, "assets"), 0o755); err != nil {
		t.Fatal(err)
	}
	name := "assets/" + strings.Repeat("c", 32) + ".png"
	png := []byte{0x89, 'P', 'N', 'G', '\r', '\n', 0x1a, '\n', 0, 0, 0, 0}
	if err := os.WriteFile(filepath.Join(dir, filepath.FromSlash(name)), png, 0o644); err != nil {
		t.Fatal(err)
	}
	page := strings.Replace(boardExport, `<p onclick="x()">Pay</p>`, `<img class="s-img" src="`+name+`" alt="Hero"/>`, 1)
	if err := os.WriteFile(filepath.Join(dir, "pics.html"), []byte(page), 0o644); err != nil {
		t.Fatal(err)
	}
	raw, _, err := boardArtifact(root, "pics", nil)
	if err != nil {
		t.Fatalf("boardArtifact: %v", err)
	}
	pw, err := publish.DecodePublishedWalkthrough(raw)
	if err != nil {
		t.Fatalf("the daemon refuses the artifact: %v", err)
	}
	want := `src="data:image/png;base64,iVBORw0KGgoAAAAA"`
	if !strings.Contains(pw.Board.HTML, want) {
		t.Fatalf("the shared board lost its image:\n%s", pw.Board.HTML)
	}

	// A missing image is reported, not published as a broken picture.
	if err := os.Remove(filepath.Join(dir, filepath.FromSlash(name))); err != nil {
		t.Fatal(err)
	}
	if _, _, err := boardArtifact(root, "pics", nil); err == nil || !strings.Contains(err.Error(), "is missing") {
		t.Fatalf("missing image: %v", err)
	}
}

func TestPublishBoardOmitsNetworkImages(t *testing.T) {
	root := t.TempDir()
	dir := filepath.Join(root, ".agnt", "designs")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	page := strings.Replace(boardExport, "Pay", `<img src="http://localhost:5173/a.png" alt="Hero"><img src='https://proxy.test/b.png'><img src="data:image/png;base64,AAAA"><a href="http://localhost:5173/cart">Pay</a>`, 1)
	if err := os.WriteFile(filepath.Join(dir, "pics.html"), []byte(page), 0o644); err != nil {
		t.Fatal(err)
	}
	raw, warning, err := boardArtifact(root, "pics", nil)
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(raw), "localhost") || strings.Contains(string(raw), "proxy.test") {
		t.Fatal("dev URL reached artifact")
	}
	pw, err := publish.DecodePublishedWalkthrough(raw)
	if err != nil {
		t.Fatal(err)
	}
	if strings.Count(pw.Board.HTML, "Image unavailable") != 2 || !strings.Contains(pw.Board.HTML, "data:image/png;base64,AAAA") {
		t.Fatal(pw.Board.HTML)
	}
	for _, rawMode := range []bool{false, true} {
		result := renderText(t, renderPublish(PublishOutput{Action: "create", Warning: warning}, rawMode))
		if !strings.Contains(result, "Network images omitted (2 total") || !strings.Contains(result, "1 HTTP") {
			t.Fatal(result)
		}
	}
}

func TestPublishBoardRefusesSymlinkedAsset(t *testing.T) {
	root := t.TempDir()
	dir := filepath.Join(root, ".agnt", "designs")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	target := filepath.Join(root, "elsewhere")
	if err := os.Mkdir(target, 0o755); err != nil {
		t.Fatal(err)
	}
	name := strings.Repeat("a", 32) + ".jpg"
	if err := os.WriteFile(filepath.Join(target, name), []byte("unrelated"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(target, filepath.Join(dir, "assets")); err != nil {
		t.Skipf("symlinks unavailable: %v", err)
	}
	body, _, err := inlineBoardImages(root, `<img src="assets/`+name+`">`)
	if err == nil || !strings.Contains(err.Error(), "symlink") || !strings.Contains(err.Error(), "assets") || body != "" {
		t.Fatalf("expected refusal before inlining, got %q, %v", body, err)
	}
}
