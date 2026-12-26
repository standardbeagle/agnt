package figmaexport

import (
	"errors"
	"os"
)

func exclusive(*os.File) error { return errors.ErrUnsupported }
