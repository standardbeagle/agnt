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

// jsIssueTypeRe reads the issue types the passive audit (audit-security.js)
// emits: every literal issue type follows its `id: generateId(...)` line.
// jstest/audit-security-issues.test.js reads the file the same way and fails
// when its case table drifts from it.
var jsIssueTypeRe = regexp.MustCompile(`generateId\([^)]*\),\s*type:\s*'([a-z-]+)'`)

func issueTypesFromJS(t *testing.T) []string {
	t.Helper()
	src, err := os.ReadFile("audit-security.js")
	if err != nil {
		t.Fatalf("read audit-security.js: %v", err)
	}
	seen := map[string]bool{}
	var ids []string
	for _, m := range jsIssueTypeRe.FindAllStringSubmatch(string(src), -1) {
		if !seen[m[1]] {
			seen[m[1]] = true
			ids = append(ids, m[1])
		}
	}
	sort.Strings(ids)
	return ids
}

// TestBrowserChecks_RegistryMatchesShippedJS: the Engine:"browser" entries in
// secaudit.Checks are exactly the registry checks (audit-security-checks.js
// CHECKS) plus the passive audit's issue types (audit-security.js), and the two
// shipped lists never share an id, so one registry entry speaks for one check.
func TestBrowserChecks_RegistryMatchesShippedJS(t *testing.T) {
	reg := browserChecksFromRegistry()
	checks := browserChecksFromJS(t)
	issues := issueTypesFromJS(t)
	if len(reg) == 0 || len(checks) == 0 || len(issues) == 0 {
		t.Fatalf("an empty list reads as agreement: registry %d, CHECKS %d, issue types %d", len(reg), len(checks), len(issues))
	}
	inChecks := map[string]bool{}
	for _, id := range checks {
		inChecks[id] = true
	}
	for _, id := range issues {
		if inChecks[id] {
			t.Errorf("%q is both a CHECKS id and an audit-security.js issue type; one registry entry cannot speak for both", id)
		}
	}
	js := append(append([]string(nil), checks...), issues...)
	sort.Strings(js)
	if strings.Join(reg, ",") != strings.Join(js, ",") {
		t.Fatalf("browser check registry drift:\n  secaudit.Checks (Engine browser): %v\n  shipped JS (CHECKS + issue types): %v", reg, js)
	}
}

func TestBrowserChecks_EveryCheckHasAJSTest(t *testing.T) {
	// A browser check's cases may live in any audit-security*.test.js (the
	// synchronous page checks share one file; the active chaos check has its
	// own), so scan them all.
	files, err := filepath.Glob(filepath.Join("jstest", "audit-security*.test.js"))
	if err != nil || len(files) == 0 {
		t.Fatalf("no audit-security jstest files found: %v", err)
	}
	var all strings.Builder
	for _, f := range files {
		src, err := os.ReadFile(f)
		if err != nil {
			t.Fatalf("read %s: %v", f, err)
		}
		all.Write(src)
	}
	test := all.String()
	for _, id := range browserChecksFromRegistry() {
		if !strings.Contains(test, "'"+id+"'") {
			t.Errorf("browser check %q has no case in any jstest/audit-security*.test.js (plant a hole and a quiet twin)", id)
		}
	}
}
