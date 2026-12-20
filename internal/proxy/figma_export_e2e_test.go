//go:build chromee2e

package proxy

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"image/png"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
	"time"

	"github.com/chromedp/cdproto/page"
	"github.com/chromedp/cdproto/runtime"
	cdp "github.com/chromedp/chromedp"
	"github.com/standardbeagle/agnt/internal/figmaexport"
	"github.com/stretchr/testify/require"
)

var figmaTwins = []struct{ name, signature string }{
	{"badge-a-pseudo", "FRAME:VERT [FRAME:VERT [FRAME:VERT [TEXT], FRAME:VERT abs generated [TEXT]]]"},
	{"badge-b-span", "FRAME:VERT [FRAME:VERT [FRAME:VERT [TEXT], FRAME:VERT abs [TEXT]]]"},
	{"button-a-wrapped", "FRAME:VERT [FRAME:VERT [FRAME:VERT [FRAME:VERT [FRAME:VERT [TEXT]]]]]"},
	{"button-b-bare", "FRAME:VERT [FRAME:VERT [TEXT]]"},
	{"colour-a-variable", "FRAME:VERT [FRAME:VERT var [TEXT var]]"},
	{"colour-b-literal", "FRAME:VERT [FRAME:VERT [TEXT]]"},
	{"header-a-flex-gap", "FRAME:VERT [FRAME:HORI gap12 [FRAME:NONE, FRAME:VERT [TEXT], FRAME:VERT [TEXT]]]"},
	{"header-b-grid-margins", "FRAME:VERT [FRAME:GRID [FRAME:NONE, FRAME:VERT wrapper [FRAME:VERT [TEXT]], FRAME:VERT [TEXT]]]"},
	{"hero-a-background", "FRAME:VERT [FRAME:NONE IMG]"},
	{"hero-b-img", "FRAME:VERT [RECTA:NONE IMG]"},
}

const figmaFixtureDir = "scripts/jstest/fixtures/figma"

type figmaReading struct {
	Snapshot            json.RawMessage
	Plan                json.RawMessage
	Images              []figmaexport.ImageData
	Signature           string
	X, Y, Width, Height float64
}

func figmaFixture(t *testing.T, name string) (context.Context, figmaReading) {
	t.Helper()
	file, selector := "page.html", "#"+name
	if strings.Contains(name, "-") {
		file, selector = "twins/"+name+".html", "body"
	}
	b, err := os.ReadFile(filepath.Join("../figmaexport/testdata/probe", file))
	require.NoError(t, err)
	html := strings.Replace(string(b), "<html ", `<html id="probe-ready" `, 1)
	ctx := startInspectFixture(t, 1280, 900, html, "probe-ready")
	var result figmaReading
	require.NoError(t, cdp.Run(ctx, cdp.Evaluate(fmt.Sprintf(`(async function(){
 const w=__i.cw(),d=w.document,el=d.querySelector(%q);
 await d.fonts.ready;
 await Promise.all(Array.from(d.images,im=>im.decode()));
 const load=w.__devtool_style_editor._loadExtension;
 const [capture,plan]=await Promise.all([load("figma-capture"),load("figma-plan")]);
 const {snapshot,images}=await capture.capture(el);
 window.figmaSignature=s=>plan.signature(plan.build(s));
 const built=plan.build(snapshot);
 function flatten(node){return [node].concat((node.children||[]).flatMap(flatten))}
 const markup=flatten(snapshot.root).filter(n=>n.tag);
 const layers=flatten(built.root);
 const elements=layers.filter(n=>['direct','vector','placeholder'].includes(n.role));
 const ids=new Set(elements.map(n=>n.snapshotNodes[0]));
 const inline=new Set(layers.filter(n=>n.text).flatMap(n=>n.snapshotNodes)
   .filter(ref=>!ref.pseudo&&!ids.has(ref.id)).map(ref=>ref.id));
 if(elements.length+inline.size!==markup.length||markup.some(n=>!ids.has(n.id)&&!inline.has(n.id)))
   throw Error('Plan does not account for every element');
 if(layers.filter(n=>n.role==='wrapper').length!==built.stats.wrappers)
   throw Error('Wrong wrapper count');
 el.scrollIntoView({block:"start"}); // screenshots only see the viewport
 const rect=el.getBoundingClientRect(),start=__i.toShell(rect.left,rect.top);
 return {snapshot,plan:plan.build(snapshot),images,signature:plan.signature(built),x:start.x,y:start.y,width:rect.width,height:rect.height};
 })()`, selector), &result, func(p *runtime.EvaluateParams) *runtime.EvaluateParams { return p.WithAwaitPromise(true) })))
	require.NotEmpty(t, result.Signature)
	require.NotContains(t, string(result.Snapshot), "data:font/")
	return ctx, result
}

