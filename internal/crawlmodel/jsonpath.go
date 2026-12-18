package crawlmodel

import (
	"fmt"
	"regexp"
	"strconv"
)

var segment = regexp.MustCompile(`^(?:\.([A-Za-z_][A-Za-z_0-9]*)|\[(\d+)\]|\['([^']+)'\])`)

// JSONPath resolves a store ($) or instance (@) path. Missing data is
// distinct from malformed syntax, even when the first segment is missing.
func JSONPath(path string, root, instance any) (any, bool, error) {
	if len(path) == 0 || path[0] != '$' && path[0] != '@' {
		return nil, false, fmt.Errorf("JSONPath %q must start with $ or @", path)
	}
	v := root
	if path[0] == '@' {
		v = instance
	}
	for rest := path[1:]; rest != ""; {
		m := segment.FindStringSubmatch(rest)
		if m == nil {
			return nil, false, fmt.Errorf("invalid JSONPath %q at %q", path, rest)
		}
		rest = rest[len(m[0]):]
		if m[2] != "" {
			i, err := strconv.Atoi(m[2])
			if err != nil {
				return nil, false, fmt.Errorf("invalid JSONPath index in %q", path)
			}
			a, _ := v.([]any)
			v = nil
			if i < len(a) {
				v = a[i]
			}
		} else {
			obj, _ := v.(map[string]any)
			v = obj[m[1]+m[3]]
		}
	}
	return v, v != nil, nil
}
