package coverage

import (
	"crypto/sha256"
	"fmt"
	"strings"
	"testing"
)

func TestTargetKey(t *testing.T) {
	if got := TargetKey("/orders/:id", "a|b", "x,y=z", "M.%"); got != "v1|/orders/%3Aid|p=a%7Cb|w=l|d=@seed:x%2Cy%3Dz|u=M.%25|q=-|e=-" {
		t.Fatal(got)
	}
	for i, limit := range []int{200, 160, 160, 40} {
		args := [4]string{"/", "p", "s", "u"}
		args[i] = strings.Repeat("a", limit-2)
		key := func() string { return TargetKey(args[0], args[1], args[2], args[3]) }
		args[i] += "ab"
		if !strings.Contains(key(), args[i]) {
			t.Error(key())
		}
		args[i] = args[i][:limit-2] + ":"
		h := sha256.Sum256([]byte(strings.Repeat("a", limit-2) + "%3A"))
		if !strings.Contains(key(), fmt.Sprintf("h:%x|", h[:4])) {
			t.Error(key())
		}
	}
}
