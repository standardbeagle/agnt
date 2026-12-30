package config

import (
	"fmt"
	"slices"
	"strings"

	"github.com/sblinch/kdl-go/document"
)

// CIConfig is the `ci` block of .agnt.kdl: what `agnt ci run` runs in a build
// job, and how the app is started for it.
//
//	ci {
//	    scripts "app"                 // declared scripts to start, in this order
//	    app "http://127.0.0.1:4310"   // default: the mocks block's app
//	    ready "/healthz"              // default "/"
//	    ready-timeout 60              // seconds, 1-600
//	    playbooks {
//	        webhook-late seed=1       // default seed 1
//	        card-declined service="stripe"
//	    }
//	    replays "checkout"
//	}
//
// Everything in it is checked strictly: a misspelled line would otherwise leave
// a test out of the build without a word.
//
// Consumer: internal/cirun.
type CIConfig struct {
	Scripts []string
	// App is the app's address on this machine, without a trailing slash.
	App string
	// Ready is the path that answers below 500 once the app is up.
	Ready        string
	ReadyTimeout int
	Playbooks    []CIPlaybook
	Replays      []string
}

// CIPlaybook is one playbook run. The seed is fixed, so every build plays the
// same story.
type CIPlaybook struct {
	Name    string
	Service string // "" lets the playbook choose among the project's mocks
	Seed    uint64
}

const (
	defaultCIReadyTimeout = 60
	maxCIReadyTimeout     = 600
	defaultCISeed         = 1
)

// UnmarshalKDL reads the block itself, to keep the order of the tests and to
// refuse what it does not know.
func (c *CIConfig) UnmarshalKDL(node *document.Node) error {
	*c = CIConfig{Ready: "/", ReadyTimeout: defaultCIReadyTimeout}
	if len(node.Arguments) != 0 || node.Properties.Len() != 0 {
		return fmt.Errorf("ci takes a block, without arguments")
	}
	seen := map[string]bool{}
	for _, n := range node.Children {
		name := nodeName(n)
		if seen[name] {
			return fmt.Errorf("ci.%s is given twice", name)
		}
		seen[name] = true
		if name == "playbooks" {
			if len(n.Arguments) != 0 || n.Properties.Len() != 0 {
				return fmt.Errorf("ci.playbooks takes a block with one playbook a line")
			}
			for _, p := range n.Children {
				pb, err := ciPlaybook(p)
				if err != nil {
					return err
				}
				if slices.ContainsFunc(c.Playbooks, func(o CIPlaybook) bool { return o.Name == pb.Name }) {
					return fmt.Errorf("ci.playbooks lists %s twice", pb.Name)
				}
				c.Playbooks = append(c.Playbooks, pb)
			}
			continue
		}
		if n.Properties.Len() != 0 || len(n.Children) != 0 || len(n.Arguments) == 0 {
			return fmt.Errorf("ci.%s takes values on its own line", name)
		}
		var err error
		switch name {
		case "scripts":
			c.Scripts, err = ciNames(n)
		case "replays":
			c.Replays, err = ciNames(n)
		case "app":
			c.App, err = ciName(n)
			c.App = strings.TrimRight(c.App, "/")
		case "ready":
			c.Ready, err = ciName(n)
			if err == nil && (!strings.HasPrefix(c.Ready, "/") || strings.HasPrefix(c.Ready, "//")) {
				err = fmt.Errorf("ci.ready must be a path that starts with one /")
			}
		case "ready-timeout":
			v, ok := wholeNumber(n.Arguments[0])
			if len(n.Arguments) != 1 || !ok || v < 1 || v > maxCIReadyTimeout {
				err = fmt.Errorf("ci.ready-timeout must be a whole number of seconds from 1 to %d", maxCIReadyTimeout)
			}
			c.ReadyTimeout = int(v)
		default:
			err = fmt.Errorf("ci: unknown key %q (accepted: scripts, app, ready, ready-timeout, playbooks, replays)", name)
		}
		if err != nil {
			return err
		}
	}
	return nil
}

func ciPlaybook(n *document.Node) (CIPlaybook, error) {
	pb := CIPlaybook{Name: nodeName(n), Seed: defaultCISeed}
	if len(n.Arguments) != 0 || len(n.Children) != 0 {
		return pb, fmt.Errorf("ci.playbooks.%s takes only seed=<number> and service=\"<mock>\"", pb.Name)
	}
	known := 0
	if v, ok := n.Properties.Get("seed"); ok {
		known++
		seed, ok := wholeNumber(v)
		if !ok || seed < 1 {
			return pb, fmt.Errorf("ci.playbooks.%s.seed must be a whole number from 1", pb.Name)
		}
		pb.Seed = uint64(seed)
	}
	if v, ok := n.Properties.Get("service"); ok {
		known++
		if pb.Service, ok = v.Value.(string); !ok || pb.Service == "" {
			return pb, fmt.Errorf("ci.playbooks.%s.service must name a mock", pb.Name)
		}
	}
	if n.Properties.Len() != known {
		return pb, fmt.Errorf("ci.playbooks.%s takes only seed=<number> and service=\"<mock>\"", pb.Name)
	}
	return pb, nil
}

func ciNames(n *document.Node) ([]string, error) {
	var out []string
	for _, a := range n.Arguments {
		s, ok := a.Value.(string)
		if !ok || strings.TrimSpace(s) == "" {
			return nil, fmt.Errorf("ci.%s takes names in quotes", nodeName(n))
		}
		if slices.Contains(out, s) {
			return nil, fmt.Errorf("ci.%s lists %q twice", nodeName(n), s)
		}
		out = append(out, s)
	}
	return out, nil
}

func ciName(n *document.Node) (string, error) {
	names, err := ciNames(n)
	if err != nil {
		return "", err
	}
	if len(names) != 1 {
		return "", fmt.Errorf("ci.%s takes one value", nodeName(n))
	}
	return names[0], nil
}

func wholeNumber(v *document.Value) (int64, bool) {
	switch n := v.Value.(type) {
	case int:
		return int64(n), true
	case int64:
		return n, true
	}
	return 0, false
}

// validateCI checks the block against the rest of the file, and takes the app's
// address from the mocks block when ci does not name one.
func validateCI(cfg *AgntConfig) error {
	c := cfg.CI
	if c == nil {
		return nil
	}
	for _, s := range c.Scripts {
		if cfg.Scripts[s] == nil {
			return fmt.Errorf("ci.scripts: %q must name a declared script", s)
		}
	}
	mocked := ""
	if cfg.Mocks.IsEnabled() {
		mocked = strings.TrimRight(cfg.Mocks.App, "/")
	}
	if c.App == "" {
		c.App = mocked
	}
	switch {
	case c.App == "":
		return fmt.Errorf("ci needs the app's address: set ci.app or mocks.app")
	case len(c.Playbooks) > 0 && mocked == "":
		return fmt.Errorf("ci.playbooks needs a mocks block with an app address")
	case len(c.Playbooks) > 0 && c.App != mocked:
		// Playbooks act on mocks.app: ci would wait for one app and test another.
		return fmt.Errorf("ci.app (%s) and mocks.app (%s) must be the same", redactURL(c.App), redactURL(mocked))
	}
	return checkLoopbackURL("ci.app", c.App, false)
}
