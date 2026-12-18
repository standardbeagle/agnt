// Package seams holds the pause points that let a statewalk race model drive agnt's real code
// through one exact interleaving.
//
// A pause point sits between two atomic steps a race can come between (a lock released, a map
// stored, a listener accepted). At the call site it is written
//
//	if seams.Enabled {
//		seams.At("daemon.idle.decided")
//	}
//
// Enabled is a constant. A normal build (any build without the `statewalk` tag: make build,
// make release, the release workflow, go install) gets Enabled == false from seams_off.go, so the
// compiler removes the whole branch before inlining: the binary holds no call, no point name and
// no symbol of this package (TestNormalBuildHasNoSeams and `make seams-absent` check the built
// binary). Only `go build -tags statewalk` (the race drivers under models/races/driver) compiles
// seams_on.go, where At parks the calling goroutine while a driver holds the point armed.
//
// Never call At without the `if seams.Enabled` guard: the guard is what removes the call.
package seams
