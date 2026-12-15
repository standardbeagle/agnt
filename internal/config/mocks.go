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
}

// MockServiceConfig is one mocked service.
type MockServiceConfig struct {
	// Port pins the mock's port on 127.0.0.1. 0 (default) picks a free one;
	// scripts agnt starts are told it in their environment.
	Port int `kdl:"port"`

	// Webhook is where the mock sends the service's events. Loopback only.
	Webhook string `kdl:"webhook"`

	// File is a mock the project describes itself, relative to the project.
	File string `kdl:"file"`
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
	check := func(key, raw string) error {
		if raw == "" {
			return nil
		}
		u, err := url.Parse(raw)
		if err != nil || u.Scheme != "http" && u.Scheme != "https" || u.User != nil {
			return fmt.Errorf("mocks.%s must be an http:// address (got %q)", key, raw)
		}
		if h := u.Hostname(); h != "localhost" && !net.ParseIP(h).IsLoopback() {
			return fmt.Errorf("mocks.%s must be on this machine, such as http://localhost:3000 (got %q)", key, raw)
		}
		return nil
	}
	if err := check("app", m.App); err != nil {
		return err
	}
	for _, n := range slices.Sorted(maps.Keys(m.Services)) {
		if s := m.Services[n]; s != nil {
			if err := check("services."+n+".webhook", s.Webhook); err != nil {
				return err
			}
		}
	}
	return nil
}
