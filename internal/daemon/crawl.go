package daemon

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"os"
	"strconv"
	"strings"
	"time"

	"github.com/standardbeagle/agnt/internal/config"
	"github.com/standardbeagle/agnt/internal/crawlsafe"
	"github.com/standardbeagle/agnt/internal/platform"
	"github.com/standardbeagle/agnt/internal/protocol"
	"github.com/standardbeagle/agnt/internal/proxy"
	"github.com/standardbeagle/agnt/internal/scope"
	"github.com/standardbeagle/agnt/internal/statewalk/proto"
	hubpkg "github.com/standardbeagle/go-cli-server/hub"
	hubproto "github.com/standardbeagle/go-cli-server/protocol"
)

func (d *Daemon) hubHandleCrawl(ctx context.Context, conn *hubpkg.Connection, cmd *hubproto.Command) error {
	return newCommandRouter(protocol.VerbCrawl).dispatch(ctx, conn, cmd, d.crawlActions())
}

func (d *Daemon) crawlActions() map[string]handlerFn {
	actions := map[string]handlerFn{}
	for _, name := range []string{"CHECK", "VERIFY", "START", "ATTACH", "DRIVE", "STATUS", "END"} {
		actions[name] = d.crawlCall
	}
	return actions
}

func (d *Daemon) crawlCall(ctx context.Context, conn *hubpkg.Connection, cmd *hubproto.Command) error {
	filter, err := unmarshalCommand[protocol.DirectoryFilter](cmd)
	if err != nil {
		return conn.WriteErr(hubproto.ErrInvalidArgs, "invalid crawl scope")
	}
	q, err := unmarshalCommand[struct {
		RunID   string        `json:"run_id"`
		Idle    int           `json:"idle_seconds"`
		Request proto.Request `json:"request"`
		ProxyID string        `json:"proxy_id"`
		Seed    uint64        `json:"seed"`
	}](cmd)
	if err != nil {
		return conn.WriteErr(hubproto.ErrInvalidArgs, "invalid crawl parameters")
	}
	if global, _ := filter.GlobalSetting(); global {
		return conn.WriteErr(hubproto.ErrInvalidArgs, "crawl works on one project")
	}
	filter.GlobalOverride = protocol.Bool(false)
	project, _, err := d.resolveProjectScope(filter, conn.SessionCode())
	if err != nil {
		return d.writeScopeErr(conn, err, "session_code")
	}
	switch cmd.SubVerb {
	case "ATTACH", "DRIVE", "STATUS", "END":
		data, err := d.crawlCommand(ctx, project, cmd.SubVerb, q.RunID, q.Request)
		if err != nil {
			return conn.WriteErr(hubproto.ErrInvalidArgs, err.Error())
		}
		return conn.WriteJSON(data)
	}
	verify := cmd.SubVerb != "CHECK"
	if verify && !d.wholeSiteAllowed() {
		return conn.WriteErr(hubproto.ErrInvalidArgs, "crawl "+strings.ToLower(cmd.SubVerb)+" requires Pro whole_site")
	}
	var px *proxy.ProxyServer
	if q.ProxyID != "" {
		px, err = d.proxym.GetWithPathFilter(q.ProxyID, project)
		if err != nil || normalizePath(px.Path) != normalizePath(project) {
			return conn.WriteErr(hubproto.ErrInvalidArgs, "proxy_id must identify a proxy of this project")
		}
	} else {
		list := d.proxym.ListScoped(scope.Project(project))
		if len(list) > 1 {
			return conn.WriteErr(hubproto.ErrInvalidArgs, "multiple project proxies, specify proxy_id")
		}
		if len(list) == 1 {
			px = list[0]
		}
	}
	var out crawlResult
	if verify {
		out, err = d.startCrawl(ctx, project, px, q.Seed, q.Idle, cmd.SubVerb == "VERIFY")
		if err != nil {
			return conn.WriteErr(hubproto.ErrInvalidArgs, err.Error())
		}
	} else {
		out = d.checkCrawl(ctx, project, px, false, q.Seed)
	}
	data, err := json.Marshal(out)
	if err != nil {
		return conn.WriteErr(hubproto.ErrInternal, err.Error())
	}
	return conn.WriteJSON(data)
}

