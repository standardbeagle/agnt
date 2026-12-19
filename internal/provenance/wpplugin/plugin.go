// Package wpplugin distributes the separate GPL WordPress mu-plugin.
package wpplugin

import _ "embed"

// Source is the complete, installable PHP file.
//
//go:embed agnt-provenance.php
var Source string
