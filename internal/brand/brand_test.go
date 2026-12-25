package brand

import (
	"os"
	"regexp"
	"strings"
	"testing"
)

func read(t *testing.T, path string) string {
	t.Helper()
	b, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	return strings.TrimSpace(string(b))
}

func TestCopiesOfTheMarkMatch(t *testing.T) {
	if got := read(t, "../../site/static/img/favicon.svg"); got != FaviconSVG {
		t.Errorf("site favicon.svg differs from FaviconSVG:\n%s", got)
	}
	logo := read(t, "../../assets/logo.svg")
	if got := read(t, "../../site/static/img/logo.svg"); got != logo {
		t.Errorf("site logo.svg differs from assets/logo.svg:\n%s", got)
	}
	frame := regexp.MustCompile(` d="(M3 10V3[^"]*)"`).FindStringSubmatch(logo)
	if frame == nil {
		t.Fatal("assets/logo.svg has no frame path")
	}
	for _, path := range []string{"../../internal/proxy/scripts/indicator-styles.js", "../../site/screenshots/engine/lib/look.mjs"} {
		if !strings.Contains(read(t, path), `d="`+frame[1]+`"`) {
			t.Errorf("%s does not draw the logo's frame %q", path, frame[1])
		}
	}
	if strings.Contains(FaviconLink, "%") {
		t.Error("FaviconLink contains '%', which breaks the pages built with fmt.Sprintf")
	}
}