type crawlResult struct {
	RunID        string             `json:"run_id,omitempty"`
	StopReason   string             `json:"stop_reason,omitempty"`
	State        string             `json:"state"`
	Checks       []crawlsafe.Result `json:"checks"`
	ResidualRisk string             `json:"residual_risk"`
	Receipt      *crawlsafe.Receipt `json:"receipt,omitempty"`
	Seed         string             `json:"run_seed,omitempty"`
}

type crawlOwners struct {
	ctx      context.Context
	d        *Daemon
	backends map[string]crawlsafe.Backend
	// During preflight make sure B4 reads the record of the lifetime
	// observed by B3, even if a process ID was reused during DNS lookup.
	records crawlsafe.EnvRecord
	hash    string
}

// Bind the receipt to the listener itself. Restarting a child inside a
// surviving npm wrapper must also invalidate the run.
func (o crawlOwners) Owner(port int) (string, string, int, bool) {
	proc, pids, pid := o.d.crawlListener(o.ctx, port)
	if proc == nil {
		return "", "", pid, false
	}
	if len(pids) == 0 {
		return "", proc.ID, pid, false
	}
	for i, worker := range pids {
		start, ok := platform.ProcessStartTime(worker)
		if !ok {
			return "", proc.ID, worker, false
		}
		key := strconv.Itoa(port)
		if i > 0 {
			key += ":" + strconv.Itoa(i)
		}
		o.backends[key] = crawlsafe.Backend{PID: worker, Start: start.UTC()}
	}
	if o.records != nil {
		if r, found := o.d.crawlEnvs.Load(proc); found && r.(*crawlLaunch).hash == o.hash {
			o.records[proc.ID] = r.(*crawlLaunch).values
		} else {
			delete(o.records, proc.ID)
		}
	}
	return normalizePath(proc.ProjectPath), proc.ID, pid, true
}

func crawlReceipt(hash string, px *proxy.ProxyServer, m *projectMocks) (r crawlsafe.Receipt) {
	r.ConfigHash = hash
	r.Backends = map[string]crawlsafe.Backend{}
	if m != nil {
		r.MocksID = m.instanceID
	}
	if px != nil {
		if is := px.DevOIDCIssuer(); is != nil {
			r.OIDCGeneration = is.Generation()
		}
	}
	return r
}

func (d *Daemon) currentCrawlReceipt(ctx context.Context, project string, px *proxy.ProxyServer, original crawlsafe.Receipt) (crawlsafe.Receipt, error) {
	cfg, hash, err := config.LoadAllowedConfigHash(project)
	r := crawlReceipt(hash, px, d.mocksFor(project))
	if errors.Is(err, config.ErrConfigChanged) || errors.Is(err, config.ErrConfigNew) {
		return r, nil // approval lost
	}
	if err != nil {
		return r, err
	}
	if ctx.Err() != nil {
		return r, ctx.Err()
	}
	if hash != original.ConfigHash || cfg.Crawl == nil || !px.IsRunning() {
		return r, nil
	}
	// A known change needs no DNS or process probes. Preserve the
	// unobserved fields so Changed can name the actual change.
	if r.MocksID != original.MocksID || r.OIDCGeneration != original.OIDCGeneration {
		r.Pins, r.Backends = original.Pins, original.Backends
		return r, nil
	}
	result, pins, _ := crawlsafe.B2(ctx, cfg.Crawl, px.TargetURL.String(), net.DefaultResolver)
	if result.ResolutionError != nil {
		return r, result.ResolutionError
	}
	r.Pins = pins
	if !result.OK {
		return r, nil // a confirmed non-loopback answer
	}
	owners := crawlOwners{ctx: ctx, d: d, backends: r.Backends}
	for key := range original.Backends {
		if ctx.Err() != nil {
			return r, ctx.Err()
		}
		port, err := strconv.Atoi(key)
		if err != nil {
			// Additional worker slots are populated with the primary port.
			continue
		}
		if path, _, _, ok := owners.Owner(port); !ok || path != project {
			// Keep the slot so the stop reason names the missing listener PID.
			r.Backends[key] = crawlsafe.Backend{}
		}
	}
	return r, ctx.Err()
}

