package main

import (
	"context"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"time"

	"github.com/spf13/cobra"
	"github.com/standardbeagle/agnt/internal/daemonclient"
	"github.com/standardbeagle/agnt/internal/updater"
)

var upgradeCmd = &cobra.Command{
	Use:   "upgrade",
	Short: "Upgrade agnt to the latest version",
	Long: `Upgrade agnt to the latest version.

This command:
  1. Detects how agnt was installed (npm, pip, go, or direct download)
  2. Stops the running daemon gracefully, so it never keeps running the
     old binary after the package is replaced
  3. Updates the package using the appropriate package manager
  4. Leaves the daemon stopped — it auto-starts on the next agnt command,
     picking up the newly installed binary

Refuses to touch an install that is already at or ahead of the latest
release (e.g. a local dev build) unless --force is given.

Examples:
  agnt upgrade              # Auto-detect and upgrade
  agnt upgrade --check      # Check for updates without installing
  agnt upgrade --force      # Reinstall/downgrade even if already up to date`,
	Run: runUpgrade,
}

func init() {
	rootCmd.AddCommand(upgradeCmd)

	upgradeCmd.Flags().Bool("check", false, "Check for updates without installing")
	upgradeCmd.Flags().Bool("force", false, "Upgrade even if the local version is already newer than or equal to the latest release")
	upgradeCmd.Flags().Duration("timeout", defaultUpgradeTimeout, "Maximum time for the install step (it is killed past this)")
}

// defaultUpgradeTimeout bounds the package-manager / install-script step. It
// is a backstop against a hung installer, not a performance target: the old
// 60s default killed a cold-cache `go install` or a slow `npm install -g`
// partway through, with the daemon already stopped.
const defaultUpgradeTimeout = 10 * time.Minute

// versionIsNewer reports whether latest is a strictly higher version than
// current, prereleases included (1.0.0 is newer than 1.0.0-rc.1), by the same
// rule as the daemon's update notice. An unparsable version is an error, never
// a guess.
func versionIsNewer(latest, current string) (bool, error) {
	if _, _, _, err := updater.ParseVersion(latest); err != nil {
		return false, fmt.Errorf("latest version %q: %w", latest, err)
	}
	if _, _, _, err := updater.ParseVersion(current); err != nil {
		return false, fmt.Errorf("installed version %q: %w", current, err)
	}
	return updater.IsNewerVersion(latest, current)
}

// upgradeTools lists the executables the install step for method needs.
func upgradeTools(method installMethod, goos string) ([]string, error) {
	switch method {
	case installNPM:
		return []string{"npm"}, nil
	case installPip:
		return []string{"pip"}, nil
	case installGo:
		return []string{"go"}, nil
	case installDirect:
		if goos == "windows" {
			return []string{"powershell"}, nil
		}
		return []string{"bash", "curl"}, nil
	default:
		return nil, fmt.Errorf("unknown install method, please upgrade manually")
	}
}

// checkUpgradeRunnable verifies every tool the install step will exec is on
// PATH. lookPath is injected for tests.
func checkUpgradeRunnable(method installMethod, lookPath func(string) (string, error)) error {
	tools, err := upgradeTools(method, runtime.GOOS)
	if err != nil {
		return err
	}
	for _, tool := range tools {
		if _, err := lookPath(tool); err != nil {
			return fmt.Errorf("the %s install method needs %q, which was not found on PATH", method, tool)
		}
	}
	return nil
}

// installMethod represents how agnt was installed
type installMethod int

const (
	installUnknown installMethod = iota
	installNPM
	installPip
	installGo
	installDirect // curl/PowerShell install or manual download
)

func (m installMethod) String() string {
	switch m {
	case installNPM:
		return "npm"
	case installPip:
		return "pip"
	case installGo:
		return "go"
	case installDirect:
		return "direct"
	default:
		return "unknown"
	}
}