func figmaScreenshot(t *testing.T, ctx context.Context, r figmaReading) []byte {
	t.Helper()
	var pixels []byte
	require.NoError(t, cdp.Run(ctx, cdp.ActionFunc(func(ctx context.Context) error {
		var err error
		pixels, err = page.CaptureScreenshot().WithClip(&page.Viewport{X: r.X, Y: r.Y, Width: r.Width, Height: r.Height, Scale: 1}).Do(ctx)
		return err
	})))
	require.NotEmpty(t, pixels)
	return pixels
}

func TestE2E_Figma_TwinsStayDistinct(t *testing.T) {
	var previous []byte
	var signature string
	for i, tc := range figmaTwins {
		t.Run(tc.name, func(t *testing.T) {
			ctx, r := figmaFixture(t, tc.name)
			require.Equal(t, tc.signature, r.Signature)
			pixels := figmaScreenshot(t, ctx, r)
			if i%2 == 0 {
				previous = pixels
				signature = r.Signature
				return
			}
			require.NotEqual(t, signature, r.Signature)
			a, err := png.Decode(bytes.NewReader(previous))
			require.NoError(t, err)
			b, err := png.Decode(bytes.NewReader(pixels))
			require.NoError(t, err)
			require.Equal(t, a.Bounds(), b.Bounds())
			for y := 0; y < a.Bounds().Dy(); y++ {
				for x := 0; x < a.Bounds().Dx(); x++ {
					if a.At(x, y) != b.At(x, y) {
						t.Fatalf("twin pixels differ at (%d,%d)", x, y)
					}
				}
			}
		})
	}
}

// A component picked inside a tilted card is exported upright, at its own size.
func TestE2E_Figma_InsideARotatedParent(t *testing.T) {
	ctx, _ := figmaFixture(t, "extras")
	var box struct{ Root, Words struct{ X, Y, W, H float64 } }
	require.NoError(t, cdp.Run(ctx, cdp.Evaluate(`(async function(){
 const w=__i.cw(),capture=await w.__devtool_style_editor._loadExtension("figma-capture");
 const {snapshot}=await capture.capture(w.document.querySelector(".tilt__text"));
 return {Root:snapshot.root.box,Words:snapshot.root.children[0].box};
 })()`, &box, func(p *runtime.EvaluateParams) *runtime.EvaluateParams { return p.WithAwaitPromise(true) })))
	require.InDeltaSlice(t, []float64{0, 0, 129.81, 72}, []float64{box.Root.X, box.Root.Y, box.Root.W, box.Root.H}, 0.01)
	require.InDelta(t, 0, box.Words.X, 0.01)
	require.Less(t, box.Words.W, 129.0)
}

func TestE2E_Figma_CaptureFixtures(t *testing.T) {
	names := []string{"pricing", "features", "signup", "extras", "team"}
	for _, tc := range figmaTwins {
		names = append(names, tc.name)
	}
	for _, name := range names {
		t.Run(name, func(t *testing.T) {
			ctx, r := figmaFixture(t, name)
			path := filepath.Join(figmaFixtureDir, name+".json")
			if os.Getenv("AGNT_FIGMA_RECORD") == "1" {
				require.NoError(t, os.MkdirAll(figmaFixtureDir, 0755))
				require.NoError(t, os.WriteFile(path+".tmp", append(r.Snapshot, '\n'), 0644))
				require.NoError(t, os.Rename(path+".tmp", path))
				return
			}
			raw, err := os.ReadFile(path)
			require.NoError(t, err, "record fixtures with AGNT_FIGMA_RECORD=1")
			require.True(t, json.Valid(raw))
			var expected string
			require.NoError(t, cdp.Run(ctx, cdp.Evaluate("figmaSignature("+string(raw)+")", &expected)))
			require.Equal(t, expected, r.Signature)
		})
	}
}

