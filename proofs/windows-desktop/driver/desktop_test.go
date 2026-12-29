package main

import (
	"bufio"
	"bytes"
	"encoding/json"
	"fmt"
	"image/png"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"
)

// Set by the workflow: folders as this system writes them. In WSL that is /mnt/...
var (
	artifacts = os.Getenv("PROOF_ARTIFACTS") // holds app/, relay.exe and what the tests write
	winappExe = os.Getenv("PROOF_WINAPP")
)

const patience = 45 * time.Second // bounds a failure, never paces a test

var apps = []string{"WinFormsEntry", "WpfEntry"}

func TestMain(m *testing.M) {
	if artifacts == "" || winappExe == "" {
		fmt.Println("skipped: needs PROOF_ARTIFACTS and PROOF_WINAPP, see .github/workflows/proof-windows-desktop.yml")
		return
	}
	// agnt's own calls do not add to Microsoft's statistics about the user.
	os.Setenv("WINAPP_CLI_TELEMETRY_OPTOUT", "1")
	os.Setenv("WSLENV", os.Getenv("WSLENV")+":WINAPP_CLI_TELEMETRY_OPTOUT") // which variables cross from WSL
	os.Exit(m.Run())
}

// win writes a path as a Windows program needs it.
func win(t testing.TB, path string) string {
	if runtime.GOOS == "windows" {
		return path
	}
	out, err := exec.Command("wslpath", "-w", path).Output()
	if err != nil {
		t.Fatalf("wslpath %s: %v", path, err)
	}
	return strings.TrimSpace(string(out))
}

// transcript returns a winapp that keeps what was asked, answered and how long it took.
func transcript(t testing.TB) Winapp {
	name := filepath.Join(artifacts, "transcript-"+runtime.GOOS+"-"+strings.ReplaceAll(t.Name(), "/", "-")+".txt")
	log, err := os.Create(name)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { log.Close() })
	return func(args ...string) (string, error) {
		cmd := exec.Command(winappExe, args...)
		var out, errs bytes.Buffer
		cmd.Stdout, cmd.Stderr = &out, &errs
		start := time.Now()
		err := cmd.Run()
		fmt.Fprintf(log, "> winapp %s\n[%d ms, %v]\n%s%s\n", strings.Join(args, " "), time.Since(start).Milliseconds(), err, out.String(), errs.String())
		if err != nil {
			err = fmt.Errorf("%w: %s", err, errs.String())
		}
		return out.String(), err
	}
}

type app struct {
	t      testing.TB
	pid    string
	in     io.WriteCloser
	lines  chan map[string]any
	raw    *strings.Builder // everything that crossed, to look for what must not
	winapp Winapp
}

func start(t testing.TB, name string, options ...string) *app {
	args := append(options, win(t, filepath.Join(artifacts, "app", name, name+".exe")))
	cmd := exec.Command(filepath.Join(artifacts, "relay.exe"), args...)
	cmd.Stderr = os.Stderr
	in, _ := cmd.StdinPipe()
	out, _ := cmd.StdoutPipe()
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	a := &app{t: t, in: in, lines: make(chan map[string]any, 1000), raw: &strings.Builder{}, winapp: transcript(t)}
	go func() {
		defer close(a.lines)
		for s := bufio.NewScanner(out); s.Scan(); {
			var m map[string]any
			if json.Unmarshal(s.Bytes(), &m) == nil {
				m["raw"] = s.Text()
				a.lines <- m
			}
		}
	}()
	t.Cleanup(func() { in.Close(); cmd.Wait() })
	a.pid = fmt.Sprint(int(a.next("started")["pid"].(float64)))
	if _, err := a.winapp("ui", "wait-for", "save", "-a", a.pid, "--timeout", "30000"); err != nil {
		t.Fatalf("%s did not open its window: %v", name, err)
	}
	return a
}

func helper(t testing.TB) string {
	return "-helper=" + win(t, filepath.Join(artifacts, "app", "Agnt.AppHelper", "Agnt.AppHelper.dll"))
}

