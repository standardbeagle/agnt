package config

import (
	"strings"
	"testing"
)

func TestMocksConfig(t *testing.T) {
	cfg, err := ParseAgntConfig(`mocks {
    app "http://localhost:3000"
    services {
        stripe {
            port 12111
            webhook "http://127.0.0.1:3000/hook"
        }
        resend
        stock {
            file ".agnt/mocks/stock.json"
        }
    }
}`)
	if err != nil {
		t.Fatal(err)
	}
	m := cfg.Mocks
	if !m.IsEnabled() || m.App != "http://localhost:3000" || len(m.Services) != 3 || len(cfg.Warnings) != 0 {
		t.Fatalf("%+v %v", m, cfg.Warnings)
	}
	if s := m.Services["stripe"]; s.Port != 12111 || s.Webhook != "http://127.0.0.1:3000/hook" {
		t.Errorf("%+v", s)
	}
	if m.Services["stock"].File != ".agnt/mocks/stock.json" {
		t.Errorf("%+v", m.Services["stock"])
	}
	for kdl, want := range map[string]string{
		"mocks {\n app \"https://shop.example.com\"\n}":                                "mocks.app",
		"mocks {\n services {\n stripe {\n webhook \"http://10.0.0.1/\"\n}\n}\n}":      "stripe.webhook",
		"mocks {\n services {\n stripe {\n port 70000\n}\n}\n}":                        "stripe.port",
		"mocks {\n services {\n stripe {\n port \"mail\"\n}\n}\n}":                     "stripe.port",
		"mocks {\n services {\n stripe {\n webhook \"http://u:p@localhost/\"\n}\n}\n}": "stripe.webhook",
	} {
		if _, err := ParseAgntConfig(kdl); err == nil || !strings.Contains(err.Error(), want) {
			t.Errorf("%s: %v", kdl, err)
		}
	}
	off, err := ParseAgntConfig("mocks {\n enabled false\n}")
	if err != nil || off.Mocks.IsEnabled() {
		t.Error("enabled false is on", err)
	}
	if none, _ := ParseAgntConfig("scripts {\n}"); none.Mocks.IsEnabled() {
		t.Error("no block is on")
	}
}
