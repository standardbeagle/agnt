package figmaexport

import (
	"bytes"
	"encoding/json"
	"os"
	"os/exec"
	"strings"
	"testing"

	"github.com/stretchr/testify/require"
)

func scenario(t *testing.T) (string, string, Plan) {
	p := withText()
	p.Root.Children = append(p.Root.Children, fixture(130).Root.Children[1:]...)
	p.Root.Children[1].Type = "SVG"
	p.Root.Children[1].Role = "vector"
	p.Root.Children[1].SVG = "<svg/>"
	grid := p.Root.Children[2]
	grid.Type = "FRAME"
	grid.Layout = &Layout{Mode: "GRID", Rows: []Track{{"HUG", 0}}, Cols: []Track{{"FLEX", 1}}}
	child := p.Root.Children[3]
	child.Grid = &Grid{Cs: 1, Rs: 1}
	child.SizingH = "FILL"
	grid.Children = []*Node{child}
	p.Root.Children = append(p.Root.Children[:3], p.Root.Children[4:]...)
	p.Root.Children[3].LayoutPositioning = "ABSOLUTE"
	p.Root.Inv = json.RawMessage(`{"itemSpacing":{"exact":true,"var":"gap"}}`)
	p.Root.Layout.ItemSpacing = 4
	p.Vars = []Variable{{"base", "base", "FLOAT", 4, "", "Base"}, {"gap", "gap", "FLOAT", 4, "base", "Gap"}}
	p.Vars = append(p.Vars, Variable{"ink", "ink", "COLOR", object{"r": 1, "g": 0, "b": 0, "a": 1}, "", "Ink"})
	p.Root.Fills = []Paint{{Type: "SOLID", Var: "ink", Color: map[string]float64{"r": 1, "g": 0, "b": 0}}}
	p.Images = map[string]*Image{"img1": {Mime: "image/png", W: 1, H: 1, Bytes: 8}}
	child.Fills = []Paint{{Type: "IMAGE", Img: "img1", ScaleMode: "FIT"}}
	text := p.Root.Children[0]
	text.Note = "No text shadow."
	p.Limits = append(p.Limits, Limit{"n1", text.Name, text.ID, "text-shadow", "1px 1px red", "does not map", "Omitted", "Unsupported"})
	r := request(p)
	r.FileURL += "?node-id=1-3"
	r.Images = []ImageData{{ID: "img1", DataURL: "data:image/png;base64,iVBORw0KGgo="}}
	root := t.TempDir()
	s, err := Save(root, r)
	require.NoError(t, err)
	return root, s.Slug, p
}

// Always-on guard for the scripts executed by TestFigmaRunnerJS.
func TestFigmaRunnerGuard(t *testing.T) {
	root, slug, _ := scenario(t)
	e, err := Load(root, slug)
	require.NoError(t, err)
	jobs, err := e.schedule()
	require.NoError(t, err)
	jobs = append(jobs, e.notes()...)
	jobs = append(jobs, e.newJob("discard", 0))
	for _, j := range jobs {
		if j.kind == "images" {
			continue
		}
		code, _ := assemble(j.kind, j.payload)
		require.LessOrEqual(t, len(code), 50000)
		require.NotRegexp(t, `[^\x00-\x7f]`, code)
		require.NotRegexp(t, `figma\.notify|setPluginData|createImageAsync|loadAllPagesAsync|currentPage\s*=|TextEncoder|crypto\.`, code)
		if j.kind == "build" {
			require.Less(t, len(source("build"))+len(source("common"))+len(source("hash")), 10000)
			require.NotContains(t, code, `"inv":`)
			require.NotContains(t, code, `"box":`)
		}
	}
}

type fakeReply struct {
	State         json.RawMessage
	Result, Error string
	Calls         int
	Changed       bool
}

