package main

import (
	"io"

	"github.com/spf13/cobra"
	"github.com/standardbeagle/agnt/internal/provenance/wpplugin"
)

func init() {
	wp := &cobra.Command{Use: "wordpress", Short: "WordPress development tools"}
	wp.AddCommand(&cobra.Command{
		Use:   "plugin",
		Short: "Print the development-only template provenance mu-plugin to stdout",
		Args:  cobra.NoArgs,
		RunE: func(cmd *cobra.Command, args []string) error {
			_, err := io.WriteString(cmd.OutOrStdout(), wpplugin.Source)
			return err
		},
	})
	rootCmd.AddCommand(wp)
}
