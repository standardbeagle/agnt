package designlib

import (
	"bytes"
	"errors"
	"image"
	"image/color"
	"image/png"
)

// PreviewScale is the device scale factor used for design library component
// and state preview PNGs. Stored Rects (PadRect, Subject) stay in CSS pixels;
// PNG dimensions, pixel coordinates and CSS-pixel spatial radii scale by
// PreviewScale (length: x2) and pixel-count budgets scale by PreviewScale^2
// (area: x4).
const PreviewScale = 2

// maxStateDecodedPixels scales the CSS pixel area budget MaxStatePixels to
// physical PNG pixels (area: x PreviewScale^2).
const maxStateDecodedPixels = MaxStatePixels * PreviewScale * PreviewScale

func scaleRect(r Rect, scale int) image.Rectangle {
	return image.Rect(r.X*scale, r.Y*scale, (r.X+r.W)*scale, (r.Y+r.H)*scale)
}

func decodeStatePNG(raw []byte) (image.Image, error) {
	cfg, err := png.DecodeConfig(bytes.NewReader(raw))
	if err != nil {
		return nil, err
	}
	if cfg.Width <= 0 || cfg.Height <= 0 || cfg.Width > maxStateDecodedPixels/cfg.Height {
		return nil, errors.New("state screenshot exceeds pixel budget")
	}
	return png.Decode(bytes.NewReader(raw))
}

// PixelsDiffer compares straight (unpremultiplied) sRGB channels. Callers
// check the CSS rect first. Use threshold 0 for repeat stability, 8 for effects.
// threshold is a per-channel sRGB intensity delta (invariant to spatial scale).
func PixelsDiffer(a, b []byte, threshold uint8) (bool, error) {
	x, err := decodeStatePNG(a)
	if err != nil {
		return false, err
	}
	// Equal encodings still need one complete, budgeted decode. A valid
	// IHDR alone says nothing about truncation or corrupt image data.
	if bytes.Equal(a, b) {
		return false, nil
	}
	y, err := decodeStatePNG(b)
	if err != nil {
		return false, err
	}
	if x.Bounds() != y.Bounds() {
		return false, errors.New("different screenshot dimensions")
	}
	return changedPixels(x, y, x.Bounds(), image.Point{}, threshold), nil
}

// SubjectPaintChanged requires at least one changed pixel in the border
// box. A shadow in the padding alone cannot establish subject visibility.
// clip and subject are in CSS pixels; image dimensions and coordinates scale
// as lengths (x PreviewScale).
func SubjectPaintChanged(visible, hidden []byte, clip, subject Rect) (bool, error) {
	x, err := decodeStatePNG(visible)
	if err != nil {
		return false, err
	}
	y, err := decodeStatePNG(hidden)
	if err != nil {
		return false, err
	}
	area := scaleRect(subject, PreviewScale)
	wantBounds := image.Rect(0, 0, clip.W*PreviewScale, clip.H*PreviewScale)
	if x.Bounds() != wantBounds || y.Bounds() != x.Bounds() || area.Empty() || !area.In(x.Bounds()) {
		return false, errors.New("subject screenshot dimensions")
	}
	return changedPixels(x, y, area, image.Point{}, 0), nil
}

// FocusPaintChanged compares the shared document area. A new outline can
// expand the screenshot. Comparing PNG dimensions would treat extra padding
// as a change, even for a fully transparent outline.
func FocusPaintChanged(a, b []byte, base, focus Rect) (bool, error) {
	x, y, area, shift, err := sharedPaint(a, b, base, focus)
	if err != nil {
		return false, err
	}
	return changedPixels(x, y, area, shift, 8), nil
}

// SurroundingsChanged compares the same shared area of two renders whose
// subject is hidden, ignoring antialiasing noise. The subjects are the box
// before and after, in the coordinates of base and state (CSS pixels). It must
// not judge a focus indicator: a subtle one is still a change there.
func SurroundingsChanged(a, b []byte, base, state Rect, subjects ...Rect) (bool, error) {
	x, y, area, shift, err := sharedPaint(a, b, base, state)
	if err != nil {
		return false, err
	}
	boxes := make([]image.Rectangle, len(subjects))
	for i, s := range subjects {
		// Subject offsets and sizes are lengths (x PreviewScale).
		boxes[i] = scaleRect(Rect{X: s.X - base.X, Y: s.Y - base.Y, W: s.W, H: s.H}, PreviewScale)
	}
	return changedSurroundings(x, y, area, shift, boxes), nil
}

