package daemon

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"sync"
	"time"

	"github.com/standardbeagle/agnt/internal/config"
	"github.com/standardbeagle/agnt/internal/crawlsafe"
	"github.com/standardbeagle/agnt/internal/proxy"
	"github.com/standardbeagle/agnt/internal/statewalk/proto"
)

const defaultCrawlResetWindow = config.CrawlResetShutdownWindow

type crawlFailure struct{ id, reason string }

func (f *crawlFailure) Error() string { return f.reason }

// The gate serializes operations. Watchers can interrupt a long verb without
// entering the gate or waiting for the process manager or a hub write.
type crawlRun struct {
	gate                 sync.Mutex
	lifetime             context.Context
	interrupt            context.CancelCauseFunc
	resetCtx             context.Context // not under lifetime: a stopped run still resets
	cutReset             context.CancelCauseFunc
	d                    *Daemon
	id, project, dir     string
	seed                 uint64
	ctx                  context.Context
	cancel               context.CancelCauseFunc
	finished             chan struct{}
	last                 time.Time
	idle                 time.Duration
	report               crawlsafe.Report
	result               crawlResult
	receipt              crawlsafe.Receipt
	current              func(context.Context) (crawlsafe.Receipt, error)
	pins                 map[string]string
	join, unpin, unlease func()
	cfg                  *config.AgntConfig
	px                   *proxy.ProxyServer
	mocks                *projectMocks
	browser              *crawlBrowser
	driver               *crawlDriver
	saveErr              error
}

func (r *crawlRun) stop(id, reason string) { r.cancel(&crawlFailure{id, reason}) }
func (r *crawlRun) failure() *crawlFailure {
	f, _ := context.Cause(r.ctx).(*crawlFailure)
	return f
}

func (r *crawlRun) release() {
	for _, fn := range []func(){r.join, r.unpin, r.unlease} {
		if fn != nil {
			fn()
		}
	}
	r.join, r.unpin, r.unlease = nil, nil, nil
}

