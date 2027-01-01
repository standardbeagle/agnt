package cirun

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"testing"

	"github.com/standardbeagle/agnt/internal/config"
	"github.com/standardbeagle/agnt/internal/replaytest"
)

// These tests start real daemons, mocks and an app, so none is parallel.

// proofApp builds the shop of testdata/webapps/ci-proof.
func proofApp(t *testing.T) string {
	t.Helper()
	bin := filepath.Join(t.TempDir(), "ci-proof")
	if runtime.GOOS == "windows" {
		bin += ".exe"
	}
	cmd := exec.CommandContext(t.Context(), "go", "build", "-o", bin, "../../testdata/webapps/ci-proof")
	if out, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("building the app: %v\n%s", err, out)
	}
	return filepath.ToSlash(bin)
}

func freeAddr(t *testing.T) string {
	t.Helper()
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer ln.Close()
	return ln.Addr().String()
}

// project is an approved project whose app is bin, on an address of its own.
func project(t *testing.T, bin, ci string) string {
	t.Helper()
	t.Setenv("XDG_STATE_HOME", t.TempDir())
	addr := freeAddr(t)
	_, port, _ := net.SplitHostPort(addr)
	dir := t.TempDir()
	kdl := fmt.Sprintf(`scripts {
    app {
        command %q
        env {
            PORT %q
        }
    }
}
mocks {
    app "http://%s"
    services {
        stripe {
            webhook "http://%s/hooks/stripe"
        }
        resend
    }
}
ci {
    %s
}
`, bin, port, addr, addr, ci)
	write(t, dir, config.AgntConfigFileName, kdl)
	app, err := os.ReadFile("../../testdata/webapps/ci-proof/.agnt/mocks/app.json")
	if err != nil {
		t.Fatal(err)
	}
	// The app answers at once, so a playbook need not give it the 5 s of a real one.
	write(t, dir, ".agnt/mocks/app.json", strings.Replace(string(app), `"wait_seconds": 5`, `"wait_seconds": 1`, 1))
	if err := config.SetProjectAllowed(dir, true); err != nil {
		t.Fatal(err)
	}
	return dir
}

func write(t *testing.T, dir, name, text string) {
	t.Helper()
	path := filepath.Join(dir, filepath.FromSlash(name))
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(text), 0o600); err != nil {
		t.Fatal(err)
	}
}

func licensed() (string, error) { return "", nil }

// run runs the project and returns the exit code and the saved report.
func run(t *testing.T, ctx context.Context, o Options) (int, *Report) {
	t.Helper()
	if o.License == nil {
		o.License = licensed
	}
	var out, log bytes.Buffer
	code := o.Run(ctx, &out, &log)
	t.Logf("exit %d\n%s%s", code, out.String(), log.String())
	runs, _ := filepath.Glob(filepath.Join(o.Dir, ".agnt", "ci", "runs", "*"))
	if len(runs) != 1 {
		t.Fatalf("%d runs are kept, want 1", len(runs))
	}
	for _, name := range []string{"report.json", "junit.xml"} {
		if b, err := os.ReadFile(filepath.Join(runs[0], name)); err != nil || len(b) == 0 {
			t.Fatalf("%s: %d bytes, %v", name, len(b), err)
		}
	}
	b, _ := os.ReadFile(filepath.Join(runs[0], "report.json"))
	rep := &Report{}
	if err := json.Unmarshal(b, rep); err != nil {
		t.Fatal(err)
	}
	if rep.ExitCode != code {
		t.Fatalf("the report says exit %d, the command %d", rep.ExitCode, code)
	}
	return code, rep
}

func wantRun(t *testing.T, o Options, code int, problem string) *Report {
	t.Helper()
	got, rep := run(t, t.Context(), o)
	if got != code || !strings.Contains(rep.Problem, problem) {
		t.Fatalf("exit %d, %q; want %d, %q", got, rep.Problem, code, problem)
	}
	return rep
}

