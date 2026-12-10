package replaytest

import (
	"errors"
	"testing"

	"github.com/stretchr/testify/assert"
)

func TestNoSandboxFromEnvNeedsExactOptIn(t *testing.T) {
	for v, want := range map[string]bool{"": false, "0": false, "true": false, "yes": false, "1": true} {
		t.Setenv(ChromeNoSandboxEnv, v)
		assert.Equal(t, want, NoSandboxFromEnv(), "%s=%q", ChromeNoSandboxEnv, v)
	}
}

func TestSandboxFailureNamesTheOptIn(t *testing.T) {
	err := withSandboxHint(errors.New("start chromedp session: chrome failed to start: FATAL:zygote_host_impl_linux.cc No usable sandbox!"))
	assert.Contains(t, err.Error(), "No usable sandbox")
	assert.Contains(t, err.Error(), "chrome_no_sandbox: true or AGNT_CHROME_NO_SANDBOX=1")

	other := errors.New("start chromedp session: exec: \"google-chrome\": executable file not found")
	assert.Same(t, other, withSandboxHint(other), "other start failures are left as they are")
}
