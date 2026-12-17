package daemon

import (
	"context"
	"crypto/sha256"
	"fmt"
	"maps"
	"os"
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
	}
	for _, p := range crawlsafe.ProviderTable(cfg) {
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
	for _, pair := range env {
		k, v, ok := strings.Cut(pair, "=")
		if !ok || k == "" {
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

func (d *Daemon) envRecord(project string) crawlsafe.EnvRecord {
	_, hash, _ := config.LoadAllowedConfigHash(project)
	return d.launchRecords(project, hash)
}

// A token or variable override can change on reapproval. Never interpret a
// classification from a previous config under the new provider table.
func (d *Daemon) launchRecords(project, hash string) crawlsafe.EnvRecord {
	out := crawlsafe.EnvRecord{}
	d.crawlEnvs.Range(func(k, v any) bool {
		proc, r := k.(*process.ManagedProcess), v.(*crawlLaunch)
		if normalizePath(proc.ProjectPath) == normalizePath(project) && proc.IsRunning() && r.hash == hash {
			out[proc.ID] = maps.Clone(r.values)
		}
		return true
	})
	return out
}

func (d *Daemon) projectPortOwner(port int) (string, string, bool) {
	p, _ := d.crawlListener(port)
	if p == nil {
		return "", "", false
	}
	return normalizePath(p.ProjectPath), p.ID, true
}

// Refuse ambiguous ports and PIDs from a different kernel under WSL.
func (d *Daemon) crawlListener(port int) (*process.ManagedProcess, int) {
	ctx, cancel := context.WithTimeout(d.ctx, 3*time.Second)
	defer cancel()
	local, windows := config.FindPIDsByPortTagged(ctx, port)
	if windowsPIDsAreLocal {
		local = append(local, windows...)
	} else if len(windows) > 0 {
		return nil, 0
	}
	if len(local) != 1 {
		return nil, 0
	}
	pm := d.hub.ProcessManager()
	pid := local[0]
	if p := pm.GetByPID(pid); p != nil {
		return p, local[0]
	}
	procs, err := scanProcs()
	if err != nil {
		return nil, 0
	}
	parents := map[int]int{}
	for _, p := range procs {
		parents[p.PID] = p.PPID
	}
	for parent := parents[pid]; parent > 1; parent = parents[parent] {
		if p := pm.GetByPID(parent); p != nil {
			return p, local[0]
		}
		// A cycle cannot be a valid ancestry.
		delete(parents, pid)
		pid = parent
	}
	return nil, 0
}
