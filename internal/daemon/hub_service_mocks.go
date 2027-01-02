package daemon

import (
	"context"
	"crypto/rand"
	"errors"
	"fmt"
	"maps"
	"path/filepath"
	"strings"

	"github.com/standardbeagle/agnt/internal/mocks"
	hubpkg "github.com/standardbeagle/go-cli-server/hub"
	hubproto "github.com/standardbeagle/go-cli-server/protocol"
)

// serviceMocksVar tells an app agnt starts where to dial to have its injected
// services mocked: "<launch>:<token>:<socket path>".
const serviceMocksVar = "AGNT_SERVICE_MOCKS"

// mocksLaunch is a process agnt gave serviceMocksVar to. An app names it by id,
// which is no secret, and that decides the app's project. The daemon answers
// with the token, which only that process's environment has, so the app knows it
// reached the daemon that started it.
//
// A process keeps its launch when it is restarted, and until the project's last
// session ends (retireMocks).
type mocksLaunch struct {
	id, token string
	project   string
	processID string
}

// serviceMocksEnv returns the variable for a process about to start, or "" when
// the project's mocks block has no dotnet node.
func (d *Daemon) serviceMocksEnv(projectPath, processID string) string {
	socket, err := filepath.Abs(d.hub.SocketPath())
	if err != nil {
		socket = d.hub.SocketPath() // the app refuses a path that is not full, and says so
	}
	projectPath = normalizePath(projectPath)
	d.mocksMu.Lock()
	defer d.mocksMu.Unlock()
	if m := d.mocks[projectPath]; m == nil || m.cfg.Dotnet == nil {
		return ""
	}
	l := d.launchOfLocked(projectPath, processID)
	return fmt.Sprintf("%s=%s:%s:%s", serviceMocksVar, l.id, l.token, socket)
}

func (d *Daemon) launchOfLocked(projectPath, processID string) *mocksLaunch {
	for _, l := range d.mocksLaunches {
		if l.project == projectPath && l.processID == processID {
			return l
		}
	}
	l := &mocksLaunch{id: rand.Text(), token: rand.Text(), project: projectPath, processID: processID}
	if d.mocksLaunches == nil {
		d.mocksLaunches = map[string]*mocksLaunch{}
	}
	d.mocksLaunches[l.id] = l
	return l
}

// launchedApp finds what an app's launch stands for and its project's mocks.
func (d *Daemon) launchedApp(launch string) (*mocksLaunch, *projectMocks, error) {
	d.mocksMu.Lock()
	defer d.mocksMu.Unlock()
	l := d.mocksLaunches[launch]
	if l == nil {
		return nil, nil, errors.New("agnt does not know this launch: the daemon or the project's last session has ended since. Start the app again")
	}
	m := d.mocks[l.project]
	if m == nil || m.cfg.Dotnet == nil {
		return l, nil, errors.New("the mocks block of this project's .agnt.kdl has no dotnet node now")
	}
	return l, m, nil
}

// dropMocksLaunch forgets the launch of a process that will not run again.
func (d *Daemon) dropMocksLaunch(processID string) {
	d.mocksMu.Lock()
	defer d.mocksMu.Unlock()
	maps.DeleteFunc(d.mocksLaunches, func(_ string, l *mocksLaunch) bool { return l.processID == processID })
}

// maxServiceMocksConns keeps the apps from taking every client the daemon has
// room for (100): one stays connected for as long as it runs.
const maxServiceMocksConns = 48

// logMocksRefusal logs a refusal in the project of l, or daemon-wide. An app
// dials again and again, and the log is a short ring all projects share, so the
// same reason is logged once for a launch.
func (d *Daemon) logMocksRefusal(l *mocksLaunch, launch, reason, said string) {
	key := launch + "\n" + reason
	d.mocksMu.Lock()
	repeated := d.mocksRefused[key]
	if d.mocksRefused == nil || len(d.mocksRefused) >= 100 {
		d.mocksRefused = map[string]bool{}
	}
	d.mocksRefused[key] = true
	d.mocksMu.Unlock()
	switch {
	case repeated:
	case l == nil:
		d.daemonStartupLog("warning", "service_mocks_refused", said)
	default:
		d.startupLog(l.project).Warn(stripProcessPrefix(l.processID), "service_mocks_refused", said)
	}
}

// hubHandleServiceMocks gives an app agnt started its project's mocks for as long
// as it stays connected. The protocol is in internal/mocks/app_conn.go.
//
// The connection is bound to no session and holds none: the project's mocks end
// with its last session, and that closes the connection.
func (d *Daemon) hubHandleServiceMocks(_ context.Context, conn *hubpkg.Connection, _ *hubproto.Command) error {
	raw, err := conn.Hijack()
	if err != nil {
		return err
	}
	defer d.serviceMocksConns.Add(-1)
	if d.serviceMocksConns.Add(1) > maxServiceMocksConns {
		reason := fmt.Sprintf("%d apps are connected to agnt for their mocks already, which is the most", maxServiceMocksConns)
		mocks.Refuse(raw, reason)
		d.logMocksRefusal(nil, "", reason, "mocks: an app that dialed agnt was refused: "+reason)
		return nil
	}
	app, err := mocks.AcceptApp(raw)
	if err != nil {
		d.logMocksRefusal(nil, "", err.Error(), "mocks: an app that dialed agnt was refused: "+err.Error())
		return nil
	}
	launch := app.Info().ID.Launch
	l, m, err := d.launchedApp(launch)
	if err != nil {
		mocks.Refuse(raw, err.Error())
		d.logMocksRefusal(l, launch, err.Error(), fmt.Sprintf("mocks: %s gets no mocks: %v", app.Info(), err))
		return nil
	}
	log, script := d.startupLog(l.project), stripProcessPrefix(l.processID)
	connected := false
	err = m.Injected().Serve(app, l.token, func(info mocks.AppInfo) {
		connected = true
		mockable := 0
		for _, s := range info.Services {
			if s.Mockable {
				mockable++
			}
		}
		log.Info(script, "service_mocks_connected", fmt.Sprintf("mocks: %s is connected; %d of its %d injected services can be mocked", info, mockable, len(info.Services)))
	})
	switch {
	case err == nil:
	case connected:
		log.Warn(script, "service_mocks_disconnected", "mocks: "+err.Error()+". It keeps the mocks it has")
	default:
		// The reason without the app's name and pid, which change as it dials again.
		d.logMocksRefusal(l, launch, strings.TrimPrefix(err.Error(), app.Info().String()), "mocks: "+err.Error())
	}
	return nil
}
