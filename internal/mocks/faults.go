package mocks

import (
	"fmt"
	"regexp"
	"slices"
	"strings"

	"github.com/standardbeagle/agnt/internal/proxy"
)

// FaultSpec is a failure to install on one service: what the mocks tool takes.
// It is a chaos rule limited to the kinds a mock can act out on its own
// listener. On one request they act in a fixed order (see Server.answer):
// packet_loss, else http_error, else the work is done and lost_response loses
// the answer; latency delays whatever answer there is, after the work.
type FaultSpec struct {
	// Type is http_error, latency, packet_loss or lost_response.
	Type string `json:"type"`
	// Path is a regular expression matched against the request path; empty
	// matches every path.
	Path string `json:"path,omitempty"`
	// Methods limits the fault to these HTTP methods; empty is all.
	Methods []string `json:"methods,omitempty"`
	// Probability is the chance a matching request is hit, 0 < p <= 1;
	// 0 or omitted means every matching request.
	Probability float64 `json:"probability,omitempty"`
	// MaxHits stops the fault after this many requests (0 = no limit).
	MaxHits int64 `json:"max_hits,omitempty"`
	// Status is the code an http_error fault answers with, one picked per
	// request when there are several. The provider's own error body is used.
	Status []int `json:"status,omitempty"`
	// Message replaces the error body's message for http_error.
	Message string `json:"message,omitempty"`
	// LatencyMs is how long a latency fault holds the answer. The mock does
	// the work first, so a caller that gives up waiting finds it done, as with
	// a slow provider.
	LatencyMs int `json:"latency_ms,omitempty"`
}

// Fault is an installed fault: its spec, its id and how often it has acted.
type Fault struct {
	ID string `json:"id"`
	FaultSpec
	// Applied counts the requests the fault has acted on.
	Applied int64 `json:"applied"`
	// Warning says when the path and methods match none of the service's
	// operations, so the fault would never act (a typo in the path).
	Warning string `json:"warning,omitempty"`
}

// FaultTypes are the kinds AddFault accepts.
var FaultTypes = []string{string(proxy.ChaosHTTPError), string(proxy.ChaosLatency), string(proxy.ChaosPacketLoss), string(proxy.ChaosLostResponse)}

const (
	maxFaults = 20
	// maxFaultPath bounds a fault's path pattern.
	maxFaultPath = 512
)

var faultMethods = []string{"GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"}

// AddFault installs f on a service. It is Pro: failure modes on a mock are
// part of agnt Pro, like the playbooks. While a playbook runs it owns the
// faults, so none can be added.
func (s *Set) AddFault(service string, f FaultSpec) (Fault, error) {
	return s.addFault("", service, f)
}

// LeasedAddFault requires a current crawl lease, even when the set is idle.
func (s *Set) LeasedAddFault(owner, service string, f FaultSpec) (Fault, error) {
	if owner == "" {
		return Fault{}, errMissingOwner
	}
	return s.addFault(owner, service, f)
}

func (s *Set) addFault(owner, service string, f FaultSpec) (Fault, error) {
	if err := s.beginMutation(owner); err != nil {
		return Fault{}, err
	}
	defer s.leaseMu.RUnlock()
	if !s.advanced() {
		return Fault{}, fmt.Errorf("injecting faults into a mock is part of agnt Pro (%s); `agnt license status` shows what is installed", PlaybookCapability)
	}
	srv := s.servers[service]
	if srv == nil {
		return Fault{}, fmt.Errorf("%q is not in the mocks block of .agnt.kdl. There are: %s", service, strings.Join(s.order, ", "))
	}
	s.faultMu.Lock()
	defer s.faultMu.Unlock()
	if name := s.State().Running; name != "" {
		return Fault{}, fmt.Errorf("the playbook %s is running and sets its own faults; wait for its report", name)
	}
	rule, err := faultRule(f)
	if err != nil {
		return Fault{}, err
	}
	srv.mu.Lock()
	if len(srv.faults.Snapshot().Rules) >= maxFaults {
		srv.mu.Unlock()
		return Fault{}, fmt.Errorf("%s already has %d faults; clear them first", service, maxFaults)
	}
	// Ids are numbered across the set, so one names one fault whatever the
	// service: clear with an id and no service removes exactly that one.
	rule.ID = fmt.Sprintf("fault-%d", s.faultSeq.Add(1))
	err = srv.faults.AddRule(rule)
	if err == nil {
		srv.faults.Enable()
	}
	srv.mu.Unlock()
	if err != nil {
		return Fault{}, err
	}
	// Outside srv.mu: OnChange reads the mocks' state back.
	s.changed()
	out := faultOf(rule, 0)
	srv.mu.Lock()
	ops := srv.prov.Ops()
	srv.mu.Unlock()
	if !reachesAnOp(ops, f.Path, rule.Methods) {
		out.Warning = "no operation this mock serves matched this path and these methods when their {parameters} were filled with sample ids, so the fault may never act; check the path (a regular expression on the request path, without the query string). If it is right, ignore this"
		s.faultWarnings.Store(rule.ID, out.Warning)
	}
	return out, nil
}

