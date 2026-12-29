//go:build unix

package main

import (
	"time"

	"github.com/standardbeagle/agnt/internal/config"
)

// configuredStopGrace is settings.graceful-timeout, for the programs agnt stops
// itself instead of through the daemon.
func configuredStopGrace() time.Duration {
	if cfg, err := config.LoadGlobalConfig(); err == nil && cfg.Settings.GracefulTimeout > 0 {
		return cfg.Settings.GracefulTimeout
	}
	return config.DefaultGracefulTimeout
}
