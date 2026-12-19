package proxy

import (
	"image"
	"image/color"
	"image/draw"
	"testing"

	"github.com/stretchr/testify/require"
)

type screenshotDiff struct {
	image *image.NRGBA
	ratio float64
	match bool
}

// Chrome PNGs decode to either RGBA or NRGBA. Compare straight 8-bit
// channels and leave unchanged pixels visible for context in the diff.
func compareScreenshots(want, got image.Image) screenshotDiff {
	normalize := func(src image.Image) *image.NRGBA {
		b := src.Bounds()
		dst := image.NewNRGBA(image.Rect(0, 0, b.Dx(), b.Dy()))
		draw.Draw(dst, dst.Bounds(), src, b.Min, draw.Src)
		return dst
	}
	a, b := normalize(want), normalize(got)
	bounds := a.Bounds().Union(b.Bounds())
	diff := image.NewNRGBA(bounds)
	draw.Draw(diff, bounds, b, image.Point{}, draw.Src)
	changed, total := 0, 0
	for y := 0; y < bounds.Max.Y; y++ {
		for x := 0; x < bounds.Max.X; x++ {
			p := image.Pt(x, y)
			inA, inB := p.In(a.Bounds()), p.In(b.Bounds())
			if !inA && !inB {
				continue
			}
			total++
			if inA && inB && pixelClose(a.NRGBAAt(x, y), b.NRGBAAt(x, y)) {
				continue
			}
			changed++
			diff.SetNRGBA(x, y, color.NRGBA{R: 255, A: 255})
		}
	}
	ratio := float64(changed) / float64(total)
	return screenshotDiff{diff, ratio, a.Bounds() == b.Bounds() && ratio <= 0.001}
}

func pixelClose(a, b color.NRGBA) bool {
	closeChannel := func(x, y uint8) bool {
		d := int(x) - int(y)
		return d >= -2 && d <= 2
	}
	return closeChannel(a.R, b.R) && closeChannel(a.G, b.G) && closeChannel(a.B, b.B) && closeChannel(a.A, b.A)
}

func TestCompareScreenshots(t *testing.T) {
	want := image.NewNRGBA(image.Rect(0, 0, 40, 25))
	got := image.NewNRGBA(want.Bounds())
	base := color.NRGBA{100, 100, 100, 255}
	want.SetNRGBA(0, 0, base)
	got.SetNRGBA(0, 0, color.NRGBA{102, 98, 102, 253})
	d := compareScreenshots(want, got)
	require.True(t, d.match)
	require.Zero(t, d.ratio)
	require.Equal(t, got.NRGBAAt(0, 0), d.image.NRGBAAt(0, 0))

	red := color.NRGBA{R: 255, A: 255}
	for _, c := range []color.NRGBA{{103, 100, 100, 255}, {100, 97, 100, 255}, {100, 100, 103, 255}, {100, 100, 100, 252}} {
		got.SetNRGBA(0, 0, c)
		d = compareScreenshots(want, got)
		require.True(t, d.match)
		require.Equal(t, 0.001, d.ratio)
		require.Equal(t, red, d.image.NRGBAAt(0, 0))
	}
	got.SetNRGBA(39, 24, base)
	d = compareScreenshots(want, got)
	require.False(t, d.match)
	require.Equal(t, 0.002, d.ratio)
	require.Equal(t, red, d.image.NRGBAAt(39, 24))

	// A size change always fails, even within the pixel budget.
	small := image.NewRGBA(image.Rect(0, 0, 1000, 1))
	large := image.NewRGBA(image.Rect(0, 0, 1001, 1))
	d = compareScreenshots(large, small)
	require.False(t, d.match)
	require.Equal(t, red, d.image.NRGBAAt(1000, 0))
}
