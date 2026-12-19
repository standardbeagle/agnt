package tools

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"time"

	"github.com/standardbeagle/agnt/internal/proxy"
	"github.com/standardbeagle/go-sdk/mcp"
)

// BoardInput defines input for the board tool.
type BoardInput struct {
	Action   string `json:"action" jsonschema:"Action: list, templates, create, validate, export, open"`
	ProxyID  string `json:"proxy_id,omitempty" jsonschema:"Target proxy ID (every action but list)"`
	ID       string `json:"id,omitempty" jsonschema:"Alias for proxy_id"`
	Slug     string `json:"slug,omitempty" jsonschema:"Board file name: .agnt/designs/<slug>.json (lowercase letters, digits and dashes)"`
	Template string `json:"template,omitempty" jsonschema:"For create: a template id from templates (omit for a blank board)"`
	Name     string `json:"name,omitempty" jsonschema:"For create: the board's name"`
	Fidelity string `json:"fidelity,omitempty" jsonschema:"For create: wireframe (default) or hifi"`
	Path     string `json:"path,omitempty" jsonschema:"For create: the route the board is for, such as /dashboard. It then opens on that page, in the content area, instead of full screen"`
	Selector string `json:"selector,omitempty" jsonschema:"For create with path: CSS selector of the element a component goes beside (with relation), or of the page's content area (without)"`
	Relation string `json:"relation,omitempty" jsonschema:"For create with path and selector: before, after, inside or replace. Makes the board a component rather than a page"`
}

// BoardOutput defines output for the board tool.
type BoardOutput struct {
	Success bool   `json:"success"`
	Message string `json:"message"`
	Result  string `json:"result,omitempty"`
}

var boardTemplateRe = regexp.MustCompile(`^[a-z0-9-]{1,40}$`)

// maxBoardJSONBytes bounds the board read for validate; the daemon's own
// board store refuses larger documents.
const maxBoardJSONBytes = 1 << 20

// RegisterBoardTool registers the board MCP tool. list reads the project's
// .agnt/designs directly; every other action runs the board editor's own
// code in the proxied page (window.__devtool_board), so a board the AI writes
// is normalized, validated and exported exactly as one the user saves.
func RegisterBoardTool(server *mcp.Server, dt *DaemonTools) {
	addLenientTool(server, &mcp.Tool{
		Name: "board",
		Description: `Wireframe and hi-fi design boards, saved in the project as .agnt/designs/<slug>.json (the source), .html (a static export) and .png (a preview). The user draws them in the browser (agnt panel → Tools → Design board, full screen, or Design on this page, in place); you can create, check and open them too.

Use this tool only when the user asks for a board, wireframe, mockup or design, or sends you one to build. Do not create, open or restyle a board on your own initiative, and do not turn elements into components unless the user asks: offer it in words instead. create and open act in the user's browser.

Actions:
- list:      the project's boards (name, fidelity, pages, components, last change); no proxy needed
- templates: the starting layouts create accepts
- create:    a new board from a template (or blank), saved under slug. With path it belongs to that route's content area; with path, selector and relation it is a component placed before, after, inside or in place of that element (replace)
- validate:  check .agnt/designs/<slug>.json after you edit it: unknown stencils, unsupported styles, missing components or pages
- export:    rewrite the board's .html after you edit its .json (the JSON is normalized and saved back: anything validate reported is repaired or dropped)
- open:      open the board in the user's browser, in the editor: on the page when it has a place and the browser is on that route, else full screen. The reply says which

Board format: docs at site/docs/api/frontend/boards.md ("Board format"). An open board reloads within 2 s when its .json changes on disk.

Examples:
  board {action: "list"}
  board {action: "create", proxy_id: "dev", slug: "checkout", template: "checkout", name: "Checkout"}
  board {action: "create", proxy_id: "dev", slug: "dashboard", path: "/dashboard"}
  board {action: "create", proxy_id: "dev", slug: "plan-card", path: "/billing", selector: "section.plans", relation: "after"}
  board {action: "validate", proxy_id: "dev", slug: "checkout"}
  board {action: "export", proxy_id: "dev", slug: "checkout"}
  board {action: "open", proxy_id: "dev", slug: "checkout"}`,
	}, dt.makeBoardHandler())
}

