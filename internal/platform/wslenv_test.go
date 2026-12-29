package platform

import (
	"testing"

	"github.com/stretchr/testify/assert"
)

func TestCrossToWindows(t *testing.T) {
	for name, tc := range map[string]struct {
		env   []string
		names []string
		want  string
	}{
		"none yet":                       {nil, []string{"A", "B"}, "A/w:B/w"},
		"the user's stay":                {[]string{"WSLENV=GOPATH/l:WT_SESSION:"}, []string{"A"}, "GOPATH/l:WT_SESSION::A/w"},
		"already crosses":                {[]string{"WSLENV=A/p:B:C/wp"}, []string{"A", "B", "C"}, "A/p:B:C/wp"},
		"crosses the other way only":     {[]string{"WSLENV=A/u"}, []string{"A"}, "A/u:A/w"},
		"the last WSLENV counts":         {[]string{"WSLENV=X", "WSLENV=Y"}, []string{"A"}, "Y:A/w"},
		"a name is a whole entry":        {[]string{"WSLENV=AB"}, []string{"A"}, "AB:A/w"},
		"the same name twice, one entry": {nil, []string{"A", "A"}, "A/w"},
	} {
		t.Run(name, func(t *testing.T) {
			got := CrossToWindows(tc.env, tc.names...)
			assert.Equal(t, "WSLENV="+tc.want, got[len(got)-1])
			assert.Equal(t, tc.env, append([]string(nil), got[:len(tc.env)]...))
		})
	}
	assert.Equal(t, []string{"P=1"}, CrossToWindows([]string{"P=1"}))
}
