package config

import (
	"fmt"
	"maps"
	"net"
	"net/url"
	"reflect"
	"slices"
)

// MocksConfig is the `mocks` block of .agnt.kdl: loopback stand-ins for the
// external services the project uses. Declaring the block turns it on.
//
//	mocks {
//	    app "http://localhost:3000"
//	    services {
//	        stripe {
//	            webhook "http://localhost:3000/api/webhooks/stripe"
//	        }
//	        resend
//	        inventory {
//	            file ".agnt/mocks/inventory.json"
//	        }
//	    }
//	    dotnet
//	}
//
// Consumer: internal/daemon/mocks.go (applyMocks).
type MocksConfig struct {
	// Enabled false keeps the block but turns the mocks off.
	Enabled *bool `kdl:"enabled"`

	// App is the dev app's own address. Playbooks act as its customer.
	App string `kdl:"app"`

	// Services are the mocks to run: one agnt ships, by its name, or the
	// project's own, with a file.
	Services map[string]*MockServiceConfig `kdl:"services"`

	// Dotnet lets the .NET apps agnt starts connect, so that their injected
	// services can be mocked. Without the node they are told nothing of agnt.
	Dotnet *MocksDotnetConfig `kdl:"dotnet"`
}

// MocksDotnetConfig is the `dotnet` node of the mocks block. Writing it is what
// turns it on; it has no settings yet.
type MocksDotnetConfig struct{}

// MockServiceConfig is one mocked service.
type MockServiceConfig struct {
	// Port pins the mock's port on 127.0.0.1. 0 (default) picks a free one;
	// scripts agnt starts are told it in their environment.
	Port int `kdl:"port"`

	// Webhook is where the mock sends the service's events. Loopback only.
	// It may carry basic-auth credentials (http://user:pass@localhost/...),
	// sent as the Authorization header and never shown.
	Webhook string `kdl:"webhook"`

	// Events limits the webhook to these event types (Postmark: Delivery,
	// Bounce, SpamComplaint, Open, Click, SubscriptionChange; Stripe:
	// payment_intent.succeeded, ...), compared without case. Empty sends
	// every event.
	Events []string `kdl:"events"`

	// File is a mock the project describes itself, relative to the project.
	File string `kdl:"file"`

	// Token is the credential the app must send, for a service that takes a
	// whole token (Postmark's server token). Without it the mock cannot know
	// which token is right, and accepts any of the right shape. It is the
	// app's dev setting, so any value both agree on works; a live token does
	// not belong here.
	Token string `kdl:"token"`

	// Senders are the confirmed From addresses, or "@domain" for a whole
	// domain, for a service that refuses an unconfirmed sender (Postmark's
	// sender signatures). Empty accepts any From.
	Senders []string `kdl:"senders"`

	// Streams are message streams the app sends on besides the service's own
	// (Postmark: outbound, broadcast).
	Streams []string `kdl:"streams"`
}

// IsEnabled reports whether the mocks are on. No block means off.
func (m *MocksConfig) IsEnabled() bool {
	return m != nil && (m.Enabled == nil || *m.Enabled)
}

// Equal reports whether two blocks ask for the same mocks.
func (m *MocksConfig) Equal(o *MocksConfig) bool { return reflect.DeepEqual(m, o) }

func validateMocks(m *MocksConfig) error {
	if m == nil {
		return nil
	}
	if err := checkLoopbackURL("mocks.app", m.App, false); err != nil {
		return err
	}
	for _, n := range slices.Sorted(maps.Keys(m.Services)) {
		if s := m.Services[n]; s != nil {
			// A webhook may carry basic-auth credentials: a receiver can check
			// them, as a Postmark webhook's settings allow.
			if err := checkLoopbackURL("mocks.services."+n+".webhook", s.Webhook, true); err != nil {
				return err
			}
		}
	}
	return nil
}

// checkLoopbackURL accepts an empty raw or an HTTP address on this machine.
func checkLoopbackURL(key, raw string, userinfo bool) error {
	if raw == "" {
		return nil
	}
	u, err := url.Parse(raw)
	if err != nil || u.Scheme != "http" && u.Scheme != "https" || u.User != nil && !userinfo {
		return fmt.Errorf("%s must be an http:// address (got %q)", key, redactURL(raw))
	}
	if h := u.Hostname(); h != "localhost" && !net.ParseIP(h).IsLoopback() {
		return fmt.Errorf("%s must be on this machine, such as http://localhost:3000 (got %q)", key, redactURL(raw))
	}
	return nil
}

// redactURL hides a password in a URL quoted in an error.
func redactURL(raw string) string {
	if u, err := url.Parse(raw); err == nil {
		return u.Redacted()
	}
	return raw
}
