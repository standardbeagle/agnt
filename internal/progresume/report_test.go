package progresume

import (
	"errors"
	"slices"
	"strings"
	"testing"
	"time"
)

const testToken = "dummy-token-replace-me"

var testNow = time.Unix(1795543200, 0)

func signed(body string) string { return body + macKey + mac(body, testToken) }

// The examples of the OSC 7577 text (rev 0.6).
func TestSpecVectors(t *testing.T) {
	head := "pid=74877:time=1795543200:"
	for body, sum := range map[string]string{
		head + "argv=bnZpbQ==,LVM=,L2hvbWUvdXNlci8ubG9jYWwvc3RhdGUvbnZpbS9zZXNzaW9ucy84ZjJjMWQudmlt": "9dbb99bfb856749a87563839d7ce9062818d78cf25909db93f309e0cd3b1909b",
		head + "argv=bGF6eWdpdA==:cwd=L2hvbWUvdXNlci9zcmMvcHJvamVjdA==":                              "35cb909805c380336efd3689a125acc774a9dec8422a1d21492ebec06ca758e1",
		head + "clear=1": "c30603369f98fef581a4098be889175b0c74f0641e49f8b25f4326cb38f97c93",
	} {
		r, err := Parse(body+macKey+sum, testToken, testNow)
		if err != nil {
			t.Errorf("%s: %v", body, err)
			continue
		}
		if r.PID != 74877 {
			t.Errorf("%s: pid %d", body, r.PID)
		}
		seq, err := r.Sequence(testToken)
		if err != nil || string(seq) != "\x1b]7577;"+body+macKey+sum+"\x1b\\" {
			t.Errorf("%s: written back as %q (%v)", body, seq, err)
		}
	}
}

func TestParseRefuses(t *testing.T) {
	const head = "pid=5:time=1795543200:"
	for name, tc := range map[string]struct {
		body string
		want error
	}{
		"no mac":              {head + "clear=1", ErrIgnored},
		"a query":             {"?", ErrIgnored},
		"another token":       {head + "clear=1" + macKey + mac(head+"clear=1", strings.Repeat("x", 30)), ErrIgnored},
		"changed after":       {strings.Replace(signed(head+"clear=1"), "pid=5", "pid=6", 1), ErrIgnored},
		"too old":             {signed("pid=5:time=1795543139:clear=1"), ErrIgnored},
		"from the future":     {signed("pid=5:time=1795543261:clear=1"), ErrIgnored},
		"no pid":              {signed("time=1795543200:clear=1"), ErrIgnored},
		"neither":             {signed(head + "x=1"), ErrRejected},
		"both":                {signed(head + "argv=bHM=:clear=1"), ErrRejected},
		"clear=0":             {signed(head + "clear=0"), ErrRejected},
		"twice":               {signed(head + "argv=bHM=:argv=bHM="), ErrRejected},
		"needs unknown":       {signed(head + "argv=bHM=:need=color"), ErrRejected},
		"bad base64":          {signed(head + "argv=bHM=="), ErrRejected},
		"relative program":    {signed(head + "argv=Li9scw=="), ErrRejected},
		"option as program":   {signed(head + "argv=LWxz"), ErrRejected},
		"a line break in arg": {signed(head + "argv=bHM=,YQpi"), ErrRejected},
		"relative cwd":        {signed(head + "argv=bHM=:cwd=c3Jj"), ErrRejected},
	} {
		r, err := Parse(tc.body, testToken, testNow)
		if !errors.Is(err, tc.want) {
			t.Errorf("%s: got %v, want %v", name, err, tc.want)
		}
		if tc.want == ErrRejected && r.PID != 5 {
			t.Errorf("%s: a rejected report must name its owner", name)
		}
	}
	if r, err := Parse(signed(head+"argv=bHM:new=1:need=argv"), testToken, testNow); err != nil || !slices.Equal(r.Argv, []string{"ls"}) {
		t.Errorf("unknown keys are passed over and padding is optional: %v", err)
	}
}

func TestSequenceRefusesWhatDoesNotFit(t *testing.T) {
	long := Report{PID: 1, Time: testNow, Argv: []string{"claude", strings.Repeat("x", MaxBody)}}
	many := Report{PID: 1, Time: testNow, Argv: slices.Repeat([]string{"x"}, maxArgs+1)}
	for _, r := range []Report{long, many} {
		if _, err := r.Sequence(testToken); !errors.Is(err, ErrTooLarge) {
			t.Errorf("got %v, want ErrTooLarge", err)
		}
	}
}

func TestNewTokenIsValid(t *testing.T) {
	a, err := NewToken()
	b, _ := NewToken()
	if err != nil || !ValidToken(a) || a == b {
		t.Fatal("NewToken must give a different valid token each time")
	}
}
