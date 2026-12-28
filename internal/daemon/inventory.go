package daemon

import (
	"encoding/json"
	"errors"

	"github.com/standardbeagle/agnt/internal/license"
	"github.com/standardbeagle/agnt/internal/proxy"
	"github.com/standardbeagle/agnt/internal/uiinventory"
	hubpkg "github.com/standardbeagle/go-cli-server/hub"
	hubproto "github.com/standardbeagle/go-cli-server/protocol"
)

// UI inventory (docs/design/2026-12-14-ui-inventory-pro.md): the hub verbs the
// `inventory` MCP tool uses, and the backend the proxy calls for the browser
// panel and the catalogue pages. Both surfaces stop through
// ProxyServer.StopInventory, so there is one way an inventory is saved.
//
// Licence: the MCP tool checks its own path at call time, like `flow`. The
// panel has no tool in front of it, so uiinventory.Backend.Authorize checks there.

func (d *Daemon) wireInventory(server *proxy.ProxyServer) {
	if server == nil || server.Path == "" {
		return
	}
	lic := d.inventoryLicense
	if lic == nil {
		lic = license.NewManager()
	}
	server.SetInventoryBackend(uiinventory.NewBackend(server.Path, lic))
}

type inventoryStartRequest struct {
	Name string `json:"name"`
}

// hubHandleProxyInventoryStart handles PROXY INVENTORY-START <id> {name}.
func (d *Daemon) hubHandleProxyInventoryStart(conn *hubpkg.Connection, cmd *hubproto.Command) error {
	p, err := d.inventoryProxy(conn, cmd)
	if p == nil {
		return err
	}
	req, err := unmarshalCommand[inventoryStartRequest](cmd)
	if err != nil {
		return conn.WriteErr(hubproto.ErrInvalidArgs, "invalid inventory start payload: "+err.Error())
	}
	if err := p.StartInventory(req.Name); err != nil {
		if errors.Is(err, proxy.ErrInventoryActive) {
			return conn.WriteErr(hubproto.ErrAlreadyExists, err.Error())
		}
		return conn.WriteErr(hubproto.ErrInvalidArgs, err.Error())
	}
	return writeInventoryJSON(conn, p.InventoryStatus())
}

type inventoryStopRequest struct {
	Discard bool `json:"discard"`
}

// hubHandleProxyInventoryStop handles PROXY INVENTORY-STOP <id> {discard}:
// analyse, save into the proxy's project, reply with the summary. With discard
// the recording ends unsaved and the summary holds only its name.
func (d *Daemon) hubHandleProxyInventoryStop(conn *hubpkg.Connection, cmd *hubproto.Command) error {
	p, err := d.inventoryProxy(conn, cmd)
	if p == nil {
		return err
	}
	req, err := unmarshalCommand[inventoryStopRequest](cmd)
	if err != nil {
		return conn.WriteErr(hubproto.ErrInvalidArgs, "invalid inventory stop payload: "+err.Error())
	}
	var sum any
	if req.Discard {
		sum = uiinventory.Summary{Name: p.InventoryStatus().Name}
		err = p.DiscardInventory()
	} else {
		sum, err = p.StopInventory()
	}
	if errors.Is(err, proxy.ErrNoInventory) {
		return conn.WriteErr(hubproto.ErrNotFound, err.Error()+" (a proxy restart discards a running recording)")
	}
	if errors.Is(err, proxy.ErrInventoryStopping) || errors.Is(err, proxy.ErrInventoryEmpty) || errors.Is(err, proxy.ErrInventoryUnreadable) {
		return conn.WriteErr(hubproto.ErrInvalidState, err.Error())
	}
	if err != nil {
		return conn.WriteErr(hubproto.ErrInternal, err.Error())
	}
	return writeInventoryJSON(conn, sum)
}

// hubHandleProxyInventoryStatus handles PROXY INVENTORY-STATUS <id>.
func (d *Daemon) hubHandleProxyInventoryStatus(conn *hubpkg.Connection, cmd *hubproto.Command) error {
	p, err := d.inventoryProxy(conn, cmd)
	if p == nil {
		return err
	}
	return writeInventoryJSON(conn, p.InventoryStatus())
}

// inventoryProxy resolves the verb's proxy inside the caller's project. A nil
// proxy means the error reply has been written.
func (d *Daemon) inventoryProxy(conn *hubpkg.Connection, cmd *hubproto.Command) (*proxy.ProxyServer, error) {
	if len(cmd.Args) < 1 {
		return nil, conn.WriteErr(hubproto.ErrInvalidArgs, "PROXY "+cmd.SubVerb+" requires: <id>")
	}
	p, err := getSessionScoped(d, conn, cmd.Args[0], d.proxym.GetWithPathFilter)
	if err != nil {
		return nil, conn.WriteErr(hubproto.ErrNotFound, err.Error())
	}
	return p, nil
}

func writeInventoryJSON(conn *hubpkg.Connection, v any) error {
	data, err := json.Marshal(v)
	if err != nil {
		return conn.WriteErr(hubproto.ErrInternal, "encode inventory reply: "+err.Error())
	}
	return conn.WriteJSON(data)
}