func fake(t *testing.T, input object) fakeReply {
	t.Helper()
	cmd := exec.Command("node", "testdata/fakefigma.mjs")
	cmd.Env = append(os.Environ(), "NODE_NO_WARNINGS=1")
	cmd.Stdin = bytes.NewBufferString(ascii(input))
	out, err := cmd.CombinedOutput()
	require.NoError(t, err, string(out))
	var res fakeReply
	require.NoError(t, json.Unmarshal(out, &res), string(out))
	return res
}

func TestFigmaRunnerJS(t *testing.T) {
	if os.Getenv("AGNT_JS_RUNTIME_TESTS") != "1" {
		t.Skip("SKIP: set AGNT_JS_RUNTIME_TESTS=1 for Node, TestFigmaRunnerGuard still checks shipped scripts")
	}
	root, slug, p := scenario(t)
	boxes := map[string]*Box{}
	for _, n := range flatten(p.Root) {
		boxes[n.ID] = n.Box
	}
	boxes["s2"] = &Box{X: 20, W: 40, H: 10}
	var beginCode string
	input := object{"boxes": boxes}
	for range 20 {
		s, err := Next(root, slug)
		require.NoError(t, err)
		if s.Step == "done" {
			require.Contains(t, s.Say, "130 layers")
			e, err := Load(root, slug)
			require.NoError(t, err)
			require.Equal(t, "complete", e.Status)
			require.True(t, e.Steps["build-2"].Recovered)
			require.Len(t, e.Limits, 4, "%+v", e.Limits)
			require.NotContains(t, s.Say, "replacement font") // it fits, so nothing moved
			require.Equal(t, "Figma kept FIXED", e.Limits[2].Why)
			var state struct {
				Root  map[string]string
				Nodes map[string]struct {
					Fills       []struct{ Binding string }
					Annotations []struct{ Label string }
				}
			}
			require.NoError(t, json.Unmarshal(input["state"].(json.RawMessage), &state))
			require.Equal(t, "finished", state.Root["agnt/x:"+e.ExportID])
			require.Equal(t, e.Resources.Vars["ink"], state.Nodes[e.Nodes["s1"].FigmaNodeID].Fills[0].Binding)
			require.Equal(t, "No text shadow.\nMissing 500: Used Inter Regular.\nposition: Figma has 20 across, 0 down.", state.Nodes[e.Nodes["s2"].FigmaNodeID].Annotations[0].Label)
			require.Equal(t, "gridRowSizes: Figma refused gridRowSizes.", state.Nodes[e.Nodes["s4"].FigmaNodeID].Annotations[0].Label)
			require.Contains(t, string(input["state"].(json.RawMessage)), "Complete. Built by agnt")
			_, err = Discard(root, slug)
			require.ErrorContains(t, err, "designer")
			return
		}
		if s.Upload != nil {
			f := s.Upload.Files[0]
			require.Error(t, Record(root, slug, s.Step, object{"imageHash": "wrong"}))
			require.NoError(t, Record(root, slug, s.Step, object{"imageHash": f.SHA1}))
			input["upload"] = []object{{"id": s.Upload.NodeIDs[0], "sha1": f.SHA1}}
			continue
		}
		if s.Step == "begin" {
			beginCode = s.Code
			input["code"] = strings.Replace(s.Code, "Card", "Bard", 1)
			bad := fake(t, input)
			require.Contains(t, bad.Error, "changed on the way")
			require.Zero(t, bad.Calls)
		}
		input["code"] = s.Code
		if s.Step == "finish" {
			testDiscardLayers(t, root, slug, input["state"].(json.RawMessage))
			for _, edit := range []object{{"change": "delete", "target": "s60"}, {"change": "move", "target": "s60", "to": "s4"}, {"change": "delete", "target": "note1"}, {"change": "replace", "target": "s60"}} {
				edit["state"], edit["code"] = input["state"], s.Code
				require.Contains(t, fake(t, edit).Error, "Nothing was changed", "%v", edit)
			}
		}
		if s.Step == "begin" {
			e, err := Load(root, slug)
			require.NoError(t, err)
			e.PageNode = "9:9"
			j, _, _, err := e.current()
			require.NoError(t, err)
			code, _ := assemble(j.kind, j.payload)
			require.Contains(t, fake(t, object{"code": code}).Error, "no longer exists")
		}
		if s.Step == "build-1" {
			wrong := []object{{"id": input["upload"].([]object)[0]["id"], "sha1": "wrong"}}
			require.Contains(t, fake(t, object{"code": s.Code, "state": input["state"], "upload": wrong}).Error, "Wrong upload for images/")
			input["change"] = "track"
		}
		res := fake(t, input)
		delete(input, "change")
		require.Empty(t, res.Error, s.Step)
		if s.Step == "begin" {
			suffix := slug[len(slug)-6:]
			require.Contains(t, string(res.State), "agnt export "+suffix+" - building")
			require.Contains(t, string(res.State), "agnt / Card · "+suffix+`"`)
			e, err := Load(root, slug)
			require.NoError(t, err)
			// Discarding a different export with the same suffix must leave this one resumable.
			other := e
			other.Slug = "header-" + suffix
			other.ExportID = strings.Repeat("a", 32)
			other.Discarding = true
			cleanup, _, _, err := other.current()
			require.NoError(t, err)
			otherCode, _ := assemble(cleanup.kind, cleanup.payload)
			untouched := fake(t, object{"state": res.State, "code": otherCode})
			require.Empty(t, untouched.Error)
			require.Contains(t, string(untouched.State), `"agnt/x:`+other.ExportID+`":"discarded"`)
			resume := fake(t, object{"state": untouched.State, "code": s.Code})
			require.Empty(t, resume.Error)
			require.Contains(t, resume.Result, `"recovered":true`)

			// A deleted page leaves the file's variable collection behind.
			e.Discarding = true
			j, _, _, err := e.current()
			require.NoError(t, err)
			code, _ := assemble(j.kind, j.payload)
			collection := fake(t, object{"state": res.State, "code": code, "change": "replace", "target": "collection"})
			require.Contains(t, collection.Error, "is a copy")
			require.False(t, collection.Changed)
			require.Contains(t, fake(t, object{"state": res.State, "code": s.Code, "change": "deletePage"}).Error, "export page was deleted")
			discard := fake(t, object{"state": res.State, "code": code, "change": "deletePage"})
			require.NotContains(t, string(discard.State), "COLLECTION")
			require.Empty(t, discard.Error)
			require.Contains(t, string(discard.State), `"agnt/x:`+e.ExportID+`":"discarded"`)
		}
		delete(input, "upload")
		input["state"] = res.State
		if s.Step == "build-2" {
			for _, edit := range [][2]string{{"delete", "s51"}, {"duplicate", "s51"}, {"duplicate", "staging"}} {
				input["change"], input["target"] = edit[0], edit[1]
				require.Contains(t, fake(t, input).Error, "Ambiguous", "%v", edit)
			}
			input["target"] = "s51"
			input["change"], input["to"] = "move", "s4"
			require.Contains(t, fake(t, input).Error, "Ambiguous")
			retry := fake(t, object{"state": res.State, "code": s.Code, "change": "replace", "target": "s51", "partial": true})
			require.Contains(t, retry.Error, "Ambiguous")
			require.False(t, retry.Changed)
			input["change"] = "partial"
			partial := fake(t, input)
			require.Empty(t, partial.Error)
			require.NotEqual(t, res.Result, partial.Result)
			delete(input, "change")
		}
		if s.Step == "begin" || s.Step == "build-2" || s.Step == "finish" || s.Step == "notes-1" || s.Step == "check-1" {
			again, err := Next(root, slug)
			require.NoError(t, err)
			require.Equal(t, s.Code, again.Code)
			retry := fake(t, input)
			require.Empty(t, retry.Error)
			require.JSONEq(t, string(res.State), string(retry.State))
			require.Contains(t, retry.Result, `"recovered":true`)
			res = retry
		}
		if s.Step == "finish" {
			d, err := Discard(root, slug)
			require.NoError(t, err)
			late := fake(t, object{"state": res.State, "code": beginCode, "change": "reorder"})
			require.Contains(t, late.Error, "This export has ended. Prepare a new one.")
			require.Zero(t, late.Calls)
			require.False(t, late.Changed)
			missing := fake(t, object{"state": res.State, "code": d.Code, "change": "delete", "target": "notes"})
			require.Contains(t, missing.Error, "This export is finished, but its notes frame was deleted. The component stays; delete it in Figma if you do not want it.")
			require.False(t, missing.Changed)
			refused := fake(t, object{"state": res.State, "code": d.Code})
			require.Empty(t, refused.Error)
			require.JSONEq(t, string(res.State), string(refused.State), "a finished component was touched")
			require.NoError(t, Record(root, slug, "discard", refused.Result))
			again, err := Next(root, slug)
			require.NoError(t, err)
			require.Equal(t, s.Code, again.Code)
		}
		if s.Step == "build-1" {
			e, err := Load(root, slug)
			require.NoError(t, err)
			e.Discarding = true
			e.PageNode = "9:9" // the layer the user's link named is gone: the notes frame still says which page
			j, _, _, err := e.current()
			require.NoError(t, err)
			code, _ := assemble(j.kind, j.payload)
			foreign := fake(t, object{"state": res.State, "code": code, "change": "foreign", "target": "staging"})
			require.Contains(t, foreign.Error, "was not added by this export")
			// The build result is still outstanding. Neither copy has a recorded ID.
			duplicate := fake(t, object{"state": res.State, "code": code, "change": "duplicate", "target": "s2"})
			require.Contains(t, duplicate.Error, "discard again")
			require.False(t, duplicate.Changed)
			copy := fake(t, object{"state": res.State, "code": code, "change": "replace", "target": "s2"})
			require.Contains(t, copy.Error, "is a copy")
			require.False(t, copy.Changed)
			moved := fake(t, object{"state": res.State, "code": code, "change": "move", "target": "s2", "to": "s4"})
			require.Contains(t, moved.Error, "was moved")
			require.False(t, moved.Changed)
			discard := fake(t, object{"state": res.State, "code": code})
			require.Empty(t, discard.Error)
			require.Contains(t, string(discard.State), "foreign")
			require.Contains(t, string(discard.State), `"agnt/x:`+e.ExportID+`":"discarded"`)
			again := fake(t, object{"state": discard.State, "code": code})
			require.Empty(t, again.Error)
			require.Contains(t, again.Result, `"discarded":true`)
			require.JSONEq(t, string(discard.State), string(again.State))
		}
		require.NoError(t, Record(root, slug, s.Step, res.Result), s.Step)
	}
	t.Fatal("export did not finish")
}

