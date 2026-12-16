//go:build linux

package main

import (
	"context"
	"fmt"
	"os"
	"strings"
	"time"
)

// mocksBinding binds models/mocks.kdl (contract: models/README.md, "mocks").
type mocksBinding struct {
	w    *world
	port int
}

const mocksProject = "P"

func (b *mocksBinding) reset(ctx context.Context, w *world, fixture string) reply {
	if fixture != "approved-project" {
		return unsupported("fixture " + fixture)
	}
	port, err := freePort()
	if err != nil {
		return fault("port: %v", err)
	}
	b.w, b.port = w, port
	kdl := fmt.Sprintf(`scripts {
    app {
        run "sleep 86400"
    }
}
mocks {
    services {
        stripe {
            port %d
        }
    }
}
`, port)
	if _, err := w.project(ctx, mocksProject, kdl); err != nil {
		return fault("project: %v", err)
	}
	return ok("")
}

func (b *mocksBinding) observeAs(machine, state string) string {
	if (machine == "Session" && state == "Ended") || (machine == "Client" && state == "Gone") {
		return "Absent"
	}
	return state
}

func (b *mocksBinding) perform(ctx context.Context, r request) reply {
	switch r.Machine + "." + r.Action {
	case "Project.delete": // M-4, environment: the worktree is removed
		if err := os.RemoveAll(b.w.projects[mocksProject]); err != nil {
			return fault("rm -rf: %v", err)
		}
		return done()
	case "Session.open": // M-1: `agnt run` in the project
		if r.Role != "developer" {
			return unsupported("an MCP client cannot open a session")
		}
		if err := b.w.openSession(ctx, mocksProject, r.Instance); err != nil {
			return fault("agnt run: %v", err)
		}
		return done()
	case "Session.end", "Session.endLast": // M-2, M-3: the person leaves the wrapped shell
		if r.Role != "developer" {
			return unsupported("an MCP client cannot end a session")
		}
		if b.w.sessions[r.Instance] == nil {
			return unsupported("session " + r.Instance + " is not running, so there is nothing to end")
		}
		if err := b.w.endSession(r.Instance); err != nil {
			return fault("end session: %v", err)
		}
		return done()
	case "Client.runScript": // M-5: the MCP `run` tool with a script declared in .agnt.kdl
		if r.Role != "client" {
			return unsupported("only an MCP client calls run")
		}
		c, err := b.w.client(ctx, mocksProject)
		if err != nil {
			return fault("%v", err)
		}
		tr, err := c.call(ctx, "run", map[string]any{"script_name": "app"})
		if err != nil {
			return fault("run: %v", err)
		}
		if tr.isErr {
			return refused("error", strings.TrimSpace(tr.text))
		}
		return done()
	case "Client.quit", "Client.quitLast": // M-6: the MCP client exits
		if b.w.clients[mocksProject] == nil {
			return unsupported("no MCP client runs")
		}
		b.w.dropClient(mocksProject)
		return done()
	}
	return unsupported(r.Machine + "." + r.Action)
}

func (b *mocksBinding) observe(ctx context.Context, machine, instance string) reply {
	switch machine {
	case "Mock":
		// The mock's declared port: any HTTP answer is the mock; a refused connection is nothing.
		o := get(ctx, fmt.Sprintf("http://127.0.0.1:%d/v1/customers", b.port))
		if o.status != 0 {
			return ok("Listening")
		}
		return ok("Off")
	case "Project":
		if _, err := os.Stat(b.w.projects[mocksProject]); err == nil {
			return ok("Present")
		}
		return ok("Deleted")
	case "Session":
		if b.w.sessionListed(ctx, mocksProject, instance) {
			return ok("Open")
		}
		return ok("Absent")
	case "Client":
		if b.w.clients[mocksProject] != nil {
			return ok("Attached")
		}
		return ok("Absent")
	}
	return fault("unknown machine %q", machine)
}

// settleWindow: a session's autostart starts the mocks after the session registers, and the daemon notices a client that left a few seconds later.
func (b *mocksBinding) settleWindow() time.Duration { return 20 * time.Second }