func TestE2E_Figma_SendDialog(t *testing.T) {
	project := t.TempDir()
	ctx := startInspectPageIn(t, 1280, 800, "1", true, `<!doctype html><style>.half:not(.x){width:50%}p:not(.y){width:60%}@keyframes in{to{opacity:1}}.in{opacity:0;animation:in 1ms forwards}.off{content-visibility:hidden}.off::before{content:"not-on-screen"}</style><main id="card"><p class="half">Sign up</p><input placeholder="Name"><input type="password" placeholder="Password"><div class="off">not-on-screen</div><p style="mask-image:url(/private-mask.svg?a=1)">Masked</p><p style="background-image:linear-gradient(oklch(0.95 0.03 230),oklch(0.9 0.05 230))">Wide</p><p class="in">Faded in</p></main>`, "card", 120*time.Second, project)
	var message string
	require.NoError(t, cdp.Run(ctx,
		// Only a fade that is over shows that its last frame is kept.
		cdp.Poll(`__i.page("card").getAnimations({subtree:true}).every(a=>a.playState==='finished')`, nil),
		cdp.Evaluate(`(function(){
 var w=__i.cw(),card=__i.page("card");
 card.querySelectorAll('input').forEach(i=>i.value='must-stay-in-browser');
 w.__devtool_style_editor.open(card);
 __i.panel().querySelector('#__devtool-style-design-menu-btn').click();
 __i.panel().querySelector('#__devtool-style-figma-btn').click();
 window.figmaDialog=()=>__i.croot().querySelector('#__devtool-figma-dialog');
 })()`, nil),
		cdp.Poll(`!!figmaDialog()?.querySelector('input')`, nil),
		cdp.Evaluate(`(function(){
 const dialog=figmaDialog();
 dialog.querySelector('input').value='https://www.figma.com/design/AbCdEfGhIjKlMnOpQrStUv/Test';
 Array.from(dialog.querySelectorAll('button')).find(b=>b.textContent==='Prepare request').click();
 })()`, nil),
		cdp.Poll(`!figmaDialog() && !!__i.root().querySelector('#__devtool-message')?.value.includes('figma_export')`, nil),
		cdp.Evaluate(`__i.root().querySelector('#__devtool-message').value`, &message)))
	match := regexp.MustCompile(`slug:"([a-z0-9-]+)"`).FindStringSubmatch(message)
	require.Len(t, match, 2)
	dir := filepath.Join(project, ".agnt", "figma")
	plan, err := os.ReadFile(filepath.Join(dir, match[1], "plan.json"))
	require.NoError(t, err)
	require.NotContains(t, string(plan), "not-on-screen")
	require.Contains(t, string(plan), "Faded in", "a finished animation keeps its last frame")
	require.Contains(t, string(plan), "GRADIENT_LINEAR", "a gradient of oklch colors stays a gradient")
	limits, err := os.ReadFile(filepath.Join(dir, match[1], "limits.json"))
	require.NoError(t, err)
	require.Regexp(t, `"layer":"half"[^}]*"property":"width"[^}]*could not be confirmed`, string(limits))
	// The browser hides a placeholder and clips it by itself. Neither is a loss.
	require.NotRegexp(t, `"layer":"(Name|Password)"[^}]*"property":"(display|overflow-.|white-space)"|text-security`, string(limits))
	require.NoError(t, filepath.WalkDir(dir, func(path string, d fs.DirEntry, err error) error {
		if err != nil || d.IsDir() {
			return err
		}
		data, err := os.ReadFile(path)
		require.NotContains(t, string(data), "must-stay-in-browser")
		require.NotContains(t, string(data), "private-mask", "the list names the setting, not the file")
		return err
	}))
}

// TestE2E_Figma_GateExports prepares exports for the live check that
// figmaexport.TestFidelityGate scores. Each <AGNT_FIGMA_GATE>/<name> is a
// project holding one saved export, its plan.json and Chrome's chrome.png.
// AGNT_FIGMA_FILE is the link of the scratch file they will be built in.
func TestE2E_Figma_GateExports(t *testing.T) {
	out, file := os.Getenv("AGNT_FIGMA_GATE"), os.Getenv("AGNT_FIGMA_FILE")
	if out == "" || file == "" {
		t.Skip("SKIP: set AGNT_FIGMA_GATE and AGNT_FIGMA_FILE to prepare exports for a live Figma check")
	}
	for _, name := range []string{"pricing", "signup", "features", "extras", "team", "header-a-flex-gap", "header-b-grid-margins"} {
		t.Run(name, func(t *testing.T) {
			ctx, r := figmaFixture(t, name)
			dir := filepath.Join(out, name)
			require.NoError(t, os.MkdirAll(dir, 0o755))
			saved, err := figmaexport.Save(dir, figmaexport.SaveRequest{Name: name, FileURL: file, Snapshot: r.Snapshot, Plan: r.Plan, Images: r.Images})
			require.NoError(t, err)
			t.Logf("%s: %d steps, %d limits", saved.Slug, saved.Steps, saved.Limits)
			require.NoError(t, os.WriteFile(filepath.Join(dir, "plan.json"), r.Plan, 0o644))
			require.NoError(t, os.WriteFile(filepath.Join(dir, "chrome.png"), figmaScreenshot(t, ctx, r), 0o644))
		})
	}
}