func TestRunThatCannotStart(t *testing.T) {
	const app = "app \"http://127.0.0.1:1\"\n"
	t.Setenv("XDG_STATE_HOME", t.TempDir())
	at := func(kdl string, allow bool) string {
		dir := t.TempDir()
		if kdl != "" {
			write(t, dir, config.AgntConfigFileName, kdl)
		}
		if allow {
			if err := config.SetProjectAllowed(dir, true); err != nil {
				t.Fatal(err)
			}
		}
		return dir
	}
	t.Run("no config", func(t *testing.T) { wantRun(t, Options{Dir: at("", false)}, 2, "no ci block") })
	t.Run("no ci block", func(t *testing.T) { wantRun(t, Options{Dir: at("project {\n}\n", true)}, 2, "no ci block") })
	t.Run("not approved", func(t *testing.T) {
		wantRun(t, Options{Dir: at("ci {\n"+app+"}\n", false)}, 2, "agnt allow")
	})
	t.Run("changed since approval", func(t *testing.T) {
		dir := at("ci {\n"+app+"}\n", true)
		write(t, dir, config.AgntConfigFileName, "ci {\n"+app+"replays \"a\"\n}\n")
		wantRun(t, Options{Dir: dir}, 2, "agnt allow")
	})
	t.Run("nothing selected", func(t *testing.T) {
		wantRun(t, Options{Dir: at("ci {\n"+app+"}\n", true)}, 3, "nothing was tested")
	})
	t.Run("no license", func(t *testing.T) {
		o := Options{Dir: at("ci {\n"+app+"replays \"a\"\n}\n", true), License: func() (string, error) { return "", errors.New("no license here") }}
		rep := wantRun(t, o, 2, "no license here")
		if len(rep.Items) != 1 || rep.Items[0].Result != Incomplete {
			t.Fatalf("the replay that did not run is not in the report: %+v", rep.Items)
		}
	})
	t.Run("another server holds the address", func(t *testing.T) {
		ln, err := net.Listen("tcp", "127.0.0.1:0")
		if err != nil {
			t.Fatal(err)
		}
		defer ln.Close()
		kdl := fmt.Sprintf("scripts {\n app {\n run \"exit 1\"\n }\n}\nci {\n scripts \"app\"\n app \"http://%s\"\n replays \"a\"\n}\n", ln.Addr())
		wantRun(t, Options{Dir: at(kdl, true)}, 2, "already answers")
	})
	t.Run("the app never comes up", func(t *testing.T) {
		kdl := fmt.Sprintf("ci {\n app \"http://%s\"\n ready-timeout 1\n replays \"a\"\n}\n", freeAddr(t))
		wantRun(t, Options{Dir: at(kdl, true)}, 2, "did not come up")
	})
	t.Run("the app's script ends", func(t *testing.T) {
		kdl := fmt.Sprintf("scripts {\n app {\n run \"echo the reason; exit 3\"\n }\n}\nci {\n scripts \"app\"\n app \"http://%s\"\n replays \"a\"\n}\n", freeAddr(t))
		dir := at(kdl, true)
		wantRun(t, Options{Dir: dir}, 2, "the script app")
		logs, _ := filepath.Glob(filepath.Join(dir, ".agnt", "ci", "runs", "*", "app.log"))
		if len(logs) != 1 {
			t.Fatal("the output of the script that ended was not kept")
		}
		if b, _ := os.ReadFile(logs[0]); !strings.Contains(string(b), "the reason") {
			t.Fatalf("app.log: %q", b)
		}
	})
	// The rest of the mocks would run, and the app would call the real service.
	t.Run("a mock that is not there", func(t *testing.T) {
		kdl := fmt.Sprintf("mocks {\n app \"http://%s\"\n services {\n stripe\n sendgird\n }\n}\nci {\n replays \"a\"\n}\n", freeAddr(t))
		wantRun(t, Options{Dir: at(kdl, true)}, 2, "sendgird")
	})
	t.Run("a mock's port is taken", func(t *testing.T) {
		ln, err := net.Listen("tcp", "127.0.0.1:0")
		if err != nil {
			t.Fatal(err)
		}
		defer ln.Close()
		kdl := fmt.Sprintf("mocks {\n app \"http://%s\"\n services {\n stripe {\n port %d\n }\n }\n}\nci {\n replays \"a\"\n}\n", freeAddr(t), ln.Addr().(*net.TCPAddr).Port)
		wantRun(t, Options{Dir: at(kdl, true)}, 2, "is not available")
	})
}