func (d *Daemon) checkCrawl(ctx context.Context, project string, px *proxy.ProxyServer, verify bool, seed uint64) crawlResult {
	if verify {
		out, err := d.startCrawl(ctx, project, px, seed, 0, true)
		if err != nil {
			return crawlResult{State: "guarded", StopReason: err.Error()}
		}
		return out
	}
	return d.prepareCrawl(ctx, project, px, nil)
}

func (d *Daemon) prepareCrawl(ctx context.Context, project string, px *proxy.ProxyServer, r *crawlRun) crawlResult {
	verify := r != nil
	cfg, hash, err := config.LoadAllowedConfigHash(project)
	budget := 45 * time.Second
	if verify && cfg != nil && cfg.Crawl != nil {
		budget += canaryBudget(cfg.Crawl)
	}
	ctx, cancel := context.WithTimeout(ctx, budget)
	defer cancel()
	m := d.mocksFor(project)
	receipt := crawlReceipt(hash, px, m)
	records := crawlsafe.EnvRecord{}
	inputs := crawlsafe.Inputs{
		Config: cfg, Approved: err == nil && hash != "",
		Resolver: net.DefaultResolver, Project: project,
		Owner:  crawlOwners{ctx: ctx, d: d, backends: receipt.Backends, records: records, hash: hash},
		Record: records, FS: os.DirFS(project),
		MockURL: func(name string) string {
			if m != nil && m.Server(name) != nil {
				return m.Server(name).URL()
			}
			return ""
		}}
	if px != nil && px.IsRunning() {
		inputs.ProxyTarget = px.TargetURL.String()
		if is := px.DevOIDCIssuer(); is != nil {
			inputs.IssuerURL = is.IssuerURL(px.ListenerOrigin())
		}
	}
	report := crawlsafe.Preflight(ctx, inputs)
	receipt.Pins = report.Pins
	out := crawlResult{ResidualRisk: crawlsafe.ResidualRisk}
	if r != nil {
		r.cfg, r.mocks, r.px = cfg, m, px
		out.RunID = r.id
		out.Seed = strconv.FormatUint(r.seed, 10)
	}
	if verify && report.State == crawlsafe.Verifying {
		dialer := net.Dialer{Timeout: 2 * time.Second}
		run := crawlVerification{
			proxy: px, dial: dialer.DialContext,
			current: func(ctx context.Context) (crawlsafe.Receipt, error) {
				return d.currentCrawlReceipt(ctx, project, px, receipt)
			},
		}
		r.current = run.current
		r.receipt = receipt
		run.verify(ctx, r, cfg.Crawl, &report)
		if report.State == crawlsafe.Breakable {
			out.Receipt = &receipt
			out.ResidualRisk = report.ResidualRisk
		}
	}
	if r != nil {
		r.report = report
	}
	out.State = string(report.State)
	out.Checks = report.Results
	switch report.State {
	case crawlsafe.Verifying:
		out.State = "breakable-eligible"
	case crawlsafe.Guarded:
		out.ResidualRisk += "\nGuarded walks still risk " + report.ResidualRisk + "."
	}
	return out
}

func canaryBudget(cfg *config.CrawlConfig) time.Duration {
	return time.Duration(len(cfg.Providers)) * time.Duration(cfg.CanaryTimeout) * time.Second
}

func (m *projectMocks) holdCrawl(owner string, ttl time.Duration, stop func(string)) (func(), error) {
	release, err := m.Lease(owner, ttl)
	if err != nil {
		return nil, err
	}
	detach := m.OnLiveKey(func(service, _ string) { stop("live key rejected by " + service) })
	return func() { detach(); release() }, nil
}

