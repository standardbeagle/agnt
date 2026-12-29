package license

import (
	"errors"
	"os"
)

// exclusive refuses: a browser has no file locks. The live demos' engine
// (site/live/engine) only reads licenses, which takes no lock.
func exclusive(*os.File) error { return errors.ErrUnsupported }
