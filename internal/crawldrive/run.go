package crawldrive

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"

	"github.com/standardbeagle/agnt/internal/config"
	"github.com/standardbeagle/agnt/internal/crawlmodel"
	"github.com/standardbeagle/agnt/internal/daemonclient"
	"github.com/standardbeagle/agnt/internal/protocol"
	"github.com/standardbeagle/agnt/internal/statewalk"
)

// Options selects the models and statewalk flags for a single project run.
type Options struct {
	Models          []string
	Seed            uint64
	Proxy           string
	Deadline        int
	JSON, NoConfirm bool
}

type crawlSummary struct {
	Model    string                                           `json:"model"`
	Summary  struct{ Passed, Failed, Errors, NotChecked int } `json:"summary"`
	Coverage struct {
		Transitions struct{ Covered, Total, NoSurface int }
		Refusals    struct{ Covered, Total int }
		Items       struct{ Transitions, Refusals []struct{ Status string } }
	} `json:"coverage"`
}

func (s crawlSummary) code() int {
	if s.Summary.Errors > 0 {
		return 2
	}
	if s.Summary.Failed > 0 {
		return 1
	}
	for _, t := range s.Coverage.Items.Transitions {
		if t.Status == "missing" {
			return 3
		}
	}
	for _, r := range s.Coverage.Items.Refusals {
		if r.Status != "covered" && r.Status != "no_route" {
			return 3
		}
	}
	return 0
}

func crawlExit(a, b int) int {
	for _, code := range []int{2, 1, 3} {
		if a == code || b == code {
			return code
		}
	}
	return 0
}

func crawlQuote(s string) string { return "'" + strings.ReplaceAll(s, "'", "'\\''") + "'" }

// Run checks the installed tool before acquiring a daemon run. The exit code
// is returned only after END has collected the last scenario.
func (o Options) Run(ctx context.Context, socket string, out, log io.Writer) int {
	if o.Deadline == 0 {
		o.Deadline = 300
	}
	fail := func(err error) int { fmt.Fprintln(log, err); return 2 }
	dir, err := os.Getwd()
	if err != nil {
		return fail(err)
	}
	cfg, err := config.LoadAllowedConfig(dir)
	exe, models := "statewalk", "models"
	if err != nil {
		fmt.Fprintln(log, "crawl configuration:", err)
	}
	if err == nil && cfg.Crawl != nil {
		exe, models = cfg.Crawl.Statewalk, cfg.Crawl.Models
	}
	version, err := statewalk.Version(ctx, exe)
	if err == nil {
		err = statewalk.CheckVersion(version)
	}
	if err != nil {
		return fail(err)
	}
	self, err := os.Executable()
	if err != nil {
		return fail(err)
	}
	f := protocol.DirectoryFilter{Directory: dir}
	c := daemonclient.NewClientWithPath(socket)
	defer c.Close()
	start, err := c.CrawlStart(f, o.Proxy, o.Seed, 0)
	if err != nil {
		return fail(err)
	}
	id, ok := start["run_id"].(string)
	if !ok || id == "" {
		return fail(errors.New("daemon returned no run ID"))
	}
	dest := filepath.Join(dir, ".agnt", "crawl", "runs", id)
	var results []crawlSummary
	code := 0
	switch start["state"] {
	case "guarded":
		fmt.Fprintln(log, "every model needs breakable")
		checks, _ := start["checks"].([]any)
		for _, entry := range checks {
			if m, ok := entry.(map[string]any); ok && m["OK"] == false {
				fmt.Fprintln(log, m["ID"], m["Refusal"])
			}
		}
		code = 3
	case "breakable":
		if len(o.Models) == 0 {
			files, e := os.ReadDir(models)
			if e != nil {
				code = fail(e)
			} else {
				for _, file := range files {
					if file.IsDir() || !strings.HasSuffix(file.Name(), ".kdl") {
						continue
					}
					name := strings.TrimSuffix(file.Name(), ".kdl")
					if _, e := os.Stat(filepath.Join(models, name+".agnt.json")); e == nil {
						o.Models = append(o.Models, name)
					}
				}
			}
		}
		if len(o.Models) == 0 && code == 0 {
			fmt.Fprintln(log, "no bound models")
			code = 3
		}
		driver := crawlQuote(self) + " crawl driver --run " + crawlQuote(id) + " --socket " + crawlQuote(socket)
		for _, name := range o.Models {
			summary, result := o.model(ctx, log, exe, driver, dir, models, dest, name)
			code = crawlExit(code, result)
			results = append(results, summary)
			if !o.JSON {
				s, t, r := summary.Summary, summary.Coverage.Transitions, summary.Coverage.Refusals
				fmt.Fprintf(out, "%s: %d passed, %d failed, %d errors, %d not checked. Transitions %d/%d (noSurface %d), refusals %d/%d\n", name, s.Passed, s.Failed, s.Errors, s.NotChecked, t.Covered, t.Total, t.NoSurface, r.Covered, r.Total)
			}
			status, e := c.CrawlStatus(f, id)
			if e != nil {
				code = fail(e)
				break
			}
			if status["state"] == "done" {
				break
			}
		}
	default:
		code = 1
	}
	end, err := c.CrawlEnd(f, id)
	if err != nil {
		return fail(err)
	}
	if reason, ok := end["stop_reason"].(string); ok && reason != "" {
		fmt.Fprintln(log, "run stopped:", reason)
		code = 1 // The daemon stop is the cause of any consequent driver faults.
	}
	if o.JSON {
		if err := json.NewEncoder(out).Encode(map[string]any{"start": start, "models": results, "end": end, "exit_code": code}); err != nil {
			return fail(err)
		}
	} else {
		fmt.Fprintln(out, "Run", id, "seed", start["run_seed"], dest)
		fmt.Fprintln(out, start["residual_risk"])
	}
	return code
}

func (o Options) model(ctx context.Context, log io.Writer, exe, driver, project, models, dest, name string) (crawlSummary, int) {
	summary := crawlSummary{Model: name}
	base, err := crawlmodel.ModelPath(project, models, name)
	if err != nil {
		fmt.Fprintln(log, err)
		return summary, 2
	}
	path := base + ".kdl"
	features := filepath.Join(dest, "features", name)
	prefix := filepath.Join(dest, name)
	run := func(args ...string) ([]byte, int) {
		cmd := exec.CommandContext(ctx, exe, args...)
		cmd.Dir = project
		cmd.Stderr = log
		data, err := cmd.Output()
		if err == nil {
			return data, 0
		}
		fmt.Fprintln(log, name, args[0], err)
		if cmd.ProcessState != nil && cmd.ProcessState.ExitCode() == 1 {
			return data, 1
		}
		return data, 2
	}
	if data, code := run("check", path); code != 0 {
		fmt.Fprintln(log, string(data))
		return summary, code
	}
	if data, code := run("gen", path, "--out", features); code != 0 {
		fmt.Fprintln(log, string(data))
		return summary, 2
	}
	args := []string{"run", path, features, "--driver", driver, "--adapter", "ui", "--refusals", "--json", "--coverage", prefix + ".coverage.json", "--junit", prefix + ".junit.xml", "--deadline", strconv.Itoa(o.Deadline)}
	if o.NoConfirm {
		args = append(args, "--no-confirm")
	}
	data, code := run(args...)
	if err := os.WriteFile(prefix+".run.json", data, 0600); err != nil {
		fmt.Fprintln(log, err)
		return summary, 2
	}
	if err := json.Unmarshal(data, &summary); err != nil {
		fmt.Fprintln(log, err)
		return summary, 2
	}
	return summary, crawlExit(code, summary.code())
}
