package crawlsafe

import (
	"context"
	"fmt"
	"io/fs"
	"net"
	"net/http"
	"net/url"
	"strconv"
	"strings"

	"github.com/standardbeagle/agnt/internal/config"
	"github.com/standardbeagle/agnt/internal/mocks"
)

type Result struct {
	ID       string
	OK       bool
	Status   string
	Evidence string
	Refusal  string
}

func pass(id, evidence string) Result {
	return Result{ID: id, OK: true, Status: "pass", Evidence: evidence}
}
func fail(id, reason string) Result { return Result{ID: id, Status: "fail", Refusal: reason} }
func unverified(id, reason string) Result {
	return Result{ID: id, Status: "unverified", Refusal: reason}
}

type Resolver interface {
	LookupIPAddr(context.Context, string) ([]net.IPAddr, error)
}

// Owner resolves a listener through wrapper processes to its managed ancestor.
type Owner interface {
	Owner(port int) (projectPath, processID string, pid int, ok bool)
}

type Inputs struct {
	Config      *config.AgntConfig
	Approved    bool
	ProxyTarget string
	Resolver    Resolver
	Project     string
	Owner       Owner
	Record      EnvRecord
	FS          fs.FS
	MockURL     func(string) string
	IssuerURL   string
}

// Preflight stops at the first refusal. No canary or reset capability is
// available here. FS is rooted at the project directory.
func Preflight(ctx context.Context, in Inputs) Report {
	r := Report{State: StatePreflight}
	check := func(v Result) bool {
		r.Results = append(r.Results, v)
		if !v.OK {
			r.Transition(Guarded)
		}
		return v.OK
	}
	if !check(B1(in.Config, in.Approved)) {
		return r
	}
	c := in.Config.Crawl
	b2, pins, endpoints := B2(ctx, c, in.ProxyTarget, in.Resolver)
	if !check(b2) {
		return r
	}
	r.Pins = pins
	r.Endpoints = endpoints
	ports := make([]int, len(endpoints))
	for i, ep := range endpoints {
		ports[i] = ep.Port
	}
	b3, ids := backendOwners(in.Project, ports, in.Owner)
	if !check(b3) {
		return r
	}
	records := EnvRecord{}
	for _, id := range ids {
		records[id] = in.Record[id]
		if in.Record[id] == nil {
			check(unverified("B4", "missing launch environment for "+id))
			return r
		}
	}
	files, err := ReadEnvFiles(in.FS)
	if err != nil {
		check(unverified("B4", err.Error()))
		return r
	}
	table := ProviderTable(in.Config)
	if check(B4(c.Providers, table, records, files)) &&
		check(B5(c.Providers, table, in.MockURL, records, files, c.EnvPrecedence)) &&
		check(B6(c, records, files, in.IssuerURL)) {
		r.Transition(Verifying)
	}
	return r
}

func B1(cfg *config.AgntConfig, approved bool) Result {
	if !approved || cfg == nil || cfg.Crawl == nil || !cfg.Crawl.Breakable {
		return fail("B1", "breakable is not declared in the approved .agnt.kdl")
	}
	return pass("B1", "approved breakable declaration")
}

// B2 validates every answer and retains the complete answer set. A hostname shared
// across ports is resolved once. No partial pins escape a refusal.
func B2(ctx context.Context, c *config.CrawlConfig, target string, resolver Resolver) (Result, Pins, []Endpoint) {
	pins := Pins{}
	var endpoints []Endpoint
	for i, raw := range append([]string{target}, c.APIOrigins...) {
		kind := "api-origin"
		if i == 0 {
			kind = "proxy target"
		}
		u, err := url.Parse(raw)
		if err != nil || u.Hostname() == "" || u.Scheme != "http" && u.Scheme != "https" || u.User != nil {
			return fail("B2", "invalid "+kind), nil, nil
		}
		host := strings.ToLower(u.Hostname())
		port := 80
		if u.Scheme == "https" {
			port = 443
		}
		if u.Port() != "" {
			port, err = strconv.Atoi(u.Port())
		}
		if err != nil || port < 1 || port > 65535 || strings.HasSuffix(u.Host, ":") {
			return fail("B2", "invalid port for "+kind+" "+host), nil, nil
		}
		endpoints = append(endpoints, Endpoint{host, port})
		if _, ok := pins[host]; ok {
			continue
		}
		var ips []net.IPAddr
		if ip := net.ParseIP(host); ip != nil {
			ips = []net.IPAddr{{IP: ip}}
		} else if resolver != nil {
			ips, err = resolver.LookupIPAddr(ctx, host)
		}
		if err != nil || len(ips) == 0 {
			return fail("B2", kind+" "+host+" did not resolve"), nil, nil
		}
		seen := map[string]bool{}
		for _, ip := range ips {
			if !ip.IP.IsLoopback() {
				return fail("B2", fmt.Sprintf("%s %s resolves to %s, not loopback", kind, host, ip.String())), nil, nil
			}
			value := ip.IP.String()
			if !seen[value] {
				pins[host] = append(pins[host], value)
				seen[value] = true
			}
		}
	}
	return pass("B2", fmt.Sprint(pins)), pins, endpoints
}

