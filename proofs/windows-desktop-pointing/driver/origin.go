package driver

import (
	"fmt"
	"math"
)

// origin finds where on the screen the picture's upper left corner was. An
// ordinary window has an invisible border left, right and below, a maximized one
// on all four sides. UI Automation counts it and the picture leaves it out.
// winapp does not say how wide it is (7 px at 100%, 9 at 150%), but the two sizes
// do. Sizes that fit no known window are an error, not a guess.
func origin(root Element, width, height int) (x, y float64, err error) {
	w, h := root.Width-float64(width), root.Height-float64(height)
	side := w / 2
	switch {
	case math.Abs(w) <= 1 && math.Abs(h) <= 1: // no border
		return root.X, root.Y, nil
	case w > 0 && math.Abs(h-side) <= 1: // left, right, below
		return root.X + math.Floor(side), root.Y, nil
	case w > 0 && math.Abs(h-w) <= 1: // all four sides
		return root.X + math.Floor(side), root.Y + math.Floor(side), nil
	}
	return 0, 0, fmt.Errorf("the picture is %dx%d and the window %gx%g: agnt cannot tell where the controls are in it", width, height, root.Width, root.Height)
}
