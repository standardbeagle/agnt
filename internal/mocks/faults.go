package mocks

import (
	"fmt"
	"regexp"
	"strings"

	"github.com/standardbeagle/agnt/internal/proxy"
)

// Fault is a failure the mocks tool installs on one service until it is
// cleared, the mocks are reset or a playbook runs. It is a chaos rule limited
// to the kinds a mock can act out on its own listener.
type Fault struct {
	ID string `json:"id"`
	// Type is http_error, latency, packet_loss or lost_response.
	Type string `json:"type"`
	// Path is a regular expression matched against the request path; empty
	// matches every path.
	Path string `json:"path,omitempty"`
	// Methods limits the fault to these HTTP methods; empty is all.
	Methods []string `json:"methods,omitempty"`
	// Probability is the chance a matching request is hit, 0 < p <= 1
	// (0 means 1).
	Probability float64 `json:"probability,omitempty"`
	// MaxHits stops the fault after this many requests (0 = no limit).
	MaxHits int64 `json:"max_hits,omitempty"`
	// Status is the code an http_error fault answers with, one picked per
	// request when there are several. The provider's own error body is used.
	Status []int `json:"status,omitempty"`
	// Message replaces the error body's message for http_error.
	Message string `json:"message,omitempty"`
	// LatencyMs delays a latency fault's answer.
	LatencyMs int `json:"latency_ms,omitempty"`
	// Applied counts the requests the fault has hit.
	Applied int64 `json:"applied"`
}

// FaultTypes are the kinds AddFault accepts.
var FaultTypes = []string{string(proxy.ChaosHTTPError), string(proxy.ChaosLatency), string(proxy.ChaosPacketLoss), string(proxy.ChaosLostResponse)}

const maxFaults = 20

// AddFault installs f on a service. It is Pro: failure modes on a mock are
// part of agnt Pro, like the playbooks. While a playbook runs it owns the
// faults, so none can be added.
func (s *Set) AddFault(service string, f Fault) (Fault, error) {
	if !s.advanced() {
		return Fault{}, fmt.Errorf("injecting faults into a mock is part of agnt Pro (%s); `agnt license status` shows what is installed", PlaybookCapability)
	}
	srv := s.servers[service]
	if srv == nil {
		return Fault{}, fmt.Errorf("%q is not in the mocks block of .agnt.kdl. There are: %s", service, strings.Join(s.order, ", "))
	}
	if name := s.State().Running; name != "" {
		return Fault{}, fmt.Errorf("the playbook %s is running and sets its own faults; wait for its report", name)
	}
	rule := &proxy.ChaosRule{Type: proxy.ChaosType(f.Type), Enabled: true, URLPattern: f.Path, MaxHits: f.MaxHits, Probability: f.Probability}
	switch rule.Type {
	case proxy.ChaosHTTPError:
		if len(f.Status) == 0 {
			return Fault{}, fmt.Errorf("an http_error fault needs status, such as [500] or [429, 503]")
		}
		for _, c := range f.Status {
			if c < 400 || c > 599 {
				return Fault{}, fmt.Errorf("status %d is not an error status (400-599)", c)
			}
		}
		rule.ErrorCodes, rule.ErrorMessage = f.Status, f.Message
	case proxy.ChaosLatency:
		if f.LatencyMs <= 0 || f.LatencyMs > maxDelayMS {
			return Fault{}, fmt.Errorf("a latency fault needs latency_ms between 1 and %d", maxDelayMS)
		}
		rule.MinLatencyMs, rule.MaxLatencyMs = f.LatencyMs, f.LatencyMs
	case proxy.ChaosPacketLoss, proxy.ChaosLostResponse:
	default:
		return Fault{}, fmt.Errorf("fault type %q is not one a mock can act out; use one of %s", f.Type, strings.Join(FaultTypes, ", "))
	}
	if f.Probability < 0 || f.Probability > 1 {
		return Fault{}, fmt.Errorf("probability must be between 0 and 1")
	}
	if f.MaxHits < 0 {
		return Fault{}, fmt.Errorf("max_hits must not be negative")
	}
	if f.Path != "" {
		if _, err := regexp.Compile(f.Path); err != nil {
			return Fault{}, fmt.Errorf("path is not a regular expression: %v", err)
		}
	}
	for _, m := range f.Methods {
		rule.Methods = append(rule.Methods, strings.ToUpper(m))
	}
	srv.mu.Lock()
	defer srv.mu.Unlock()
	if len(srv.faults.Snapshot().Rules) >= maxFaults {
		return Fault{}, fmt.Errorf("%s already has %d faults; clear them first", service, maxFaults)
	}
	srv.faultSeq++
	rule.ID = fmt.Sprintf("fault-%d", srv.faultSeq)
	if err := srv.faults.AddRule(rule); err != nil {
		return Fault{}, err
	}
	srv.faults.Enable()
	s.changed()
	return faultOf(rule, 0), nil
}

// ClearFaults removes the faults the tool installed on a service, or on every
// service when service is empty.
func (s *Set) ClearFaults(service string) error {
	if service != "" && s.servers[service] == nil {
		return fmt.Errorf("%q is not in the mocks block of .agnt.kdl. There are: %s", service, strings.Join(s.order, ", "))
	}
	if name := s.State().Running; name != "" {
		return fmt.Errorf("the playbook %s is running and sets its own faults; wait for its report", name)
	}
	for _, n := range s.order {
		if service == "" || n == service {
			s.servers[n].faults.Clear()
		}
	}
	s.changed()
	return nil
}

// Faults lists each service's faults with how often each has hit.
func (s *Set) Faults() map[string][]Fault {
	out := map[string][]Fault{}
	for _, n := range s.order {
		snap := s.servers[n].faults.Snapshot()
		if !snap.Enabled {
			continue
		}
		for _, r := range snap.Rules {
			out[n] = append(out[n], faultOf(r.ChaosRule, r.Applied))
		}
	}
	return out
}

func faultOf(r *proxy.ChaosRule, applied int64) Fault {
	f := Fault{ID: r.ID, Type: string(r.Type), Path: r.URLPattern, Methods: r.Methods, Probability: r.Probability, MaxHits: r.MaxHits,
		Status: r.ErrorCodes, Message: r.ErrorMessage, Applied: applied}
	if r.Type == proxy.ChaosLatency {
		f.LatencyMs = r.MinLatencyMs
	}
	return f
}