func B3(project string, ports []int, owner Owner) Result {
	result, _ := backendOwners(project, ports, owner)
	return result
}

func backendOwners(project string, ports []int, owner Owner) (Result, []string) {
	var ids []string
	if owner == nil || project == "" || len(ports) == 0 {
		return fail("B3", "missing backend ownership information"), nil
	}
	for _, port := range ports {
		path, id, pid, ok := owner.Owner(port)
		listener := fmt.Sprintf("port %d", port)
		if pid > 0 {
			listener += fmt.Sprintf(" is held by pid %d", pid)
		}
		if id != "" {
			listener += " (managed process " + id + ")"
		}
		if !ok || id == "" {
			if pid == 0 {
				return fail("B3", listener+" has no managed owner; start it with a declared script"), nil
			}
			if id != "" {
				return fail("B3", listener+"; cannot verify a single managed owner for all listeners"), nil
			}
			return fail("B3", fmt.Sprintf("port %d has no managed owner (pid %d); start it with a declared script", port, pid)), nil
		}
		if path != project {
			return fail("B3", listener+", which no script of this project started; start it with a declared script"), nil
		}
		ids = append(ids, id)
	}
	return pass("B3", fmt.Sprintf("project owns ports %v", ports)), ids
}

type Call struct {
	ID      string
	Headers http.Header
}

// B7 compares IDs, not log lengths: the mocks keep a bounded newest-first
// log. A different nonce is evidence of another run, not a missing header.
func B7(c *config.CrawlConfig, nonce string, reset func(), get func(path, nonce string) error, calls func(string) []Call) Result {
	return verifyCanaries(c, nonce, func() error { reset(); return nil }, get, calls)
}

// Verify runs B7 only after successful preflight. A failed leased reset
// prevents all GETs. Environment failures are recorded in the report,
// while invoking Verify in the wrong state is a caller error.
func (r *Report) Verify(c *config.CrawlConfig, nonce string, reset func() error, get func(path, nonce string) error, calls func(string) []Call) error {
	if r.State != Verifying {
		return fmt.Errorf("cannot verify in state %s", r.State)
	}
	result := verifyCanaries(c, nonce, reset, get, calls)
	r.Results = append(r.Results, result)
	if !result.OK {
		return r.Transition(Guarded)
	}
	if err := r.Transition(Breakable); err != nil {
		return err
	}
	for _, name := range c.Providers {
		line := name + " has a documented live key shape"
		if mocks.LiveKeyPattern(name) == nil {
			line = name + " has no documented live key shape. B4 relies on the mock's configured token"
		}
		r.ResidualRisk += "\n" + line
	}
	return nil
}

func verifyCanaries(c *config.CrawlConfig, nonce string, reset func() error, get func(path, nonce string) error, calls func(string) []Call) Result {
	if len(c.Providers) == 0 {
		return pass("B7", "no providers declared")
	}
	if nonce == "" {
		return fail("B7", "missing crawl nonce")
	}
	for _, name := range c.Providers {
		if !strings.HasPrefix(c.Canaries[name], "/") {
			return fail("B7", "missing GET canary for "+name)
		}
	}
	if err := reset(); err != nil {
		return fail("B7", "mock reset failed: "+err.Error())
	}
	var evidence []string
	for _, name := range c.Providers {
		seen := map[string]bool{}
		for _, call := range calls(name) {
			seen[call.ID] = true
		}
		if err := get(c.Canaries[name], nonce); err != nil {
			return fail("B7", fmt.Sprintf("%s canary GET failed: %v", name, err))
		}
		matched, missing := false, false
		for _, call := range calls(name) {
			if seen[call.ID] {
				continue
			}
			switch call.Headers.Get("X-Agnt-Crawl-Run") {
			case nonce:
				matched = true
			case "":
				missing = true
			}
		}
		switch {
		case matched:
			evidence = append(evidence, name+" attribution: verified")
		case missing:
			evidence = append(evidence, name+" attribution: unverified (unverified-attribution)")
		default:
			return fail("B7", "expected a new call on "+name+"; none came for this run")
		}
	}
	return pass("B7", strings.Join(evidence, ", "))
}
