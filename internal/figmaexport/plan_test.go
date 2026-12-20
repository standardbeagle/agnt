package figmaexport

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/stretchr/testify/require"
)

const key = "AbCdEfGhIjKlMnOpQrStUv"
const fileURL = "https://www.figma.com/design/" + key + "/Sample"

func fixture(count int) Plan {
	root := &Node{ID: "s1", Name: "Card", Type: "FRAME", Role: "direct", SnapshotNodes: []json.RawMessage{json.RawMessage(`"n1"`)}, W: 320, H: 180, Box: &Box{W: 320, H: 180}, Layout: &Layout{Mode: "VERTICAL"}, SizingV: "HUG"}
	for i := 2; i <= count; i++ {
		root.Children = append(root.Children, &Node{ID: fmt.Sprintf("s%d", i), Name: "Item", Type: "RECTANGLE", Role: "direct", W: 40, H: 10, Box: &Box{W: 40, H: 10}, SnapshotNodes: root.SnapshotNodes})
	}
	return Plan{V: "agnt.figma/1", Name: "Card", Root: root}
}

func textNode() *Node {
	return &Node{ID: "s2", Name: "Label", Type: "TEXT", Role: "merged-text", Box: &Box{W: 40, H: 10}, W: 40, H: 10, Text: &Text{Chars: "Fox 🦊", Style: Style{Font: Font{[]string{"Missing", "Inter"}, 500, false}, Size: 14, LineHeight: "AUTO"}, TextAutoResize: "HEIGHT"}, SnapshotNodes: []json.RawMessage{json.RawMessage(`{"id":"n1","range":[0,6]}`)}}
}

func request(p Plan) SaveRequest {
	return SaveRequest{Name: p.Name, FileURL: fileURL, Plan: json.RawMessage(ascii(p)), Snapshot: json.RawMessage(`{"v":"agnt.figma.snapshot/1","name":"Card","path":"/demo","width":1280,"root":{"id":"n1","tag":"div"}}`)}
}

func saved(t *testing.T, p Plan) (string, string) {
	t.Helper()
	root := t.TempDir()
	s, err := Save(root, request(p))
	require.NoError(t, err)
	return root, s.Slug
}

func TestParseFileURL(t *testing.T) {
	for _, u := range []string{fileURL, "https://figma.com/file/" + key, fileURL + "?node-id=12-34", "https://figma.com/design/" + strings.Repeat("a", 22) + "/branch/" + key + "/Title"} {
		k, page, err := ParseFileURL(u)
		require.NoError(t, err)
		require.Equal(t, key, k)
		if strings.Contains(u, "node-id") {
			require.Equal(t, "12:34", page)
		}
	}
	for _, s := range []string{"http://figma.com/design/" + key, "https://example.org/design/" + key, "https://figma.com/file/bad", fileURL + "?node-id=no", "https://figma.com/proto/" + key, "https://figma.com/board/" + key, "https://figma.com/design/" + key + "/branch/"} {
		_, _, err := ParseFileURL(s)
		require.Error(t, err)
		require.NotContains(t, err.Error(), key)
	}
}

func TestPlan_ValidatesUntrustedInput(t *testing.T) {
	for name, change := range map[string]func(*Plan){
		"version":  func(p *Plan) { p.V = "bad" },
		"id":       func(p *Plan) { p.Root.Children[0].ID = "s1" },
		"type":     func(p *Plan) { p.Root.Type = "unknown" },
		"role":     func(p *Plan) { p.Root.Role = "unknown" },
		"enum":     func(p *Plan) { p.Root.Layout.Mode = "unknown" },
		"position": func(p *Plan) { p.Root.X = -100001 },
		"box":      func(p *Plan) { p.Root.Box = nil },
		"image":    func(p *Plan) { p.Root.Fills = []Paint{{Type: "IMAGE", Img: "img2", ScaleMode: "FIT"}} },
		"binding":  func(p *Plan) { p.Root.Inv = json.RawMessage(`{"itemSpacing":{"var":"d1"}}`) },
		"alias":    func(p *Plan) { p.Vars = []Variable{{"d1", "gap", "FLOAT", 10, "d1", ""}} },
		"limit":    func(p *Plan) { p.Limits = []Limit{{Tier: "missing"}} },
		"range": func(p *Plan) {
			n := textNode()
			n.Text.Ranges = []Run{{Style: n.Text.Style, Range: []int{0, 7}}}
			p.Root.Children[0] = n
		},
		"count": func(p *Plan) { *p = fixture(501) },
		"depth": func(p *Plan) {
			*p = nested(66)
		},
	} {
		t.Run(name, func(t *testing.T) {
			p := fixture(2)
			change(&p)
			_, err := Save(t.TempDir(), request(p))
			require.Error(t, err)
		})
	}
}

