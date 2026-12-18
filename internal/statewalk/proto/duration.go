package proto

import (
	"fmt"
	"math"
	"regexp"
	"strconv"
	"strings"
	"time"
)

var fixedDuration = regexp.MustCompile(`^P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)(?:\.(\d{1,9}))?S)?)?$`)

// ParseISODuration preserves fractional seconds to nanosecond precision.
// Callers moving a whole-second clock must round a fraction up to the next second.
// Months and years have no fixed length.
func ParseISODuration(s string) (time.Duration, error) {
	m := fixedDuration.FindStringSubmatch(s)
	if m == nil || s == "P" || strings.HasSuffix(s, "T") {
		return 0, fmt.Errorf("invalid fixed ISO 8601 duration %q (years and months are not fixed)", s)
	}
	var total time.Duration
	for i, unit := range []time.Duration{7 * 24 * time.Hour, 24 * time.Hour, time.Hour, time.Minute, time.Second, time.Nanosecond} {
		part := m[i+1]
		if part == "" {
			continue
		}
		if unit == time.Nanosecond {
			part += strings.Repeat("0", 9-len(part))
		}
		n, err := strconv.ParseInt(part, 10, 64)
		if err != nil || n > int64((math.MaxInt64-total)/unit) {
			return 0, fmt.Errorf("ISO 8601 duration %q overflows time.Duration", s)
		}
		total += time.Duration(n) * unit
	}
	return total, nil
}