func runUpgrade(cmd *cobra.Command, args []string) {
	checkOnly, _ := cmd.Flags().GetBool("check")
	force, _ := cmd.Flags().GetBool("force")
	timeout, _ := cmd.Flags().GetDuration("timeout")
	socketPath := getSocketPath(cmd)

	// Detect installation method
	method, execPath := detectInstallMethod()
	fmt.Printf("Current version: %s\n", appVersion)
	fmt.Printf("Install method: %s\n", method)
	fmt.Printf("Binary path: %s\n", execPath)

	// Check for updates
	fmt.Println("\nChecking for updates...")
	latestVersion, err := checkLatestVersion(socketPath)
	if err != nil {
		fmt.Fprintf(os.Stderr, "Failed to check for updates: %v\n", err)
		os.Exit(1)
	}

	isNewer, proceed, err := decideUpgrade(appVersion, latestVersion, force)
	if err != nil {
		fmt.Fprintf(os.Stderr, "Failed to compare versions (local %s, latest %s): %v\n", appVersion, latestVersion, err)
		os.Exit(1)
	}

	if !proceed {
		if latestVersion == appVersion {
			fmt.Printf("Already at latest version (%s)\n", appVersion)
		} else {
			fmt.Printf("Local version (%s) is already newer than the latest release (%s); not downgrading.\n", appVersion, latestVersion)
			fmt.Println("Pass --force to upgrade/reinstall anyway.")
		}
		return
	}

	if isNewer {
		fmt.Printf("New version available: %s → %s\n", appVersion, latestVersion)
	} else {
		fmt.Printf("Forcing reinstall of %s (local: %s)\n", latestVersion, appVersion)
	}

	if checkOnly {
		fmt.Println("\nRun 'agnt upgrade' to install the update.")
		return
	}

	// Confirm the install step can run at all before touching the daemon.
	// Stopping it first and then discovering there is no npm/pip/go on PATH
	// left the user with their processes and proxies down and nothing upgraded.
	if err := checkUpgradeRunnable(method, exec.LookPath); err != nil {
		fmt.Fprintf(os.Stderr, "Cannot upgrade: %v\n", err)
		fmt.Fprintf(os.Stderr, "The daemon was left running; nothing was changed.\n")
		os.Exit(1)
	}

	// Stop the daemon first - critical on Windows to avoid EBUSY errors
	fmt.Println("\nStopping daemon...")
	if daemonclient.IsDaemonRunning(socketPath) {
		if err := defaultDaemonLifecycle().retire(socketPath); err != nil {
			fmt.Fprintf(os.Stderr, "Error: %v; nothing was upgraded.\n", err)
			fmt.Fprintf(os.Stderr, "Please close any applications using agnt and try again.\n")
			os.Exit(1)
		}
		// A client may have started the old version again. Only Windows locks a
		// running binary; elsewhere the install goes ahead.
		if runtime.GOOS == "windows" && daemonclient.IsDaemonRunning(socketPath) {
			fmt.Fprintf(os.Stderr, "Error: another agnt client has already started the daemon again; nothing was upgraded.\n")
			fmt.Fprintf(os.Stderr, "Please close any applications using agnt and try again.\n")
			os.Exit(1)
		}
	}

	// Run the appropriate upgrade command
	fmt.Printf("\nUpgrading via %s...\n", method)
	ctx, cancel := context.WithTimeout(context.Background(), timeout)
	defer cancel()

	if err := runPackageUpgrade(ctx, method, latestVersion, execPath); err != nil {
		errStr := err.Error()
		// Check for common locked file errors
		if strings.Contains(errStr, "EBUSY") ||
			strings.Contains(errStr, "resource busy") ||
			strings.Contains(errStr, "being used by another process") {
			fmt.Fprintf(os.Stderr, "\nUpgrade failed: binary is locked by another process.\n")
			fmt.Fprintf(os.Stderr, "\nThis usually means agnt is still running. Try:\n")
			fmt.Fprintf(os.Stderr, "  1. Close all terminals/applications using agnt\n")
			fmt.Fprintf(os.Stderr, "  2. Run: agnt daemon stop\n")
			fmt.Fprintf(os.Stderr, "  3. Run: agnt upgrade\n")
			if runtime.GOOS == "windows" {
				fmt.Fprintf(os.Stderr, "\nOn Windows, you may also need to:\n")
				fmt.Fprintf(os.Stderr, "  - Close Claude Code or other MCP clients\n")
				fmt.Fprintf(os.Stderr, "  - Kill agnt processes: taskkill /f /im agnt.exe\n")
			}
			os.Exit(1)
		}
		fmt.Fprintf(os.Stderr, "Upgrade failed: %v\n", err)
		os.Exit(1)
	}

	// Verify the upgrade
	fmt.Println("\nVerifying upgrade...")
	newVersion, err := getInstalledVersion(execPath)
	if err != nil {
		fmt.Fprintf(os.Stderr, "Warning: could not verify new version: %v\n", err)
	} else {
		fmt.Printf("New version installed: %s\n", newVersion)
		if strings.TrimPrefix(newVersion, "v") != strings.TrimPrefix(latestVersion, "v") {
			fmt.Fprintf(os.Stderr, "\nUpgrade did not take effect: %s still reports %s, expected %s.\n", execPath, newVersion, latestVersion)
			fmt.Fprintf(os.Stderr, "The %s install may have written to a different location than the binary on PATH.\n", method)
			os.Exit(1)
		}
	}

	fmt.Println("\n✓ Upgrade complete!")
	if daemonclient.IsDaemonRunning(socketPath) {
		fmt.Println("Another agnt client started a daemon during the upgrade, maybe the old version.")
		fmt.Println("Run 'agnt daemon restart' to be sure the new version runs.")
		return
	}
	fmt.Println("The daemon will auto-start on next use.")
}

