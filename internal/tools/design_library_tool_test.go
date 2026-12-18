package tools

import (
	"context"
	"strings"
	"testing"
	"time"

	"github.com/standardbeagle/agnt/internal/license"
)

// Every action needs component_extract; crawl needs whole_site too. The
// refusal names the capability, and no daemon call is made (dt is nil: a
// call would panic).
func TestDesignLibraryToolGate(t *testing.T) {
	future := time.Now().Add(30 * 24 * time.Hour)
	cases := []struct {
		name   string
		mgr    *license.Manager
		action string
		want   string
	}{
		{"no licence", license.NewManager(), "status", "component_extract"},
		{"other caps", managerWith(t, future, license.CapAdvancedTesting, license.CapWholeSite), "summary", "component_extract"},
		{"crawl without whole_site", managerWith(t, future, license.CapComponentExtract), "crawl", "whole_site"},
	}
	for _, c := range cases {
		t.Setenv("HOME", t.TempDir())
		h := makeDesignLibraryHandler(c.mgr, nil)
		res, _, err := h(context.Background(), nil, DesignLibraryInput{Action: c.action})
		if err != nil || res == nil || !res.IsError || !strings.Contains(mocksText(res), c.want) || !strings.Contains(mocksText(res), "agnt Pro") {
			t.Errorf("%s: %v %q", c.name, err, mocksText(res))
		}
	}
}

func TestDesignLibraryToolValidation(t *testing.T) {
	yes := true
	neg := -1
	for _, in := range []DesignLibraryInput{
		{Action: "nuke"},
		{Action: "status", States: &yes},
		{Action: "summary", Offset: -1},
		{Action: "status", Global: &yes},
		{Action: "crawl", Start: []string{"https://evil.example/"}},
		{Action: "crawl", Start: []string{"//evil.example/"}},
		{Action: "crawl", MaxPages: -1},
		{Action: "crawl", Wait: &neg},
	} {
		if err := validateDesignLibraryInput(in); err == nil {
			t.Errorf("accepted %+v", in)
		}
	}
	if err := validateDesignLibraryInput(DesignLibraryInput{Action: "crawl", States: &yes, Start: []string{"/", "/pricing"}}); err != nil {
		t.Errorf("refused a good crawl: %v", err)
	}
}
