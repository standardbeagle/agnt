package main

import (
	"os"
	"os/signal"

	"github.com/spf13/cobra"
	"github.com/standardbeagle/agnt/internal/crawldrive"
	"github.com/standardbeagle/agnt/internal/daemonclient"
)

func init() {
	var o crawldrive.Options
	var id string
	crawl := &cobra.Command{Use: "crawl", Short: "Run statewalk models against an isolated application"}
	driver := &cobra.Command{Use: "driver", Args: cobra.NoArgs, Short: "Connect a statewalk driver to a daemon run", Run: func(cmd *cobra.Command, _ []string) {
		c := daemonclient.NewClientWithPath(getSocketPath(cmd))
		code := crawldrive.Pipe(cmd.Context(), c, id, cmd.InOrStdin(), cmd.OutOrStdout(), cmd.ErrOrStderr())
		c.Close()
		if code != 0 {
			os.Exit(code)
		}
	}}
	driver.Flags().StringVar(&id, "run", "", "Daemon crawl run ID")
	run := &cobra.Command{Use: "run", Args: cobra.NoArgs, Short: "Check and run bound models (Pro)", Run: func(cmd *cobra.Command, _ []string) {
		ctx, cancel := signal.NotifyContext(cmd.Context(), os.Interrupt)
		code := o.Run(ctx, getSocketPath(cmd), cmd.OutOrStdout(), cmd.ErrOrStderr())
		cancel()
		if code != 0 {
			os.Exit(code)
		}
	}}
	f := run.Flags()
	f.StringArrayVar(&o.Models, "model", nil, "Model name (repeatable)")
	f.Uint64Var(&o.Seed, "seed", 0, "Mock seed (zero generates a seed)")
	f.StringVar(&o.Proxy, "proxy-id", "", "Project proxy ID")
	f.IntVar(&o.Deadline, "deadline", 300, "Statewalk deadline per request in seconds")
	f.BoolVar(&o.JSON, "json", false, "Print the run summary as JSON")
	f.BoolVar(&o.NoConfirm, "no-confirm", false, "Skip statewalk confirmation replays")
	crawl.AddCommand(run, driver)
	rootCmd.AddCommand(crawl)
}
