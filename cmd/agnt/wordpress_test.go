package main

import (
	"bytes"
	"testing"

	"github.com/standardbeagle/agnt/internal/provenance/wpplugin"
	"github.com/stretchr/testify/require"
)

func TestWordPressPlugin(t *testing.T) {
	cmd, args, err := rootCmd.Find([]string{"wordpress", "plugin"})
	require.NoError(t, err)
	require.Empty(t, args)
	var buf bytes.Buffer
	cmd.SetOut(&buf)
	defer cmd.SetOut(nil)
	require.NoError(t, cmd.RunE(cmd, args))
	require.Equal(t, wpplugin.Source, buf.String())
	require.True(t, bytes.HasPrefix(buf.Bytes(), []byte("<?php")))
}