func (dt *DaemonTools) makeBoardHandler() func(context.Context, *mcp.CallToolRequest, BoardInput) (*mcp.CallToolResult, BoardOutput, error) {
	return func(ctx context.Context, req *mcp.CallToolRequest, input BoardInput) (*mcp.CallToolResult, BoardOutput, error) {
		if input.Action == "list" {
			out, err := listBoards(getProjectPath())
			if err != nil {
				return fail[BoardOutput](err.Error())
			}
			return nil, BoardOutput{Success: true, Message: out}, nil
		}
		code, err := buildBoardExec(input, getProjectPath())
		if err != nil {
			return fail[BoardOutput](err.Error())
		}
		proxyID := pickProxyID(input.ID, input.ProxyID)
		if proxyID == "" {
			return fail[BoardOutput]("proxy_id required (or `id` alias): the board editor runs in the proxied page")
		}
		if err := dt.ensureConnected(); err != nil {
			return fail[BoardOutput](err.Error())
		}
		result, err := dt.currentClient().ProxyExec(proxyID, code)
		if err != nil {
			return fail[BoardOutput](fmt.Sprintf("proxy exec failed: %v", err))
		}
		if errMsg, ok := result["error"].(string); ok && errMsg != "" {
			return fail[BoardOutput](fmt.Sprintf("board %s failed: %s", input.Action, errMsg))
		}
		resultStr := getString(result, "result")
		if errMsg := walkthroughBrowserError(resultStr); errMsg != "" {
			return fail[BoardOutput](fmt.Sprintf("board %s failed: %s", input.Action, errMsg))
		}
		msg, err := boardResultMessage(input, resultStr)
		if err != nil {
			return fail[BoardOutput](err.Error())
		}
		return nil, BoardOutput{Success: true, Message: msg, Result: resultStr}, nil
	}
}

// boardCall wraps one expression over B (window.__devtool_board) so the
// result, or the refusal, comes back as JSON text: {"ok": …} or {"error": …}.
// A promise is awaited by the exec path.
func boardCall(expr string) string {
	return `(function(){var B=window.__devtool_board;` +
		`if(!B)return JSON.stringify({error:"the board editor is not loaded in this page (is it a page served through the agnt proxy?)"});` +
		`var ok=function(v){return JSON.stringify({ok:v===undefined?null:v});};` +
		`var bad=function(e){return JSON.stringify({error:String(e&&e.message||e)});};` +
		`try{var r=(` + expr + `);return r&&typeof r.then==="function"?r.then(ok,bad):ok(r);}catch(e){return bad(e);}})()`
}