func TestFigmaBrowserPlanJS(t *testing.T) {
	if os.Getenv("AGNT_JS_RUNTIME_TESTS") != "1" {
		t.Skip("SKIP: set AGNT_JS_RUNTIME_TESTS=1 to exercise browser plan compatibility, TestFigmaRunnerGuard still checks the runner")
	}
	const snap = `{"v":"agnt.figma.snapshot/1","name":"Card","path":"/card","width":320,"root":{"id":"n1","tag":"div","box":{"x":0,"y":0,"w":100,"h":20},"css":{"display":"flex","column-gap":"12px","background-color":"#123456"},"declared":{},"children":[{"id":"n2","tag":"input","field":{"blanked":true,"type":"password","placeholder":"Password"},"css":{"display":"block","font-family":"Inter","color":"#111"},"declared":{},"box":{"x":0,"y":0,"w":100,"h":20},"children":[{"text":"Password","lines":1}]}]}}`
	cmd := exec.Command("node", "-e", `const plan=require('../proxy/scripts/figma-plan.js').build(JSON.parse(require('fs').readFileSync(0,'utf8')));console.log(JSON.stringify(plan))`)
	cmd.Stdin = strings.NewReader(snap)
	cmd.Env = append(os.Environ(), "NODE_NO_WARNINGS=1")
	out, err := cmd.CombinedOutput()
	require.NoError(t, err, string(out))
	_, err = Save(t.TempDir(), SaveRequest{Name: "Card", FileURL: fileURL, Snapshot: []byte(snap), Plan: out})
	require.NoError(t, err, string(out))
}

