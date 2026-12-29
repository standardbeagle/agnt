package tools

import (
	"context"
	"encoding/json"
	"errors"
	"strconv"
	"strings"

	"github.com/google/jsonschema-go/jsonschema"
	"github.com/standardbeagle/agnt/internal/license"
	"github.com/standardbeagle/go-sdk/mcp"
)

type CrawlInput struct {
	Seed    any    `json:"seed,omitempty" jsonschema:"Mock reset seed for verify as a decimal string or an integer up to 2^53. Zero or omitted generates a nonzero seed reported as run_seed"`
	Action  string `json:"action" jsonschema:"check for passive preflight or verify for Pro mock canaries"`
	ProxyID string `json:"proxy_id,omitempty" jsonschema:"Project proxy to check when several are running"`
	Global  *bool  `json:"global,omitempty" jsonschema:"Must be false because a crawl belongs to one project"`
}
type CrawlOutput struct {
	Result         map[string]any `json:"result,omitempty"`
	LicenseWarning string         `json:"license_warning,omitempty"`
}

func RegisterCrawlTool(server *mcp.Server, lic *license.Manager, dt *DaemonTools) {
	addLenientTool(server, &mcp.Tool{Name: "crawl", Description: "Check crawl safety without sending app requests (free). Verify additionally resets leased mocks and sends approved GET canaries (Pro whole_site). Neither action runs scripts."}, makeCrawlHandler(lic, dt),
		paramShape{"seed", &jsonschema.Schema{Types: []string{"null", "string", "integer"}}})
}

func (in CrawlInput) seed(req *mcp.CallToolRequest) (uint64, error) {
	if in.Seed == nil {
		return 0, nil
	}
	value, quoted := in.Seed.(string)
	if !quoted {
		// The SDK validates through float64. Read the original token so
		// 2^53+1 cannot round down to the last accepted integer.
		if req != nil && req.Params != nil {
			var raw struct{ Seed json.RawMessage }
			if err := json.Unmarshal(req.Params.Arguments, &raw); err != nil {
				return 0, err
			}
			value = string(raw.Seed)
		} else {
			b, err := json.Marshal(in.Seed)
			if err != nil {
				return 0, err
			}
			value = string(b)
		}
	}
	n, err := strconv.ParseUint(value, 10, 64)
	if err != nil || (!quoted && n > 1<<53) {
		return 0, errors.New("seed must be an unsigned integer. For exact replay pass seed as a decimal string (required above 2^53)")
	}
	return n, nil
}

func makeCrawlHandler(lic *license.Manager, dt *DaemonTools) func(context.Context, *mcp.CallToolRequest, CrawlInput) (*mcp.CallToolResult, CrawlOutput, error) {
	run := runCrawl(lic, dt)
	return func(ctx context.Context, req *mcp.CallToolRequest, in CrawlInput) (*mcp.CallToolResult, CrawlOutput, error) {
		res, out, err := run(ctx, req, in)
		return withLines(res, licenseLine(out.LicenseWarning)), out, err
	}
}

func runCrawl(lic *license.Manager, dt *DaemonTools) func(context.Context, *mcp.CallToolRequest, CrawlInput) (*mcp.CallToolResult, CrawlOutput, error) {
	return func(_ context.Context, req *mcp.CallToolRequest, in CrawlInput) (*mcp.CallToolResult, CrawlOutput, error) {
		var out CrawlOutput
		seed, err := in.seed(req)
		if err != nil {
			return errorResult(err.Error()), out, nil
		}
		if globalEnabled(in.Global) {
			return errorResult("crawl works on one project"), out, nil
		}
		switch in.Action {
		case "check":
		case "verify":
			warning, refusal := proGate{Action: "crawl verify", Is: "Crawl verification is", Capability: license.CapWholeSite, Free: "`check` stays free."}.check(lic)
			if refusal != "" {
				return errorResult(refusal), out, nil
			}
			out.LicenseWarning = warning
		default:
			return errorResult("crawl action must be check or verify"), out, nil
		}
		if err := dt.ensureConnected(); err != nil {
			return errorResult(err.Error()), out, nil
		}
		result, err := dt.currentClient().Crawl(strings.ToUpper(in.Action), dt.scopeFilter(in.Global), in.ProxyID, seed)
		if err != nil {
			return formatDaemonError(err, "crawl "+in.Action), out, nil
		}
		out.Result = result
		return nil, out, nil
	}
}
