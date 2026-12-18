package proto

import (
	"encoding/json"
	"strings"
	"testing"
	"time"
)

func TestParseISODuration(t *testing.T) {
	for s, w := range map[string]time.Duration{"P7D": 168 * time.Hour, "PT36H": 36 * time.Hour, "P1DT12H": 36 * time.Hour, "P1W": 168 * time.Hour, "PT1.5S": 1500 * time.Millisecond, "PT1H2M3.000000001S": time.Hour + 2*time.Minute + 3*time.Second + 1, "PT0S": 0} {
		d, err := ParseISODuration(s)
		if err != nil || d != w {
			t.Errorf("%s: %v %v", s, d, err)
		}
		if s == "PT1.5S" && (d+time.Second-1)/time.Second != 2 {
			t.Error("caller must round up")
		}
	}
	for _, s := range []string{"P1M", "P1Y", "garbage", "P", "PT", "P1DT", "PT1.2H", "P9999999999999999999W", "PT9223372036.854775808S"} {
		if _, err := ParseISODuration(s); err == nil || !strings.Contains(err.Error(), s) {
			t.Errorf("%s: %v", s, err)
		}
	}
}
func TestWire(t *testing.T) {
	var r Request
	if err := json.Unmarshal([]byte(`{"id":1,"op":"advance","clockBy":"P1D","clockTo":"end","protocol":1,"expect":[{"from":"A","to":"B"}]}`), &r); err != nil || r.ClockBy != "P1D" || r.ClockTo != "end" || *r.Protocol != 1 || r.Expect[0].To != "B" {
		t.Fatal(r, err)
	}
	for _, tc := range []struct {
		r    Reply
		want string
	}{
		{OK(), `{"id":0,"result":"ok"}`},
		{Done(map[string]any{"n": 2}), `{"id":0,"result":"done","fields":{"n":2}}`},
		{Refused("x", "why"), `{"id":0,"result":"refused","code":"x","message":"why"}`},
		{RefusedUncoded("why"), `{"id":0,"result":"refused","uncoded":true,"message":"why"}`},
		{Unsupported("why"), `{"id":0,"result":"unsupported","message":"why"}`},
		{Fault("why"), `{"id":0,"result":"fault","message":"why"}`},
		{Observed("S", map[string]any{"n": 0}), `{"id":0,"result":"ok","state":"S","fields":{"n":0}}`},
	} {
		b, err := json.Marshal(tc.r)
		if err != nil || string(b) != tc.want {
			t.Error(string(b), err)
		}
	}
}