func TestFigmaRunnerLostBeginJS(t *testing.T) {
	if os.Getenv("AGNT_JS_RUNTIME_TESTS") != "1" {
		t.Skip("Set AGNT_JS_RUNTIME_TESTS=1 for Node")
	}
	e := Export{Plan: fixture(2)}
	e.ExportID = "abc123"
	e.PageNode = "1:2"
	jobs, err := e.schedule()
	require.NoError(t, err)
	begin, _ := assemble("begin", jobs[0].payload)
	discard, _ := assemble("discard", e.newJob("discard", 0).payload)
	empty := fake(t, object{"code": discard})
	require.Empty(t, empty.Error)
	require.Zero(t, empty.Calls)
	require.Contains(t, empty.Result, `"discarded":true`)
	require.Contains(t, string(empty.State), `"agnt/x:abc123":"discarded"`)
	late := fake(t, object{"state": empty.State, "code": begin})
	require.Contains(t, late.Error, "This export has ended. Prepare a new one.")
	require.Zero(t, late.Calls)
	require.False(t, late.Changed)
	first := fake(t, object{"code": begin})
	require.Empty(t, first.Error)
	require.Contains(t, string(first.State), `"agnt/x:abc123":"1:1"`)
	for _, target := range []string{"status", "staging"} {
		copy := fake(t, object{"state": first.State, "code": discard, "change": "replace", "target": target})
		require.Contains(t, copy.Error, "is a copy", target)
		require.False(t, copy.Changed)
	}
	again := fake(t, object{"state": first.State, "code": begin, "change": "moveLink"})
	require.Empty(t, again.Error)
	require.Contains(t, again.Result, `"recovered":true`)
	require.Equal(t, strings.SplitN(first.Result, " ", 5)[4], strings.Replace(strings.SplitN(again.Result, " ", 5)[4], `,"recovered":true`, "", 1))
	var before, after struct{ Next int }
	require.NoError(t, json.Unmarshal(first.State, &before))
	require.NoError(t, json.Unmarshal(again.State, &after))
	require.Equal(t, before.Next, after.Next)
	// Both frames deleted by hand: a second begin would leave two variable collections.
	gone := fake(t, object{"state": first.State, "code": begin, "change": "deleteFrames"})
	require.Contains(t, gone.Error, "missing notes")
	require.False(t, gone.Changed)
	cleaned := fake(t, object{"state": first.State, "code": discard, "change": "moveLink"})
	require.Empty(t, cleaned.Error)
	require.Equal(t, 1, cleaned.Calls)
	require.Contains(t, string(cleaned.State), `"agnt/x:`+e.ExportID+`":"discarded"`)
	require.Contains(t, string(cleaned.State), "foreign")

	// Without a linked layer the destination was the first page.
	e.PageNode = ""
	jobs, err = e.schedule()
	require.NoError(t, err)
	begin, _ = assemble("begin", jobs[0].payload)
	first = fake(t, object{"code": begin})
	require.Empty(t, first.Error)
	again = fake(t, object{"state": first.State, "code": begin, "change": "reorder"})
	require.Empty(t, again.Error)
	require.Contains(t, again.Result, `"recovered":true`)
	require.JSONEq(t, string(first.State), string(again.State))
}