// faultRule checks a fault and turns it into the engine's rule. A field the
// type does not use is refused, not ignored.
func faultRule(f FaultSpec) (*proxy.ChaosRule, error) {
	rule := &proxy.ChaosRule{Type: proxy.ChaosType(f.Type), Enabled: true, URLPattern: f.Path, MaxHits: f.MaxHits, Probability: f.Probability}
	switch rule.Type {
	case proxy.ChaosHTTPError:
		if len(f.Status) == 0 {
			return nil, fmt.Errorf("an http_error fault needs status, such as [500] or [429, 503]")
		}
		for _, c := range f.Status {
			if c < 400 || c > 599 {
				return nil, fmt.Errorf("status %d is not an error status (400-599)", c)
			}
		}
		rule.ErrorCodes, rule.ErrorMessage = f.Status, f.Message
	case proxy.ChaosLatency:
		if f.LatencyMs <= 0 || f.LatencyMs > maxDelayMS {
			return nil, fmt.Errorf("a latency fault needs latency_ms between 1 and %d", maxDelayMS)
		}
		rule.MinLatencyMs, rule.MaxLatencyMs = f.LatencyMs, f.LatencyMs
	case proxy.ChaosPacketLoss, proxy.ChaosLostResponse:
	default:
		return nil, fmt.Errorf("fault type %q is not one a mock can act out; use one of %s", f.Type, strings.Join(FaultTypes, ", "))
	}
	// A field the type does not use is refused, not ignored: the caller meant
	// something the fault would not do.
	if rule.Type != proxy.ChaosHTTPError && (len(f.Status) > 0 || f.Message != "") {
		return nil, fmt.Errorf("status and message apply only to an http_error fault, not %s", f.Type)
	}
	if rule.Type != proxy.ChaosLatency && f.LatencyMs != 0 {
		return nil, fmt.Errorf("latency_ms applies only to a latency fault, not %s; add a latency fault beside it to slow it down", f.Type)
	}
	if f.Probability < 0 || f.Probability > 1 {
		return nil, fmt.Errorf("probability must be between 0 and 1")
	}
	if f.MaxHits < 0 {
		return nil, fmt.Errorf("max_hits must not be negative")
	}
	if len(f.Message) > 500 || len(f.Status) > 10 || len(f.Methods) > len(faultMethods) {
		return nil, fmt.Errorf("message is at most 500 characters, status at most 10 codes, methods at most %d", len(faultMethods))
	}
	if len(f.Path) > maxFaultPath {
		return nil, fmt.Errorf("path is over %d characters", maxFaultPath)
	}
	if f.Path != "" {
		if _, err := regexp.Compile(f.Path); err != nil {
			return nil, fmt.Errorf("path is not a regular expression: %v", err)
		}
	}
	for _, m := range f.Methods {
		m = strings.ToUpper(m)
		if !slices.Contains(faultMethods, m) {
			return nil, fmt.Errorf("method %q is not one of %s", clip(m, 20), strings.Join(faultMethods, ", "))
		}
		rule.Methods = append(rule.Methods, m)
	}
	return rule, nil
}