// watchCrawlReceipt joins the watcher before pins and the lease are
// released. The same observation is also used at synchronous boundaries.
func watchCrawlReceipt(ctx context.Context, receipt crawlsafe.Receipt, interval time.Duration, current func(context.Context) (crawlsafe.Receipt, error), stop func(string)) func() {
	ctx, cancel := context.WithCancel(ctx)
	done := make(chan struct{})
	go func() { defer close(done); receipt.Watch(ctx, interval, current, stop) }()
	return func() { cancel(); <-done }
}

type crawlVerification struct {
	proxy interface {
		SetCrawlPin(string, map[string]string)
		ClearCrawlPin(string)
		URL() string
	}
	dial    func(context.Context, string, string) (net.Conn, error)
	current func(context.Context) (crawlsafe.Receipt, error)
}

// Probe only the numeric addresses approved by B2. Leave the full DNS
// answer set in the receipt for the duration of the watch.
func (run crawlVerification) dialPins(ctx context.Context, report *crawlsafe.Report) (map[string]string, error) {
	pins := make(map[string]string)
	for _, ep := range report.Endpoints {
		selected, err := run.listeningAddress(ctx, ep, report.Pins[ep.Host])
		if err != nil {
			return nil, err
		}
		// A separate API port sharing the proxy's hostname must not replace
		// the address selected for the proxy upstream.
		if pins[ep.Host] == "" {
			pins[ep.Host] = selected
		}
	}
	return pins, nil
}

func (run crawlVerification) listeningAddress(ctx context.Context, ep crawlsafe.Endpoint, ips []string) (string, error) {
	for _, ipv4 := range []bool{true, false} {
		for _, ip := range ips {
			addr, err := netip.ParseAddr(ip)
			if err != nil || !addr.IsLoopback() || addr.Is4() != ipv4 {
				continue
			}
			conn, err := run.dial(ctx, "tcp", net.JoinHostPort(ip, strconv.Itoa(ep.Port)))
			if err == nil {
				conn.Close()
				return ip, nil
			}
			if ctx.Err() != nil {
				return "", context.Cause(ctx)
			}
		}
	}
	return "", fmt.Errorf("no loopback address of %s accepts connections on %d", ep.Host, ep.Port)
}

// verify records acquisition failures once. After admission, end owns the
// stopping and done transitions as well as the mandatory reset.
func (run crawlVerification) verify(ctx context.Context, r *crawlRun, cfg *config.CrawlConfig, report *crawlsafe.Report) {
	err := run.acquire(ctx, r, cfg, report)
	if err != nil {
		id := "B7"
		if f := r.failure(); f != nil {
			id = f.id
			err = f
		}
		report.Results = append(report.Results, crawlsafe.Result{ID: id, Status: "fail", Refusal: err.Error()})
		if report.State == crawlsafe.Verifying {
			report.Transition(crawlsafe.Guarded)
		}
	}
	if report.State == crawlsafe.Guarded {
		r.release()
	}
}

func newCrawlRun(parent context.Context, seed uint64) *crawlRun {
	id := rand.Text()
	if seed == 0 {
		digest := sha256.Sum256([]byte(id))
		seed = binary.BigEndian.Uint64(digest[:8]) | 1
	}
	lifetime, interrupt := context.WithCancelCause(parent)
	ctx, cancel := context.WithCancelCause(lifetime)
	resetCtx, cutReset := context.WithCancelCause(context.Background())
	return &crawlRun{resetCtx: resetCtx, cutReset: cutReset, lifetime: lifetime, interrupt: interrupt, id: id, seed: seed, ctx: ctx, cancel: cancel, finished: make(chan struct{})}
}

