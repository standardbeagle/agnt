// Package winapp finds Microsoft's winapp command, which inspects and drives
// Windows desktop apps, and tells the AI coding tool when to use it. agnt has
// no tools of its own that repeat winapp's commands
// (docs/design/2026-12-29-windows-desktop-apps.md).
package winapp

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"regexp"
	"runtime"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/standardbeagle/agnt/internal/platform"
	"github.com/standardbeagle/agnt/internal/project"
)

// TestedVersion is the winapp agnt's guidance was tried with. winapp is a
// preview, so another version may have other commands.
const TestedVersion = "0.9.0"

const optOut = "WINAPP_CLI_TELEMETRY_OPTOUT"

// versionTimeout bounds `winapp --version`, which holds up the start of a
// session. The first run after an install is the slow one.
const versionTimeout = 5 * time.Second

var versionNumber = regexp.MustCompile(`\d+\.\d+\.\d+`)

// Status is what is known of winapp on this machine.
type Status struct {
	Supported bool   // agnt runs on Windows or in WSL, where a desktop app can run
	WSL       bool   // agnt runs in WSL and winapp on Windows
	Path      string // "" when winapp is not on the PATH
	Version   string // "" when it could not be read; Err says why
	Err       error
}

// Find looks for winapp on the PATH and asks for its version.
func Find(ctx context.Context) Status {
	return find(ctx, runtime.GOOS == "windows", platform.IsWSL())
}

func find(ctx context.Context, windows, wsl bool) Status {
	s := Status{Supported: windows || wsl, WSL: wsl}
	if !s.Supported {
		return s
	}
	name := "winapp"
	if wsl {
		name = "winapp.exe"
	}
	if s.Path, s.Err = exec.LookPath(name); s.Err != nil {
		s.Path = ""
		return s
	}
	ctx, cancel := context.WithTimeout(ctx, versionTimeout)
	defer cancel()
	cmd := exec.CommandContext(ctx, s.Path, "--version")
	cmd.Env = environ(os.Environ(), wsl)
	cmd.WaitDelay = time.Second // a child that keeps the pipe open must not hold us
	out, err := cmd.Output()
	switch v := versionNumber.Find(out); {
	case ctx.Err() != nil:
		s.Err = fmt.Errorf("no answer within %s", versionTimeout)
	case err != nil:
		s.Err = err
	case v == nil:
		s.Err = errors.New("its --version names no version")
	default:
		s.Version = string(v)
	}
	return s
}

// environ is the environment of a winapp agnt starts itself: it does not add to
// Microsoft's statistics about the user.
func environ(env []string, wsl bool) []string {
	env = append(env[:len(env):len(env)], optOut+"=1")
	if wsl {
		env = platform.CrossToWindows(env, optOut)
	}
	return env
}

func compareVersions(a, b string) int {
	return slices.CompareFunc(strings.Split(a, "."), strings.Split(b, "."), func(x, y string) int {
		m, _ := strconv.Atoi(x)
		n, _ := strconv.Atoi(y)
		return cmp.Compare(m, n)
	})
}

// GuidanceFor is the guidance for a detected project, "" when it holds no
// desktop app. It runs winapp to ask for its version.
func GuidanceFor(ctx context.Context, p *project.Project) string {
	apps := p.DesktopApps()
	if len(apps) == 0 {
		return ""
	}
	return Guidance(apps, Find(ctx))
}

// Guidance tells the AI coding tool how to work with the desktop apps.
func Guidance(apps []project.Server, s Status) string {
	var b strings.Builder
	b.WriteString("## Windows desktop app\n")
	for _, a := range apps {
		dir := a.Cwd
		if dir == "" {
			dir = "the project root"
		}
		fmt.Fprintf(&b, "- %s app in %s, started with `%s`\n", a.Desktop, dir, a.Run)
	}
	if !s.Supported {
		b.WriteString("It runs only on Windows. agnt is not on Windows or in WSL here, so it cannot be started or driven from this machine.\n")
		return b.String()
	}
	b.WriteString("Start and stop it as an agnt script, so that it gets the project's mocks. It has no page: proxy, currentpage and the page audits do not apply.\n")
	if s.Path == "" {
		b.WriteString("To inspect, click, type and take screenshots, use Microsoft's `winapp`. It is NOT on the PATH. " +
			"Ask the user to install it (`winget install Microsoft.winappcli --source winget`, on Windows) and to restart agnt after that.\n")
		return b.String()
	}
	name := "winapp"
	if s.WSL {
		name = "winapp.exe"
	}
	fmt.Fprintf(&b, "Use Microsoft's `%s` in the shell to see and drive the window, for example to check a change; agnt has no tools of its own for it.\n", name)
	switch {
	case s.Version == "":
		fmt.Fprintf(&b, "Its version could not be read (%v). These commands were tested with %s; check `%s --help` if one fails.\n", s.Err, TestedVersion, name)
	case compareVersions(s.Version, TestedVersion) < 0:
		fmt.Fprintf(&b, "Version %s is installed, older than the %s these commands were tested with. If one is missing, ask the user to update it.\n", s.Version, TestedVersion)
	case compareVersions(s.Version, TestedVersion) > 0:
		fmt.Fprintf(&b, "Version %s is installed; these commands were tested with %s. If one fails, check `%s --help`.\n", s.Version, TestedVersion, name)
	}
	for _, line := range []string{
		"Process id first: `WINAPP ui list-windows -a <app name>` prints it. Pass that id as `-a <pid>` everywhere, never a title or a name, which can match another program's window. The pid agnt shows is that of `dotnet run`, not of the app.",
		"Inspect: `WINAPP ui inspect --interactive -a <pid>` (`--json` for all details). Its first word per control is the selector.",
		"Act: `WINAPP ui invoke <selector> -a <pid>`, `WINAPP ui set-value <selector> <text> -a <pid>`.",
		"Real mouse and keyboard, on an unlocked desktop: `WINAPP ui click <selector> -a <pid>`, `WINAPP ui send-keys <text> --via send-input -a <pid>`.",
		"Wait for a result: `WINAPP ui wait-for <selector> --value <text> -a <pid>`.",
		"Screenshot of the window: `WINAPP ui screenshot --output <file> -a <pid>`.",
		"`WINAPP run <project file> -p WindowsPackageType=None` starts a copy outside agnt; without the -p it refuses an ordinary WinForms or WPF project. Use it only for what agnt's script cannot give, such as `--debug-output`.",
	} {
		b.WriteString("- " + strings.ReplaceAll(line, "WINAPP", name) + "\n")
	}
	if s.WSL {
		b.WriteString("- agnt is in WSL and the app on Windows: give winapp.exe files as Windows paths (`wslpath -w <file>`).\n")
	}
	return b.String()
}