func TestFigmaRunnerNotesJS(t *testing.T) {
	if os.Getenv("AGNT_JS_RUNTIME_TESTS") != "1" {
		t.Skip("Set AGNT_JS_RUNTIME_TESTS=1 for Node")
	}
	p := fixture(21)
	boxes := map[string]Box{}
	for _, n := range p.Root.Children {
		n.Note = "mask"
		p.Limits = append(p.Limits, Limit{"n1", n.Name, n.ID, "mask", n.ID + strings.Repeat("🦊", 120), "does not map", "Omitted.", "Unsupported."})
		boxes[n.ID] = Box{X: 10, W: 40, H: 10}
	}
	e := Export{Plan: p, Limits: p.Limits}
	e.ExportID = "abc123"
	e.Nodes = map[string]Correspondence{}
	e.Steps = map[string]Receipt{}
	var state json.RawMessage
	var notes int
	for _, step := range []string{"begin", "build-1", "check-1", "notes-1", "notes-2", "finish"} {
		j, _, _, err := e.current()
		require.NoError(t, err)
		require.Equal(t, step, j.key)
		if j.kind == "notes" {
			notes++
			require.NotEmpty(t, j.payload["blocks"])
			bad := e.newJob("notes", notes)
			bad.payload["blocks"] = []block{}
			bad.payload["annotate"] = [][2]string{{"1:2", "foreign"}}
			code, _ := assemble("notes", bad.payload)
			require.Contains(t, fake(t, object{"state": state, "code": code}).Error, "Ambiguous ownership")
		}
		code, _ := assemble(j.kind, j.payload)
		require.LessOrEqual(t, len(code), 50000)
		response := fake(t, object{"state": state, "code": code, "boxes": boxes})
		require.Empty(t, response.Error, j.key)
		state = response.State
		var d result
		require.NoError(t, json.Unmarshal([]byte(strings.SplitN(response.Result, " ", 5)[4]), &d))
		require.NoError(t, e.accept(j, d))
		e.Steps[j.key] = Receipt{}
	}
	require.Equal(t, 2, notes)
	require.Len(t, e.NoteIDs, 25)
	require.Equal(t, "complete", e.Status)
}

