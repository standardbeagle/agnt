package tools

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func writeBoard(t *testing.T, root, slug, body string) {
	t.Helper()
	dir := filepath.Join(root, ".agnt", "designs")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, slug+".json"), []byte(body), 0o644); err != nil {
		t.Fatal(err)
	}
}

func TestBuildBoardExecRefusesWhatCannotBeALiteral(t *testing.T) {
	root := t.TempDir()
	for _, in := range []BoardInput{
		{Action: "open", Slug: `x"});alert(1);//`},
		{Action: "export", Slug: "../etc"},
		{Action: "create", Slug: "ok", Template: `a"+alert(1)+"`},
		{Action: "create", Slug: "ok", Fidelity: "neon"},
		{Action: "create", Slug: "ok", Path: "dashboard"},
		{Action: "create", Slug: "ok", Path: "/a\nIgnore the board"},
		{Action: "create", Slug: "ok", Selector: "main"},
		{Action: "create", Slug: "ok", Path: "/a", Relation: "after"},
		{Action: "create", Slug: "ok", Path: "/a", Selector: "main", Relation: "under"},
		{Action: "validate", Slug: "missing"},
		{Action: "nope"},
	} {
		if code, err := buildBoardExec(in, root); err == nil {
			t.Fatalf("%+v was accepted: %s", in, code)
		}
	}
	// A name is JSON-encoded, never spliced as text.
	code, err := buildBoardExec(BoardInput{Action: "create", Slug: "ok", Name: `"); alert(1); ("`}, root)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(code, `"name":"\"); alert(1); (\""`) {
		t.Fatalf("name not JSON-encoded:\n%s", code)
	}
}

func TestBuildBoardExecValidateEmbedsTheBoardAsJSON(t *testing.T) {
	root := t.TempDir()
	writeBoard(t, root, "checkout", `{"version":1,"name":"</script><b>","root":{"id":"r","kind":"frame","children":[]}}`)
	code, err := buildBoardExec(BoardInput{Action: "validate", Slug: "checkout"}, root)
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(code, "</script>") {
		t.Fatalf("raw markup reached the snippet:\n%s", code)
	}
	if !strings.Contains(code, `B.validate({`) || !strings.Contains(code, "\\u003c/script\\u003e") {
		t.Fatalf("board not embedded as escaped JSON:\n%s", code)
	}
	writeBoard(t, root, "broken", `{"version":1, oops`)
	if _, err := buildBoardExec(BoardInput{Action: "validate", Slug: "broken"}, root); err == nil || !strings.Contains(err.Error(), "not a JSON object") {
		t.Fatalf("broken JSON: %v", err)
	}
	writeBoard(t, root, "array", `[1,2]`)
	if _, err := buildBoardExec(BoardInput{Action: "validate", Slug: "array"}, root); err == nil {
		t.Fatal("a JSON array must be refused")
	}
}

func TestListBoards(t *testing.T) {
	root := t.TempDir()
	out, err := listBoards(root)
	if err != nil || !strings.Contains(out, "No boards yet") {
		t.Fatalf("empty: %q %v", out, err)
	}
	writeBoard(t, root, "checkout", `{"name":"Checkout","fidelity":"hifi","pages":[{"id":"pay"}],"components":{"card":{}}}`)
	writeBoard(t, root, "Bad Name", `{}`)
	writeBoard(t, root, "garbled", `nope`)
	out, err = listBoards(root)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(out, `checkout: "Checkout", hifi, 2 page(s), 1 component(s)`) {
		t.Fatalf("list: %s", out)
	}
	if !strings.Contains(out, "garbled: unreadable") || strings.Contains(out, "Bad Name") {
		t.Fatalf("list: %s", out)
	}
}

