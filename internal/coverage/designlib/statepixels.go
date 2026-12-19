package designlib

import (
	"bytes"
	"errors"
	"image"
	"image/color"
	"image/png"
)

func decodeStatePNG(raw []byte) (image.Image, error) {
	cfg, err := png.DecodeConfig(bytes.NewReader(raw))
	if err != nil {
		return nil, err
	}
	if cfg.Width <= 0 || cfg.Height <= 0 || cfg.Width > MaxStatePixels/cfg.Height {
		return nil, errors.New("state screenshot exceeds pixel budget")
	}
	return png.Decode(bytes.NewReader(raw))
}

// PixelsDiffer compares straight (unpremultiplied) sRGB channels. Callers
// check the CSS rect first. Use threshold 0 for repeat stability, 8 for effects.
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
func SubjectPaintChanged(visible, hidden []byte, clip, subject Rect) (bool, error) {
	x, err := decodeStatePNG(visible)
	if err != nil {
		return false, err
	}
	y, err := decodeStatePNG(hidden)
	if err != nil {
		return false, err
	}
	area := image.Rect(subject.X, subject.Y, subject.X+subject.W, subject.Y+subject.H)
	if x.Bounds() != image.Rect(0, 0, clip.W, clip.H) || y.Bounds() != x.Bounds() || area.Empty() || !area.In(x.Bounds()) {
		return false, errors.New("subject screenshot dimensions")
	}
	return changedPixels(x, y, area, image.Point{}, 0), nil
}

// FocusPaintChanged compares the shared document area. A new outline can
// expand the screenshot. Comparing PNG dimensions would treat extra padding
// as a change, even for a fully transparent outline.
func FocusPaintChanged(a, b []byte, base, focus Rect) (bool, error) {
	x, err := decodeStatePNG(a)
	if err != nil {
		return false, err
	}
	if x.Bounds().Dx() != base.W || x.Bounds().Dy() != base.H {
		return false, errors.New("base screenshot dimensions")
	}
	y, err := decodeStatePNG(b)
	if err != nil {
		return false, err
	}
	if y.Bounds().Dx() != focus.W || y.Bounds().Dy() != focus.H {
		return false, errors.New("focus screenshot dimensions")
	}
	shift := image.Pt(base.X-focus.X, base.Y-focus.Y)
	area := x.Bounds().Intersect(y.Bounds().Sub(shift))
	if area.Empty() {
		return false, errors.New("no shared focus area")
	}
	return changedPixels(x, y, area, shift, 8), nil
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
