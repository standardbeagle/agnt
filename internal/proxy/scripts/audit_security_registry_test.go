package scripts

import (
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"testing"

	"github.com/standardbeagle/agnt/internal/secaudit"
)

// The browser-engine security checks live in two places that must never drift:
// secaudit.Checks (Engine:"browser"), which the docs coverage table and every
// report are generated from, and the shipped audit-security-checks.js, which
// actually runs them in the page. The Go hole/twin harness cannot exercise a
// browser check, so these guards stand in for it: the two lists must be the
// same set, and every browser check must have a jstest that plants its hole and
// a twin that stays quiet (proven green in the jstest tier, make test-js).

func browserChecksFromRegistry() []string {
	var ids []string
	for _, c := range secaudit.Checks {
		if c.Engine == "browser" {
			ids = append(ids, c.ID)
		}
	}
	sort.Strings(ids)
	return ids
}

var jsCheckIDRe = regexp.MustCompile(`\bid:\s*'([a-z0-9-]+)'`)

func browserChecksFromJS(t *testing.T) []string {
	t.Helper()
	src, err := os.ReadFile("audit-security-checks.js")
	if err != nil {
		t.Fatalf("read audit-security-checks.js: %v", err)
	}
	// Only the CHECKS array at the top declares `id: '...'`; stop at run().
	head := string(src)
	if i := strings.Index(head, "function finding("); i > 0 {
		head = head[:i]
	}
	var ids []string
	for _, m := range jsCheckIDRe.FindAllStringSubmatch(head, -1) {
		ids = append(ids, m[1])
	}
	sort.Strings(ids)
	return ids
}

func TestBrowserChecks_RegistryMatchesShippedJS(t *testing.T) {
	reg := browserChecksFromRegistry()
	js := browserChecksFromJS(t)
	if len(reg) == 0 {
		t.Fatal("no Engine:\"browser\" checks in secaudit.Checks")
	}
	if strings.Join(reg, ",") != strings.Join(js, ",") {
		t.Fatalf("browser check registry drift:\n  secaudit.Checks: %v\n  audit-security-checks.js: %v", reg, js)
	}
}

func TestBrowserChecks_EveryCheckHasAJSTest(t *testing.T) {
	src, err := os.ReadFile(filepath.Join("jstest", "audit-security-checks.test.js"))
	if err != nil {
		t.Fatalf("read jstest/audit-security-checks.test.js: %v", err)
	}
	test := string(src)
	for _, id := range browserChecksFromRegistry() {
		if !strings.Contains(test, "'"+id+"'") {
			t.Errorf("browser check %q has no case in jstest/audit-security-checks.test.js (plant a hole and a quiet twin)", id)
		}
	}
}
