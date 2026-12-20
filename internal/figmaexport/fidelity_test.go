package figmaexport

import (
	"encoding/json"
	"fmt"
	"image"
	"image/color"
	"image/draw"
	"image/png"
	"os"
	"path/filepath"
	"slices"
	"testing"

	"github.com/stretchr/testify/require"
)

// The approved pixel gate (docs/design/2026-12-18-snapshot-to-figma.md,
// decision G): 8 levels per channel, all text masked, at most 3% of pixels.
const (
	gateTolerance = 8
	gateCeiling   = 0.03
)

// pixelDifference is the share of unmasked pixels where any channel differs by
// more than tolerance, after drawing both images on white.
func pixelDifference(a, b image.Image, tolerance int, masks []image.Rectangle) (float64, int) {
	size := a.Bounds().Size()
	flat := func(src image.Image) *image.RGBA {
		out := image.NewRGBA(image.Rectangle{Max: size})
		draw.Draw(out, out.Bounds(), image.NewUniform(color.White), image.Point{}, draw.Src)
		draw.Draw(out, out.Bounds(), src, src.Bounds().Min, draw.Over)
		return out
	}
	x, y := flat(a), flat(b)
	differ, total := 0, 0
	for py := 0; py < size.Y; py++ {
	pixel:
		for px := 0; px < size.X; px++ {
			for _, m := range masks {
				if (image.Point{X: px, Y: py}).In(m) {
					continue pixel
				}
			}
			total++
			i := x.PixOffset(px, py)
			for c := 0; c < 3; c++ {
				if d := int(x.Pix[i+c]) - int(y.Pix[i+c]); d > tolerance || -d > tolerance {
					differ++
					break
				}
			}
		}
	}
	if total == 0 {
		return 1, 0 // a mask over everything proves nothing
	}
	return float64(differ) / float64(total), total
}

func TestPixelDifference(t *testing.T) {
	grey := func(v uint8) *image.RGBA {
		m := image.NewRGBA(image.Rect(0, 0, 10, 10))
		draw.Draw(m, m.Bounds(), image.NewUniform(color.Gray{Y: v}), image.Point{}, draw.Src)
		return m
	}
	got, total := pixelDifference(grey(100), grey(108), gateTolerance, nil)
	require.Zero(t, got)
	require.Equal(t, 100, total)
	got, _ = pixelDifference(grey(100), grey(109), gateTolerance, nil)
	require.Equal(t, 1.0, got)
	b := grey(100)
	b.Set(0, 0, color.Black)
	got, _ = pixelDifference(grey(100), b, gateTolerance, nil)
	require.Equal(t, 0.01, got)
	got, total = pixelDifference(grey(100), b, gateTolerance, []image.Rectangle{image.Rect(0, 0, 1, 1)})
	require.Zero(t, got)
	require.Equal(t, 99, total)
	got, _ = pixelDifference(b, b, gateTolerance, []image.Rectangle{b.Bounds()})
	require.Equal(t, 1.0, got)
}

func replayCheck(plan Plan, check result, expected []string) error {
	e := Export{Plan: plan, State: State{Fonts: check.Fonts}}
	if err := e.compare(flatten(plan.Root), check.Rows); err != nil {
		return err
	}
	for _, l := range e.Limits {
		key := l.PlanNode + " " + l.Property
		if !slices.Contains(expected, key) {
			return fmt.Errorf("unexpected difference on %s: %s", key, l.Did)
		}
	}
	for _, id := range e.FontShifted {
		if !slices.Contains(expected, id+" font shift") {
			return fmt.Errorf("the replacement font moved or resized %s", id)
		}
	}
	return nil
}

func TestReplayCheck(t *testing.T) {
	p := fixture(2)
	check := result{Rows: [][]any{{"s1", 0., 0., 320., 180.}, {"s2", 0., 0., 50., 10.}}}
	require.ErrorContains(t, replayCheck(p, check, nil), "s2 size")
	require.NoError(t, replayCheck(p, check, []string{"s2 size"}))
	check.Rows = check.Rows[:1]
	require.ErrorIs(t, replayCheck(p, check, nil), invalid)
}

func TestFidelityGate(t *testing.T) {
	dir := os.Getenv("AGNT_FIGMA_GATE")
	if dir == "" {
		dir = filepath.Join("testdata", "gate")
	}
	plans, err := filepath.Glob(filepath.Join(dir, "*", "plan.json"))
	require.NoError(t, err)
	for _, name := range []string{"pricing", "extras", "signup", "team", "header-b"} {
		require.Contains(t, plans, filepath.Join(dir, name, "plan.json"), "missing fidelity evidence for %s", name)
	}
	for _, path := range plans {
		name := filepath.Base(filepath.Dir(path))
		t.Run(name, func(t *testing.T) {
			load := func(file string) image.Image {
				f, err := os.Open(filepath.Join(filepath.Dir(path), file))
				require.NoError(t, err)
				defer f.Close()
				img, err := png.Decode(f)
				require.NoError(t, err)
				return img
			}
			readJSON := func(name string, dst any) {
				t.Helper()
				raw, err := os.ReadFile(filepath.Join(filepath.Dir(path), name))
				require.NoError(t, err)
				require.NoError(t, json.Unmarshal(raw, dst))
			}
			var plan Plan
			var check result
			var expected []string
			readJSON("plan.json", &plan)
			require.NotNil(t, plan.Root)
			readJSON("check.json", &check)
			readJSON("expected.json", &expected)
			require.NotNil(t, expected)
			require.NoError(t, replayCheck(plan, check, expected))
			var masks []image.Rectangle
			nodes := flatten(plan.Root)
			idx := indexTree(nodes)
			for _, n := range nodes {
				if b := idx.bounds(n); n.Type == "TEXT" {
					// One pixel of margin: glyph edges reach past the line box.
					masks = append(masks, image.Rect(int(b.X)-1, int(b.Y)-1, int(b.X+b.W)+2, int(b.Y+b.H)+2))
				}
			}
			chrome, figma := load("chrome.png"), load("figma.png")
			require.Equal(t, chrome.Bounds().Size(), figma.Bounds().Size())
			strict, _ := pixelDifference(chrome, figma, 0, masks)
			got, total := pixelDifference(chrome, figma, gateTolerance, masks)
			t.Logf("%s: %.2f%% of %d unmasked pixels differ by more than %d levels (%.2f%% at tolerance 0); %d text masks",
				name, 100*got, total, gateTolerance, 100*strict, len(masks))
			require.Less(t, got, gateCeiling)
		})
	}
}
