package config

import (
	"fmt"
	"net"
	"net/url"
	"strings"
)

// OutboxConfig is the `outbox` block of .agnt.kdl: agnt catches the email and
// notifications the project sends and shows them in the proxy panel. Nothing
// is delivered. Declaring the block turns it on.
//
//	outbox {
//	    smtp-port 1025
//	    production-url "https://app.example.com"  // check links as production mail
//	    check-external-links true                 // let the link check reach other sites
//	    spamc "/usr/bin/spamc"                    // or "off"; default: spamc on PATH
//	    spamd "127.0.0.1:783"                     // loopback only
//	}
//
// Consumer: internal/daemon/outbox.go (applyOutbox).
type OutboxConfig struct {
	// Enabled false keeps the block but turns the outbox off.
	Enabled *bool `kdl:"enabled"`

	// SMTPPort pins the mail catcher's port on 127.0.0.1. 0 (default) picks a
	// free one: scripts agnt starts are told it in their environment. Pin it
	// for an app whose mail settings are in a file.
	SMTPPort int `kdl:"smtp-port"`

	// Notifications false leaves the page's Notification API untouched, so
	// browser notifications are not recorded.
	Notifications *bool `kdl:"notifications"`

	// ProductionURL is the origin the project's mail links to in production.
	// When set, the outbox's link check treats a link to a development
	// address as an error and checks links to this origin against the app
	// through the dev proxy.
	ProductionURL string `kdl:"production-url"`

	// CheckExternalLinks lets the link check request links to other sites
	// (HEAD only). Off by default: the check reaches only the project's app
	// and mocks unless the operator turns this on.
	CheckExternalLinks *bool `kdl:"check-external-links"`

	// Spamc is the SpamAssassin client the spam check runs: empty looks for
	// spamc on PATH, "off" turns the check off.
	Spamc string `kdl:"spamc"`

	// Spamd is spamd's loopback host:port, when it is not spamc's default.
	Spamd string `kdl:"spamd"`
}

// ChecksExternalLinks reports whether the link check may reach other sites.
func (o *OutboxConfig) ChecksExternalLinks() bool {
	return o.IsEnabled() && o.CheckExternalLinks != nil && *o.CheckExternalLinks
}

// validateOutbox checks the outbox block at parse time.
func validateOutbox(o *OutboxConfig) error {
	if o == nil {
		return nil
	}
	if o.ProductionURL != "" {
		u, err := url.Parse(o.ProductionURL)
		if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
			return fmt.Errorf("outbox: production-url %q must be an http or https address with a host, such as \"https://app.example.com\"", o.ProductionURL)
		}
	}
	if o.Spamd != "" {
		host, port, err := net.SplitHostPort(o.Spamd)
		ip := net.ParseIP(host)
		if err != nil || port == "" || !(strings.EqualFold(host, "localhost") || (ip != nil && ip.IsLoopback())) {
			return fmt.Errorf("outbox: spamd %q must be a loopback host:port such as \"127.0.0.1:783\"; agnt sends messages to no other machine", o.Spamd)
		}
	}
	if strings.ContainsAny(o.Spamc, "\x00\n") {
		return fmt.Errorf("outbox: spamc must be a program name or path")
	}
	return nil
}

// IsEnabled reports whether the outbox is on. No block means off.
func (o *OutboxConfig) IsEnabled() bool {
	return o != nil && (o.Enabled == nil || *o.Enabled)
}

// RecordsNotifications reports whether browser notifications are recorded.
func (o *OutboxConfig) RecordsNotifications() bool {
	return o.IsEnabled() && (o.Notifications == nil || *o.Notifications)
}
