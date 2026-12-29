package main

import (
	"context"
	"fmt"
	"io"
	"os"
	"os/signal"
	"syscall"

	"github.com/spf13/cobra"
	"github.com/standardbeagle/agnt/internal/cirun"
	"github.com/standardbeagle/agnt/internal/license"
)

func init() {
	var asJSON bool
	run := &cobra.Command{
		Use:   "run",
		Short: "Play the failure playbooks and replays of the ci block (Pro)",
		Long: `Start the app with its mocks, play the failure playbooks and recorded replays
that the ci block of .agnt.kdl names, and leave a report in .agnt/ci/runs/<id>/
(junit.xml and report.json).

Exit codes: 0 everything ran and passed, 1 a check failed, 2 could not run,
3 incomplete or nothing was tested.

In a build job, ` + license.CIKeyEnv + ` holds the team CI key. Elsewhere an
installed license with advanced_testing is used.`,
		Args: cobra.NoArgs,
		Run: func(cmd *cobra.Command, _ []string) {
			ctx, cancel := signal.NotifyContext(cmd.Context(), os.Interrupt, syscall.SIGTERM, syscall.SIGHUP)
			code := runCI(ctx, asJSON, cmd.OutOrStdout(), cmd.ErrOrStderr())
			cancel()
			if code != 0 {
				os.Exit(code)
			}
		},
	}
	run.Flags().BoolVar(&asJSON, "json", false, "Print the report as JSON")
	ciCmd.AddCommand(run)
}

// runCI runs the project in the working directory. The key is read once and
// leaves the environment before anything is started, so that the app and its
// scripts do not inherit it.
func runCI(ctx context.Context, asJSON bool, out, log io.Writer) int {
	key, set := os.LookupEnv(license.CIKeyEnv)
	if err := os.Unsetenv(license.CIKeyEnv); err != nil {
		fmt.Fprintln(log, "agnt ci run:", err)
		return cirun.CouldNotRun.ExitCode()
	}
	dir, err := os.Getwd()
	if err != nil {
		fmt.Fprintln(log, "agnt ci run:", err)
		return cirun.CouldNotRun.ExitCode()
	}
	return cirun.Options{Dir: dir, JSON: asJSON, License: func() (string, error) {
		return license.CheckCI(key, set, license.NewManager())
	}}.Run(ctx, out, log)
}
