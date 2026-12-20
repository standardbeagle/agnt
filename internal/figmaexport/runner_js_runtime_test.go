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
	p.Images = map[string]*Image{"img1": {Mime: "image/png", W: 1, H: 1, Bytes: 8}}
	child.Fills = []Paint{{Type: "IMAGE", Img: "img1", ScaleMode: "FIT"}}
	text := p.Root.Children[0]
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
			require.Len(t, e.Limits, 2, "%+v", e.Limits)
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
			input["code"] = strings.Replace(s.Code, "Card", "Bard", 1)
			bad := fake(t, input)
			require.Contains(t, bad.Error, "changed on the way")
			require.Zero(t, bad.Calls)
		}
		input["code"] = s.Code
		if s.Step == "finish" {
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
		res := fake(t, input)
		require.Empty(t, res.Error, s.Step)
		if s.Step == "begin" {
			// The result was lost, so agnt has no ids, and the first page is another one now.
			e, err := Load(root, slug)
			require.NoError(t, err)
			e.Discarding = true
			j, _, _, err := e.current()
			require.NoError(t, err)
			code, _ := assemble(j.kind, j.payload)
			discard := fake(t, object{"state": res.State, "code": code, "change": "otherPage"})
			require.Empty(t, discard.Error)
			require.NotContains(t, string(discard.State), e.ExportID)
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
			discard := fake(t, object{"state": res.State, "code": code})
			require.Empty(t, discard.Error)
			require.Contains(t, string(discard.State), "foreign")
			require.NotContains(t, string(discard.State), e.ExportID)
			again := fake(t, object{"state": discard.State, "code": code})
			require.Empty(t, again.Error)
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
