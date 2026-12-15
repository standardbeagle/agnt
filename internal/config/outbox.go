package config

// OutboxConfig is the `outbox` block of .agnt.kdl: agnt catches the email and
// notifications the project sends and shows them in the proxy panel. Nothing
// is delivered. Declaring the block turns it on.
//
//	outbox {
//	    smtp-port 1025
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
}

// IsEnabled reports whether the outbox is on. No block means off.
func (o *OutboxConfig) IsEnabled() bool {
	return o != nil && (o.Enabled == nil || *o.Enabled)
}

// RecordsNotifications reports whether browser notifications are recorded.
func (o *OutboxConfig) RecordsNotifications() bool {
	return o.IsEnabled() && (o.Notifications == nil || *o.Notifications)
}