// acquire transfers the verified resources to the run. The canary budget
// bounds acquisition only. The watcher lives until release joins it.
func (run crawlVerification) acquire(ctx context.Context, r *crawlRun, cfg *config.CrawlConfig, report *crawlsafe.Report) error {
	nonce, seed, m := r.id, r.seed, r.mocks
	ctx, cancel := context.WithCancelCause(ctx)
	defer cancel(nil)
	lifetime := r.ctx
	off := context.AfterFunc(lifetime, func() { cancel(context.Cause(lifetime)) })
	defer off()
	if m != nil {
		stop := r.cancel
		release, err := m.holdCrawl(nonce, 2*time.Minute+canaryBudget(cfg), func(reason string) { stop(&crawlFailure{"live-key", reason}) })
		if err != nil {
			return err
		}
		r.unlease = release
	} else if len(cfg.Providers) > 0 {
		return errors.New("no project mocks to lease")
	}
	pins, err := run.dialPins(ctx, report)
	if err != nil {
		return err
	}
	if len(pins) == 0 {
		return errors.New("no verified proxy dial pin")
	}
	r.pins = pins
	run.proxy.SetCrawlPin(nonce, pins)
	r.unpin = func() { run.proxy.ClearCrawlPin(nonce) }
	r.join = watchCrawlReceipt(r.ctx, r.receipt, 2*time.Second, run.current, func(reason string) { r.stop("receipt", reason) })
	check := func() error {
		// Never authorize a canary or reset on a failed observation.
		for attempt := 1; ctx.Err() == nil; attempt++ {
			now, err := crawlsafe.Observe(ctx, run.current)
			if err != nil {
				if attempt == 3 {
					r.stop("receipt", "cannot re-check the receipt: "+err.Error())
				}
				continue
			}
			if reason := r.receipt.Changed(now); reason != "" {
				r.stop("receipt", reason)
			}
			break
		}
		if r.ctx.Err() != nil {
			return context.Cause(r.ctx)
		}
		return context.Cause(ctx)
	}
	reset := func() error {
		if err := check(); err != nil {
			return err
		}
		return m.LeasedReset(nonce, seed)
	}
	get := func(path, nonce string) error {
		if err := check(); err != nil {
			return err
		}
		if err := crawlCanary(ctx, run.proxy.URL(), path, nonce, cfg.CanaryTimeout, nil); err != nil {
			if cause := context.Cause(ctx); cause != nil {
				return cause
			}
			return err
		}
		return check()
	}
	calls := func(provider string) []crawlsafe.Call {
		var out []crawlsafe.Call
		for _, call := range m.Calls(provider, false, 0) {
			h := http.Header{}
			h.Set("X-Agnt-Crawl-Run", call.CrawlNonce)
			out = append(out, crawlsafe.Call{ID: call.ID, Headers: h})
		}
		return out
	}
	err = report.Verify(cfg, nonce, reset, get, calls)
	if err == nil && report.State == crawlsafe.Breakable {
		if err := check(); err != nil {
			if r.failure() == nil {
				r.stop("receipt", err.Error())
			}
			return err
		}
	}
	return err
}

func crawlCanary(ctx context.Context, base, path, nonce string, seconds int, transport http.RoundTripper) error {
	u, err := url.Parse(base)
	if err != nil || u.User != nil || (u.Scheme != "http" && u.Scheme != "https") {
		return errors.New("verify requires a loopback proxy listener")
	}
	ip, _ := netip.ParseAddr(u.Hostname())
	if !strings.EqualFold(u.Hostname(), "localhost") && !ip.IsLoopback() {
		return errors.New("verify requires a loopback proxy listener")
	}
	req, err := http.NewRequestWithContext(ctx, "GET", strings.TrimRight(base, "/")+path, nil)
	if err != nil {
		return errors.New("invalid canary path")
	}
	req.Header.Set("X-Agnt-Crawl-Run", nonce)
	if transport == nil {
		transport = &http.Transport{DisableKeepAlives: true}
	}
	timeout := time.Duration(seconds) * time.Second
	client := http.Client{Transport: transport, Timeout: timeout,
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	resp, err := client.Do(req)
	if err != nil {
		if errors.Is(err, context.DeadlineExceeded) && ctx.Err() == nil {
			return fmt.Errorf("GET %s timed out after %s", path, timeout)
		}
		return fmt.Errorf("proxy request failed: %w", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return fmt.Errorf("proxy returned HTTP %d", resp.StatusCode)
	}
	return nil
}
