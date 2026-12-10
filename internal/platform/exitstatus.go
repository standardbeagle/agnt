package platform

import "fmt"

// Windows NTSTATUS values a process can exit with when it is killed by the
// system rather than calling exit. They are 32-bit, and exit codes travel as
// int32 (go-cli-server's ManagedProcess), so they arrive as large negatives:
// 0xC0000142 is -1073741502.
const (
	StatusAccessViolation    uint32 = 0xC0000005
	StatusNoMemory           uint32 = 0xC0000017
	StatusInvalidImageFormat uint32 = 0xC000007B
	StatusStackOverflow      uint32 = 0xC00000FD
	StatusDLLNotFound        uint32 = 0xC0000135
	StatusEntryPointNotFound uint32 = 0xC0000139
	StatusControlCExit       uint32 = 0xC000013A
	StatusDLLInitFailed      uint32 = 0xC0000142
	StatusHeapCorruption     uint32 = 0xC0000374
	StatusStackBufferOverrun uint32 = 0xC0000409
)

type ntStatusInfo struct {
	name string
	// explanation is set for statuses that mean the program never ran, where
	// the bare name does not tell the reader what to do.
	explanation string
}

var ntStatuses = map[uint32]ntStatusInfo{
	StatusAccessViolation:    {name: "STATUS_ACCESS_VIOLATION"},
	StatusNoMemory:           {name: "STATUS_NO_MEMORY"},
	StatusInvalidImageFormat: {name: "STATUS_INVALID_IMAGE_FORMAT", explanation: "Windows could not load the program (STATUS_INVALID_IMAGE_FORMAT, 0xC000007B); a 32/64-bit mismatch between the program and a DLL it loads"},
	StatusStackOverflow:      {name: "STATUS_STACK_OVERFLOW"},
	StatusDLLNotFound:        {name: "STATUS_DLL_NOT_FOUND", explanation: "Windows could not find a DLL the program needs (STATUS_DLL_NOT_FOUND, 0xC0000135)"},
	StatusEntryPointNotFound: {name: "STATUS_ENTRYPOINT_NOT_FOUND", explanation: "a DLL the program loads lacks a function it needs (STATUS_ENTRYPOINT_NOT_FOUND, 0xC0000139); usually a DLL version mismatch"},
	StatusControlCExit:       {name: "STATUS_CONTROL_C_EXIT"},
	StatusDLLInitFailed:      {name: "STATUS_DLL_INIT_FAILED", explanation: "Windows could not initialise the process (STATUS_DLL_INIT_FAILED, 0xC0000142); this is usually desktop-heap or resource exhaustion"},
	StatusHeapCorruption:     {name: "STATUS_HEAP_CORRUPTION"},
	StatusStackBufferOverrun: {name: "STATUS_STACK_BUFFER_OVERRUN"},
}

// ntStatus returns the code as a 32-bit NTSTATUS when its top nibble is 0xC
// (error severity, no customer bit). Small negatives such as -1 ("no exit
// code" on every platform) or a program's own exit(-2) are 0xFFFFFFxx and
// stay plain numbers.
func ntStatus(code int) (uint32, bool) {
	status := uint32(code)
	if status>>28 != 0xC {
		return 0, false
	}
	return status, true
}

// FormatExitCode renders an exit code for a message. An ordinary code is its
// decimal ("1", "-1"); a Windows NTSTATUS keeps the decimal and adds the hex
// and, when known, the name: "-1073741502 (0xC0000142 STATUS_DLL_INIT_FAILED)".
// Every message that prints a managed process's exit code goes through here.
func FormatExitCode(code int) string {
	status, ok := ntStatus(code)
	if !ok {
		return fmt.Sprintf("%d", code)
	}
	if info, known := ntStatuses[status]; known {
		return fmt.Sprintf("%d (0x%08X %s)", code, status, info.name)
	}
	return fmt.Sprintf("%d (0x%08X)", code, status)
}

// ExitCodeExplanation returns a sentence naming why Windows ended the process
// for the statuses that mean the program itself never ran (loader failures),
// and "" for any other code.
func ExitCodeExplanation(code int) string {
	status, ok := ntStatus(code)
	if !ok {
		return ""
	}
	return ntStatuses[status].explanation
}

// IsTransientLaunchFailure reports whether the exit code says the process died
// during Windows loader initialisation for a reason that passes: only
// STATUS_DLL_INIT_FAILED (0xC0000142), which a service session hits when the
// desktop heap or console allocation is briefly exhausted by many processes
// starting at once. The program never ran, so launching it again is safe. A
// missing DLL (0xC0000135) or a bad image fails the same way every time.
func IsTransientLaunchFailure(code int) bool {
	status, ok := ntStatus(code)
	return ok && status == StatusDLLInitFailed
}
