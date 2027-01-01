package daemon

import (
	"flag"
	"strconv"
)

// waitersAtOnce is how many parallel tests run at a time. The default, one per
// core, suits tests that compute; the parallel ones here mostly wait for a
// socket or a period.
const waitersAtOnce = 12

// letMoreTestsWait raises the number unless the command line says -parallel.
// TestMain calls it.
func letMoreTestsWait() {
	flag.Parse()
	given := false
	flag.Visit(func(f *flag.Flag) { given = given || f.Name == "test.parallel" })
	if !given {
		_ = flag.Set("test.parallel", strconv.Itoa(waitersAtOnce))
	}
}