// forRoute is a route's fault (custom mock files): it acts on the route's
// method and path, its :params matching any one segment.
func (f FaultSpec) forRoute(method, path string) FaultSpec {
	segs := strings.Split(path, "/")
	for i, s := range segs {
		if routeParam(s) {
			segs[i] = "[^/]+"
		} else {
			segs[i] = regexp.QuoteMeta(s)
		}
	}
	f.Path, f.Methods = "^"+strings.Join(segs, "/")+"$", []string{method}
	return f
}

// reachesAnOp reports whether a fault's path and methods match one of the
// service's operations, with each {param} in an operation's path filled in.
// It is a hint: a miss is a warning, never a refusal.
func reachesAnOp(ops []Op, path string, methods []string) bool {
	re, err := regexp.Compile(path)
	if err != nil {
		return false
	}
	param := regexp.MustCompile(`\{[^}]*\}`)
	for _, op := range ops {
		if op.Own || (len(methods) > 0 && !slices.Contains(methods, op.Method)) {
			continue // an agnt page (Own) is answered before faults are read
		}
		// A path parameter is filled with a few shapes of id; a regular
		// expression that takes none of them likely matches no real request.
		for _, id := range []string{"1", "x", "x1", "pi_1A2b", "3fa85f64-5717-4562-b3fc-2c963f66afa6"} {
			if re.MatchString(param.ReplaceAllString(op.Path, id)) {
				return true
			}
		}
	}
	return false
}

// ClearFaults removes the faults the tool installed on a service, or on every
// service when service is empty. With an id it removes only that fault.
func (s *Set) ClearFaults(service, id string) error {
	if err := s.beginMutation(""); err != nil {
		return err
	}
	defer s.leaseMu.RUnlock()
	if service != "" && s.servers[service] == nil {
		return fmt.Errorf("%q is not in the mocks block of .agnt.kdl. There are: %s", service, strings.Join(s.order, ", "))
	}
	s.faultMu.Lock()
	defer s.faultMu.Unlock()
	if name := s.State().Running; name != "" {
		return fmt.Errorf("the playbook %s is running and sets its own faults; wait for its report", name)
	}
	if strings.HasPrefix(id, routeFaultPrefix) {
		return fmt.Errorf("%s is declared on a route in the mock's file; remove it there", clip(id, 40))
	}
	found := false
	for _, n := range s.order {
		if service != "" && n != service {
			continue
		}
		srv := s.servers[n]
		srv.mu.Lock()
		if id == "" {
			// File faults stay installed with their current hit counts.
			for _, r := range srv.faults.Snapshot().Rules {
				if !strings.HasPrefix(r.ID, routeFaultPrefix) {
					srv.faults.RemoveRule(r.ID)
					s.faultWarnings.Delete(r.ID)
				}
			}
		} else if srv.faults.RemoveRule(id) {
			s.faultWarnings.Delete(id)
			found = true
		}
		srv.mu.Unlock()
	}
	if id != "" && !found {
		return fmt.Errorf("there is no fault %q; status lists the faults", clip(id, 40))
	}
	s.changed()
	return nil
}

// Faults lists each service's faults with how often each has hit.
func (s *Set) Faults() map[string][]Fault {
	out := map[string][]Fault{}
	for _, n := range s.order {
		srv := s.servers[n]
		srv.mu.Lock()
		snap := srv.faults.Snapshot()
		srv.mu.Unlock()
		if !snap.Enabled {
			continue
		}
		for _, r := range snap.Rules {
			f := faultOf(r.ChaosRule, r.Applied)
			if w, ok := s.faultWarnings.Load(f.ID); ok {
				f.Warning = w.(string)
			}
			out[n] = append(out[n], f)
		}
	}
	return out
}

func faultOf(r *proxy.ChaosRule, applied int64) Fault {
	f := Fault{ID: r.ID, FaultSpec: FaultSpec{Type: string(r.Type), Path: r.URLPattern, Methods: r.Methods, Probability: r.Probability, MaxHits: r.MaxHits,
		Status: r.ErrorCodes, Message: r.ErrorMessage}, Applied: applied}
	if r.Type == proxy.ChaosLatency {
		f.LatencyMs = r.MinLatencyMs
	}
	return f
}