// next waits for the next line of one kind; lines before it are kept in raw only.
func (a *app) next(op string) map[string]any {
	a.t.Helper()
	limit := time.After(patience)
	for {
		select {
		case m, ok := <-a.lines:
			if !ok {
				a.t.Fatalf("the relay ended while waiting for %q; so far:\n%s", op, a.raw)
			}
			a.raw.WriteString(m["raw"].(string) + "\n")
			if m["op"] == op {
				return m
			}
		case <-limit:
			a.t.Fatalf("no %q; so far:\n%s", op, a.raw)
		}
	}
}

func (a *app) must(args ...string) string {
	a.t.Helper()
	out, err := a.winapp(append(args, "-a", a.pid)...)
	if err != nil {
		a.t.Fatalf("winapp %s: %v", strings.Join(args, " "), err)
	}
	return out
}

func (a *app) status(want string) {
	a.t.Helper()
	a.must("ui", "wait-for", "status", "--value", want, "--timeout", "10000")
}

// person does what somebody at the desk would: a real mouse and real keys.
func (a *app) person(password string) {
	a.t.Helper()
	a.must("ui", "click", "customer")
	a.must("ui", "send-keys", "Ada Lovelace", "--via", "send-input")
	a.must("ui", "click", "password")
	a.must("ui", "send-keys", password, "--verbatim", "--via", "send-input")
	a.must("ui", "click", "express")
	a.must("ui", "click", "save")
	a.status("Saved Ada Lovelace, express")
}

// What winapp does alone, with nothing of agnt's in the app.
func TestWinappDrivesTheApp(t *testing.T) {
	for _, name := range apps {
		t.Run(name, func(t *testing.T) {
			a := start(t, name)
			a.must("ui", "inspect", "--interactive")
			a.must("ui", "inspect", "--json")
			a.must("ui", "set-value", "customer", "Ada")
			a.must("ui", "invoke", "express", "--action", "toggle-on")
			a.must("ui", "invoke", "save")
			a.status("Saved Ada, express")
			a.person0("Bo")
			shot := filepath.Join(artifacts, "shot-"+runtime.GOOS+"-"+name+".png")
			a.must("ui", "screenshot", "--output", win(t, shot))
			notBlank(t, shot)
		})
	}
}

func (a *app) person0(name string) {
	a.must("ui", "click", "customer")
	a.must("ui", "send-keys", "ctrl+a", "--via", "send-input")
	a.must("ui", "send-keys", name, "--via", "send-input")
	a.must("ui", "click", "save")
	a.status("Saved " + name + ", express")
}

func notBlank(t *testing.T, file string) {
	f, err := os.Open(file)
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	img, err := png.Decode(f)
	if err != nil {
		t.Fatal(err)
	}
	colors := map[any]bool{}
	for y := img.Bounds().Min.Y; y < img.Bounds().Max.Y; y++ {
		for x := img.Bounds().Min.X; x < img.Bounds().Max.X; x++ {
			colors[img.At(x, y)] = true
		}
	}
	if len(colors) < 10 {
		t.Fatalf("%s has only %d colours: %v", file, len(colors), img.Bounds())
	}
}

// What is known outside when a button's code throws, and what the helper adds.
func TestErrors(t *testing.T) {
	for _, name := range apps {
		t.Run(name, func(t *testing.T) {
			a := start(t, name, helper(t))
			a.next("hello")
			if name == "WpfEntry" {
				if m := a.next("error"); m["source"] != "wpf-binding" || !strings.Contains(m["message"].(string), "Totl") {
					t.Fatalf("the binding error: %v", m)
				}
			}
			// Its answer is in the transcript. In a WinForms app the exception goes
			// back to winapp and no further; in a WPF app winapp hears nothing.
			out, err := a.winapp("ui", "invoke", "fail", "-a", a.pid)
			if name == "WinFormsEntry" {
				if err == nil || !strings.Contains(out+err.Error(), "0x80131509") {
					t.Fatalf("winapp said nothing of the exception: %v\n%s", err, out)
				}
				a.must("ui", "click", "save") // the app is still there, and has nothing to tell
				a.status("Saved ")
				for len(a.lines) > 0 {
					a.nextAny()
				}
				if strings.Contains(a.raw.String(), `"op":"error"`) {
					t.Fatalf("the helper heard of it after all:\n%s", a.raw)
				}
				a.must("ui", "click", "fail") // as a person would: now the app shows its error dialog
			} else if err != nil {
				t.Fatalf("winapp noticed after all: %v", err)
			}
			m := a.next("error")
			if m["type"] != "System.InvalidOperationException" || m["message"] != "the price list is missing" || !strings.Contains(m["stack"].(string), "Entry") {
				t.Fatalf("the exception: %v", m)
			}
			if name == "WpfEntry" && m["handled"] != true {
				t.Fatalf("the app swallowed it and that is not said: %v", m)
			}
			a.winapp("ui", "list-windows", "-a", a.pid)
			for len(a.lines) > 0 {
				a.nextAny()
			}
			if strings.Contains(a.raw.String(), `"stderr"`) {
				t.Errorf("the app said something on stderr, so the helper is not the only one to know:\n%s", a.raw)
			}
		})
	}
}

