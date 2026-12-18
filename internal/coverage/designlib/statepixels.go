package designlib

import (
	"bytes"
	"errors"
	"image"
	"image/color"
	"image/png"
)

// PixelsDiffer compares straight (unpremultiplied) sRGB channels. Callers
// check the CSS rect first. Use threshold 0 for repeat stability, 8 for effects.
func PixelsDiffer(a, b []byte, threshold uint8) (bool, error) {
	decode := func(raw []byte) (image.Image, error) {
		cfg, err := png.DecodeConfig(bytes.NewReader(raw))
		if err != nil {
			return nil, err
		}
		if cfg.Width <= 0 || cfg.Height <= 0 || cfg.Width > MaxStatePixels/cfg.Height {
			return nil, errors.New("state screenshot exceeds pixel budget")
		}
		return png.Decode(bytes.NewReader(raw))
	}
	x, err := decode(a)
	if err != nil {
		return false, err
	}
	// Stable screenshots commonly have identical PNG bytes.
	if bytes.Equal(a, b) {
		return false, nil
	}
	y, err := decode(b)
	if err != nil {
		return false, err
	}
	if x.Bounds() != y.Bounds() {
		return false, errors.New("different screenshot dimensions")
	}
	changed := func(a, b uint8) bool { return max(a, b)-min(a, b) > threshold }
	for j := 0; j < x.Bounds().Dy(); j++ {
		for i := 0; i < x.Bounds().Dx(); i++ {
			p := color.NRGBAModel.Convert(x.At(i, j)).(color.NRGBA)
			q := color.NRGBAModel.Convert(y.At(i, j)).(color.NRGBA)
			if changed(p.R, q.R) || changed(p.G, q.G) || changed(p.B, q.B) || changed(p.A, q.A) {
				return true, nil
			}
		}
	}
	return false, nil
}
