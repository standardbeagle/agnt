package platform

import (
	"runtime"
	"strconv"
	"strings"
	"time"
)

// ProcessStartTime returns the kernel creation time of a local PID. A
// missing birth identifier cannot be replaced by the manager's launch time.
func ProcessStartTime(pid int) (time.Time, bool) {
	if runtime.GOOS == "linux" {
		info, ok := DescribePID(pid)
		return info.StartTime, ok && !info.StartTime.IsZero()
	}
	birth, ok := ProcessBirthID(pid)
	if !ok {
		return time.Time{}, false
	}
	switch runtime.GOOS {
	case "darwin":
		sec, micro, _ := strings.Cut(birth, ".")
		s, e1 := strconv.ParseInt(sec, 10, 64)
		us, e2 := strconv.ParseInt(micro, 10, 64)
		if e1 == nil && e2 == nil {
			return time.Unix(s, us*1000), true
		}
	case "windows":
		// FILETIME counts 100 ns ticks from 1601-01-01.
		ticks, err := strconv.ParseInt(birth, 10, 64)
		if err == nil {
			return time.Unix(ticks/10000000-11644473600, ticks%10000000*100), true
		}
	}
	return time.Time{}, false
}
