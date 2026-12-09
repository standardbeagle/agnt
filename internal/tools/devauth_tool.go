package tools

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/standardbeagle/agnt/internal/devoidc"
	"github.com/standardbeagle/go-sdk/mcp"
)

// DevAuthInput is the input for the devauth tool.
type DevAuthInput struct {
	Action  string `json:"action" jsonschema:"Action: personas, as, token, handoffs, handoff"`
	ProxyID string `json:"proxy_id" jsonschema:"Proxy whose dev-oidc issuer to use"`
	Persona string `json:"persona,omitempty" jsonschema:"Persona name (required for as and token)"`
	Client  string `json:"client,omitempty" jsonschema:"Client id: for token, the access token's client (required); for as, whose login-path to land on"`
	Name    string `json:"name,omitempty" jsonschema:"Handoff name (the file .agnt/handoffs/<name>.json), for handoff"`
	Page    string `json:"page,omitempty" jsonschema:"The developer's current page path, e.g. /requests/42, for handoffs and handoff when the handoff declares a page pattern"`
}

// DevAuthOutput is the output of the devauth tool.
type DevAuthOutput struct {
	Issuer      string                 `json:"issuer,omitempty"`
	Current     string                 `json:"current,omitempty"`
	Personas    []devoidc.PersonaView  `json:"personas,omitempty"`
	AccessToken string                 `json:"access_token,omitempty"`
	ExpiresIn   int                    `json:"expires_in,omitempty"`
	Message     string                 `json:"message,omitempty"`
	Handoffs    []devoidc.HandoffView  `json:"handoffs,omitempty"`
	Handoff     *devoidc.HandoffResult `json:"handoff,omitempty"`
}

// RegisterDevAuthTool registers the devauth MCP tool.
func RegisterDevAuthTool(server *mcp.Server, dt *DaemonTools) {
	addLenientTool(server, &mcp.Tool{
		Name: "devauth",
		Description: `Sign in to the app under development as a dev-oidc persona.

Needs a dev-oidc block in .agnt.kdl (see docs/configuration.md § Dev OIDC).
agnt serves a dev OIDC issuer at <proxy>/__agnt/oidc; personas are the users
declared there.

Actions:
  personas: list the personas and the issuer URL
  as:       switch the browser behind proxy_id to a persona; the app is sent
            to its login-path and signs in again as that persona
  token:    mint an access token for persona + client, for API calls
  handoffs: list the project's persona handoffs (.agnt/handoffs/*.json):
            other people's steps of a multi-user flow, each run as its
            persona while the browser stays signed in as the developer
  handoff:  run one by name (page: the developer's current path, filling
            the handoff's page pattern); the persona chip runs the same one
            from its "Other people" list

A handoff file (write it, then the chip lists it):
  {"label": "Approve #{id} as Morgan", "persona": "morgan", "page": "/requests/{id}",
   "requests": [{"method": "POST", "path": "/api/requests/{id}/approve", "body": {"note": "ok"}}]}
Optional: client, auth ("session" default: agnt signs the persona in through
the app's own login; "bearer": a minted token), after ("reload"), and per
request expect (status), form (instead of body), capture ({"id": "/0/id"},
JSON pointers into the response, for later requests).

Examples:
  devauth {action: "personas", proxy_id: "dev"}
  devauth {action: "as", proxy_id: "dev", persona: "admin"}
  devauth {action: "token", proxy_id: "dev", persona: "standard", client: "story-web"}
  devauth {action: "handoff", proxy_id: "dev", name: "approve-request", page: "/requests/42"}`,
	}, dt.makeDevAuthHandler())
}

func (dt *DaemonTools) makeDevAuthHandler() func(context.Context, *mcp.CallToolRequest, DevAuthInput) (*mcp.CallToolResult, DevAuthOutput, error) {
	return func(ctx context.Context, req *mcp.CallToolRequest, in DevAuthInput) (*mcp.CallToolResult, DevAuthOutput, error) {
		if in.ProxyID == "" {
			return fail[DevAuthOutput]("proxy_id is required")
		}
		if err := dt.ensureConnected(); err != nil {
			return fail[DevAuthOutput](err.Error())
		}
		status, err := dt.currentClient().ProxyStatus(in.ProxyID)
		if err != nil {
			return fail[DevAuthOutput](fmt.Sprintf("proxy %s: %v", in.ProxyID, err))
		}
		origin, err := devoidc.OriginForProxyURL(getString(status, "url"))
		if err != nil {
			return fail[DevAuthOutput](fmt.Sprintf("proxy %s: %v", in.ProxyID, err))
		}
		switch in.Action {
		case "personas":
			return devAuthPersonas(origin)
		case "token":
			return devAuthToken(origin, in)
		case "as":
			return dt.devAuthAs(origin, in)
		case "handoffs":
			return devAuthHandoffs(origin, in)
		case "handoff":
			return devAuthHandoff(origin, in)
		default:
			return fail[DevAuthOutput](fmt.Sprintf("unknown action %q (use: personas, as, token, handoffs, handoff)", in.Action))
		}
	}
}

var devAuthHTTP = &http.Client{Timeout: 5 * time.Second}

func devAuthIssuer(origin string) string {
	resp, err := devAuthHTTP.Get(origin + devoidc.Prefix + "/.well-known/openid-configuration")
	if err != nil {
		return ""
	}
	defer resp.Body.Close()
	var doc struct {
		Issuer string `json:"issuer"`
	}
	_ = json.NewDecoder(io.LimitReader(resp.Body, 1<<20)).Decode(&doc)
	return doc.Issuer
}