// buildBoardExec returns the exec snippet for an action. Every value put into
// the snippet is either checked against a closed pattern or JSON-encoded,
// which is a valid JavaScript literal.
func buildBoardExec(input BoardInput, projectPath string) (string, error) {
	needSlug := func() (string, error) {
		if !boardSlugRe.MatchString(input.Slug) {
			return "", fmt.Errorf("slug %q is not a board name (lowercase letters, digits and dashes)", input.Slug)
		}
		return `"` + input.Slug + `"`, nil
	}
	switch input.Action {
	case "templates":
		return boardCall(`Object.keys(B.TEMPLATES).map(function(k){return {id:k,label:B.TEMPLATES[k].label};})`), nil
	case "create":
		slug, err := needSlug()
		if err != nil {
			return "", err
		}
		if input.Template != "" && !boardTemplateRe.MatchString(input.Template) {
			return "", fmt.Errorf("template %q is not a template id (see board {action: \"templates\"})", input.Template)
		}
		if input.Fidelity != "" && input.Fidelity != "wireframe" && input.Fidelity != "hifi" {
			return "", fmt.Errorf("fidelity must be wireframe or hifi, not %q", input.Fidelity)
		}
		target, err := boardTarget(input)
		if err != nil {
			return "", err
		}
		opts, _ := json.Marshal(map[string]any{"template": input.Template, "name": input.Name, "fidelity": input.Fidelity, "target": target})
		return boardCall(`(function(o){` +
			`var d=o.template?B.template(o.template):B.create({});` +
			`if(!d)throw new Error("no template "+JSON.stringify(o.template)+"; see board {action: \"templates\"}");` +
			`if(o.name)d.name=o.name;if(o.fidelity)d.fidelity=o.fidelity;if(o.target)d.target=o.target;` +
			`return B.list().then(function(l){if((l||[]).some(function(x){return x.slug===` + slug + `;}))throw new Error("a board named ` + input.Slug + ` already exists");` +
			`return B.save(d,{slug:` + slug + `});});})(` + string(opts) + `)`), nil
	case "validate":
		if _, err := needSlug(); err != nil {
			return "", err
		}
		raw, err := readBoardJSON(projectPath, input.Slug)
		if err != nil {
			return "", err
		}
		return boardCall(`B.validate(` + string(raw) + `)`), nil
	case "export":
		slug, err := needSlug()
		if err != nil {
			return "", err
		}
		return boardCall(`B.load(` + slug + `).then(function(d){return B.save(d,{slug:` + slug + `});})`), nil
	case "open":
		slug, err := needSlug()
		if err != nil {
			return "", err
		}
		return boardCall(`B.openSaved(` + slug + `)`), nil
	case "list":
		return "", fmt.Errorf("list does not run in the browser")
	}
	return "", fmt.Errorf("unknown action %q: want list, templates, create, validate, export or open", input.Action)
}

// boardTarget is the place named by path, selector and relation, or nil for a
// standalone board.
func boardTarget(input BoardInput) (*proxy.BoardTarget, error) {
	if input.Path == "" {
		if input.Selector != "" || input.Relation != "" {
			return nil, fmt.Errorf("selector and relation need path: the route the element is on")
		}
		return nil, nil
	}
	t := &proxy.BoardTarget{Kind: "page", Path: input.Path, Selector: input.Selector, Relation: input.Relation}
	if input.Relation != "" {
		t.Kind = "component"
	}
	if err := t.Check(); err != nil {
		return nil, err
	}
	return t, nil
}

// readBoardJSON reads a board's source for validate, as compact JSON. It
// must parse as a JSON object: the text is put into the exec snippet as a
// literal, so anything but a value json.Compact accepts is refused.
func readBoardJSON(projectPath, slug string) ([]byte, error) {
	if projectPath == "" {
		return nil, fmt.Errorf("board: could not determine the project path")
	}
	path := filepath.Join(projectPath, ".agnt", "designs", slug+".json")
	info, err := os.Stat(path)
	if err != nil {
		return nil, fmt.Errorf("no board at .agnt/designs/%s.json", slug)
	}
	if info.Size() > maxBoardJSONBytes {
		return nil, fmt.Errorf("board %s is %d bytes, over the %d byte limit", slug, info.Size(), maxBoardJSONBytes)
	}
	raw, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	var obj map[string]any
	if err := json.Unmarshal(raw, &obj); err != nil {
		return nil, fmt.Errorf(".agnt/designs/%s.json is not a JSON object: %v", slug, err)
	}
	// Re-encode rather than pass the file through: the snippet gets exactly
	// what encoding/json writes (with <, > and & escaped).
	return json.Marshal(obj)
}