// It takes over 5 s: five whole runs of agnt ci in real time, one after the
// other, each with its own daemon, mocks and app. This is the one place where
// playbooks run as a user's do; internal/mocks runs them all on a test clock.
func TestRunPlaybooks(t *testing.T) {
	bin := proofApp(t)
	const two = "scripts \"app\"\nready \"/healthz\"\nplaybooks {\nwebhook-duplicate seed=2\nwebhook-forged seed=4\n}\n"
	t.Run("all pass", func(t *testing.T) {
		dir := project(t, bin, two)
		rep := wantRun(t, Options{Dir: dir}, 0, "")
		if len(rep.Items) != 2 || rep.Items[0].Seed != 2 || len(rep.Items[0].Checks) == 0 {
			t.Fatalf("%+v", rep.Items)
		}
		logs, _ := filepath.Glob(filepath.Join(dir, ".agnt", "ci", "runs", "*", "app.log"))
		if len(logs) != 1 {
			t.Fatalf("the app's output was not kept: %v", logs)
		}
		if b, _ := os.ReadFile(logs[0]); !strings.Contains(string(b), "ci-proof on") {
			t.Fatalf("app.log: %q", b)
		}
		// Nothing it started is left.
		cfg, err := config.LoadAllowedConfig(dir)
		if err != nil {
			t.Fatal(err)
		}
		if answers(t.Context(), cfg.CI.App) {
			t.Fatal("the app still runs")
		}
	})
	t.Run("a defect", func(t *testing.T) {
		t.Setenv("CI_PROOF_DEFECT", "ships-twice")
		rep := wantRun(t, Options{Dir: project(t, bin, two)}, 1, "")
		if rep.Items[0].Result != Failed || rep.Items[1].Result != Passed {
			t.Fatalf("one playbook failed and the next still runs: %+v", rep.Items)
		}
	})
	t.Run("an unknown playbook", func(t *testing.T) {
		rep := wantRun(t, Options{Dir: project(t, bin, strings.Replace(two, "webhook-forged", "webhook-frogged", 1))}, 2, "")
		if rep.Items[0].Result != Passed || rep.Items[1].Result != CouldNotRun {
			t.Fatalf("%+v", rep.Items)
		}
	})
	t.Run("a check that cannot be made", func(t *testing.T) {
		dir := project(t, bin, two)
		app := filepath.Join(dir, ".agnt", "mocks", "app.json")
		b, err := os.ReadFile(app)
		if err != nil {
			t.Fatal(err)
		}
		// An order state agnt was not told about.
		write(t, dir, ".agnt/mocks/app.json", strings.Replace(string(b), `"field": "status"`, `"field": "state"`, 1))
		if code, rep := run(t, t.Context(), Options{Dir: dir}); code == 0 {
			t.Fatalf("passed without reading an order: %+v", rep.Items)
		}
	})
	t.Run("stopped", func(t *testing.T) {
		ctx, cancel := context.WithCancel(t.Context())
		dir := project(t, bin, strings.Replace(two, "playbooks {", "replays \"checkout\"\nplaybooks {", 1))
		scenario(t, dir, 1, true)
		o := Options{Dir: dir, replayer: func(string) replaytest.SeedRunner {
			return runner(func(sc *replaytest.Scenario) *replaytest.Report { cancel(); return passing(sc) })
		}}
		code, rep := run(t, ctx, o)
		if code != 3 || !strings.Contains(rep.Problem, "stopped") {
			t.Fatalf("exit %d, %q", code, rep.Problem)
		}
	})
}