// decideUpgrade reports whether latestVersion is strictly newer than
// localVersion (see versionIsNewer) and whether the caller should proceed:
// newer, or force. A local dev build ahead of the latest tag is not
// "upgraded" back to the release without force.
func decideUpgrade(localVersion, latestVersion string, force bool) (isNewer, proceed bool, err error) {
	isNewer, err = versionIsNewer(latestVersion, localVersion)
	if err != nil {
		return false, false, err
	}
	return isNewer, isNewer || force, nil
}

func detectInstallMethod() (installMethod, string) {
	execPath, err := os.Executable()
	if err != nil {
		return installUnknown, ""
	}
	// Resolve symlinks when possible, but keep the original path on failure —
	// blanking execPath would silently misclassify the install method.
	if resolved, err := filepath.EvalSymlinks(execPath); err == nil {
		execPath = resolved
	}

	// Check path patterns to determine install method
	pathLower := strings.ToLower(execPath)

	// npm: typically in node_modules or npm global bin
	if strings.Contains(pathLower, "node_modules") ||
		strings.Contains(pathLower, filepath.Join("npm", "bin")) ||
		strings.Contains(pathLower, filepath.Join("fnm", "node-versions")) ||
		strings.Contains(pathLower, filepath.Join("nvm", "versions")) {
		return installNPM, execPath
	}

	// pip: typically in site-packages or Scripts (Windows) or bin (Unix)
	if strings.Contains(pathLower, "site-packages") ||
		strings.Contains(pathLower, filepath.Join("python", "scripts")) ||
		strings.Contains(pathLower, filepath.Join("python3", "bin")) ||
		strings.Contains(pathLower, ".local/bin") {
		// Check if pip knows about agnt
		if _, err := exec.LookPath("pip"); err == nil {
			cmd := exec.Command("pip", "show", "agnt")
			if cmd.Run() == nil {
				return installPip, execPath
			}
		}
	}

	// go: typically in GOPATH/bin or GOBIN
	gopath := os.Getenv("GOPATH")
	gobin := os.Getenv("GOBIN")
	if gopath != "" && strings.HasPrefix(pathLower, strings.ToLower(gopath)) {
		return installGo, execPath
	}
	if gobin != "" && strings.HasPrefix(pathLower, strings.ToLower(gobin)) {
		return installGo, execPath
	}
	if strings.Contains(pathLower, filepath.Join("go", "bin")) {
		return installGo, execPath
	}

	// Default: assume direct install (curl/PowerShell script or manual)
	return installDirect, execPath
}