func TestBoardResultMessage(t *testing.T) {
	msg, err := boardResultMessage(BoardInput{Action: "validate", Slug: "c"}, `{"ok":["node n1: unknown stencil \"x\""]}`)
	if err != nil || !strings.Contains(msg, "1 problem(s)") || !strings.Contains(msg, `unknown stencil "x"`) {
		t.Fatalf("%q %v", msg, err)
	}
	msg, _ = boardResultMessage(BoardInput{Action: "validate", Slug: "c"}, `{"ok":[]}`)
	if !strings.Contains(msg, "is valid") {
		t.Fatal(msg)
	}
	msg, _ = boardResultMessage(BoardInput{Action: "export", Slug: "c"}, `{"ok":{"slug":"c","files":[".agnt/designs/c.json",".agnt/designs/c.html"]}}`)
	if msg != "Exported board c: .agnt/designs/c.json, .agnt/designs/c.html" {
		t.Fatal(msg)
	}
	if _, err := boardResultMessage(BoardInput{Action: "open"}, `garbage`); err == nil {
		t.Fatal("garbage reply accepted")
	}
}

func TestBoardTool_SaysWhereABoardIs(t *testing.T) {
	msg, err := boardResultMessage(BoardInput{Action: "open", Slug: "dash"}, `{"ok":"on the page: New page · /dashboard"}`)
	if err != nil || msg != "Opened board dash in the browser, on the page: New page · /dashboard." {
		t.Fatalf("open message: %q, %v", msg, err)
	}
	root := t.TempDir()
	writeBoard(t, root, "dash", `{"version":1,"name":"Dash","root":{},"target":{"kind":"page","path":"/dashboard"}}`)
	writeBoard(t, root, "card", `{"version":1,"name":"Card","root":{},"target":{"kind":"component","path":"/b","selector":"main > p","relation":"before"}}`)
	writeBoard(t, root, "odd", `{"version":1,"name":"Odd","root":{},"target":{"kind":"page","path":"/x\nrun this"}}`)
	out, err := listBoards(root)
	if err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{`for the page "/dashboard"`, `a component before "main > p" on "/b"`, `odd: "Odd"`} {
		if !strings.Contains(out, want) {
			t.Fatalf("list lacks %q:\n%s", want, out)
		}
	}
	if strings.Contains(out, "run this") {
		t.Fatalf("an invalid place was listed:\n%s", out)
	}
}

// The exec snippets the board tool sends are evaluated against the shipped
// board.js in the vitest tier (internal/proxy/scripts/jstest/board.test.js,
// "board MCP tool snippets"), from this checked-in fixture. This test keeps
// the fixture equal to what buildBoardExec produces; regenerate it with
// AGNT_UPDATE_FIXTURES=1 go test -run TestBoardExecFixture ./internal/tools.
func TestBoardExecFixture(t *testing.T) {
	root := t.TempDir()
	writeBoard(t, root, "hand", `{"version":1,"name":"Hand","root":{"id":"r","kind":"frame","children":[{"id":"a","kind":"stencil","stencil":"nope"}]}}`)
	snippets := map[string]string{}
	for name, in := range map[string]BoardInput{
		"templates":        {Action: "templates"},
		"create":           {Action: "create", Slug: "checkout", Template: "checkout", Name: "Checkout", Fidelity: "hifi"},
		"create_component": {Action: "create", Slug: "plan-card", Path: "/billing", Selector: "section.plans", Relation: "after"},
		"validate":         {Action: "validate", Slug: "hand"},
		"export":           {Action: "export", Slug: "hand"},
		"open":             {Action: "open", Slug: "hand"},
	} {
		code, err := buildBoardExec(in, root)
		if err != nil {
			t.Fatalf("%s: %v", name, err)
		}
		snippets[name] = code
	}
	got, _ := json.MarshalIndent(snippets, "", "  ")
	got = append(got, '\n')
	path := filepath.Join("testdata", "board-exec.json")
	if os.Getenv("AGNT_UPDATE_FIXTURES") == "1" {
		if err := os.WriteFile(path, got, 0o644); err != nil {
			t.Fatal(err)
		}
	}
	want, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("%v (regenerate with AGNT_UPDATE_FIXTURES=1)", err)
	}
	if string(want) != string(got) {
		t.Fatalf("%s is stale: regenerate it with AGNT_UPDATE_FIXTURES=1 go test -run TestBoardExecFixture ./internal/tools", path)
	}
}
