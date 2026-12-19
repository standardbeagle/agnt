package proxy

import (
	"encoding/json"
	"errors"

	"github.com/standardbeagle/agnt/internal/figmaexport"
)

func (c *wsConnState) handleFigmaRequestMsg(msg *wsMessage) {
	id := getStringField(msg.Data, "request_id")
	if c.refusePrivileged("figma_request") {
		writeControlResponse(c.asyncConn, "figma_response", id, nil, privilegedRefusalMessage)
		return
	}
	c.spawnHandler(func() {
		result, err := c.ps.figmaRequest(msg.Data)
		if err != nil {
			writeControlResponse(c.asyncConn, "figma_response", id, nil, err.Error())
			return
		}
		writeControlResponse(c.asyncConn, "figma_response", id, result, "")
	})
}

func (ps *ProxyServer) figmaRequest(data map[string]any) (any, error) {
	switch getStringField(data, "action") {
	case "last":
		list, err := figmaexport.List(ps.Path)
		if err != nil {
			return nil, err
		}
		var url string
		if len(list) > 0 {
			url = list[0].FileURL
		}
		return map[string]string{"fileUrl": url}, nil
	case "save":
		var req figmaexport.SaveRequest
		b, err := json.Marshal(getMapField(data, "params"))
		if err != nil || json.Unmarshal(b, &req) != nil {
			return nil, errors.New("invalid Figma export request")
		}
		return figmaexport.Save(ps.Path, req)
	default:
		return nil, errors.New("expected last or save")
	}
}
