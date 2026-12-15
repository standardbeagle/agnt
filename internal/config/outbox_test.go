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