func sharedPaint(a, b []byte, base, focus Rect) (x, y image.Image, area image.Rectangle, shift image.Point, err error) {
	if x, err = decodeStatePNG(a); err != nil {
		return
	}
	// Image bounds and clip shifts are lengths (x PreviewScale).
	if x.Bounds().Dx() != base.W*PreviewScale || x.Bounds().Dy() != base.H*PreviewScale {
		err = errors.New("base screenshot dimensions")
		return
	}
	if y, err = decodeStatePNG(b); err != nil {
		return
	}
	if y.Bounds().Dx() != focus.W*PreviewScale || y.Bounds().Dy() != focus.H*PreviewScale {
		err = errors.New("focus screenshot dimensions")
		return
	}
	shift = image.Pt((base.X-focus.X)*PreviewScale, (base.Y-focus.Y)*PreviewScale)
	if area = x.Bounds().Intersect(y.Bounds().Sub(shift)); area.Empty() {
		err = errors.New("no shared focus area")
	}
	return
}

// edgeJitter bounds the difference an antialiased edge may show between two
// rasters of the same page. A neighbour at a fractional position has its
// rounded corners resampled when the subject repaints. It is a per-channel
// sRGB intensity delta (invariant to spatial scale).
const edgeJitter = 48

// changedSurroundings is changedPixels without antialiasing noise: a small
// difference counts as noise only where each pixel lies within the range of
// the other image's surrounding pixels, which happens on an edge and not in a
// flat area. A moved edge, a new colour or a faint tint is still a change. A
// recolour of at most edgeJitter confined to an edge pixel is not seen.
//
// Subpixel text spills one CSS pixel out of the subject's box, and Chrome can
// leave that pixel behind when the subject is hidden. The ring around each
// subject gets the same bound without the edge test. Both the spill ring width
// (1 CSS px) and the antialiasing neighbourhood radius (±1 CSS px) are lengths
// and scale by PreviewScale.
func changedSurroundings(x, y image.Image, area image.Rectangle, shift image.Point, subjects []image.Rectangle) bool {
	// 1 CSS px halo around the subject box (length: x PreviewScale).
	const ringRadius = PreviewScale
	// ±1 CSS px neighbourhood for antialiased edge range (length: x PreviewScale).
	const neighborRadius = PreviewScale

	ring := func(i, j int) bool {
		at := image.Pt(i, j)
		for _, box := range subjects {
			if at.In(box.Inset(-ringRadius)) && !at.In(box) {
				return true
			}
		}
		return false
	}
	channels := func(m image.Image, i, j int) [4]int {
		p := color.NRGBAModel.Convert(m.At(i, j)).(color.NRGBA)
		return [4]int{int(p.R), int(p.G), int(p.B), int(p.A)}
	}
	within := func(v [4]int, m image.Image, i, j int) bool {
		low, high := [4]int{255, 255, 255, 255}, [4]int{}
		for b := max(j-neighborRadius, m.Bounds().Min.Y); b <= min(j+neighborRadius, m.Bounds().Max.Y-1); b++ {
			for a := max(i-neighborRadius, m.Bounds().Min.X); a <= min(i+neighborRadius, m.Bounds().Max.X-1); a++ {
				for c, n := range channels(m, a, b) {
					low[c], high[c] = min(low[c], n), max(high[c], n)
				}
			}
		}
		for c := range v {
			// Channel intensity tolerance (8/255, invariant to spatial scale).
			if v[c] < low[c]-8 || v[c] > high[c]+8 {
				return false
			}
		}
		return true
	}
	for j := area.Min.Y; j < area.Max.Y; j++ {
		for i := area.Min.X; i < area.Max.X; i++ {
			p, q := channels(x, i, j), channels(y, i+shift.X, j+shift.Y)
			delta := 0
			for c := range p {
				delta = max(delta, p[c]-q[c], q[c]-p[c])
			}
			if delta <= 8 {
				continue
			}
			if delta > edgeJitter || !ring(i, j) && (!within(p, y, i+shift.X, j+shift.Y) || !within(q, x, i, j)) {
				return true
			}
		}
	}
	return false
}

func changedPixels(x, y image.Image, area image.Rectangle, shift image.Point, threshold uint8) bool {
	changed := func(a, b uint8) bool { return max(a, b)-min(a, b) > threshold }
	for j := area.Min.Y; j < area.Max.Y; j++ {
		for i := area.Min.X; i < area.Max.X; i++ {
			p := color.NRGBAModel.Convert(x.At(i, j)).(color.NRGBA)
			q := color.NRGBAModel.Convert(y.At(i+shift.X, j+shift.Y)).(color.NRGBA)
			if changed(p.R, q.R) || changed(p.G, q.G) || changed(p.B, q.B) || changed(p.A, q.A) {
				return true
			}
		}
	}
	return false
}
