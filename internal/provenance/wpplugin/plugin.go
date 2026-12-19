// Package wpplugin distributes the WordPress mu-plugin (MIT, which is GPL-compatible as WordPress requires).
package wpplugin

import _ "embed"

// Source is the complete, installable PHP file.
//
//go:embed agnt-provenance.php
var Source string