func testDiscardLayers(t *testing.T, root, slug string, state json.RawMessage) {
	t.Helper()
	e, err := Load(root, slug)
	require.NoError(t, err)
	e.Discarding = true
	j, _, _, err := e.current()
	require.NoError(t, err)
	code, _ := assemble(j.kind, j.payload)
	clean := fake(t, object{"state": state, "code": code})
	require.Empty(t, clean.Error)
	require.Contains(t, clean.Result, `"discarded":true`)
	require.NotContains(t, string(clean.State), "COLLECTION")
	require.NotContains(t, string(clean.State), `"x":"`+e.ExportID+`"`)
	for _, edit := range []struct{ change, target, name, action string }{
		{"duplicate", "s60", "Designer copy", "delete the copy"},
		{"replace", "s60", "Designer copy", "delete the copy"},
		{"replace", "vector-part", "Designer copy", "delete the copy"},
		{"replace", "note1", "Designer copy", "delete the copy"},
		{"replace", "img1", "Designer copy", "delete the copy"},
		{"outside", "s60", "Item", "Move your own work out"},
		{"outside", "note1", e.NoteIDs[0], "Move your own work out"},
		{"outside", "img1", "img1", "Move your own work out"},
		{"unmark", "s60", "Item", "delete the copy"},
	} {
		t.Run(edit.change+"-"+edit.target, func(t *testing.T) {
			res := fake(t, object{"state": state, "code": code, "change": edit.change, "target": edit.target})
			require.Contains(t, res.Error, edit.name)
			require.Contains(t, res.Error, edit.action)
			require.Contains(t, res.Error, "discard again")
			require.False(t, res.Changed)
		})
	}
}