// boardResultMessage turns the browser's {"ok": …} into the tool's message.
func boardResultMessage(input BoardInput, resultStr string) (string, error) {
	var payload struct {
		OK json.RawMessage `json:"ok"`
	}
	if err := json.Unmarshal([]byte(resultStr), &payload); err != nil {
		return "", fmt.Errorf("board %s: unexpected reply from the page: %.200s", input.Action, resultStr)
	}
	switch input.Action {
	case "validate":
		var problems []string
		_ = json.Unmarshal(payload.OK, &problems)
		if len(problems) == 0 {
			return fmt.Sprintf("Board %s is valid. Run board {action: \"export\", slug: %q} to rewrite its .html.", input.Slug, input.Slug), nil
		}
		return fmt.Sprintf("Board %s has %d problem(s):\n- %s\nFix them in .agnt/designs/%s.json, or run export to repair or drop them.",
			input.Slug, len(problems), strings.Join(problems, "\n- "), input.Slug), nil
	case "templates":
		var list []struct{ ID, Label string }
		_ = json.Unmarshal(payload.OK, &list)
		var b strings.Builder
		b.WriteString("Templates:\n")
		for _, t := range list {
			fmt.Fprintf(&b, "- %s: %s\n", t.ID, t.Label)
		}
		return b.String(), nil
	case "create", "export":
		var saved struct {
			Files []string `json:"files"`
		}
		_ = json.Unmarshal(payload.OK, &saved)
		verb := "Created"
		if input.Action == "export" {
			verb = "Exported"
		}
		return fmt.Sprintf("%s board %s: %s", verb, input.Slug, strings.Join(saved.Files, ", ")), nil
	case "open":
		var where string
		_ = json.Unmarshal(payload.OK, &where)
		if where == "" {
			return fmt.Sprintf("Opened board %s in the browser.", input.Slug), nil
		}
		return fmt.Sprintf("Opened board %s in the browser, %s.", input.Slug, where), nil
	}
	return string(payload.OK), nil
}

// listBoards summarizes the project's saved boards.
func listBoards(projectPath string) (string, error) {
	if projectPath == "" {
		return "", fmt.Errorf("board: could not determine the project path")
	}
	dir := filepath.Join(projectPath, ".agnt", "designs")
	entries, err := os.ReadDir(dir)
	if os.IsNotExist(err) {
		return "No boards yet (.agnt/designs is empty). Create one with board {action: \"create\", …}, or ask the user to draw one.", nil
	}
	if err != nil {
		return "", err
	}
	type row struct {
		slug, line string
		mod        time.Time
	}
	var rows []row
	for _, e := range entries {
		name := e.Name()
		if e.IsDir() || !strings.HasSuffix(name, ".json") {
			continue
		}
		slug := strings.TrimSuffix(name, ".json")
		if !boardSlugRe.MatchString(slug) {
			continue
		}
		info, err := e.Info()
		if err != nil {
			continue
		}
		line := slug + ": unreadable"
		if info.Size() <= maxBoardJSONBytes {
			if raw, err := os.ReadFile(filepath.Join(dir, name)); err == nil {
				var d struct {
					Name       string             `json:"name"`
					Fidelity   string             `json:"fidelity"`
					Pages      []json.RawMessage  `json:"pages"`
					Components map[string]any     `json:"components"`
					Target     *proxy.BoardTarget `json:"target"`
				}
				if json.Unmarshal(raw, &d) == nil {
					if d.Fidelity == "" {
						d.Fidelity = "wireframe"
					}
					line = fmt.Sprintf("%s: %q, %s, %d page(s), %d component(s)", slug, d.Name, d.Fidelity, 1+len(d.Pages), len(d.Components))
					if d.Target != nil && d.Target.Check() == nil {
						if d.Target.Kind == "page" {
							line += fmt.Sprintf(", for the page %q", d.Target.Path)
						} else {
							line += fmt.Sprintf(", a component %s %q on %q", d.Target.Relation, d.Target.Selector, d.Target.Path)
						}
					}
				}
			}
		}
		rows = append(rows, row{slug, line, info.ModTime()})
	}
	if len(rows) == 0 {
		return "No boards yet in .agnt/designs.", nil
	}
	sort.Slice(rows, func(i, j int) bool { return rows[i].mod.After(rows[j].mod) })
	var b strings.Builder
	b.WriteString("Boards in .agnt/designs (newest first):\n")
	for _, r := range rows {
		fmt.Fprintf(&b, "- %s, changed %s\n", r.line, r.mod.Format("2006-01-02 15:04"))
	}
	return b.String(), nil
}
