// Command gendoc prints the mock services' coverage page (see ../docs.go).
package main

import (
	"fmt"

	"github.com/standardbeagle/agnt/internal/mocks"
)

func main() { fmt.Print(mocks.CoverageMarkdown()) }
