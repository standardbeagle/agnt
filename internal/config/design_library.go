package config

import (
	"fmt"
	"strings"
	"unicode"

	"github.com/sblinch/kdl-go/document"
)

type DesignLibraryConfig struct {
	Exclusive    [][]string
	RenderStates *bool
}

// UnmarshalKDL preserves repeated exclusive nodes and validates the groups together.
func (c *DesignLibraryConfig) UnmarshalKDL(node *document.Node) error {
	if len(node.Arguments) != 0 || node.Properties.Len() != 0 {
		return fmt.Errorf("design-library expects exclusive or render-states nodes")
	}
	owners := map[string]int{}
	for i, group := range c.Exclusive {
		for _, name := range group {
			owners[name] = i
		}
	}
	for _, n := range node.Children {
		if nodeName(n) == "render-states" {
			if c.RenderStates != nil || len(n.Children) != 0 || n.Properties.Len() != 0 || len(n.Arguments) != 1 {
				return fmt.Errorf("design-library render-states expects one boolean, once")
			}
			value, ok := n.Arguments[0].Value.(bool)
			if !ok {
				return fmt.Errorf("design-library render-states expects a boolean")
			}
			c.RenderStates = &value
			continue
		}
		i := len(c.Exclusive)
		if nodeName(n) != "exclusive" || len(n.Children) != 0 || n.Properties.Len() != 0 {
			return fmt.Errorf("design-library: expected exclusive followed by class names or render-states followed by a boolean, got %q", nodeName(n))
		}
		var group []string
		for _, a := range n.Arguments {
			name, ok := a.Value.(string)
			if !ok || strings.TrimSpace(name) == "" {
				return fmt.Errorf("design-library exclusive group %d requires nonempty strings", i+1)
			}
			if strings.IndexFunc(name, unicode.IsSpace) >= 0 {
				return fmt.Errorf("design-library exclusive group %d class names cannot contain whitespace", i+1)
			}
			if strings.IndexFunc(name, func(r rune) bool { return unicode.IsControl(r) || unicode.Is(unicode.Cf, r) }) >= 0 {
				return fmt.Errorf("design-library exclusive group %d class names cannot contain control or format characters", i+1)
			}
			if prev, seen := owners[name]; seen {
				if prev == i {
					continue
				}
				return fmt.Errorf("design-library exclusive groups %d %q and %d %s overlap on %q", prev+1, c.Exclusive[prev], i+1, n.String(), name)
			}
			owners[name] = i
			group = append(group, name)
		}
		if len(group) < 2 {
			return fmt.Errorf("design-library exclusive group %d needs at least two distinct names", i+1)
		}
		c.Exclusive = append(c.Exclusive, group)
	}
	return nil
}