// nested is a valid plan apart from its depth.
func nested(depth int) Plan {
	p := fixture(1)
	n := p.Root
	for i := 2; i <= depth; i++ {
		c := fixture(1).Root
		c.ID = fmt.Sprintf("s%d", i)
		n.Children = []*Node{c}
		n = c
	}
	return p
}

func TestPlan_DepthIsWhatRefusesADeepPlan(t *testing.T) {
	_, err := Save(t.TempDir(), request(nested(20)))
	require.NoError(t, err)
}

func TestPlan_RefusesPasswordValue(t *testing.T) {
	p := fixture(2)
	p.Root.Children[0] = textNode()
	for _, fields := range []string{`"value":null`, `"field":{"type":"text","blanked":false}`, `"field":{"type":"password","blanked":true}`, `"field":{"type":"password","blanked":true,"placeholder":"Fox 🦊"},"children":[{"text":"private"}]`, `"field":{"type":"text","blanked":true,"placeholder":"Fox 🦊"},"children":[{"text":"private"}]`} {
		r := request(p)
		r.Snapshot = []byte(strings.Replace(string(r.Snapshot), `"tag":"div"`, fields, 1))
		_, err := Save(t.TempDir(), r)
		require.ErrorIs(t, err, privateValue)
	}
}

func TestSave_RefusesSymlink(t *testing.T) {
	root := t.TempDir()
	require.NoError(t, os.Symlink(t.TempDir(), filepath.Join(root, ".agnt")))
	_, err := Save(root, request(fixture(2)))
	require.ErrorContains(t, err, "symlink")
}

func TestPlan_ChunksUnderUseFigmaLimit(t *testing.T) {
	p := fixture(130)
	root, slug := saved(t, p)
	e, err := Load(root, slug)
	require.NoError(t, err)
	jobs, err := e.schedule()
	require.NoError(t, err)
	count := 0
	for _, j := range jobs {
		if j.kind == "build" {
			require.LessOrEqual(t, len(j.nodes), 50)
			count += len(j.nodes)
		}
		s, err := e.issue(j, 1, len(jobs))
		require.NoError(t, err)
		require.LessOrEqual(t, len(s.Code), 50000)
	}
	require.Equal(t, 130, count)
	n := textNode()
	p.Root.Children[0] = n
	n.Text.Chars = strings.Repeat("a", 40000)
	_, err = Save(root, request(p))
	require.ErrorContains(t, err, "Label")
	n.Text.Chars = "Fox"
	p.Root.Children[1] = &Node{ID: "s3", Name: "Large icon", Role: "vector", Type: "SVG", SVG: strings.Repeat("a", 120000)}
	_, err = Save(root, request(p))
	require.ErrorContains(t, err, "Large icon")
}

// use_figma reformats a script that holds a raw tag (seen live 2026-12-19).
func TestScripts_HoldNoRawTags(t *testing.T) {
	p := fixture(4)
	p.Root.Children[0] = textNode()
	p.Root.Children[0].Text.Chars = "<b>Fox</b>"
	p.Root.Children[1] = &Node{ID: "s3", Name: "<i>", Role: "vector", Type: "SVG", W: 1, H: 1, SVG: `<svg xmlns="http://www.w3.org/2000/svg"><path d="M0 0"/></svg>`}
	root, slug := saved(t, p)
	e, err := Load(root, slug)
	require.NoError(t, err)
	jobs, err := e.schedule()
	require.NoError(t, err)
	for _, j := range jobs {
		s, err := e.issue(j, 1, len(jobs))
		require.NoError(t, err)
		require.NotRegexp(t, `<[A-Za-z/!]`, s.Code, s.Step)
	}
}

func TestFigmaChecksum(t *testing.T) {
	require.Equal(t, "1648346874e174", checksum("agnt"))
	require.Equal(t, "b17e12f36b5aa", checksum("🦊"))
}