func checkLatestVersion(socketPath string) (string, error) {
	// Use the updater to check for latest version
	client := daemonclient.NewClient(daemonclient.WithSocketPath(socketPath))
	if err := client.Connect(); err == nil {
		defer client.Close()
		info, err := client.Info()
		if err == nil && info.UpdateInfo != nil && info.UpdateInfo.LatestVersion != "" {
			return info.UpdateInfo.LatestVersion, nil
		}
	}

	// Fallback: query GitHub API directly
	githubChecker := updater.NewGitHubChecker("standardbeagle/agnt")
	release, err := githubChecker.CheckLatestRelease()
	if err != nil {
		return appVersion, fmt.Errorf("failed to check for updates: %w", err)
	}

	return release.GetVersion(), nil
}

func runPackageUpgrade(ctx context.Context, method installMethod, version, execPath string) error {
	var cmd *exec.Cmd

	switch method {
	case installNPM:
		cmd = exec.CommandContext(ctx, "npm", "install", "-g", "@standardbeagle/agnt@latest")
	case installPip:
		cmd = exec.CommandContext(ctx, "pip", "install", "--upgrade", "agnt")
	case installGo:
		cmd = exec.CommandContext(ctx, "go", "install", "github.com/standardbeagle/agnt/cmd/agnt@latest")
	case installDirect:
		return runDirectUpgrade(ctx, version, execPath)
	default:
		return fmt.Errorf("unknown install method, please upgrade manually")
	}

	cmd.Stdout = os.Stdout
	cmd.Stderr = os.Stderr
	return cmd.Run()
}

func runDirectUpgrade(ctx context.Context, version, execPath string) error {
	// Run the installer published with the release being installed, not
	// whatever main holds now, so the version the user was shown is the one
	// that lands. It installs into the directory of the running binary
	// (AGNT_INSTALL_DIR), and swaps the file by rename.
	tag := "v" + strings.TrimPrefix(version, "v")
	env := append(os.Environ(),
		"AGNT_VERSION="+strings.TrimPrefix(version, "v"),
		"AGNT_INSTALL_DIR="+filepath.Dir(execPath))

	var cmd *exec.Cmd
	if runtime.GOOS == "windows" {
		cmd = exec.CommandContext(ctx, "powershell", "-NoProfile", "-Command",
			"irm https://raw.githubusercontent.com/standardbeagle/agnt/"+tag+"/install.ps1 | iex")
	} else {
		cmd = exec.CommandContext(ctx, "bash", "-c",
			"curl -fsSL https://raw.githubusercontent.com/standardbeagle/agnt/"+tag+"/install.sh | bash")
	}
	cmd.Env = env
	cmd.Stdout = os.Stdout
	cmd.Stderr = os.Stderr
	return cmd.Run()
}

func getInstalledVersion(execPath string) (string, error) {
	cmd := exec.Command(execPath, "--version")
	output, err := cmd.Output()
	if err != nil {
		return "", err
	}
	return parseVersionOutput(string(output)), nil
}

// parseVersionOutput extracts X.Y.Z from "agnt vX.Y.Z" on the first line:
// --version goes on to report the daemon ("daemon: not running"), which is not
// part of the version.
func parseVersionOutput(output string) string {
	version, _, _ := strings.Cut(strings.TrimSpace(output), "\n")
	version = strings.TrimSpace(version)
	version = strings.TrimPrefix(version, "agnt ")
	return strings.TrimPrefix(version, "v")
}
