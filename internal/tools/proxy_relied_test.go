package tools

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"testing"

	goclient "github.com/standardbeagle/go-cli-server/client"
)

// After a reconnect the proxies this server started are checked: one the new
// daemon answers not found is lost, the agent is told at once and on the next
// proxy result, and it is no longer relied on. A proxy the daemon could not
// say anything about is kept for the next check.
func TestReliedProxiesTellWhatTheDaemonLost(t *testing.T) {
	var r reliedProxies
	var told []string
	r.notify = func(_ context.Context, msg string) { told = append(told, msg) }
	r.add("web")
	r.add("api")
	r.add("docs")

	notFound := fmt.Errorf("%w: [not_found] proxy not found", goclient.ErrServerError)
	lost := r.check(context.Background(), func(id string) error {
		switch id {
		case "web":
			return nil
		case "api":
			return notFound
		default:
			return errors.New("connection reset")
		}
	})

	if len(lost) != 1 || lost[0] != "api" {
		t.Fatalf("lost = %v, want [api]", lost)
	}
	if len(told) != 1 || !strings.Contains(told[0], "api") {
		t.Fatalf("notified %q, want one message naming api", told)
	}
	if got := r.takeLost(); len(got) != 1 || got[0] != "api" {
		t.Fatalf("takeLost = %v, want [api]", got)
	}
	if got := r.takeLost(); len(got) != 0 {
		t.Fatalf("a loss is named once; second takeLost = %v", got)
	}
	if got := strings.Join(r.list(), ","); got != "docs,web" {
		t.Fatalf("still relied on: %s, want docs,web", got)
	}
}

func TestIsNotFound(t *testing.T) {
	if !isNotFound(fmt.Errorf("%w: [not_found] x", goclient.ErrServerError)) {
		t.Fatal("a not_found refusal is not found")
	}
	if isNotFound(errors.New("[not_found] but not from the hub")) {
		t.Fatal("only a hub refusal counts")
	}
	if isNotFound(fmt.Errorf("%w: [internal] x", goclient.ErrServerError)) {
		t.Fatal("another refusal is not not-found")
	}
}