func TestSharedLayerLabels(t *testing.T) {
	dir := filepath.Join("..", "proxy", "scripts", "jstest", "fixtures", "figma")
	paths, err := filepath.Glob(filepath.Join(dir, "plans", "*.json"))
	require.NoError(t, err)
	got := map[string]map[string]string{}
	for _, path := range paths {
		raw, err := os.ReadFile(path)
		require.NoError(t, err)
		var header struct{ V string }
		require.NoError(t, json.Unmarshal(raw, &header), path)
		if header.V != "agnt.figma/1" {
			continue
		}
		var e Export
		require.NoError(t, json.Unmarshal(raw, &e.Plan), path)
		require.NotNil(t, e.Plan.Root, path)
		require.NotContains(t, got, e.Plan.Name)
		got[e.Plan.Name] = e.labels()
	}
	require.NotEmpty(t, got)
	file := filepath.Join(dir, "labels.json")
	data, err := json.MarshalIndent(got, "", " ")
	require.NoError(t, err)
	if os.Getenv("AGNT_FIGMA_RECORD") == "1" {
		require.NoError(t, os.WriteFile(file, append(data, '\n'), 0644))
		return
	}
	want, err := os.ReadFile(file)
	require.NoError(t, err)
	require.JSONEq(t, string(want), string(data))
}

func TestBuildBoundariesWithManyResources(t *testing.T) {
	p := fixture(500)
	p.Images = map[string]*Image{}
	var images []string
	for i := range 160 {
		id := fmt.Sprintf("img%d", i+1)
		images = append(images, id)
		p.Images[id] = &Image{SHA1: strings.Repeat("a", 40), File: "images/" + strings.Repeat("a", 40) + ".png"}
	}
	nodes := flatten(p.Root)
	for i, n := range nodes {
		id := fmt.Sprintf("v%d", i)
		p.Vars = append(p.Vars, Variable{DeclID: id, Name: id, Type: "FLOAT", Value: 0.0})
		n.Type = "FRAME"
		n.Layout = &Layout{Mode: "VERTICAL"}
		n.Inv = json.RawMessage(fmt.Sprintf(`{"paddingLeft":{"var":%q,"exact":true},"paddingRight":{"var":%q,"exact":true}}`, id, id))
	}
	require.NoError(t, p.validate(nil))
	e := Export{Plan: p}
	jobs, err := e.schedule()
	require.NoError(t, err)
	_, err = e.issue(jobs[0], 1, len(jobs))
	require.NoError(t, err)
	boundaries := func() []int {
		jobs, err := e.builds(nodes, images)
		require.NoError(t, err)
		var sizes []int
		for _, j := range jobs {
			code, _ := assemble(j.kind, j.payload)
			require.LessOrEqual(t, len(code), 50000)
			sizes = append(sizes, len(j.nodes))
		}
		return sizes
	}
	before := boundaries()
	require.Equal(t, 1, before[0], "image verification fills the first build")
	require.Greater(t, len(before), 10)
	e.Resources = Resources{Notes: "1:1", Staging: "1:2", Vars: map[string]string{}, Images: map[string]string{}}
	e.Nodes = map[string]Correspondence{}
	for i, v := range p.Vars {
		e.Resources.Vars[v.DeclID] = fmt.Sprintf("VariableID:1:%037d", i)
		e.Nodes[nodes[i].ID] = Correspondence{FigmaNodeID: fmt.Sprintf("2:%038d", i)}
	}
	for i, id := range images {
		e.Resources.Images[id] = fmt.Sprintf("3:%038d", i)
	}
	require.Equal(t, before, boundaries())
	for i, v := range p.Vars {
		e.Resources.Vars[v.DeclID] = fmt.Sprintf("1:%d", i)
	}
	require.Equal(t, before, boundaries())
}

func TestPlan_RefusesMirroredFieldValues(t *testing.T) {
	for _, node := range []string{
		`"tag":"input","field":{"type":"text","blanked":true},"attrs":{"aria-label":"private"}`,
		`"tag":"textarea","field":{"type":"text","blanked":true},"attrs":{"ALT":"private"}`,
		`"tag":"div","field":{"type":"text","blanked":true},"attrs":{"title":"private"}`,
		`"tag":"div","editable":true,"attrs":{"aria-valuetext":"private"}`,
		`"tag":"div","attrs":{"contenteditable":"","alt":"private"}`,
		`"tag":"div","editable":true,"children":[{"attrs":{"aria-label":"private"}}]`,
	} {
		r := request(fixture(2))
		r.Snapshot = []byte(strings.Replace(string(r.Snapshot), `"tag":"div"`, node, 1))
		_, err := Save(t.TempDir(), r)
		require.ErrorIs(t, err, privateValue, node)
	}
	r := request(fixture(2))
	r.Snapshot = []byte(strings.Replace(string(r.Snapshot), `"root":`, `"limits":[{"node":"n1","property":"contenteditable"}],"root":`, 1))
	r.Snapshot = []byte(strings.Replace(string(r.Snapshot), `"tag":"div"`, `"tag":"div","attrs":{"aria-label":"private"}`, 1))
	_, err := Save(t.TempDir(), r)
	require.ErrorIs(t, err, privateValue)
}
