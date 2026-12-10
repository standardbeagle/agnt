package scripts

import (
	"strings"
	"testing"
)

// The resolver's behaviour is proven in the JS tier
// (jstest/utils-replay-selector.test.js) and by the replaytest chromee2e
// tests; this guards that the driver gets the whole function.
func TestReplaySelectorResolverJS(t *testing.T) {
	js := ReplaySelectorResolverJS()
	if !strings.HasPrefix(js, "function resolveReplaySelector(sel, root) {") || !strings.HasSuffix(js, "}") {
		t.Fatalf("resolver source is not the whole function:\n%s", js)
	}
	if strings.Count(js, "{") != strings.Count(js, "}") {
		t.Fatalf("unbalanced braces in the resolver source")
	}
}
