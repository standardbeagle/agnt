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
		"mocks {\n app \"https://shop.example.com\"\n}":                                  "mocks.app",
		"mocks {\n services {\n stripe {\n webhook \"http://10.0.0.1/\"\n}\n}\n}":        "stripe.webhook",
		"mocks {\n services {\n stripe {\n port 70000\n}\n}\n}":                          "stripe.port",
		"mocks {\n services {\n stripe {\n port \"mail\"\n}\n}\n}":                       "stripe.port",
		"mocks {\n services {\n stripe {\n webhook \"http://u:p@example.com/\"\n}\n}\n}": "stripe.webhook",
		"mocks {\n app \"http://u:p@localhost:3000\"\n}\n":                               "mocks.app",
	} {
		if _, err := ParseAgntConfig(kdl); err == nil || !strings.Contains(err.Error(), want) {
			t.Errorf("%s: %v", kdl, err)
		}
	}
	// A loopback webhook may carry basic-auth credentials; the events list
	// names what it subscribes to.
	auth, err := ParseAgntConfig("mocks {\n services {\n postmark {\n webhook \"http://hooks:s3cret@127.0.0.1:3000/hooks/postmark\"\n events \"Bounce\" \"SpamComplaint\"\n}\n}\n}")
	if err != nil {
		t.Fatal(err)
	}
	if s := auth.Mocks.Services["postmark"]; s.Webhook != "http://hooks:s3cret@127.0.0.1:3000/hooks/postmark" || strings.Join(s.Events, ",") != "Bounce,SpamComplaint" {
		t.Errorf("%+v", s)
	}
	// A declared token is what the Postmark mock checks the app's against.
	tok, err := ParseAgntConfig("mocks {\n services {\n postmark {\n token \"0b1f3b1e-6c9a-4d2e-9a43-1d5f0e7c2a8f\"\n}\n}\n}")
	if err != nil || tok.Mocks.Services["postmark"].Token != "0b1f3b1e-6c9a-4d2e-9a43-1d5f0e7c2a8f" {
		t.Errorf("token: %+v %v", tok.Mocks.Services["postmark"], err)
	}
	off, err := ParseAgntConfig("mocks {\n enabled false\n}")
	if err != nil || off.Mocks.IsEnabled() {
		t.Error("enabled false is on", err)
	}
	if none, _ := ParseAgntConfig("scripts {\n}"); none.Mocks.IsEnabled() {
		t.Error("no block is on")
	}
}

// Writing the node is what turns it on, with or without an empty block.
func TestMocksConfig_Dotnet(t *testing.T) {
	for kdl, want := range map[string]bool{
		"mocks {\n dotnet\n}":                 true,
		"mocks {\n dotnet {\n}\n}":            true,
		"mocks {\n services {\n stripe\n}\n}": false,
	} {
		cfg, err := ParseAgntConfig(kdl)
		if err != nil || (cfg.Mocks.Dotnet != nil) != want {
			t.Errorf("%q: dotnet %+v, want set %v; %v", kdl, cfg.Mocks, want, err)
		}
	}
	if _, err := ParseAgntConfig("mocks {\n dotnet {\n file \"x.json\"\n}\n}"); err == nil {
		t.Error("a setting nothing reads was accepted")
	}
}
