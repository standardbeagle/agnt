package daemon

import (
	"context"
	"crypto/sha256"
	"fmt"
	"os"
	"slices"
	"strings"
	"time"

	"github.com/standardbeagle/agnt/internal/config"
	"github.com/standardbeagle/agnt/internal/crawlsafe"
	"github.com/standardbeagle/go-cli-server/process"
)

type crawlLaunch struct {
	hash   string
	values map[string]string
}

func classifyLaunch(project string, env []string) *crawlLaunch {
	cfg, hash, err := config.LoadAllowedConfigHash(project)
	if err != nil {
		cfg = config.DefaultAgntConfig()
		hash = ""
	}
	credentials := map[string]crawlsafe.Provider{}
	urls := map[string]bool{}
	if cfg.Crawl != nil {
		urls[cfg.Crawl.IssuerEnv] = true
		for _, name := range cfg.Crawl.Providers {
			urls["AGNT_MOCK_"+strings.ToUpper(name)+"_URL"] = true
		}
	}
	table := crawlsafe.ProviderTable(cfg)
	for _, p := range table {
		for _, k := range p.CredentialVars {
			if _, duplicate := credentials[k]; duplicate {
				credentials[k] = crawlsafe.Provider{}
			} else {
				credentials[k] = p
			}
		}
		for _, k := range p.BaseURLVars {
			urls[k] = true
		}
	}
	if env == nil {
		env = os.Environ()
	}
	values := map[string]string{}
	liveKeys := map[string]bool{}
	for _, pair := range env {
		k, v, ok := strings.Cut(pair, "=")
		if !ok || k == "" {
			continue
		}
		// A duplicate assignment must not erase a live finding.
		if liveKeys[k] {
			continue
		}
		if live, ok := crawlsafe.LiveProvider(table, v); ok {
			liveKeys[k] = true
			values[k] = crawlsafe.LaunchCredential(live, v)
			continue
		}
		p, credential := credentials[k]
		switch {
		case credential && p.Name != "":
			values[k] = crawlsafe.LaunchCredential(p, v)
		case !credential && urls[k]:
			values[k] = v
		default:
			values[k] = fmt.Sprintf("%x", sha256.Sum256([]byte(v)))
		}
	}
	return &crawlLaunch{hash, values}
}

func (d *Daemon) recordLaunch(proc *process.ManagedProcess, record *crawlLaunch) {
	d.crawlEnvs.Store(proc, record)
	d.goTracked(func() {
		select {
		case <-proc.Done():
		case <-d.ctx.Done():
		}
		d.crawlEnvs.Delete(proc)
	})
}

func (d *Daemon) projectPortOwner(port int) (string, string, bool) {
	ctx, cancel := context.WithTimeout(d.ctx, 3*time.Second)
	defer cancel()
	p, pids, _ := d.crawlListener(ctx, port)
	if len(pids) == 0 {
		return "", "", false
	}
	return normalizePath(p.ProjectPath), p.ID, true
}

// Refuse ambiguous ports and PIDs from a different kernel under WSL.
func (d *Daemon) crawlListener(ctx context.Context, port int) (*process.ManagedProcess, []int, int) {
	if ctx.Err() != nil {
		return nil, nil, 0
	}
	local, windows := config.FindPIDsByPortTagged(ctx, port)
	if windowsPIDsAreLocal {
		local = append(local, windows...)
	} else if len(windows) > 0 {
		return nil, nil, windows[0]
	}
	if len(local) == 0 {
		return nil, nil, 0
	}
	slices.Sort(local)
	local = slices.Compact(local)
	pm := d.hub.ProcessManager()
	var parents map[int]int
	lookup := func(pid int) *process.ManagedProcess {
		if p := pm.GetByPID(pid); p != nil {
			return p
		}
		if parents == nil {
			parents = map[int]int{}
			procs, err := scanProcs()
			if err != nil {
				return nil
			}
			for _, p := range procs {
				parents[p.PID] = p.PPID
			}
		}
		// Bound the walk even if a process snapshot contains a cycle.
		for steps := 0; steps < len(parents); steps++ {
			pid = parents[pid]
			if pid <= 1 {
				break
			}
			if p := pm.GetByPID(pid); p != nil {
				return p
			}
		}
		return nil
	}
	return sharedCrawlOwner(local, lookup)
}

// All workers must belong to the same lifetime of one managed process.
func sharedCrawlOwner(pids []int, lookup func(int) *process.ManagedProcess) (*process.ManagedProcess, []int, int) {
	var owner *process.ManagedProcess
	for _, pid := range pids {
		p := lookup(pid)
		if p == nil || owner != nil && p != owner {
			return p, nil, pid
		}
		owner = p
	}
	return owner, pids, pids[0]
}
