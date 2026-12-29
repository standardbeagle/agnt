//go:build !js

package main

import (
	"fmt"
	"os"
)

func main() {
	fmt.Fprintln(os.Stderr, "the live demos' engine runs in a browser: build it with site/live/build.sh")
	os.Exit(1)
}
