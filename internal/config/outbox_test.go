package config

import (
	"strings"
	"testing"
)

func TestOutboxConfig(t *testing.T) {
	cases := []struct {
		name, kdl         string
		on, notifications bool
		port              int
		wantErr           string
	}{
		{name: "absent is off", kdl: "scripts {\n}"},
		{name: "an empty block is on", kdl: "outbox {\n}", on: true, notifications: true},
		{name: "enabled false", kdl: "outbox {\n enabled false\n smtp-port 1025\n}", port: 1025},
		{name: "port and notifications", kdl: "outbox {\n smtp-port 1025\n notifications false\n}", on: true, port: 1025},
		{name: "port out of range", kdl: "outbox {\n smtp-port 70000\n}", wantErr: "smtp-port"},
		{name: "negative port", kdl: "outbox {\n smtp-port -1\n}", wantErr: "smtp-port"},
		{name: "port is not a number", kdl: "outbox {\n smtp-port \"mail\"\n}", wantErr: "smtp-port"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			cfg, err := ParseAgntConfig(tc.kdl)
			if tc.wantErr != "" {
				if err == nil || !strings.Contains(err.Error(), tc.wantErr) {
					t.Fatalf("err = %v, want one naming %s", err, tc.wantErr)
				}
				return
			}
			if err != nil {
				t.Fatal(err)
			}
			if cfg.Outbox.IsEnabled() != tc.on || cfg.Outbox.RecordsNotifications() != tc.notifications {
				t.Errorf("on = %v, notifications = %v", cfg.Outbox.IsEnabled(), cfg.Outbox.RecordsNotifications())
			}
			if cfg.Outbox != nil && cfg.Outbox.SMTPPort != tc.port {
				t.Errorf("port = %d, want %d", cfg.Outbox.SMTPPort, tc.port)
			}
			if len(cfg.Warnings) != 0 {
				t.Errorf("warnings: %v", cfg.Warnings)
			}
		})
	}
}

func TestOutboxCheckSettings(t *testing.T) {
	cfg, err := ParseAgntConfig("outbox {\n production-url \"https://app.example.com\"\n check-external-links true\n spamc \"off\"\n spamd \"127.0.0.1:7830\"\n}")
	if err != nil {
		t.Fatal(err)
	}
	o := cfg.Outbox
	if o.ProductionURL != "https://app.example.com" || !o.ChecksExternalLinks() || o.Spamc != "off" || o.Spamd != "127.0.0.1:7830" {
		t.Errorf("settings not read: %+v", o)
	}
	if len(cfg.Warnings) != 0 {
		t.Errorf("warnings: %v", cfg.Warnings)
	}
	if def, _ := ParseAgntConfig("outbox {\n}"); def.Outbox.ChecksExternalLinks() {
		t.Error("the link check reaches other sites only when turned on")
	}
	for kdl, want := range map[string]string{
		"outbox {\n production-url \"app.example.com\"\n}":   "production-url",
		"outbox {\n production-url \"ftp://example.com\"\n}": "production-url",
		"outbox {\n spamd \"spam.example.com:783\"\n}":       "loopback",
		"outbox {\n spamd \"10.0.0.2:783\"\n}":               "loopback",
		"outbox {\n spamd \"127.0.0.1\"\n}":                  "spamd",
	} {
		if _, err := ParseAgntConfig(kdl); err == nil || !strings.Contains(err.Error(), want) {
			t.Errorf("%q: err = %v, want one naming %s", kdl, err, want)
		}
	}
}
