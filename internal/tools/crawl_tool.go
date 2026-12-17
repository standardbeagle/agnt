package tools

import (
	"context"
	"strings"

	"github.com/standardbeagle/agnt/internal/license"
	"github.com/standardbeagle/go-sdk/mcp"
)

type CrawlInput struct {
	Seed    uint64 `json:"seed,omitempty" jsonschema:"Mock reset seed for verify. Zero or omitted generates a nonzero seed reported as run_seed"`
	Action  string `json:"action" jsonschema:"check for passive preflight or verify for Pro mock canaries"`
	ProxyID string `json:"proxy_id,omitempty" jsonschema:"Project proxy to check when several are running"`
	Global  *bool  `json:"global,omitempty" jsonschema:"Must be false because a crawl belongs to one project"`
}
type CrawlOutput struct {
	Result         map[string]any `json:"result,omitempty"`
	LicenseWarning string         `json:"license_warning,omitempty"`
}

func RegisterCrawlTool(server *mcp.Server, lic *license.Manager, dt *DaemonTools) {
	addLenientTool(server, &mcp.Tool{Name: "crawl", Description: "Check crawl safety without sending app requests (free). Verify additionally resets leased mocks and sends approved GET canaries (Pro whole_site). Neither action runs scripts."}, makeCrawlHandler(lic, dt))
}

func makeCrawlHandler(lic *license.Manager, dt *DaemonTools) func(context.Context, *mcp.CallToolRequest, CrawlInput) (*mcp.CallToolResult, CrawlOutput, error) {
	return func(_ context.Context, _ *mcp.CallToolRequest, in CrawlInput) (*mcp.CallToolResult, CrawlOutput, error) {
		var out CrawlOutput
		if globalEnabled(in.Global) {
			return errorResult("crawl works on one project"), out, nil
		}
		switch in.Action {
		case "check":
		case "verify":
			warning, err := lic.Check(license.CapWholeSite)
			if err != nil {
				return errorResult(designLibraryGateMessage(license.CapWholeSite, "Crawl verification", err)), out, nil
			}
			out.LicenseWarning = warning
		default:
			return errorResult("crawl action must be check or verify"), out, nil
		}
		if err := dt.ensureConnected(); err != nil {
			return errorResult(err.Error()), out, nil
		}
		result, err := dt.currentClient().Crawl(strings.ToUpper(in.Action), dt.scopeFilter(in.Global), in.ProxyID, in.Seed)
		if err != nil {
			return formatDaemonError(err, "crawl "+in.Action), out, nil
		}
		out.Result = result
		return nil, out, nil
	}
}
