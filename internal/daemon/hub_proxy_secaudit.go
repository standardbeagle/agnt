package daemon

import (
	"context"
	"encoding/json"
	"errors"
	"time"

	"github.com/standardbeagle/agnt/internal/secaudit"
	hubpkg "github.com/standardbeagle/go-cli-server/hub"
	hubproto "github.com/standardbeagle/go-cli-server/protocol"
)

// secProbeRequest is the SEC-PROBE payload. Endpoints are gathered by the tool
// from this proxy's own traffic log; consent and budget come from the operator.
type secProbeRequest struct {
	Endpoints []secaudit.Endpoint `json:"endpoints"`
	Consent   secaudit.Consent    `json:"consent"`
	Budget    secaudit.Budget     `json:"budget"`
	// Mutations, when set, runs only these accepted mutation tests. Each must
	// target one of Endpoints; the run refuses any other path.
	Mutations []secaudit.MutationTest `json:"mutations,omitempty"`
	// Session is a credential the operator supplied for the authenticated
	// half (one header). It lives only in this run's memory: never logged,
	// stored in the run ledger, or echoed into the report.
	Session *secaudit.Session `json:"session,omitempty"`
}

// hubHandleProxySecProbe handles PROXY SEC-PROBE <id> {endpoints,consent,budget}.
//
// The safety boundary lives in internal/secaudit: the target is always and only
// this proxy's own configured upstream, admitted by ResolveTarget solely when
// it resolves to a loopback/private/tailnet address. The endpoints in the
// payload only supply methods, paths and sample bodies; their origin is
// ignored. There is no parameter that lets a caller point the prober elsewhere.
func (d *Daemon) hubHandleProxySecProbe(ctx context.Context, conn *hubpkg.Connection, cmd *hubproto.Command) error {
	if len(cmd.Args) < 1 {
		return conn.WriteErr(hubproto.ErrInvalidArgs, "PROXY SEC-PROBE requires: <id>")
	}
	p, err := getSessionScoped(d, conn, cmd.Args[0], d.proxym.GetWithPathFilter)
	if err != nil {
		return conn.WriteErr(hubproto.ErrNotFound, err.Error())
	}
	req, err := unmarshalCommand[secProbeRequest](cmd)
	if err != nil {
		return conn.WriteErr(hubproto.ErrInvalidArgs, "invalid sec-probe payload: "+err.Error())
	}

	// Resolve and guard the proxy's own upstream. A refusal is a user-facing
	// error, not an internal one: the operator pointed agnt at a public target.
	target, err := secaudit.ResolveTarget(p.TargetURL.String(), nil)
	if err != nil {
		var refused *secaudit.ErrTargetRefused
		if errors.As(err, &refused) {
			return conn.WriteErr(hubproto.ErrInvalidArgs, "active security probe refused: "+refused.Reason+" (the probe only ever touches a local dev server)")
		}
		return conn.WriteErr(hubproto.ErrInternal, "could not resolve upstream: "+err.Error())
	}

	// The run is asynchronous, keyed by proxy id, so it can be followed with
	// SEC-STATUS and stopped with SEC-CANCEL from any surface (the MCP tool,
	// the panel). Its own budget bounds it; a cancel stops it within about a
	// second.
	endpoints, consent, budget, page, mutations, session := p.WithInitiators(req.Endpoints), req.Consent, req.Budget, p.SecAuditPage(), req.Mutations, req.Session
	plan := secaudit.PlanRun(endpoints, consent)
	_, err = secaudit.StartRun(p.ID, secaudit.RunMeta{ProjectPath: p.Path, Plan: &plan}, func(ctx context.Context, env secaudit.RunEnv) *secaudit.APIReport {
		return secaudit.Run(ctx, target, endpoints, secaudit.Config{
			Budget:    budget,
			Consent:   consent,
			Page:      page,
			Progress:  env.Progress,
			Track:     env.Track,
			Nonce:     env.Nonce,
			Mutations: mutations,
			Session:   session,
		})
	}, nil)
	if err != nil {
		return conn.WriteErr(hubproto.ErrInvalidArgs, err.Error())
	}
	data, _ := json.Marshal(secaudit.RunStatusOf(p.ID))
	return conn.WriteJSON(data)
}

// hubHandleProxySecStatus handles PROXY SEC-STATUS <id>: the run's progress,
// and its report once done.
func (d *Daemon) hubHandleProxySecStatus(ctx context.Context, conn *hubpkg.Connection, cmd *hubproto.Command) error {
	if len(cmd.Args) < 1 {
		return conn.WriteErr(hubproto.ErrInvalidArgs, "PROXY SEC-STATUS requires: <id>")
	}
	p, err := getSessionScoped(d, conn, cmd.Args[0], d.proxym.GetWithPathFilter)
	if err != nil {
		return conn.WriteErr(hubproto.ErrNotFound, err.Error())
	}
	data, err := json.Marshal(secaudit.RunStatusOf(p.ID))
	if err != nil {
		return conn.WriteErr(hubproto.ErrInternal, "encode status: "+err.Error())
	}
	return conn.WriteJSON(data)
}

// hubHandleProxySecCancel handles PROXY SEC-CANCEL <id>. It waits up to two
// seconds for the run to end and returns its status.
func (d *Daemon) hubHandleProxySecCancel(ctx context.Context, conn *hubpkg.Connection, cmd *hubproto.Command) error {
	if len(cmd.Args) < 1 {
		return conn.WriteErr(hubproto.ErrInvalidArgs, "PROXY SEC-CANCEL requires: <id>")
	}
	p, err := getSessionScoped(d, conn, cmd.Args[0], d.proxym.GetWithPathFilter)
	if err != nil {
		return conn.WriteErr(hubproto.ErrNotFound, err.Error())
	}
	secaudit.CancelRun(p.ID, 2*time.Second)
	data, err := json.Marshal(secaudit.RunStatusOf(p.ID))
	if err != nil {
		return conn.WriteErr(hubproto.ErrInternal, "encode status: "+err.Error())
	}
	return conn.WriteJSON(data)
}
