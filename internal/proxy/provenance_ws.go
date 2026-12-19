package proxy

import (
	"encoding/json"
	"errors"

	"github.com/standardbeagle/agnt/internal/provenance"
)

// Refuse before dispatch. Even a context lookup discloses project paths.
func (c *wsConnState) handleProvenanceRequestMsg(msg *wsMessage) {
	if c.refusePrivileged("provenance_request") {
		return
	}
	c.spawnHandler(func() {
		result, err := c.ps.provenanceResult(getStringField(msg.Data, "action"), getMapField(msg.Data, "params"))
		reason := ""
		if err != nil {
			reason = err.Error()
		}
		writeControlResponse(c.asyncConn, "provenance_response", getStringField(msg.Data, "request_id"), result, reason)
	})
}

func (ps *ProxyServer) provenanceResult(action string, params map[string]any) (any, error) {
	if ps.Path == "" {
		return nil, errors.New("proxy has no project directory")
	}
	var p struct {
		Paths       []string                   `json:"paths"`
		ContentBase string                     `json:"content_base"`
		AssetURLs   []string                   `json:"asset_urls"`
		ThemeDir    string                     `json:"theme_dir"`
		Input       *provenance.HierarchyInput `json:"input"`
		Tokens      *provenance.Tokens         `json:"tokens"`
		Scope       []string                   `json:"scope"`
		Name        string                     `json:"name"`
		provenance.RuleRequest
	}
	b, err := json.Marshal(params)
	if err != nil || len(b) > 256<<10 || json.Unmarshal(b, &p) != nil {
		return nil, errors.New("invalid provenance parameters or request over 256 KiB")
	}
	layout := provenance.CachedLayout(ps.Path)
	switch action {
	case "context":
		return layout, nil
	case "annotation":
		if p.Paths == nil {
			return nil, errors.New("annotation requires paths")
		}
		return layout.Annotations(p.ThemeDir, p.Paths), nil
	case "theme":
		if p.AssetURLs == nil {
			return nil, errors.New("theme requires asset_urls, including an empty array when no assets loaded")
		}
		return provenance.ThemeIdentity(p.AssetURLs, layout, p.ContentBase), nil
	case "hierarchy", "token":
		theme, ok := layout.Theme(p.ThemeDir)
		if !ok {
			return nil, errors.New("theme_dir is not a WordPress theme in this project")
		}
		if action == "token" {
			if p.Name == "" {
				return nil, errors.New("token requires name")
			}
			claim, declared := provenance.ThemeToken(p.Name, theme)
			return map[string]any{"claim": claim, "declared": declared}, nil
		}
		if p.Input == nil {
			return nil, errors.New("hierarchy requires input")
		}
		return provenance.Hierarchy(*p.Input, theme), nil
	case "text_match":
		if p.Tokens == nil {
			return nil, errors.New("text_match requires tokens")
		}
		return layout.TextMatch(*p.Tokens, p.Scope), nil
	case "rule":
		return layout.RuleSearch(p.RuleRequest), nil
	default:
		return nil, errors.New("unknown provenance action; use annotation, context, theme, hierarchy, text_match, rule or token")
	}
}