func devAuthPersonas(origin string) (*mcp.CallToolResult, DevAuthOutput, error) {
	st, err := devoidc.FetchState(origin)
	if err != nil {
		return fail[DevAuthOutput](err.Error())
	}
	out := DevAuthOutput{Issuer: devAuthIssuer(origin), Current: st.Persona, Personas: st.Personas}
	return nil, out, nil
}

func devAuthToken(origin string, in DevAuthInput) (*mcp.CallToolResult, DevAuthOutput, error) {
	if in.Persona == "" || in.Client == "" {
		return fail[DevAuthOutput]("token needs persona and client")
	}
	req, _ := http.NewRequest(http.MethodPost, origin+devoidc.Prefix+"/mint",
		strings.NewReader(url.Values{"persona": {in.Persona}, "client": {in.Client}}.Encode()))
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	req.Header.Set("Origin", origin)
	resp, err := devAuthHTTP.Do(req)
	if err != nil {
		return fail[DevAuthOutput](err.Error())
	}
	defer resp.Body.Close()
	var body struct {
		AccessToken string `json:"access_token"`
		ExpiresIn   int    `json:"expires_in"`
		Error       string `json:"error_description"`
	}
	raw, _ := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	_ = json.Unmarshal(raw, &body)
	if resp.StatusCode != http.StatusOK {
		msg := body.Error
		if msg == "" {
			msg = strings.TrimSpace(string(raw))
		}
		return fail[DevAuthOutput](fmt.Sprintf("mint refused (HTTP %d): %s", resp.StatusCode, msg))
	}
	return nil, DevAuthOutput{AccessToken: body.AccessToken, ExpiresIn: body.ExpiresIn,
		Message: "use as: Authorization: Bearer <access_token>"}, nil
}

// devAuthAs switches the browser: it submits the issuer's switch form in the
// page, the same request the indicator makes, so the persona cookie lands in
// the browser and the app is sent back through login.
func (dt *DaemonTools) devAuthAs(origin string, in DevAuthInput) (*mcp.CallToolResult, DevAuthOutput, error) {
	if in.Persona == "" {
		return fail[DevAuthOutput]("as needs persona")
	}
	st, err := devoidc.FetchState(origin)
	if err != nil {
		return fail[DevAuthOutput](err.Error())
	}
	if !st.Has(in.Persona) {
		return fail[DevAuthOutput](fmt.Sprintf("unknown persona %q; available: %s", in.Persona, strings.Join(st.Names(), ", ")))
	}
	result, err := dt.currentClient().ProxyExec(in.ProxyID, devoidc.SwitchScript(in.Persona, in.Client))
	if err != nil {
		return fail[DevAuthOutput](fmt.Sprintf("switch exec failed: %v", err))
	}
	if msg, ok := result["error"].(string); ok && msg != "" {
		return fail[DevAuthOutput]("switch exec failed: " + msg)
	}
	return nil, DevAuthOutput{Current: in.Persona,
		Message: fmt.Sprintf("switched to %s; the page is signing in again", in.Persona)}, nil
}

func devAuthHandoffs(origin string, in DevAuthInput) (*mcp.CallToolResult, DevAuthOutput, error) {
	resp, err := devAuthHTTP.Get(origin + devoidc.Prefix + "/handoffs?" + url.Values{"page": {in.Page}}.Encode())
	if err != nil {
		return fail[DevAuthOutput](err.Error())
	}
	defer resp.Body.Close()
	raw, _ := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if resp.StatusCode != http.StatusOK {
		return fail[DevAuthOutput](fmt.Sprintf("handoffs refused (HTTP %d): %s", resp.StatusCode, strings.TrimSpace(string(raw))))
	}
	var body struct {
		Handoffs []devoidc.HandoffView `json:"handoffs"`
	}
	if err := json.Unmarshal(raw, &body); err != nil {
		return fail[DevAuthOutput]("handoffs: " + err.Error())
	}
	msg := fmt.Sprintf("%d handoff(s) in .agnt/handoffs", len(body.Handoffs))
	if len(body.Handoffs) == 0 {
		msg = "no handoffs: write .agnt/handoffs/<name>.json (see this tool's description)"
	}
	return nil, DevAuthOutput{Handoffs: body.Handoffs, Message: msg}, nil
}

// devAuthHandoff runs a handoff through the issuer's one run endpoint, the
// same request the persona chip makes.
func devAuthHandoff(origin string, in DevAuthInput) (*mcp.CallToolResult, DevAuthOutput, error) {
	if in.Name == "" {
		return fail[DevAuthOutput]("handoff needs name")
	}
	req, _ := http.NewRequest(http.MethodPost, origin+devoidc.Prefix+"/handoff",
		strings.NewReader(url.Values{"name": {in.Name}, "page": {in.Page}}.Encode()))
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	req.Header.Set("Origin", origin)
	client := &http.Client{Timeout: 2 * time.Minute}
	resp, err := client.Do(req)
	if err != nil {
		return fail[DevAuthOutput](err.Error())
	}
	defer resp.Body.Close()
	raw, _ := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if resp.StatusCode != http.StatusOK {
		return fail[DevAuthOutput](fmt.Sprintf("handoff refused (HTTP %d): %s", resp.StatusCode, strings.TrimSpace(string(raw))))
	}
	var res devoidc.HandoffResult
	if err := json.Unmarshal(raw, &res); err != nil {
		return fail[DevAuthOutput]("handoff: " + err.Error())
	}
	out := DevAuthOutput{Handoff: &res, Message: res.Message}
	if !res.OK {
		return errorResult(res.Message), out, nil
	}
	return nil, out, nil
}
