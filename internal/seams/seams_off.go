//go:build !statewalk

package seams

// Enabled is false in every normal build: `if seams.Enabled { ... }` compiles to nothing.
const Enabled = false

// At does nothing in a normal build. Its calls sit behind `if seams.Enabled`, so none remain.
func At(string) {}
