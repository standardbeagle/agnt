package config

import (
	"strings"
	"testing"
)

func TestBeagleTermConfig_Defaults(t *testing.T) {
	var c *BeagleTermConfig // block absent
	if c.Mode() != "auto" || !c.BrowserPanelEnabled() || !c.ActivityEnabled() || !c.NotifyEnabled() ||
		c.MailboxAddress() != "" || c.ProcessPanesEnabled() {
		t.Fatalf("absent block must mean: auto, panel/activity/notify on, no mailbox, no panes")
	}
}

func TestBeagleTermConfig_Parses(t *testing.T) {
	cfg, err := ParseAgntConfig(`beagleterm {
    enabled false
    browser-panel false
    activity false
    notify false
    mailbox "%3"
    process-panes true
}
`)
	if err != nil {
		t.Fatal(err)
	}
	c := cfg.BeagleTerm
	if c.Mode() != "off" || c.BrowserPanelEnabled() || c.ActivityEnabled() || c.NotifyEnabled() ||
		c.MailboxAddress() != "%3" || !c.ProcessPanesEnabled() {
		t.Fatalf("non-default values not honoured: %+v", c)
	}
	on, err := ParseAgntConfig("beagleterm {\n    enabled true\n}\n")
	if err != nil || on.BeagleTerm.Mode() != "on" {
		t.Fatalf("enabled true: mode %q err %v", on.BeagleTerm.Mode(), err)
	}
}

func TestBeagleTermConfig_RejectsBadInput(t *testing.T) {
	for name, kdl := range map[string]string{
		"unknown key":   "beagleterm {\n    bogus true\n}\n",
		"flag mailbox":  "beagleterm {\n    mailbox \"--typed\"\n}\n",
		"multi mailbox": "beagleterm {\n    mailbox \"a\\nb\"\n}\n",
	} {
		t.Run(name, func(t *testing.T) {
			if _, err := ParseAgntConfig(kdl); err == nil {
				t.Fatalf("expected a parse error for %q", kdl)
			} else if name != "unknown key" && !strings.Contains(err.Error(), "beagleterm") {
				t.Fatalf("error should name the block: %v", err)
			}
		})
	}
}
