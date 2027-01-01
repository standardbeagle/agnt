package main

import (
	"os"
	"strings"
	"testing"
)

func TestPanelNamesTheAppsOwnPath(t *testing.T) {
	src, err := os.ReadFile("../../../internal/proxy/scripts/indicator-thread.js")
	if err != nil {
		t.Fatal(err)
	}
	if got := newPaths("/agnt/live/", "ab12").script(string(src)); !strings.Contains(got, "(w.location.pathname.replace('/agnt/live/in/ab12', '') || '/'") {
		t.Error("indicator-thread.js no longer names the page the way panelPath expects")
	}
}

func TestPathsRoundTrip(t *testing.T) {
	p := newPaths("/agnt/live/", "ab12")
	for in, want := range map[string][2]string{
		"/agnt/live/run/ab12/pricing?x=1": {"/pricing?x=1", p.run},
		"/agnt/live/in/ab12":              {"/", p.in},
		"/agnt/live/in/ab12?a=b":          {"/?a=b", p.in},
		"/agnt/live/in/ab123/x":           {"/agnt/live/in/ab123/x", ""},
		"/api/orders":                     {"/api/orders", ""},
	} {
		if got, pre := p.split(in); got != want[0] || pre != want[1] {
			t.Errorf("split(%q) = %q, %q; want %q", in, got, pre, want)
		}
	}
	got := p.html(`<a class="x" href="/pricing">p</a><a href="//cdn/x">c</a><a href="/">h</a><iframe id="f" src="/?__devtool_frame=1"></iframe><img src="/a.png">`, p.run)
	want := `<a class="x" href="/agnt/live/run/ab12/pricing">p</a><a href="//cdn/x">c</a><a href="/agnt/live/run/ab12/">h</a><iframe id="f" src="/agnt/live/in/ab12/?__devtool_frame=1"></iframe><img src="/a.png">`
	if got != want {
		t.Errorf("html:\n got %s\nwant %s", got, want)
	}
	if got := p.strip(`{"url":"https://dev.example/agnt/live/in/ab12/pricing","path":"/agnt/live/run/ab12/"}`, "https://dev.example"); got != `{"url":"http://127.0.0.1:8080/pricing","path":"/"}` {
		t.Errorf("strip: %s", got)
	}
	if got := p.location("http://127.0.0.1:8080/login", p.in); got != "/agnt/live/in/ab12/login" {
		t.Errorf("location: %s", got)
	}
}

func TestAgntsOwnPagesOpenInsideTheDemo(t *testing.T) {
	src, err := os.ReadFile("../../../internal/proxy/scripts/outbox/message-viewer.js")
	if err != nil {
		t.Fatal(err)
	}
	if got := newPaths("/agnt/live/", "ab12").script(string(src)); !strings.Contains(got, "'/agnt/live/in/ab12/__devtool_outbox/view/'") {
		t.Error("outbox.js no longer opens a message the way ownPage expects")
	}
}