func TestRecordAndReplay(t *testing.T) {
	const password = "hunter2 x"
	for _, name := range apps {
		t.Run(name, func(t *testing.T) {
			a := start(t, name, helper(t))
			a.next("hello")
			a.must("ui", "click", "save") // before anybody asked for a recording
			a.status("Saved ")
			fmt.Fprintln(a.in, "record on")
			a.next("recording")
			if strings.Contains(a.raw.String(), `"step"`) {
				t.Fatalf("a step was sent before a recording was asked for:\n%s", a.raw)
			}
			a.person(password)
			texts, err := Texts(a.winapp, a.pid)
			if err != nil {
				t.Fatal(err)
			}
			fmt.Fprintln(a.in, "record off")
			flow := Flow{Texts: texts}
			for {
				m := a.nextAny()
				if m["op"] == "recording" {
					break
				}
				if m["op"] == "step" {
					var s Step
					json.Unmarshal([]byte(m["raw"].(string)), &s)
					flow.Steps = append(flow.Steps, s)
				}
			}
			file, _ := json.MarshalIndent(flow, "", "  ")
			os.WriteFile(filepath.Join(artifacts, "flow-"+runtime.GOOS+"-"+name+".json"), file, 0o644)

			got := ""
			for _, s := range flow.Steps {
				got += fmt.Sprintf("%s %s %q %v\n", s.Action, s.ID, s.Value, s.Secret)
			}
			want := "set-value customer \"Ada Lovelace\" false\nset-value password \"\" true\ntoggle-on express \"\" false\ninvoke save \"\" false\n"
			if got != want {
				t.Fatalf("recorded:\n%swant:\n%s", got, want)
			}
			if strings.Contains(a.raw.String(), "hunter2") {
				t.Fatal("the password left the app")
			}
			if flow.Texts["status"] != "Saved Ada Lovelace, express" {
				t.Fatalf("the texts: %v", flow.Texts)
			}
			a.in.Close()

			b := start(t, name)
			if err := Replay(b.winapp, b.pid, flow); err == nil || !strings.Contains(err.Error(), "FLOW_SECRET_PASSWORD") {
				t.Fatalf("a missing password must stop the replay by name: %v", err)
			}
			b.in.Close()
			t.Setenv("FLOW_SECRET_PASSWORD", password)
			c := start(t, name)
			if err := Replay(c.winapp, c.pid, flow); err != nil {
				t.Fatalf("the unchanged app: %v", err)
			}
			c.in.Close()
			d := start(t, name, "-env=ENTRY_BROKEN=1")
			err = Replay(d.winapp, d.pid, flow)
			if err == nil || !strings.Contains(err.Error(), `status says "Saved Ada Lovelace", the recording said "Saved Ada Lovelace, express"`) {
				t.Fatalf("the broken app must fail, and say where: %v", err)
			}
		})
	}
}

func TestNothingFromBeforeTheRecording(t *testing.T) {
	for _, name := range apps {
		t.Run(name, func(t *testing.T) {
			a := start(t, name, helper(t))
			a.next("hello")
			a.must("ui", "click", "customer")
			a.must("ui", "send-keys", "before", "--verbatim", "--via", "send-input")
			fmt.Fprintln(a.in, "record on")
			a.next("recording")
			a.must("ui", "click", "save")
			a.status("Saved before")
			if s := a.next("step"); s["id"] != "save" {
				t.Fatalf("typed before the recording: %v", s)
			}
		})
	}
}

