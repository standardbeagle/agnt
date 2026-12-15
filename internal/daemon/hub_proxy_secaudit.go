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

	// The run is bounded by secaudit's own clamped duration; give the context a
	// matching ceiling so a hung dial cannot outlive it.
	runCtx, cancel := context.WithTimeout(ctx, secaudit.MaxDurationCeiling+15*time.Second)
	defer cancel()

	report := secaudit.Run(runCtx, target, req.Endpoints, secaudit.Config{
		Budget:  req.Budget,
		Consent: req.Consent,
		Page:    p.SecAuditPage(),
	})

	data, err := json.Marshal(report)
	if err != nil {
		return conn.WriteErr(hubproto.ErrInternal, "encode report: "+err.Error())
	}
	return conn.WriteJSON(data)
}
