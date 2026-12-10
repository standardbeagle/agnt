package platform

import (
	"strings"
	"testing"
)

// The int values are what go-cli-server reports: the 32-bit status stored in
// an int32, so 0xC0000142 arrives as -1073741502. The uint32-as-int spelling
// (3221225794, what os.ProcessState.ExitCode returns on 64-bit Windows) must
// decode the same way.
const (
	dllInitFailedInt32 = -1073741502 // int32(0xC0000142)
	dllInitFailedU32   = 3221225794  // 0xC0000142
	dllNotFoundInt32   = -1073741515 // int32(0xC0000135)
)

func TestFormatExitCode(t *testing.T) {
	cases := []struct {
		code int
		want string
	}{
		{0, "0"},
		{1, "1"},
		{137, "137"},
		{-1, "-1"},
		{dllInitFailedInt32, "-1073741502 (0xC0000142 STATUS_DLL_INIT_FAILED)"},
		{dllInitFailedU32, "3221225794 (0xC0000142 STATUS_DLL_INIT_FAILED)"},
		{dllNotFoundInt32, "-1073741515 (0xC0000135 STATUS_DLL_NOT_FOUND)"},
		{int(int32(-1073741819)), "-1073741819 (0xC0000005 STATUS_ACCESS_VIOLATION)"},
		// An error-severity status with no entry still shows its hex.
		{int(int32(-1073741823)), "-1073741823 (0xC0000001)"},
		// Large negatives without the 0xC severity bits are not decoded.
		{-2, "-2"},
	}
	for _, tc := range cases {
		if got := FormatExitCode(tc.code); got != tc.want {
			t.Errorf("FormatExitCode(%d) = %q, want %q", tc.code, got, tc.want)
		}
	}
}

func TestExitCodeExplanation(t *testing.T) {
	got := ExitCodeExplanation(dllInitFailedInt32)
	want := "Windows could not initialise the process (STATUS_DLL_INIT_FAILED, 0xC0000142); this is usually desktop-heap or resource exhaustion"
	if got != want {
		t.Errorf("ExitCodeExplanation(0xC0000142) = %q, want %q", got, want)
	}
	if got := ExitCodeExplanation(dllNotFoundInt32); !strings.Contains(got, "STATUS_DLL_NOT_FOUND") {
		t.Errorf("ExitCodeExplanation(0xC0000135) = %q, want it to name STATUS_DLL_NOT_FOUND", got)
	}
	for _, code := range []int{0, 1, -1, int(int32(-1073741819))} {
		if got := ExitCodeExplanation(code); got != "" {
			t.Errorf("ExitCodeExplanation(%d) = %q, want empty", code, got)
		}
	}
}

func TestIsTransientLaunchFailure(t *testing.T) {
	for _, code := range []int{dllInitFailedInt32, dllInitFailedU32} {
		if !IsTransientLaunchFailure(code) {
			t.Errorf("IsTransientLaunchFailure(%d) = false, want true (STATUS_DLL_INIT_FAILED)", code)
		}
	}
	// A missing DLL, a crash, an ordinary failure and "no code" are not.
	for _, code := range []int{dllNotFoundInt32, int(int32(-1073741819)), 0, 1, -1, 0x142} {
		if IsTransientLaunchFailure(code) {
			t.Errorf("IsTransientLaunchFailure(%d) = true, want false", code)
		}
	}
}