func (a *app) nextAny() map[string]any {
	select {
	case m, ok := <-a.lines:
		if !ok {
			a.t.Fatal("the relay ended")
		}
		a.raw.WriteString(m["raw"].(string) + "\n")
		return m
	case <-time.After(patience):
		a.t.Fatalf("nothing more; so far:\n%s", a.raw)
		return nil
	}
}

// The comparison: the same person, recorded through UI Automation from outside.
func TestRecordingFromOutside(t *testing.T) {
	for _, name := range apps {
		t.Run(name, func(t *testing.T) {
			a := start(t, name)
			var list struct {
				Windows []struct {
					Hwnd int64 `json:"hwnd"`
				} `json:"windows"`
			}
			out := a.must("ui", "inspect", "--json")
			if json.Unmarshal([]byte(out), &list) != nil || len(list.Windows) == 0 {
				t.Fatalf("no window in %s", out)
			}
			cmd := exec.Command(filepath.Join(artifacts, "app", "OutsideRecorder", "OutsideRecorder.exe"), fmt.Sprint(list.Windows[0].Hwnd))
			in, _ := cmd.StdinPipe()
			pipe, _ := cmd.StdoutPipe()
			cmd.Stderr = os.Stderr
			if err := cmd.Start(); err != nil {
				t.Fatal(err)
			}
			r := bufio.NewReader(pipe)
			r.ReadString('\n') // "listening"
			a.person("hunter2")
			in.Close()
			seen, _ := io.ReadAll(r)
			cmd.Wait()
			os.WriteFile(filepath.Join(artifacts, "outside-"+runtime.GOOS+"-"+name+".txt"), seen, 0o644)
			t.Logf("seen from outside:\n%s", seen)
			// The finding itself: UI Automation tells of a press on Save and the
			// state of a check box in WPF, and of neither in WinForms.
			for _, told := range []string{"invoked save", "changed express TogglePatternIdentifiers.ToggleStateProperty=1"} {
				if got := strings.Contains(string(seen), told); got != (name == "WpfEntry") {
					t.Errorf("%q told: %v", told, got)
				}
			}
			if !strings.Contains(string(seen), "=Ada Lovelace") || !strings.Contains(string(seen), "Saved Ada Lovelace, express") {
				t.Error("premise broken: the recorder did not see the person at all")
			}
		})
	}
}

// The projects are not touched, so there is nothing of agnt's to ship.
func TestTheAppsHoldNothingOfAgnts(t *testing.T) {
	for _, name := range apps {
		files, err := os.ReadDir(filepath.Join(artifacts, "app", name))
		if err != nil || len(files) == 0 {
			t.Fatal("premise broken: no app", err)
		}
		for _, f := range files {
			b, _ := os.ReadFile(filepath.Join(artifacts, "app", name, f.Name()))
			if strings.Contains(f.Name(), "Agnt") || bytes.Contains(b, []byte("Agnt.")) {
				t.Errorf("%s/%s names agnt", name, f.Name())
			}
		}
	}
}

// Each refusal is asked for by its own words, and the app must go on working.
func TestWhoMayDriveTheHelper(t *testing.T) {
	refused := func(t *testing.T, says string, options ...string) {
		a := start(t, "WpfEntry", append(options, helper(t))...)
		m := a.nextAny()
		if m["op"] == "helper-gone" { // the closed connection may be noticed before the words are read
			m = a.nextAny()
		}
		if m["op"] == "hello" {
			t.Fatal("not refused: the app says hello")
		}
		if m["op"] != "stderr" || !strings.Contains(m["text"].(string), says) {
			t.Fatalf("refused for another reason: %v", m)
		}
		a.must("ui", "invoke", "save")
		a.status("Saved ")
		if strings.Contains(a.raw.String(), `"hello"`) {
			t.Fatal("the app talked before it refused")
		}
	}
	t.Run("another machine", func(t *testing.T) {
		refused(t, "must be a full path on this machine", `-dial=\\localhost\no-such-share\s.sock`)
	})
	t.Run("somebody who did not start the app", func(t *testing.T) { refused(t, "did not know the token", "-bad-token") })
	t.Run("another user", func(t *testing.T) {
		other := os.Getenv("AGNT_PROOF_OTHER_USER_SOCKET")
		if other == "" {
			t.Skip("needs tests/listen-as-other-user.ps1")
		}
		refused(t, "belongs to another user", "-dial="+other)
	})
}