type runner func(sc *replaytest.Scenario) *replaytest.Report

func (r runner) RunSeed(_ context.Context, sc *replaytest.Scenario, _ string) (*replaytest.Report, error) {
	rep := r(sc)
	if rep == nil {
		return nil, errors.New("no browser")
	}
	return rep, nil
}

func passing(sc *replaytest.Scenario) *replaytest.Report {
	rep := replaytest.NewReport(sc.Name)
	rep.AddSeedResult("baseline", true, nil)
	return rep
}

func scenario(t *testing.T, dir string, steps int, baseline bool) string {
	t.Helper()
	sc := &replaytest.Scenario{Name: "checkout", BaseURL: "http://127.0.0.1:1/"}
	for i := range steps {
		step := replaytest.Step{Index: i, Kind: replaytest.StepNavigate, Selector: "/"}
		if baseline {
			step.DOMSkeleton = []string{"L main"}
		}
		sc.Steps = append(sc.Steps, step)
	}
	if err := replaytest.NewStore(dir).SaveScenario(sc); err != nil {
		t.Fatal(err)
	}
	return filepath.Join(dir, ".agnt", "replaytests", "checkout.json")
}

func TestReplay(t *testing.T) {
	for _, tc := range []struct {
		name  string
		steps int
		run   runner
		want  Result
	}{
		{"passes", 1, passing, Passed},
		{"fails", 1, func(sc *replaytest.Scenario) *replaytest.Report {
			rep := replaytest.NewReport(sc.Name)
			rep.AddSeedResult("baseline", false, []string{"the button is gone"})
			return rep
		}, Failed},
		{"crashes", 1, func(sc *replaytest.Scenario) *replaytest.Report {
			rep := passing(sc)
			rep.AddCrash("/", "", "x is undefined")
			return rep
		}, Failed},
		{"has nothing to compare with", 1, func(sc *replaytest.Scenario) *replaytest.Report {
			rep := passing(sc)
			sc.Steps[0].DOMSkeleton = []string{"main"}
			rep.BaselineCaptured = 1
			return rep
		}, Incomplete},
		{"looks at a blank page", 1, func(sc *replaytest.Scenario) *replaytest.Report {
			sc.Steps[0].DOMSkeleton = nil // the driver found nothing to keep
			return passing(sc)
		}, Incomplete},
		{"misses the page's script", 1, func(sc *replaytest.Scenario) *replaytest.Report {
			rep := passing(sc)
			rep.StaticAssets = &replaytest.StaticAssetOutcome{Missing: []string{"/shop.js (404)"}}
			return rep
		}, Failed},
		{"has no steps", 0, passing, Incomplete},
		{"has no browser", 1, func(*replaytest.Scenario) *replaytest.Report { return nil }, CouldNotRun},
	} {
		t.Run(tc.name, func(t *testing.T) {
			dir, out := t.TempDir(), t.TempDir()
			path := scenario(t, dir, tc.steps, tc.want != Incomplete)
			before, err := os.ReadFile(path)
			if err != nil {
				t.Fatal(err)
			}
			it := Options{Dir: dir, replayer: func(string) replaytest.SeedRunner { return tc.run }}.replay(t.Context(), "checkout", "http://127.0.0.1:1", out)
			if it.Result != tc.want || it.Result != Passed && it.Reason == "" && len(it.Checks) == 0 {
				t.Fatalf("%+v, want %s", it, tc.want)
			}
			if after, _ := os.ReadFile(path); !bytes.Equal(before, after) {
				t.Fatal("the run changed the scenario")
			}
		})
	}
	t.Run("is not there", func(t *testing.T) {
		if it := (Options{Dir: t.TempDir()}).replay(t.Context(), "checkout", "", t.TempDir()); it.Result != CouldNotRun {
			t.Fatalf("%+v", it)
		}
	})
}
