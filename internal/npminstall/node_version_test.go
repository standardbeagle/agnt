package npminstall

import (
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

const preloadScript = `'use strict';
const Module = require('module');
Object.defineProperty(process, 'version', {
  value: process.env.AGNT_TEST_NODE_VERSION,
  configurable: true,
});
const origLoad = Module._load;
Module._load = function (request) {
  if (request === 'stream/promises' || request === 'node:stream/promises') {
    const err = new Error("Cannot find module '" + request + "'");
    err.code = 'MODULE_NOT_FOUND';
    throw err;
  }
  return origLoad.apply(this, arguments);
};
`

func TestInstallChecksNodeVersion(t *testing.T) {
	nodeBin, err := exec.LookPath("node")
	if err != nil {
		t.Skip("node not on PATH")
	}

	scriptPath, err := filepath.Abs(filepath.Join("..", "..", "packaging", "npm", "agnt", "scripts", "install.js"))
	if err != nil {
		t.Fatalf("resolve install.js: %v", err)
	}
	if _, err := os.Stat(scriptPath); err != nil {
		t.Fatalf("stat install.js: %v", err)
	}

	preloadPath := filepath.Join(t.TempDir(), "preload.js")
	if err := os.WriteFile(preloadPath, []byte(preloadScript), 0o600); err != nil {
		t.Fatalf("write preload: %v", err)
	}

	cases := []struct {
		version  string
		wantPass bool
	}{
		{version: "v12.22.9", wantPass: false},
		{version: "v17.9.1", wantPass: false},
		{version: "v8.10.0", wantPass: false},
		{version: "v18.0.0", wantPass: true},
		{version: "v20.11.0", wantPass: true},
	}

	for _, tc := range cases {
		t.Run(tc.version, func(t *testing.T) {
			cmd := exec.Command(nodeBin, "--require", preloadPath, scriptPath)
			cmd.Env = append(os.Environ(), "AGNT_TEST_NODE_VERSION="+tc.version)
			out, runErr := cmd.CombinedOutput()
			output := string(out)

			if runErr == nil {
				t.Fatalf("expected non-zero exit (version error or blocked stream/promises), got exit 0:\n%s", output)
			}

			if tc.wantPass {
				if !strings.Contains(output, "MODULE_NOT_FOUND") {
					t.Fatalf("expected %s to pass version check and reach stream/promises, got:\n%s", tc.version, output)
				}
				return
			}

			if strings.Contains(output, "MODULE_NOT_FOUND") {
				t.Fatalf("expected plain Node version error before stream/promises, got MODULE_NOT_FOUND:\n%s", output)
			}
			if !strings.Contains(output, tc.version) {
				t.Fatalf("expected error to report running version %q, got:\n%s", tc.version, output)
			}
			if !strings.Contains(output, ">=18") || !strings.Contains(output, "Node") {
				t.Fatalf("expected error to say Node >=18 is required, got:\n%s", output)
			}
		})
	}
}
