package main

import (
	"path/filepath"

	"github.com/spf13/cobra"
	"github.com/standardbeagle/agnt/internal/config"
)

var allowCmd = &cobra.Command{
	Use:   "allow [path]",
	Short: "Allow the current .agnt.kdl to run scripts and hooks",
	Args:  cobra.MaximumNArgs(1),
	RunE: func(cmd *cobra.Command, args []string) error {
		revoke, _ := cmd.Flags().GetBool("revoke")
		dir := "."
		if len(args) != 0 {
			dir = args[0]
		}
		path, err := filepath.Abs(dir)
		if err != nil {
			return err
		}
		if err := config.SetProjectAllowed(path, !revoke); err != nil {
			return err
		}
		action := "Allowed"
		if revoke {
			action = "Revoked"
		}
		cmd.Printf("%s %s\n", action, filepath.Join(path, config.AgntConfigFileName))
		return nil
	},
}

func init() {
	allowCmd.Flags().Bool("revoke", false, "Remove this project's approval")
}