func (r *crawlRun) checkReceipt(ctx context.Context) error {
	// A failed observation authorizes nothing: retry it, and stop after three.
	for attempt := 1; r.current != nil && r.ctx.Err() == nil; attempt++ {
		now, err := crawlsafe.Observe(ctx, r.current)
		if err != nil {
			if ctx.Err() != nil {
				return context.Cause(ctx)
			}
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
	return context.Cause(r.ctx)
}

func (d *Daemon) startCrawl(ctx context.Context, project string, px *proxy.ProxyServer, seed uint64, idle int, once bool) (crawlResult, error) {
	if idle == 0 {
		idle = 600
	}
	if idle < 0 || int64(idle) > int64((1<<63-1)/time.Second) {
		return crawlResult{}, errors.New("invalid idle_seconds")
	}
	r := newCrawlRun(context.Background(), seed)
	r.d, r.project, r.px = d, normalizePath(project), px
	r.idle = time.Duration(idle) * time.Second
	r.gate.Lock()
	defer r.gate.Unlock()
	d.shutdownMu.Lock()
	if d.crawlsEnded {
		d.shutdownMu.Unlock()
		r.interrupt(nil)
		return crawlResult{}, errors.New("daemon shutting down")
	}
	prior, busy := d.crawlProjects.LoadOrStore(r.project, r)
	d.shutdownMu.Unlock()
	if busy {
		r.interrupt(nil)
		return crawlResult{}, fmt.Errorf("project already has crawl run %s", prior.(*crawlRun).id)
	}
	if !once {
		relative := filepath.Join(".agnt", "crawl", "runs", r.id)
		root, err := os.OpenRoot(r.project)
		if err == nil {
			err = root.MkdirAll(relative, 0700)
			root.Close()
		}
		if err != nil {
			r.interrupt(nil)
			d.crawlProjects.CompareAndDelete(r.project, r)
			return crawlResult{}, err
		}
		r.dir = filepath.Join(r.project, relative)
	}
	r.result = d.prepareCrawl(ctx, r.project, px, r)
	if r.report.State == crawlsafe.Guarded && r.ctx.Err() != nil {
		r.cancel(nil)
		r.ctx, r.cancel = context.WithCancelCause(r.lifetime)
	}
	r.driver = newCrawlDriver(r)
	if once {
		out := r.result
		r.end()
		if r.result.StopReason != "" {
			return r.result, r.saveErr
		}
		out.RunID = ""
		return out, r.saveErr
	}
	if r.report.State == crawlsafe.Breakable && r.failure() == nil {
		if r.unlease != nil {
			if err := r.mocks.RenewLease(r.id, 2*time.Minute); err != nil {
				r.stop("lease", err.Error())
			} else if !d.goTracked(r.renew) {
				r.stop("shutdown", "daemon shutdown")
			}
		}
		if r.failure() == nil {
			if err := r.startBrowser(); err != nil {
				r.stop("browser", err.Error())
			}
		}
	}
	r.last = time.Now()
	d.crawlRuns.Store(r.id, r)
	if !d.goTracked(r.monitor) {
		r.stop("shutdown", "daemon shutdown")
	}
	if r.failure() != nil {
		r.end()
	}
	return r.result, r.saveErr
}

func (r *crawlRun) renew() {
	ticker := time.NewTicker(30 * time.Second)
	defer ticker.Stop()
	for {
		select {
		case <-r.finished:
			return
		case <-ticker.C:
			if err := r.mocks.RenewLease(r.id, 2*time.Minute); err != nil {
				r.stop("lease", err.Error())
				return
			}
		}
	}
}

func (r *crawlRun) monitor() {
	timer := time.NewTimer(r.idle)
	defer timer.Stop()
	for {
		select {
		case <-r.finished:
			return
		case <-r.ctx.Done():
		case <-timer.C:
		}
		r.gate.Lock()
		remaining := r.idle - time.Since(r.last)
		if remaining <= 0 {
			r.stop("idle", "idle")
		}
		if r.ctx.Err() != nil {
			r.end()
			r.gate.Unlock()
			return
		}
		r.gate.Unlock()
		timer.Reset(remaining)
	}
}

// endCrawlRuns refuses new runs and ends the current ones, each with its reset.
// The resets share crawlResetWindow; then those still running are stopped, so
// that the daemon ends within the time its clients wait
// (daemonclient.DaemonShutdownBudget).
func (d *Daemon) endCrawlRuns() {
	// startCrawl adds its run under the same lock, so Range misses none.
	d.shutdownMu.Lock()
	d.crawlsEnded = true
	d.shutdownMu.Unlock()
	var runs []*crawlRun
	d.crawlProjects.Range(func(_, value any) bool {
		r := value.(*crawlRun)
		r.interrupt(&crawlFailure{"shutdown", "daemon shutdown"})
		runs = append(runs, r)
		return true
	})
	window := time.AfterFunc(d.crawlResetWindow, func() {
		for _, r := range runs {
			r.cutReset(fmt.Errorf("cut off by the daemon's shutdown after %s", d.crawlResetWindow))
		}
	})
	defer window.Stop()
	var wg sync.WaitGroup
	for _, r := range runs {
		wg.Go(func() {
			r.gate.Lock()
			defer r.gate.Unlock()
			r.end()
		})
	}
	wg.Wait()
}

// end runs with the gate held. A failed close already attempted both resets.
func (r *crawlRun) end() {
	if r.report.State == crawlsafe.Done {
		return
	}
	if r.report.State == crawlsafe.Breakable {
		r.report.Transition(crawlsafe.Stopping)
		// Stop background requests before restoring the application's database.
		if r.browser != nil {
			if err := r.browser.close(); err != nil {
				r.stop("browser", err.Error())
			}
		}
		if r.driver != nil {
			_ = r.driver.closeScenario(r.failure() != nil) // its errors are in resetErr or stop the run
			// A run that stopped for another reason first, also during a DRIVE's
			// reset, does not name the failed reset in its stop reason.
			if err, f := r.driver.resetErr, r.failure(); err != nil && (f == nil || f.id != "reset") {
				r.report.Results = append(r.report.Results, crawlsafe.Result{ID: "reset", Status: "fail", Refusal: err.Error()})
			}
		}
	}
	r.release()
	if f := r.failure(); f != nil {
		r.result.StopReason = f.reason
		if !slices.ContainsFunc(r.report.Results, func(c crawlsafe.Result) bool { return c.ID == f.id && c.Refusal == f.reason }) {
			r.report.Results = append(r.report.Results, crawlsafe.Result{ID: f.id, Status: "fail", Refusal: f.reason})
		}
	}
	r.interrupt(nil)
	r.report.Transition(crawlsafe.Done)
	r.result.State = string(r.report.State)
	r.result.Checks = r.report.Results
	if r.dir != "" {
		r.saveErr = writeCrawlJSON(filepath.Join(r.dir, "run.json"), struct {
			crawlResult
			Scenarios []*crawlScenario `json:"scenarios"`
			Captures  []crawlCapture   `json:"captures"`
		}{r.result, r.driver.scenarios, r.driver.captures()})
		if r.saveErr != nil {
			r.d.daemonStartupLog("error", "crawl_save_failed", r.saveErr.Error())
		}
	}
	close(r.finished)
	r.d.crawlProjects.CompareAndDelete(r.project, r)
	// Retain only the terminal status for idempotent END and late requests.
	if r.dir != "" {
		r.d.crawlRuns.Store(r.id, &crawlRun{project: r.project, result: r.result, report: crawlsafe.Report{State: crawlsafe.Done}, saveErr: r.saveErr})
	}
}

func writeCrawlJSON(path string, v any) error {
	b, err := json.MarshalIndent(v, "", "  ")
	if err != nil {
		return err
	}
	return os.WriteFile(path, append(b, '\n'), 0600)
}

func (d *Daemon) crawlCommand(ctx context.Context, project, op, id string, q proto.Request) ([]byte, error) {
	v, ok := d.crawlRuns.Load(id)
	if !ok {
		return nil, fmt.Errorf("unknown crawl run %q", id)
	}
	r := v.(*crawlRun)
	if r.project != normalizePath(project) {
		return nil, errors.New("crawl run belongs to another project")
	}
	r.gate.Lock()
	defer r.gate.Unlock()
	if r.report.State != crawlsafe.Done && r.failure() != nil {
		r.end()
	}
	switch op {
	case "ATTACH":
		if r.report.State == crawlsafe.Done {
			return nil, fmt.Errorf("crawl run is done: %s", r.result.StopReason)
		}
		return []byte(`{"ok":true}`), nil
	case "DRIVE":
		var reply proto.Reply
		if r.report.State != crawlsafe.Done {
			r.last = time.Now()
			drive, cancel := context.WithCancel(r.ctx)
			off := context.AfterFunc(ctx, cancel)
			reply = r.driver.drive(drive, q)
			off()
			cancel()
			r.last = time.Now()
			if r.failure() != nil {
				r.end()
			}
		}
		if r.report.State == crawlsafe.Done {
			reason := r.result.StopReason
			if reason == "" {
				reason = "ended"
			}
			reply = proto.Fault("run stopped: " + reason)
		}
		reply.ID = q.ID
		return json.Marshal(reply)
	case "END":
		r.end()
	}
	if r.saveErr != nil {
		return nil, r.saveErr
	}
	return json.Marshal(r.result)
}
