package main

import (
	"context"
	"encoding/json"
	"fmt"
	"maps"
	"math"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/standardbeagle/agnt/internal/debug"
	"github.com/standardbeagle/agnt/internal/overlay"
	"github.com/standardbeagle/agnt/internal/provenance"
)

// formatProxyEventText dispatches a proxy event to the appropriate formatter
// and returns the text to inject into the agent's PTY stdin. Returns empty
// string for unknown event types.
//
// The returned text is deliberately NOT sanitized here. Every injection path —
// this one, the scanner alert batches, and the palette/WebSocket "type" verbs —
// funnels through Overlay.typeText, the single enforced boundary that coerces
// injected content to clean UTF-8 text (see sanitizeInjectedText there). Keeping
// the guard at the write boundary rather than in each formatter means a new
// formatter or injection source cannot forget it.
func formatProxyEventText(event ProxyEvent, summarizer *overlay.AuditSummarizer) string {
	switch event.Type {
	case "panel_message":
		return formatPanelMessageText(event, summarizer)
	case "sketch":
		return formatSketchText(event)
	case "design_state":
		return formatDesignStateText(event)
	case "design_request":
		return formatDesignRequestText(event)
	case "design_chat":
		return formatDesignChatText(event)
	case "design_edit":
		return formatDesignEditText(event)
	case "browser_error":
		// An incident: the daemon's digest tells the AI about it, once, with the
		// cause and the right count. Formatting it here as well is what made
		// every error arrive twice.
		return ""
	case "http_error":
		return "" // an incident, as above
	case "responsive_request":
		return formatResponsiveRequestText(event)
	case "responsive_state":
		// Panel telemetry only (current width + shift count) — every settled
		// width fires one of these, so it stays proxylog-only and never
		// reaches the agent's stdin. Not an "unhandled" case: explicitly
		// silent, not a debug.Error.
		return ""
	default:
		debug.Error("overlay", "unhandled proxy event type: %s (proxy_id=%s)", event.Type, event.ProxyID)
		return ""
	}
}

// Keep the structured boundaries. Text and CSS can themselves contain
// blank lines or strings resembling attachment headers.
func formatProxyEventParts(event ProxyEvent, summarizer *overlay.AuditSummarizer) ([]string, error) {
	if event.Type != "panel_message" {
		text := formatProxyEventText(event, summarizer)
		if text == "" {
			return nil, nil
		}
		return []string{text}, nil
	}
	return splitPanelBlocks(panelMessageBlocks(event, summarizer))
}

const panelMessageLimit = 64 * 1024

func splitPanelBlocks(blocks []string) ([]string, error) {
	if len(blocks) == 0 {
		return nil, nil
	}
	// Repack when the total changes so the actual numbered prefixes fit.
	for total := 1; ; {
		var parts []string
		for i := 0; i < len(blocks); {
			var part strings.Builder
			if total > 1 {
				fmt.Fprintf(&part, "part %d of %d\n", len(parts)+1, total)
			}
			start := i
			for i < len(blocks) && part.Len()+len(blocks[i]) <= panelMessageLimit {
				part.WriteString(blocks[i])
				i++
			}
			if i == start {
				return nil, fmt.Errorf("message block %d exceeds the 64 KB limit", i+1)
			}
			parts = append(parts, part.String())
		}
		if len(parts) == total {
			return parts, nil
		}
		total = len(parts)
	}
}

// formatPanelMessageText formats a panel_message event into text for the AI agent.
func formatPanelMessageText(event ProxyEvent, summarizer *overlay.AuditSummarizer) string {
	return strings.Join(panelMessageBlocks(event, summarizer), "")
}

func panelMessageBlocks(event ProxyEvent, summarizer *overlay.AuditSummarizer) []string {
	var data struct {
		Prompt      *string `json:"prompt"`
		Message     string  `json:"message"`
		URL         string  `json:"url"`
		Attachments []struct {
			Type     string          `json:"type"`
			ID       string          `json:"id"`
			Selector string          `json:"selector"`
			Tag      string          `json:"tag"`
			Text     string          `json:"text"`
			Summary  string          `json:"summary"`
			Area     *screenshotArea `json:"area"`
			Data     json.RawMessage `json:"data"`
		} `json:"attachments"`
		RequestNotification bool `json:"request_notification"`
	}
	if err := json.Unmarshal(event.Data, &data); err != nil {
		debug.Warn("overlay", "failed to parse panel_message: %v", err)
		return nil
	}
	if data.Prompt != nil {
		data.Message = *data.Prompt
	}

	auditReports, nonAuditAttachments := processAttachments(data.Attachments, data.Message, summarizer)
	return panelBodyBlocks(event.ProxyID, data.URL, data.Message, auditReports, nonAuditAttachments)
}

// processAttachments separates audit attachments (with LLM summarization) from regular attachments.
func processAttachments(attachments []struct {
	Type     string          `json:"type"`
	ID       string          `json:"id"`
	Selector string          `json:"selector"`
	Tag      string          `json:"tag"`
	Text     string          `json:"text"`
	Summary  string          `json:"summary"`
	Area     *screenshotArea `json:"area"`
	Data     json.RawMessage `json:"data"`
}, userMessage string, summarizer *overlay.AuditSummarizer) ([]string, []attachmentInfo) {
	var auditReports []string
	var nonAuditAttachments []attachmentInfo

	for _, att := range attachments {
		if att.Type == "audit" && len(att.Data) > 0 {
			report := processAuditAttachment(att.Data, userMessage, summarizer)
			auditReports = append(auditReports, report)
		} else {
			info := attachmentInfo{
				Type:     att.Type,
				ID:       att.ID,
				Selector: att.Selector,
				Tag:      att.Tag,
				Text:     att.Text,
				Summary:  att.Summary,
				Area:     att.Area,
			}

			if len(att.Data) > 0 {
				var dataFields map[string]interface{}
				if err := json.Unmarshal(att.Data, &dataFields); err == nil {
					info.RawData = dataFields
					if fp, ok := dataFields["file_path"].(string); ok {
						info.FilePath = fp
					}
					if fn, ok := dataFields["file_name"].(string); ok {
						info.FileName = fn
					}
					if att.Type == "style-edit" {
						extractStyleEditData(&info, dataFields)
					} else if att.Type == "style-rule-edit" || att.Type == "style-new-rule" {
						extractStyleRuleEditData(&info, dataFields)
					}
				}
			}

			nonAuditAttachments = append(nonAuditAttachments, info)
		}
	}
	return auditReports, nonAuditAttachments
}

// processAuditAttachment processes a single audit attachment and returns a summary.
func processAuditAttachment(data json.RawMessage, userMessage string, summarizer *overlay.AuditSummarizer) string {
	var auditData struct {
		AuditType string          `json:"auditType"`
		Label     string          `json:"label"`
		Summary   string          `json:"summary"`
		Result    json.RawMessage `json:"result"`
	}
	if err := json.Unmarshal(data, &auditData); err != nil {
		debug.Warn("overlay", "failed to parse audit data: %v", err)
		return "**Audit**: (parse error)"
	}

	if summarizer != nil && summarizer.IsAvailable() {
		ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
		defer cancel()

		// The overlay runs inside the `agnt run` PTY process, whose working
		// directory IS the project the session was started for — so this is the
		// one place in the chain that legitimately owns the cwd. Resolve it here
		// and hand it down explicitly; internal/proxy must not read it itself,
		// because the daemon shares one cwd across every project.
		projectRoot, err := os.Getwd()
		if err != nil {
			debug.Warn("overlay", "cannot resolve project root, audit will not be persisted: %v", err)
			projectRoot = ""
		}

		report, err := summarizer.SummarizeAudit(ctx, overlay.AuditData{
			AuditType:   auditData.AuditType,
			Label:       auditData.Label,
			Summary:     auditData.Summary,
			Result:      auditData.Result,
			ProjectPath: projectRoot,
		}, userMessage)

		if err != nil {
			debug.Warn("overlay", "audit summarization failed: %v", err)
			return fmt.Sprintf("**%s**: %s", auditData.Label, auditData.Summary)
		}
		return report
	}

	return fmt.Sprintf("**%s**: %s", auditData.Label, auditData.Summary)
}

// formatPanelMessageBody formats the panel message with structured headings.
// Each section uses a labeled heading (proxy:, page:, screenshot:, element:, etc.)
// so the AI agent can parse values directly into MCP tool parameters.
func formatPanelMessageBody(proxyID, pageURL, message string, auditReports []string, attachments []attachmentInfo) string {
	return strings.Join(panelBodyBlocks(proxyID, pageURL, message, auditReports, attachments), "")
}

func panelBodyBlocks(proxyID, pageURL, message string, auditReports []string, attachments []attachmentInfo) []string {
	userMessage := message
	if userMessage == "" && len(auditReports) > 0 {
		userMessage = "Review and fix the issues found in this audit report."
	}

	var b strings.Builder
	b.WriteString("from agnt browser: " + userMessage + "\n")

	if proxyID != "" {
		b.WriteString("proxy: " + proxyID + "\n")
	}
	if pageURL != "" {
		b.WriteString("page: " + pageURL + "\n")
	}

	blocks := []string{b.String()}
	hintShown := false
	for _, att := range attachments {
		// Print the page hint once without changing the attachment records.
		if markup, ok := att.RawData["markup"].(map[string]interface{}); ok && markup["hint"] != nil {
			if hintShown {
				att.RawData = maps.Clone(att.RawData)
				markup = maps.Clone(markup)
				delete(markup, "hint")
				att.RawData["markup"] = markup
			}
			hintShown = true
		}
		b.Reset()
		switch att.Type {
		case "screenshot":
			b.WriteString("\nscreenshot: ")
			if att.Area != nil {
				b.WriteString(fmt.Sprintf("%dx%d at (%d,%d)", att.Area.Width, att.Area.Height, att.Area.X, att.Area.Y))
			} else {
				b.WriteString("full page")
			}
			if att.Summary != "" {
				b.WriteString(" — " + att.Summary)
			}
			b.WriteString("\n")
			if att.FilePath != "" {
				b.WriteString("  file: " + att.FilePath + "\n")
			}

		case "element":
			b.WriteString("\nelement: " + att.Selector + "\n")
			formatElementMeta(&b, att)
			writeProvenance(&b, att)

		case "sketch":
			b.WriteString("\nsketch: ")
			if att.Summary != "" {
				b.WriteString(att.Summary)
			}
			b.WriteString("\n")
			if att.FilePath != "" {
				b.WriteString("  file: " + att.FilePath + "\n")
			}

		case "style-edit":
			b.WriteString("\n" + formatStyleEditAttachment(att))

		case "style-rule-edit", "style-new-rule", "style-keyframes-edit":
			b.WriteString("\n" + formatStyleRuleEditAttachment(att))

		case "error":
			b.WriteString("\nerror: " + att.Summary + "\n")
			if detail, _ := att.RawData["detail"].(string); detail != "" {
				b.WriteString(detail + "\n")
			}

		case "network":
			b.WriteString("\nnetwork: " + att.Summary + "\n")
			if detail, _ := att.RawData["detail"].(string); detail != "" {
				b.WriteString(detail + "\n")
			}

		default:
			b.WriteString("\n" + att.Type + ": ")
			if att.Selector != "" {
				b.WriteString(att.Selector)
			}
			if att.Text != "" {
				b.WriteString(" — " + truncateText(att.Text, 60))
			}
			b.WriteString("\n")
			if att.FilePath != "" {
				b.WriteString("  file: " + att.FilePath + "\n")
			}
		}
		blocks = append(blocks, b.String())
	}

	for _, report := range auditReports {
		b.Reset()
		b.WriteString("\naudit:\n" + report + "\n")
		blocks = append(blocks, b.String())
	}

	if len(auditReports) > 0 {
		blocks[len(blocks)-1] += "\nall audit data: .agnt/audit/SUMMARY.md\n"
	}

	return blocks
}

// formatElementMeta writes heuristically selected metadata lines for an element.
// Picks the most actionable fields: framework/component, semantic role, text content,
// ID/test ID, relevant classes, key attributes, computed layout, and event listeners.
func formatElementMeta(b *strings.Builder, att attachmentInfo) {
	d := att.RawData

	// Framework + component (most useful for finding the source code)
	if fw, _ := d["framework"].(string); fw != "" {
		comp, _ := d["component"].(string)
		if comp != "" {
			b.WriteString("  component: " + comp + " (" + fw + ")\n")
		} else {
			b.WriteString("  framework: " + fw + "\n")
		}
	}

	// Tag + semantic role
	line := "  tag: " + att.Tag
	if role, _ := d["role"].(string); role != "" {
		line += "  role: " + role
	}
	b.WriteString(line + "\n")

	// ID and test ID (direct selectors for code search)
	if id, _ := d["id"].(string); id != "" {
		b.WriteString("  id: " + id + "\n")
	}
	if tid, _ := d["data_testid"].(string); tid != "" {
		b.WriteString("  test-id: " + tid + "\n")
	} else if tid, _ = d["data_test_id"].(string); tid != "" {
		b.WriteString("  test-id: " + tid + "\n")
	}

	// Semantic classes (filter out utility/generated classes, keep meaningful ones)
	if classes, ok := d["classes"].([]interface{}); ok && len(classes) > 0 {
		var meaningful []string
		for _, c := range classes {
			cls, _ := c.(string)
			if cls == "" || len(cls) > 30 {
				continue
			}
			meaningful = append(meaningful, cls)
		}
		if len(meaningful) > 0 {
			if len(meaningful) > 5 {
				meaningful = meaningful[:5]
			}
			b.WriteString("  classes: " + strings.Join(meaningful, " ") + "\n")
		}
	}

	// Text content
	if att.Text != "" {
		b.WriteString("  text: " + truncateText(att.Text, 80) + "\n")
	}

	// Key attributes (href, name, type, placeholder, title, alt, aria-label)
	for _, key := range []string{"href", "name", "type", "placeholder", "title", "alt", "aria_label"} {
		if v, _ := d[key].(string); v != "" {
			b.WriteString("  " + strings.ReplaceAll(key, "_", "-") + ": " + truncateText(v, 60) + "\n")
		}
	}

	// Computed layout (only non-default values)
	for _, key := range []string{"display", "position", "overflow"} {
		if v, _ := d[key].(string); v != "" {
			b.WriteString("  " + key + ": " + v + "\n")
		}
	}

	// Event listeners
	if listeners, ok := d["listeners"].([]interface{}); ok && len(listeners) > 0 {
		var names []string
		for _, l := range listeners {
			if s, ok := l.(string); ok {
				names = append(names, s)
			}
		}
		if len(names) > 0 {
			b.WriteString("  listeners: " + strings.Join(names, ", ") + "\n")
		}
	}
}

// formatSketchText formats a sketch event into text for the AI agent.
func formatSketchText(event ProxyEvent) string {
	var data struct {
		FilePath     string `json:"file_path"`
		ElementCount int    `json:"element_count"`
		Description  string `json:"description"`
	}
	if err := json.Unmarshal(event.Data, &data); err != nil {
		debug.Warn("overlay", "failed to parse sketch: %v", err)
		return ""
	}

	if data.Description != "" {
		return data.Description + fmt.Sprintf("\n\n[Sketch: %s with %d elements]", data.FilePath, data.ElementCount) + sketchPrototypeInstructions(data.FilePath)
	}
	return fmt.Sprintf("[Sketch saved: %s with %d elements]", data.FilePath, data.ElementCount) + sketchPrototypeInstructions(data.FilePath)
}

// sketchPrototypeInstructions tells the agent to turn a sketch into a quick
// throwaway HTML prototype before any real implementation, so the user can
// confirm the direction cheaply. The prototype sits beside the sketch file.
func sketchPrototypeInstructions(sketchPath string) string {
	proto := "the sketch's directory"
	if sketchPath != "" {
		proto = strings.TrimSuffix(sketchPath, filepath.Ext(sketchPath)) + ".html"
	}
	return fmt.Sprintf(`

**Prototype first, then build:**
1. Before touching the real codebase, write ONE self-contained HTML prototype of this sketch to %s
   (inline CSS, no build step, no dependencies, placeholder content, roughly 60 lines or fewer). Do not read
   other files first; speed matters more than polish here.
2. Tell the user the prototype path in one line and ask them to confirm or correct the direction.
3. Only after they confirm, build the final version in the project's real stack, using the prototype as the spec.`, proto)
}

// formatDesignStateText formats a design_state event into text for the AI agent.
func formatDesignStateText(event ProxyEvent) string {
	var data struct {
		Selector     string `json:"selector"`
		OriginalHTML string `json:"original_html"`
		Metadata     struct {
			Tag     string   `json:"tag"`
			ID      string   `json:"id"`
			Classes []string `json:"classes"`
			Text    string   `json:"text"`
		} `json:"metadata"`
		Scheme          *designScheme `json:"scheme"`
		Slot            *designSlot   `json:"slot"`
		Exemplars       []string      `json:"exemplars"`
		InstantVariants []string      `json:"instant_variants"`
	}
	if err := json.Unmarshal(event.Data, &data); err != nil {
		debug.Warn("overlay", "failed to parse design_state: %v", err)
		return ""
	}

	return formatDesignStateMessage(designStatePrompt{
		Selector:        data.Selector,
		Tag:             data.Metadata.Tag,
		ID:              data.Metadata.ID,
		Classes:         data.Metadata.Classes,
		Text:            data.Metadata.Text,
		OriginalHTML:    data.OriginalHTML,
		ProxyID:         event.ProxyID,
		Scheme:          data.Scheme,
		Slot:            data.Slot,
		Exemplars:       data.Exemplars,
		InstantVariants: data.InstantVariants,
	})
}

// designSlot mirrors proxy.DesignSlot: the parent box the alternative must fit.
type designSlot struct {
	ParentWidth   int    `json:"parent_width"`
	ParentHeight  int    `json:"parent_height"`
	Display       string `json:"display"`
	GridColumns   string `json:"grid_columns"`
	FlexDirection string `json:"flex_direction"`
	FlexWrap      string `json:"flex_wrap"`
	Gap           string `json:"gap"`
}

// designScheme mirrors proxy.DesignScheme for prompt rendering (snake_case as
// carried over the overlay socket from the marshaled DesignState).
type designScheme struct {
	Palette      []string          `json:"palette"`
	FontFamilies []string          `json:"font_families"`
	FontSizes    []string          `json:"font_sizes"`
	FontWeights  []string          `json:"font_weights"`
	Spacing      []string          `json:"spacing"`
	Radius       []string          `json:"radius"`
	Shadows      []string          `json:"shadows"`
	CSSVars      map[string]string `json:"css_vars"`
	Accent       *struct {
		Value  string `json:"value"`
		CSSVar string `json:"css_var"`
	} `json:"accent"`
}

// formatSchemeBlock renders the extracted design tokens as a compact markdown
// block. Returns "" when the scheme is nil/empty so callers can fall back to the
// legacy prompt.
func formatSchemeBlock(s *designScheme) string {
	if s == nil {
		return ""
	}
	var b strings.Builder
	row := func(label string, vals []string) {
		if len(vals) > 0 {
			b.WriteString(fmt.Sprintf("- %s: %s\n", label, strings.Join(vals, ", ")))
		}
	}
	if s.Accent != nil && s.Accent.Value != "" {
		if s.Accent.CSSVar != "" {
			b.WriteString(fmt.Sprintf("- Accent: %s (%s)\n", s.Accent.Value, s.Accent.CSSVar))
		} else {
			b.WriteString(fmt.Sprintf("- Accent: %s\n", s.Accent.Value))
		}
	}
	row("Palette", s.Palette)
	row("Font families", s.FontFamilies)
	row("Font sizes", s.FontSizes)
	row("Font weights", s.FontWeights)
	row("Spacing steps", s.Spacing)
	row("Radius", s.Radius)
	row("Shadows", s.Shadows)
	if len(s.CSSVars) > 0 {
		vars := make([]string, 0, len(s.CSSVars))
		for k, v := range s.CSSVars {
			vars = append(vars, fmt.Sprintf("%s: %s", k, v))
		}
		sort.Strings(vars)
		b.WriteString(fmt.Sprintf("- CSS variables: %s\n", strings.Join(vars, "; ")))
	}
	if b.Len() == 0 {
		return ""
	}
	return "\n**App design scheme (extracted live — keep variations within these tokens):**\n" + b.String()
}

// proxyExec renders the MCP `proxy` exec tool call the agent issues to run code
// in the page. Single source of truth for the exec invocation shape.
func proxyExec(proxyID, code string) string {
	return fmt.Sprintf("proxy {action: \"exec\", id: %q, code: %q}", proxyID, code)
}

// addAlternativesExec renders the exec snippet that pushes a set of
// alternatives in one round trip. Centralizes the addAlternatives contract
// ({html, style, label, note}) so it stays in lockstep with design.js.
func addAlternativesExec(proxyID string) string {
	code := "__devtool_design.addAlternatives([{html:'<inner markup>', style:'<optional CSS for the element itself>', label:'variation', note:'<direction>'}])"
	return proxyExec(proxyID, code)
}

// designOnSchemeRules is the contract every agent-authored alternative must
// meet. design.js enforces the colour/font part (findSchemeClashes) and swaps
// the result into the page, so the wording here must match that behaviour.
const designOnSchemeRules = `**Rules for every alternative:**
- 'html' is the element's INNER markup. The element keeps its own tag and classes and the
  alternative is swapped into the live page in its place, so it is judged against its real neighbours.
- Keep the content (text, links, labels). Vary layout, hierarchy, density and affordance, not the brand.
- Reuse the page's own classes (see the exemplars) and its var(--…) tokens before writing inline CSS.
- Colours and font families must come from the design scheme. The browser REJECTS an alternative with an
  off-scheme colour or font and returns the clashes; fix exactly those and resend.
- Note each alternative's direction in 'note'. If DESIGN.md exists it overrides the extracted scheme.`

// designStatePrompt is everything the first design-mode message needs about
// the selected element.
type designStatePrompt struct {
	Selector, Tag, ID, Text, OriginalHTML, ProxyID string
	Classes                                        []string
	Scheme                                         *designScheme
	Slot                                           *designSlot
	Exemplars                                      []string
	InstantVariants                                []string
}

// formatDesignStateMessage formats the first message of a design session. The
// browser has already swapped in instant on-scheme options, so the agent's job
// is a better second wave, sent in one call before any other work.
func formatDesignStateMessage(p designStatePrompt) string {
	var b strings.Builder
	b.WriteString("[🎨 Design Mode: redesign the selected element]\n\n**Element:**\n- Selector: " + p.Selector)
	if p.Tag != "" {
		b.WriteString("\n- Element: <" + p.Tag)
		if p.ID != "" {
			b.WriteString(fmt.Sprintf(` id="%s"`, p.ID))
		}
		if len(p.Classes) > 0 {
			b.WriteString(fmt.Sprintf(` class="%s"`, strings.Join(p.Classes, " ")))
		}
		b.WriteString(">")
	}
	if p.Text != "" {
		b.WriteString(fmt.Sprintf("\n- Content: %q", truncate(p.Text, 50)))
	}
	if p.Slot != nil && p.Slot.ParentWidth > 0 {
		b.WriteString(fmt.Sprintf("\n- Slot: parent %dx%dpx, display %s", p.Slot.ParentWidth, p.Slot.ParentHeight, p.Slot.Display))
		if p.Slot.GridColumns != "" {
			b.WriteString(", grid columns " + p.Slot.GridColumns)
		}
		if p.Slot.FlexDirection != "" {
			b.WriteString(", flex " + p.Slot.FlexDirection)
		}
		if p.Slot.Gap != "" {
			b.WriteString(", gap " + p.Slot.Gap)
		}
	}
	if p.OriginalHTML != "" {
		b.WriteString("\n\n**Current inner markup:**\n" + truncate(p.OriginalHTML, 1200))
	}
	if len(p.Exemplars) > 0 {
		b.WriteString("\n\n**Same-kind components elsewhere on the page (the house style):**")
		for _, ex := range p.Exemplars {
			b.WriteString("\n" + truncate(ex, 400))
		}
	}
	b.WriteString(formatSchemeBlock(p.Scheme))
	if len(p.InstantVariants) > 0 {
		b.WriteString("\n**Already on screen (instant options built from the page tokens) — go in different directions:**\n")
		for _, v := range p.InstantVariants {
			b.WriteString("- " + v + "\n")
		}
	}

	b.WriteString(fmt.Sprintf(`
**Your FIRST action — no preamble, no file reads, no screenshot, no subagents:** write 3 distinct
alternatives yourself and push them in ONE call:
  %s

%s

**Only after that call:**
- Context if needed: screenshot %s, inspect %s
- Ensure DESIGN.md in the project root. If MISSING, create it in the google-labs-code format
  (https://github.com/google-labs-code/design.md) — YAML frontmatter design tokens + ordered '##'
  sections — from the design scheme above, then post one line: "Created DESIGN.md — captured the
  app's design system". If it EXISTS, read it; later alternatives must conform to it.`,
		addAlternativesExec(p.ProxyID),
		designOnSchemeRules,
		proxyExec(p.ProxyID, "__devtool.screenshot('design-context')"),
		proxyExec(p.ProxyID, "__devtool.inspect('"+p.Selector+"')")))

	return b.String()
}

// formatDesignRequestText formats a design_request event into text for the AI agent.
func formatDesignRequestText(event ProxyEvent) string {
	var data struct {
		Selector          string `json:"selector"`
		XPath             string `json:"xpath"`
		CurrentHTML       string `json:"current_html"`
		OriginalHTML      string `json:"original_html"`
		ContextHTML       string `json:"context_html"`
		AlternativesCount int    `json:"alternatives_count"`
		InstantCount      int    `json:"instant_count"`
		AgentCount        int    `json:"agent_count"`
		URL               string `json:"url"`
		Metadata          struct {
			Tag     string   `json:"tag"`
			ID      string   `json:"id"`
			Classes []string `json:"classes"`
			Text    string   `json:"text"`
		} `json:"metadata"`
		ChatHistory []struct {
			Message string `json:"message"`
			Role    string `json:"role"`
		} `json:"chat_history"`
		Scheme         *designScheme `json:"scheme"`
		ScreenshotPath string        `json:"screenshot_path"`
	}
	if err := json.Unmarshal(event.Data, &data); err != nil {
		debug.Warn("overlay", "failed to parse design_request: %v", err)
		return ""
	}

	text := formatDesignRequestMessage(data.Selector, existingAlternatives(data.AlternativesCount, data.InstantCount, data.AgentCount),
		data.ChatHistory, data.CurrentHTML, event.ProxyID, data.Scheme)
	return text + screenshotBlock(data.ScreenshotPath)
}

// screenshotBlock appends an agent-readable pointer to the saved segment PNG.
// PTY stdin can't inline images, so the agent reads the file from disk.
func screenshotBlock(path string) string {
	if path == "" {
		return ""
	}
	return fmt.Sprintf("\n\n**Screenshot of the live segment (read it):** %s\n", path)
}

// formatDesignRequestMessage formats the design request message for continuation.
// existingAlternatives describes the options already shown. agnt's built-in
// instant variants are not agent alternatives, so they are counted apart; a
// page too old to send the split falls back to the plain total.
func existingAlternatives(total, instant, agent int) string {
	if instant == 0 && agent == 0 {
		return fmt.Sprintf("%d", total)
	}
	return fmt.Sprintf("%d from an agent, %d instant (agnt built-in), plus the original", agent, instant)
}

func formatDesignRequestMessage(selector string, existing string, chatHistory []struct {
	Message string `json:"message"`
	Role    string `json:"role"`
}, currentHTML, proxyID string, scheme *designScheme) string {
	text := fmt.Sprintf(`[🎨 Design Mode: More Premium Alternatives Requested]

**Element:** %s
**Existing alternatives:** %s

`, selector, existing)

	if len(chatHistory) > 0 {
		text += "**User feedback/requests:**\n"
		for _, msg := range chatHistory {
			if msg.Role == "user" {
				text += fmt.Sprintf("- %s\n", msg.Message)
			}
		}
		text += "\n"
	}

	html := currentHTML
	if len(html) > 500 {
		html = html[:500] + "..."
	}
	text += fmt.Sprintf("**Current design:**\n%s\n", html)

	text += formatSchemeBlock(scheme)

	text += fmt.Sprintf(`

**Write 2-3 fresh alternatives yourself (no subagents)**, distinctly different from the existing
options (%s) and following the feedback above. Push them in ONE call:
  %s

%s

**Quick diagnostics if needed:** %s`,
		existing,
		addAlternativesExec(proxyID),
		designOnSchemeRules,
		proxyExec(proxyID, "__devtool.screenshot('design-iteration')"))

	return text
}

// formatDesignChatText formats a design_chat event into text for the AI agent.
func formatDesignChatText(event ProxyEvent) string {
	var data struct {
		Message        string `json:"message"`
		Intent         string `json:"intent"`
		Selector       string `json:"selector"`
		CurrentHTML    string `json:"current_html"`
		OriginalHTML   string `json:"original_html"`
		URL            string `json:"url"`
		ScreenshotPath string `json:"screenshot_path"`
		Constraints    *struct {
			FitIssues      []string `json:"fit_issues"`
			ContentChanges []string `json:"content_changes"`
		} `json:"constraints"`
	}
	if err := json.Unmarshal(event.Data, &data); err != nil {
		debug.Warn("overlay", "failed to parse design_chat: %v", err)
		return ""
	}
	var fit, changes []string
	if data.Constraints != nil {
		fit, changes = data.Constraints.FitIssues, data.Constraints.ContentChanges
	}
	if data.Intent == "ship" || data.Intent == "match" {
		return formatDesignShipMessage(data.Intent, data.Message, data.Selector, data.CurrentHTML, changes)
	}

	currentHTML := data.CurrentHTML
	if len(currentHTML) > 400 {
		currentHTML = currentHTML[:400] + "..."
	}
	checks := designChecksBlock(fit, changes)

	return checks + fmt.Sprintf(`[🎨 Design Refinement Request]

**User says:** "%s"

**Element:** %s
**Current design:**
%s
%s
**Refine the design based on this feedback.**

If you need more context:
- Screenshot current state: proxy {action: "exec", id: "%s", code: "__devtool.screenshot('refinement')"}
- Check DOM mutations: proxylog {proxy_id: "%s", types: ["mutation"], limit: 10}
- View panel messages: proxylog {proxy_id: "%s", types: ["panel_message"]}
- Audit accessibility: proxy {action: "exec", id: "%s", code: "__devtool.auditAccessibility()"}

**Apply the refined design:**
%s

%s`,
		data.Message, data.Selector, currentHTML, screenshotBlock(data.ScreenshotPath),
		event.ProxyID, event.ProxyID, event.ProxyID, event.ProxyID,
		addAlternativesExec(event.ProxyID), designOnSchemeRules)
}

// designChecksBlock lists what design mode measured on the option the user is
// asking about: slot-fit issues and changes to what the metric says. Empty
// when nothing was flagged.
func designChecksBlock(fit, changes []string) string {
	if len(fit) == 0 && len(changes) == 0 {
		return ""
	}
	var b strings.Builder
	if len(fit) > 0 {
		b.WriteString("**Fit issues measured in the page (fix these; keep the slot width):**\n")
		for _, f := range fit {
			b.WriteString("- " + f + "\n")
		}
	}
	if len(changes) > 0 {
		b.WriteString("**The option changes what the metric says (keep label, value, change and comparison period unless the user asked):**\n")
		for _, c := range changes {
			b.WriteString("- " + c + "\n")
		}
	}
	return b.String() + "\n"
}

// formatDesignShipMessage asks the agent to make the previewed option the
// source (intent "ship"), or to make the reloaded source match the preview
// it differs from (intent "match"). It is a source edit, not a request for
// more alternatives: design mode verifies the result itself after the page
// reloads, so the agent must not claim it matches.
func formatDesignShipMessage(intent, message, selector, currentHTML string, changes []string) string {
	title := "[🎨 Design Mode: ship this option to the source]"
	ask := "Edit the source file that renders this element so it produces exactly this markup and inline style."
	if intent == "match" {
		title = "[🎨 Design Mode: the shipped source differs from the preview]"
		ask = "The page reloaded after your edit, and the element does not match the preview the user chose. Fix the source so it does."
	}
	html := currentHTML
	if len(html) > 1500 {
		html = html[:1500] + "..."
	}
	var b strings.Builder
	b.WriteString(title + "\n\n")
	b.WriteString("**User:** " + message + "\n")
	b.WriteString("**Element:** " + selector + "\n\n")
	b.WriteString("**Previewed element (current_html):**\n" + html + "\n\n")
	if len(changes) > 0 {
		b.WriteString("**The user shipped it knowing it changes what the metric says:**\n")
		for _, c := range changes {
			b.WriteString("- " + c + "\n")
		}
		b.WriteString("\n")
	}
	b.WriteString(ask + " Keep the page's classes and CSS variables. Then reload the page through the proxy " +
		"(proxy exec `location.reload()`): design mode compares the reloaded element with the preview and shows " +
		"Matches preview or Differs on the page. Do not report it as matching yourself, and do not call addAlternatives.")
	return b.String()
}

// formatDesignEditText formats a design_edit event (a committed
// direct-manipulation geometry edit) into a code-change request for the AI
// agent. The contract is selector + computed before→after delta; the agent
// owns source-finding and writes the real CSS/JSX diff.
func formatDesignEditText(event ProxyEvent) string {
	var data struct {
		Selector       string            `json:"selector"`
		XPath          string            `json:"xpath"`
		OID            string            `json:"oid"`
		Deltas         map[string]string `json:"deltas"`
		ComputedBefore map[string]string `json:"computed_before"`
		ComputedAfter  map[string]string `json:"computed_after"`
		URL            string            `json:"url"`
		Metadata       struct {
			Tag     string   `json:"tag"`
			ID      string   `json:"id"`
			Classes []string `json:"classes"`
			Text    string   `json:"text"`
		} `json:"metadata"`
		Sources map[string]struct {
			Selector  string `json:"selector"`
			Sheet     string `json:"sheet"`
			Media     string `json:"media"`
			Value     string `json:"value"`
			Important bool   `json:"important"`
		} `json:"sources"`
		Tokens map[string]string `json:"tokens"`
		Scope  string            `json:"scope"`
		Revert bool              `json:"revert"`
	}
	if err := json.Unmarshal(event.Data, &data); err != nil {
		debug.Warn("overlay", "failed to parse design_edit: %v", err)
		return ""
	}

	target := data.Selector
	if target == "" {
		target = data.XPath
	}

	// What the element is, and the authored rules the drag replaces: the AI
	// edits those rules rather than searching from a tag path.
	var extra strings.Builder
	if box := data.ComputedAfter["boxSizing"]; box != "" {
		extra.WriteString("**Box:** " + box + "\n")
	}
	if len(data.Metadata.Classes) > 0 || data.Metadata.Text != "" {
		el := &styleElement{Tag: data.Metadata.Tag, ID: data.Metadata.ID, Classes: data.Metadata.Classes, Text: data.Metadata.Text}
		if len([]rune(el.Text)) > 80 {
			el.Text = string([]rune(el.Text)[:77]) + "..."
		}
		extra.WriteString("**Tag:** " + describeStyleElement(el) + "\n")
	}
	for _, prop := range []string{"width", "height"} {
		src, ok := data.Sources[prop]
		if !ok || src.Selector == "" {
			continue
		}
		where := src.Selector
		if src.Sheet != "" {
			where += " in " + src.Sheet
		}
		if src.Media != "" {
			where += " (inside " + src.Media + ")"
		}
		imp := ""
		if src.Important {
			imp = " !important"
		}
		extra.WriteString(fmt.Sprintf("**Authored %s:** %s sets %s: %s%s\n", prop, where, prop, src.Value, imp))
	}
	for _, prop := range []string{"width", "height"} {
		if tok := data.Tokens[prop]; tok != "" {
			extra.WriteString(fmt.Sprintf("**Token %s:** the new %s equals var(%s); write the token\n", prop, prop, tok))
		}
	}
	if t := data.Deltas["transform"]; strings.HasPrefix(t, "translate(") {
		extra.WriteString("**Move:** the element now sits " + strings.TrimSuffix(strings.TrimPrefix(t, "translate("), ")") +
			" (x, y) from where it started, counting every move so far (not just this drag). The translate is only the preview: make the layout put it there (margin, gap, order, alignment or position), not a transform, unless a transform is what the page uses\n")
	}
	if data.Scope != "" && data.Scope != "inline" {
		extra.WriteString(fmt.Sprintf("**Applies:** only %s; write it in a %s rule for this element, leaving the base rule alone\n", data.Scope, data.Scope))
	}

	header := "[📐 Design Mode: Geometry Edit Committed]"
	if data.Revert {
		header = "[📐 Design Mode: Geometry Edit Undone]"
		extra.WriteString("**Undo:** the user undid their last resize of this element. Put the values below back in the source, replacing the ones the resize set\n")
	}

	return fmt.Sprintf(`%s

**Element:** %s (%s)
%s**OID:** %s

**Requested change (apply to the real source):**
%s

**Before → After (computed):**
- width: %s → %s
- height: %s → %s

Write the corresponding CSS/JSX source change for this element. Use the
selector to locate it; the OID is a fallback locator carried in the page
(data-devtool-oid="%s") when the selector is weak. Do not rely on the live
override stylesheet — it is a non-destructive preview only.

Locate the source if needed:
- Screenshot current state: proxy {action: "exec", id: "%s", code: "__devtool.screenshot('geometry-edit')"}
- Recent edits: proxylog {proxy_id: "%s", types: ["design_edit"], limit: 10}`,
		header, target, data.Metadata.Tag, extra.String(), valueOr(data.OID, "(none)"),
		formatDeltaLines(data.Deltas),
		valueOr(data.ComputedBefore["width"], "?"), valueOr(data.ComputedAfter["width"], "?"),
		valueOr(data.ComputedBefore["height"], "?"), valueOr(data.ComputedAfter["height"], "?"),
		data.OID, event.ProxyID, event.ProxyID)
}

// formatResponsiveRequestText turns a responsive_request event (a handoff
// from the browser's responsive-mode panel, fired when the user asks the
// agent to fix layout shifts found at a viewport width) into a fix request
// for the AI agent. Mirrors formatDesignEditText's shape: what broke, at
// what width, plus the tools to look closer.
func formatResponsiveRequestText(event ProxyEvent) string {
	var data struct {
		URL             string                   `json:"url"`
		Width           int                      `json:"width"`
		Headline        string                   `json:"headline"`
		Overflow        int                      `json:"overflow"`
		Reconciled      bool                     `json:"reconciled"`
		ResidualPx      int                      `json:"residual_px"`
		Causes          []map[string]interface{} `json:"causes"`
		Tried           []map[string]interface{} `json:"tried"`
		PreviewOverflow *int                     `json:"preview_overflow"`
		Shifts          []map[string]interface{} `json:"shifts"`
	}
	if err := json.Unmarshal(event.Data, &data); err != nil {
		debug.Warn("overlay", "failed to parse responsive_request: %v", err)
		return ""
	}

	var b strings.Builder
	fmt.Fprintf(&b, "[📱 Responsive Mode: Layout Fix Requested]\n\n**Width:** %dpx\n**URL:** %s\n", data.Width, data.URL)
	if data.Headline != "" {
		fmt.Fprintf(&b, "**Measured:** %s\n", data.Headline)
	}

	// Root causes lead: the few constraints the per-element findings collapse
	// to. The full finding list follows, capped, for targeting.
	if len(data.Causes) > 0 {
		fmt.Fprintf(&b, "\n**Root causes (%d):**\n", len(data.Causes))
		for _, c := range data.Causes {
			line := fmt.Sprintf("%v. `%s` — %s", c["n"], shiftField(c, "selector"), shiftField(c, "label"))
			if f, ok := c["savesPx"].(float64); ok && data.Reconciled {
				line += fmt.Sprintf(" (fixing it saves %dpx)", int(f))
			} else if f, ok := c["forcesPx"].(float64); ok {
				line += fmt.Sprintf(" (forces +%dpx)", int(f))
			}
			if fix := shiftField(c, "fix"); fix != "" {
				line += "; fix: " + fix
			}
			b.WriteString("- " + line + "\n")
		}
		if data.Reconciled && data.Overflow > 0 {
			b.WriteString("  " + responsiveSavingsSum(data.Causes, data.ResidualPx, data.Overflow) + "\n")
		}
	}
	if len(data.Tried) > 0 {
		parts := make([]string, 0, len(data.Tried))
		for _, t := range data.Tried {
			parts = append(parts, fmt.Sprintf("#%v `%s { %s }`", t["n"], shiftField(t, "selector"), shiftField(t, "relax")))
		}
		result := "was not measured"
		if data.PreviewOverflow != nil {
			if *data.PreviewOverflow == 0 {
				result = "made the page fit"
			} else {
				result = fmt.Sprintf("left +%dpx sideways scroll", *data.PreviewOverflow)
			}
		}
		fmt.Fprintf(&b, "\n**Previewed in the browser:** %s %s (applied as a temporary stylesheet, not saved).\n",
			strings.Join(parts, ", "), result)
	}

	const maxShifts = 25
	if len(data.Shifts) == 0 {
		b.WriteString("\n(No layout-shift findings were attached — the user flagged this width directly.)\n")
	} else {
		fmt.Fprintf(&b, "\n**Layout shifts found (%d):**\n", len(data.Shifts))
		for i, shift := range data.Shifts {
			if i == maxShifts {
				fmt.Fprintf(&b, "- … %d more (full list: proxylog {proxy_id: %q, types: [\"responsive_request\"], limit: 1})\n",
					len(data.Shifts)-maxShifts, event.ProxyID)
				break
			}
			fmt.Fprintf(&b, "- [%s] %s `%s`: %s\n",
				shiftField(shift, "severity"), shiftField(shift, "type"),
				shiftField(shift, "selector"), shiftField(shift, "message"))
		}
	}

	fmt.Fprintf(&b, "\nFix these at %dpx without regressing other widths. Look closer with:\n"+
		"- Re-measure at this width: proxy {action: \"exec\", id: %q, target: \"outer\", code: \"__devtool.responsive.setWidth(%d)\"} then getState()\n"+
		"- Resize + screenshot: proxy {action: \"exec\", id: %q, code: \"__devtool.resize(%d, window.innerHeight)\"}\n"+
		"- Recent panel state: proxylog {proxy_id: %q, types: [\"responsive_state\"], limit: 5}",
		data.Width, event.ProxyID, data.Width, event.ProxyID, data.Width, event.ProxyID)

	return b.String()
}

// responsiveSavingsSum states how the per-cause savings add up to the
// measured overflow: "Fix order: 314 + 213 + 5 + 50 unexplained = 582px
// sideways scroll."
func responsiveSavingsSum(causes []map[string]interface{}, residual, overflow int) string {
	parts := []string{}
	for _, c := range causes {
		if f, ok := c["savesPx"].(float64); ok && int(f) > 0 {
			parts = append(parts, fmt.Sprintf("%d", int(f)))
		}
	}
	if residual > 0 {
		parts = append(parts, fmt.Sprintf("%d unexplained", residual))
	}
	return fmt.Sprintf("Fix order: %s = %dpx sideways scroll.", strings.Join(parts, " + "), overflow)
}

// shiftField reads a string field out of a loosely-typed layout-shift
// finding map (JS sends id/type/severity/selector/message/width/isNew, not
// all of which are guaranteed present).
func shiftField(shift map[string]interface{}, key string) string {
	if s, ok := shift[key].(string); ok {
		return s
	}
	return ""
}

// formatDeltaLines renders a property→value delta map as stably ordered
// "- prop: value" bullet lines.
func formatDeltaLines(deltas map[string]string) string {
	if len(deltas) == 0 {
		return "- (no delta)"
	}
	keys := make([]string, 0, len(deltas))
	for k := range deltas {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	lines := make([]string, len(keys))
	for i, k := range keys {
		lines[i] = fmt.Sprintf("- %s: %s", k, deltas[k])
	}
	return strings.Join(lines, "\n")
}

// Caps on page- and upstream-authored text typed into the agent. These strings
// are whatever the page, a third-party script or an upstream response says, and
// they are submitted as a user turn, so each is cut and flattened to one line:
// a multi-line payload cannot pose as a separate instruction.
const (
	maxInjectedFieldRunes = 300
	maxInjectedMsgRunes   = 500
)

// untrustedLine flattens s to a single line (every run of whitespace, newlines
// included, becomes one space) and cuts it to max runes, marking a cut.
func untrustedLine(s string, max int) string {
	s = strings.Join(strings.Fields(s), " ")
	if r := []rune(s); len(r) > max {
		return string(r[:max]) + "…"
	}
	return s
}

func valueOr(s, fallback string) string {
	if s == "" {
		return fallback
	}
	return s
}

var (
	reMaxWidthPx = regexp.MustCompile(`(?i)max-width\s*:\s*(\d+(?:\.\d+)?)\s*px`)
	reWidthLtePx = regexp.MustCompile(`(?i)\(\s*width\s*<=\s*(\d+(?:\.\d+)?)\s*px\s*\)`)
	reWidthLtPx  = regexp.MustCompile(`(?i)\(\s*width\s*<\s*(\d+(?:\.\d+)?)\s*px\s*\)`)
)

func narrowOnlyNote(changes []styleChange) string {
	seenAt := 0
	for _, ch := range changes {
		if m := reMaxWidthPx.FindStringSubmatch(ch.Scope); len(m) == 2 {
			if n, err := strconv.ParseFloat(m[1], 64); err == nil {
				return fmt.Sprintf("only on the page below %dpx", int(math.Floor(n))+1)
			}
		}
		if m := reWidthLtePx.FindStringSubmatch(ch.Scope); len(m) == 2 {
			if n, err := strconv.ParseFloat(m[1], 64); err == nil {
				return fmt.Sprintf("only on the page below %dpx", int(math.Floor(n))+1)
			}
		}
		if m := reWidthLtPx.FindStringSubmatch(ch.Scope); len(m) == 2 {
			if n, err := strconv.ParseFloat(m[1], 64); err == nil {
				return fmt.Sprintf("only on the page below %dpx", int(math.Round(n)))
			}
		}
		if seenAt == 0 && ch.SeenAt > 0 {
			seenAt = ch.SeenAt
		}
	}
	if seenAt > 0 {
		return fmt.Sprintf("only on the page at %dpx", seenAt)
	}
	return "only on the page at narrow width"
}

func styleRuleLocation(src *styleSource) string {
	where := src.Selector
	if src.NestedIn != "" {
		where += " (nested inside " + src.NestedIn + ")"
	}
	if src.Sheet != "" {
		where += " in " + src.Sheet
	}
	for _, label := range []string{src.Media, src.Container, src.Layer, src.Supports} {
		if label != "" {
			where += " (inside " + label + ")"
		}
	}
	return where
}

// Serialize a CSS identifier as CSS.escape does in the indicator.
func styleClassSelector(name string) string {
	var b strings.Builder
	b.WriteByte('.')
	for i, r := range name {
		switch {
		case r == 0:
			b.WriteRune('\uFFFD')
		case r < 32 || r == 127 || (r >= '0' && r <= '9' && (i == 0 || i == 1 && name[0] == '-')):
			fmt.Fprintf(&b, "\\%x ", r)
		case r >= 128 || r == '_' || r == '-' && name != "-" || r >= '0' && r <= '9' || r >= 'a' && r <= 'z' || r >= 'A' && r <= 'Z':
			b.WriteRune(r)
		default:
			b.WriteByte('\\')
			b.WriteRune(r)
		}
	}
	return b.String()
}

func appendChangeNotes(b *strings.Builder, ch styleChange) {
	for _, loss := range ch.OverriddenBy {
		if loss.Selector == "unknown rule" {
			fmt.Fprintf(b, "    unverified on: %s (could not confirm which declaration wins)\n", loss.Element)
			continue
		}
		fmt.Fprintf(b, "    not applied on: %s (%s wins, %s)\n", loss.Element, loss.Selector, loss.Sheet)
	}
	if n := ch.OverriddenCount - len(ch.OverriddenBy); n > 0 {
		fmt.Fprintf(b, "    not applied on: %d more\n", n)
	}
	b.WriteString(tokenLine(ch))
	appendGridAreas(b, ch.Property, ch.Current)
	if ch.Property == "mask-image" && ch.Current != "none" {
		b.WriteString("    mask: pointer hits are unchanged\n")
	}
	if ch.ThreeDNote != "" {
		b.WriteString(fmt.Sprintf("    3d: %s\n", ch.ThreeDNote))
	}
	if ch.TracksNote != "" {
		appendTrackNote(b, ch.Property, ch.TracksNote)
	}
	for _, ol := range ch.LayersOff {
		if ol.CSS != "" {
			b.WriteString(fmt.Sprintf("    layers: off: %s (the user turned it off; remove it from the rule)\n", ol.CSS))
		}
	}
	if ch.FontNote != "" {
		b.WriteString(fmt.Sprintf("    font: %s\n", ch.FontNote))
	}
}

func tokenLine(ch styleChange) string {
	const prefix = "    token: the new value equals "
	if n := len(ch.TokenNames); n > 1 {
		vars := make([]string, n)
		for i, name := range ch.TokenNames {
			vars[i] = "var(" + name + ")"
			if i < len(ch.TokenDefinitions) {
				site := ch.TokenDefinitions[i]
				where := site.Selector
				if site.Sheet != "" {
					where += " in " + site.Sheet
				}
				if site.Evidence != "" {
					where += ", " + site.Evidence
				}
				vars[i] += " (" + site.Value + ", " + where + ")"
			}
		}
		total := ""
		if ch.TokenCount > n {
			total = fmt.Sprintf(" (%d tokens with this value)", ch.TokenCount)
		}
		return prefix + strings.Join(vars[:n-1], ", ") + " and " + vars[n-1] + total + ". No unique token is supported by the evidence. Keep the edited value.\n"
	}
	if ch.Token != "" {
		return prefix + "var(" + ch.Token + "), a token named for this kind of property; write the token\n"
	}
	return ""
}

// sourceLine prints where the edit goes in the source (§11), or nothing.
func sourceLine(ch styleChange, count int) string {
	m := ch.SourceMap
	if m == nil {
		return ""
	}
	const prefix = "    source: "
	switch m.Kind {
	case "unmapped":
		return prefix + "unmapped: " + m.Reason + "\n"
	case "class-swap", "class-add":
		on := "this element"
		if count > 1 {
			on = fmt.Sprintf("these %d elements", count)
		}
		target := m.Add
		action := "add class " + target
		if m.Kind == "class-swap" {
			target = m.To
			action = "swap class " + m.From + " → " + target
			if slices.Contains(m.Classes, target) {
				action = "remove class " + m.From + " and keep " + target
			}
		}
		framework := ""
		if m.Framework == "tailwind" {
			framework = "Tailwind "
		}
		return prefix + action + " on " + on + " (" + framework + "utility; " + styleClassSelector(target) + " sets " + ch.Property + ": " + m.Value + "). Edit the class in the markup, not the stylesheet\n"
	default:
		if m.NestedLine != "" {
			return fmt.Sprintf("%s%s:%d — nested rule written as `%s` inside its parent\n", prefix, m.File, m.Line, strings.TrimSpace(m.NestedLine))
		}
		selector := m.Selector
		if selector == "" {
			selector = "selector not in the map"
		}
		module := ""
		if m.Kind == "module" {
			module = " (CSS module; generated class " + m.Generated + ")"
		}
		return fmt.Sprintf("%s%s in %s:%d:%d%s, from the stylesheet's source map\n", prefix, selector, m.File, m.Line, m.Column, module)
	}
}

func revertRule(ch styleChange, target string) (current, guidance string) {
	src := ch.Source
	if m := ch.SourceMap; m != nil {
		switch m.Kind {
		case "class-add":
			return "remove class " + m.Add, "remove class " + m.Add + " from " + target
		case "class-swap":
			if slices.Contains(m.Classes, m.To) {
				return ch.Current, "restore class " + m.From + " and keep " + m.To + " on " + target
			}
			return ch.Current, "swap class " + m.To + " → " + m.From + " on " + target
		}
	}
	if ch.RestorePrevious {
		return ch.Current, fmt.Sprintf("restore %s: %s for %s", ch.Property, ch.Current, target)
	}
	if src == nil || src.Unreadable > 0 && src.Selector == "" {
		return ch.Current, ""
	}
	if src.None || src.Base {
		return "remove the added declaration", "remove the " + ch.Property + " declaration you added for " + target
	}
	if src.Selector == "" {
		return ch.Current, ""
	}
	where := styleRuleLocation(src)
	if src.Value == "" {
		return "remove the added declaration", "remove the " + ch.Property + " declaration you added in " + where
	}
	prop := ch.Property
	if src.Via != "" {
		prop = src.Via
	}
	value := src.Value
	if src.Important {
		value += " !important"
	}
	return ch.Current, fmt.Sprintf("restore %s: %s in %s", prop, value, where)
}

var gridAreaRows = regexp.MustCompile(`"[^"]*"|'[^']*'`)
var gridAreaCells = regexp.MustCompile(`\.+|[^.\s]+`)

func appendGridAreas(b *strings.Builder, property, current string) {
	if property != "grid-template-areas" {
		return
	}
	rows := gridAreaRows.FindAllString(current, -1)
	if len(rows) == 0 || strings.TrimSpace(gridAreaRows.ReplaceAllString(current, "")) != "" {
		return
	}
	cols := len(gridAreaCells.FindAllString(rows[0][1:len(rows[0])-1], -1))
	if cols > 0 {
		fmt.Fprintf(b, "    areas: %s (%d rows × %d columns)\n", strings.Join(rows, " / "), len(rows), cols)
	}
}

func appendTrackNote(b *strings.Builder, property, note string) {
	label := "tracks"
	switch property {
	case "grid-column", "grid-row", "grid-area":
		label = "parent grid"
	}
	fmt.Fprintf(b, "    %s: %s\n", label, note)
}

// Widths come from the editor's CSS parser. Each distinct query gets
// one summary per block, even when multiple declarations share it.
func widthLines() func(styleChange) string {
	seen := make(map[string]bool)
	return func(ch styleChange) string {
		var lines string
		condition, _, _ := strings.Cut(ch.Scope, " · ")
		if ch.Widths != "" && !seen[condition] {
			seen[condition] = true
			lines = "    widths: " + ch.Widths + "\n"
		}
		if ch.OverriddenAt != "" {
			if ch.HiddenBase {
				lines += "    hidden: base value overridden by unchanged rules — " + ch.OverriddenAt + "\n"
			} else {
				lines += "    overridden at: " + ch.OverriddenAt + "\n"
			}
		}
		if ch.SeenAt > 0 {
			lines += fmt.Sprintf("    seen at: %dpx in responsive mode\n", ch.SeenAt)
		}
		return lines
	}
}

// formatStyleEditAttachment renders a style-edit attachment identically to
// indicator.js's formatStyleEditBlock (invariant I4: both formatters agree
// line for line).
func formatStyleEditAttachment(att attachmentInfo) string {
	var b strings.Builder
	target := "this element"
	override := "this element also overrides"
	if len(att.StyleElements) > 1 {
		target = fmt.Sprintf("these %d elements", len(att.StyleElements))
		override = target + " also override"
	}
	b.WriteString("style-edit: " + att.Selector + "\n")
	if att.StyleElementGone && len(att.StyleElements) > 1 {
		b.WriteString("  note: at least one element left the page after these edits. Use the selectors and elements below.\n")
	} else if att.StyleElementGone {
		b.WriteString("  note: the element left the page after these edits (a navigation or re-render); find it by the selector and element below\n")
	}
	if att.NarrowOnly {
		b.WriteString("  note: " + narrowOnlyNote(att.StyleChanges) + "\n")
	}
	if len(att.StyleElements) > 0 {
		if att.StyleSelection.Selected > len(att.StyleElements) {
			b.WriteString(fmt.Sprintf("  elements (%d of %d selected):\n", len(att.StyleElements), att.StyleSelection.Selected))
		} else {
			b.WriteString(fmt.Sprintf("  elements (%d):\n", len(att.StyleElements)))
		}
		for i := range att.StyleElements {
			b.WriteString("    " + describeGroupedStyleElement(&att.StyleElements[i]) + "\n")
		}
	} else if el := att.StyleElement; el != nil {
		b.WriteString("  element: " + describeStyleElement(el) + "\n")
	}
	writeProvenance(&b, att)
	widths := widthLines()
	for _, ch := range att.StyleChanges {
		scope := ch.Scope
		if scope == "" {
			scope = "inline"
		}
		how := ""
		if ch.Kind == "text" || ch.Kind == "revert" && ch.Property == "text" {
			quote := func(value string) string {
				var buf strings.Builder
				enc := json.NewEncoder(&buf)
				enc.SetEscapeHTML(false)
				_ = enc.Encode(value)
				return strings.TrimSuffix(buf.String(), "\n")
			}
			if ch.Kind == "revert" {
				how = " — revert the earlier change"
			}
			fmt.Fprintf(&b, "  text: %s → %s%s\n    Find %s in the source for this element.\n    rule: text node in the markup\n", quote(ch.Original), quote(ch.Current), how, quote(ch.Original))
			continue
		}
		switch ch.Resize {
		case "move":
			how = ", moved with the drag handle"
		case "":
		default:
			how = ", resized with the handles"
		}
		suffix := " (" + scope + ")"
		if ch.Property == "dom-position" {
			suffix = ""
		} else if scope == "inline" {
			suffix = " (base style)"
		}
		if ch.Kind == "revert" {
			suffix += " — revert the earlier change"
		}
		condition, pseudo, combined := strings.Cut(scope, " · ")
		old := ch.Original
		if src := ch.Source; ch.Kind != "revert" && src != nil && !src.Base &&
			(src.Media == "" || src.Media == condition) && (src.Container == "" || src.Container == condition) &&
			src.Via == "" && src.Value != "" {
			old = src.Value
		}
		current, guidance := ch.Current, ""
		if ch.Kind == "revert" {
			current, guidance = revertRule(ch, target)
		}
		fmt.Fprintf(&b, "  %s: %s → %s%s%s\n", ch.Property, old, current, suffix, how)
		rendered := ch.Rendered
		if rendered == "" {
			rendered = ch.Original
		}
		if !ch.MatchesSource && rendered != "" && rendered != old {
			b.WriteString("    now: " + rendered)
			if ch.RenderedAt != "" {
				b.WriteString(" at " + ch.RenderedAt)
			}
			b.WriteByte('\n')
		}
		if ch.Resize == "resize" && ch.Box != "" {
			b.WriteString("    box: " + ch.Box + "\n")
		}
		if ch.FixedNote != "" {
			b.WriteString("    " + ch.FixedNote + "\n")
		}
		if ch.Resize == "move" && ch.Property == "transform" && len(att.StyleElements) > 1 {
			b.WriteString("    move: the offset is how far the user dragged each element. Place them in the layout (margin, inset, grid or flex placement) unless this design positions with transforms\n")
		} else if ch.Resize == "move" && ch.Property == "transform" {
			b.WriteString("    move: the offset is how far the user dragged the element from where it started. Place it in the layout (margin, inset, grid or flex placement) unless this design positions with transforms\n")
		}
		mapping := ch.SourceMap
		classEdit := mapping != nil && (mapping.Kind == "class-swap" || mapping.Kind == "class-add")
		if ch.Kind == "revert" {
			if guidance != "" {
				b.WriteString("    rule: " + guidance + "\n")
				continue
			}
		} else if classEdit && scope != "inline" {
			target := mapping.To
			if mapping.Kind == "class-add" {
				target = mapping.Add
			}
			variant := target[:strings.LastIndex(target, ":")+1]
			if variant != "" {
				variant += " "
			}
			fmt.Fprintf(&b, "    applies: only %s — the %svariant class covers it\n", scope, variant)
		} else if combined && strings.HasPrefix(condition, "@") && strings.HasPrefix(pseudo, ":") {
			fmt.Fprintf(&b, "    applies: write it in a %s rule inside %s for %s\n", pseudo, condition, target)
		} else if strings.HasSuffix(scope, "::before") || strings.HasSuffix(scope, "::after") {
			fmt.Fprintf(&b, "    applies: only the %s pseudo-element; write it in a %s rule for %s\n", scope, scope, target)
		} else if strings.HasPrefix(scope, "@container ") {
			b.WriteString(fmt.Sprintf("    applies: only inside %s; write it in a @container rule for %s\n", scope, target))
		} else if scope != "inline" && !strings.HasPrefix(ch.Property, "--") {
			b.WriteString(fmt.Sprintf("    applies: only %s; write it in a %s rule for %s, leaving the base rule alone\n", scope, scope, target))
		}
		appendChangeNotes(&b, ch)
		b.WriteString(widths(ch))
		if ch.OverridesRuleSelector != "" {
			fmt.Fprintf(&b, "    note: %s the rule edit for %s below\n", override, ch.OverridesRuleSelector)
		}
		src := ch.Source
		switch {
		case src != nil && src.Selector != "":
			where := styleRuleLocation(src)
			imp := ""
			if src.Important {
				imp = " !important"
			}
			prop := ch.Property
			via := ""
			if src.Via != "" {
				prop = src.Via
				via = fmt.Sprintf(" (%s is set through the %s shorthand)", ch.Property, src.Via)
			}
			base := ""
			if src.Base {
				base = fmt.Sprintf("; there is no %s rule for it yet", scope)
			}
			b.WriteString(fmt.Sprintf("    rule: %s sets %s: %s%s%s%s\n", where, prop, src.Value, imp, via, base))
		case src != nil && src.Unreadable > 0:
			for _, href := range src.UnreadableHrefs {
				fmt.Fprintf(&b, "    rule: %s — unverified (sheet not readable)\n", href)
			}
			if len(src.UnreadableHrefs) == 0 {
				fmt.Fprintf(&b, "    rule: unverified (unreadable stylesheets: %d)\n", src.Unreadable)
			}
		case src != nil && src.None && !classEdit && scope == "inline":
			b.WriteString("    rule: no base rule sets it; add one for " + target + "\n")
		case src != nil && src.None && !classEdit:
			b.WriteString("    rule: no stylesheet rule sets it (it is inherited or the browser default); add one for " + target + "\n")
		case ch.Property == "dom-position":
			b.WriteString("    rule: document order in the markup\n")
		default:
			b.WriteString("    rule: no stylesheet rule identified\n")
		}
		if !(src != nil && src.None && src.Selector == "" && src.Unreadable == 0 &&
			mapping != nil && mapping.Kind == "unmapped" && mapping.Reason == "no generated utility sets "+ch.Property+": "+ch.Current) {
			b.WriteString(sourceLine(ch, len(att.StyleElements)))
		}
		if src := ch.Source; !classEdit && src != nil && src.Selector != "" {
			n := max(1, len(att.StyleElements))
			if others := src.Shared + 1 - n; others > 0 {
				word := "elements"
				if others == 1 {
					word = "element"
				}
				fmt.Fprintf(&b, "    shared: that rule also styles %d other %s. ", others, word)
				if ch.HiddenBase {
					fmt.Fprintf(&b, "Keep the base change limited to %s. It will stay hidden while the breakpoint rules win.\n", target)
				} else {
					fmt.Fprintf(&b, "Give only %s a separate class or rule.\n", target)
				}
			}
		}
	}
	if att.ReactComponent != "" {
		b.WriteString("  component: " + att.ReactComponent)
		if att.ReactSource != "" {
			b.WriteString(" (" + att.ReactSource + ")")
		}
		b.WriteString("\n")
	}
	if att.ScreenshotBefore != "" && !strings.HasPrefix(att.ScreenshotBefore, "ctx_") {
		b.WriteString("  before: " + att.ScreenshotBefore + "\n")
	}
	if att.ScreenshotAfter != "" && !strings.HasPrefix(att.ScreenshotAfter, "ctx_") {
		b.WriteString("  after: " + att.ScreenshotAfter + "\n")
	}
	return b.String()
}

func formatKeyframesEdit(data map[string]interface{}) string {
	var edit struct {
		Name, Selector, Sheet, Choice, ForkName, CSS string
		RuleCount                                    int
		SourceMap                                    struct {
			File, Reason string
			Line, Column int
		}
		Users, Selectors, Diff, Notes []string
	}
	raw, err := json.Marshal(data)
	if err != nil || json.Unmarshal(raw, &edit) != nil {
		return "style-keyframes-edit: unreadable attachment\n"
	}
	instruction := "change the shared rule in place"
	if edit.Choice == "fork" {
		instruction = "fork as " + edit.ForkName + " and update animation-name only on " + edit.Selector
	}
	var b strings.Builder
	fmt.Fprintf(&b, "style-keyframes-edit: @keyframes %s — %s\n  rule: %s", edit.Name, instruction, edit.Sheet)
	if edit.RuleCount > 1 {
		fmt.Fprintf(&b, " (last of %d)", edit.RuleCount)
	}
	if m := edit.SourceMap; m.File != "" && m.Line > 0 {
		fmt.Fprintf(&b, "\n  source: %s:%d", m.File, m.Line)
		if m.Column > 0 {
			fmt.Fprintf(&b, ":%d", m.Column)
		}
	} else {
		reason := m.Reason
		if reason == "" {
			reason = "no source mapping was supplied for this keyframes rule"
		}
		b.WriteString("\n  source: unmapped: " + reason)
	}
	b.WriteString("\n  users: " + strings.Join(edit.Users, ", "))
	if len(edit.Selectors) > 0 {
		b.WriteString("\n  selectors: " + strings.Join(edit.Selectors, ", "))
	}
	for _, line := range edit.Diff {
		b.WriteString("\n  " + line)
	}
	for _, note := range edit.Notes {
		b.WriteString("\n  note: " + note)
	}
	return b.String() + "\n" + edit.CSS + "\n"
}

// formatStyleRuleEditAttachment renders a style-rule-edit attachment identically
// to indicator.js's formatStyleRuleEditBlock (invariant I4).
func formatStyleRuleEditAttachment(att attachmentInfo) string {
	if getStr(att.RawData, "type") == "style-keyframes-edit" || att.Type == "style-keyframes-edit" {
		return formatKeyframesEdit(att.RawData)
	}
	var b strings.Builder
	re := att.StyleRuleEdit
	selector := att.Selector
	matches := 0
	var source *styleSource
	var members []styleElement
	var changes []styleChange
	scope := ""
	if re != nil {
		if re.Selector != "" {
			selector = re.Selector
		}
		scope = re.Scope
		matches = re.Matches
		source = re.Source
		members = re.Members
		changes = re.Changes
	} else {
		changes = att.StyleChanges
	}
	elemWord := "elements"
	if matches == 1 {
		elemWord = "element"
	}
	widths := widthLines()
	if re != nil && re.NewRule {
		fmt.Fprintf(&b, "style-new-rule: %s (matches %d %s; the user chose this selector)\n", selector, matches, elemWord)
		writeProvenance(&b, att)
		if scope != "" {
			fmt.Fprintf(&b, "  scope: %s\n", scope)
		}
		for _, ch := range changes {
			fmt.Fprintf(&b, "  add: %s: %s\n", ch.Property, ch.Current)
			appendChangeNotes(&b, ch)
			b.WriteString(widths(ch))
		}
		fmt.Fprintf(&b, "  place: %s\n", re.Placement)
		changes = nil
	} else {
		reach := fmt.Sprintf("styles %d %s; ", matches, elemWord)
		for _, ch := range changes {
			if ch.VerifiedCount != nil {
				reach = ""
				break
			}
		}
		fmt.Fprintf(&b, "style-rule-edit: %s (%sthe user chose to change the rule)\n", selector, reach)
		writeProvenance(&b, att)
		if re != nil && re.Unreadable > 0 {
			sheet := "stylesheet"
			if re.Unreadable != 1 {
				sheet = "stylesheets"
			}
			fmt.Fprintf(&b, "  note: %d cross-origin %s could not be read. Their declarations are unverified.\n", re.Unreadable, sheet)
		}
		if scope != "" {
			kind := "condition"
			if strings.Contains(scope, " · :") {
				kind = "combination"
			} else if strings.HasPrefix(scope, "::") {
				kind = "pseudo-element"
			} else if strings.HasPrefix(scope, ":") {
				kind = "state"
			}
			b.WriteString(fmt.Sprintf("  scope: %s; this edits the rule for that %s only, not the base rule\n", scope, kind))
		}
		if source != nil && source.Selector != "" {
			where := styleRuleLocation(source)
			b.WriteString("  rule: " + where + "\n")
		}
	}
	if len(members) > 0 {
		label := "selected"
		if re != nil && re.NewRule {
			label = "matches"
		}
		fmt.Fprintf(&b, "  %s (%d):\n", label, len(members))
		for i := range members {
			b.WriteString("    " + describeGroupedStyleElement(&members[i]) + "\n")
		}
	}
	for _, ch := range changes {
		b.WriteString(fmt.Sprintf("  %s: %s → %s\n", ch.Property, ch.Original, ch.Current))
		if ch.VerifiedCount != nil {
			verified := *ch.VerifiedCount
			checked := verified + ch.OverriddenCount
			fmt.Fprintf(&b, "    Of the %d %s this rule styles, Inspect checked %d and confirmed this change on %d", matches, elemWord, checked, verified)
			for _, loss := range ch.OverriddenBy {
				if loss.Selector == "unknown rule" {
					fmt.Fprintf(&b, ", unverified on %s (could not confirm which declaration wins)", loss.Element)
				} else {
					fmt.Fprintf(&b, ", overridden on %s (%s wins, %s)", loss.Element, loss.Selector, loss.Sheet)
				}
			}
			if more := ch.OverriddenCount - len(ch.OverriddenBy); more > 0 {
				fmt.Fprintf(&b, ", %d more unconfirmed", more)
			}
			if remaining := matches - checked; remaining > 0 {
				fmt.Fprintf(&b, ", %d unchecked", remaining)
			}
			b.WriteString(".\n")
			ch.OverriddenBy, ch.OverriddenCount = nil, 0
		}
		b.WriteString(widths(ch))
		appendChangeNotes(&b, ch)
		if src := ch.Source; src != nil && src.Selector != "" {
			where := styleRuleLocation(src)
			imp := ""
			if src.Important {
				imp = " !important"
			}
			prop := ch.Property
			via := ""
			if src.Via != "" {
				prop = src.Via
				via = fmt.Sprintf(" (%s is set through the %s shorthand)", ch.Property, src.Via)
			}
			if src.Value != "" {
				b.WriteString(fmt.Sprintf("    rule: %s sets %s: %s%s%s\n", where, prop, src.Value, imp, via))
			} else {
				b.WriteString(fmt.Sprintf("    rule: %s (added %s)\n", where, ch.Property))
			}
		}
		b.WriteString(sourceLine(ch, 1))
	}
	return b.String()
}

// describeGroupedStyleElement renders one element in a grouped style-edit
// block: selector, tag, id, classes, and text cut to 40 runes with "…".
func describeGroupedStyleElement(el *styleElement) string {
	copyEl := *el
	if copyEl.Text != "" {
		copyEl.Text = overlay.TruncateRunes(strings.Join(strings.Fields(copyEl.Text), " "), 40, "…")
	}
	tag := describeStyleElement(&copyEl)
	if copyEl.Selector != "" {
		return copyEl.Selector + " " + tag
	}
	return tag
}

// describeStyleElement renders a style-edit's element as a start tag and its
// text: `<h1 class="hero-title"> "Across town…"`.
func describeStyleElement(el *styleElement) string {
	tag := "<" + el.Tag
	if el.ID != "" {
		tag += ` id="` + el.ID + `"`
	}
	if len(el.Classes) > 0 {
		tag += ` class="` + strings.Join(el.Classes, " ") + `"`
	}
	tag += ">"
	if el.Text != "" {
		tag += fmt.Sprintf(" %q", el.Text)
	}
	return tag
}

// Match provenance.js. Candidate counts cover even results omitted by the cap.
func markupLocations(c *provenance.Claim) string {
	var locations []string
	for _, item := range c.Items {
		location := item.Path
		if item.Line > 0 {
			location += ":" + strconv.Itoa(item.Line)
		}
		locations = append(locations, location)
	}
	return strings.Join(locations, ", ")
}

func markupPartialSearch(c *provenance.Claim, reason string) string {
	n := c.Search.Searched
	files := "the " + strconv.Itoa(n)
	if c.Search.Total != nil {
		n = *c.Search.Total
		files = fmt.Sprintf("%d of %d", c.Search.Searched, n)
	}
	files += " file"
	if n != 1 {
		files += "s"
	}
	hits := "no matches"
	if c.Count == 1 {
		hits = "one candidate"
	} else if c.Count > 1 {
		hits = fmt.Sprintf("%d candidates", c.Count)
	}
	if reason != "" {
		reason = ", stopped: " + reason
	}
	result := hits + " in " + files + " searched (search incomplete" + reason + ")"
	if len(c.Items) > 0 {
		result += ": " + markupLocations(c)
	}
	return result
}

func formatMarkupLine(m provenance.Markup) string {
	var parts []string
	e, f, l, t := m.Enclosing, m.File, m.Line, m.Theme
	content := m.Content != nil && m.Content.Source != nil
	seen := map[string]bool{}
	reasonOnce := func(reason string) string {
		if seen[reason] {
			return ""
		}
		seen[reason] = true
		return reason
	}
	addReason := func(reason, prefix string) {
		if reasonOnce(reason) != "" {
			parts = append(parts, prefix+reason)
		}
	}
	candidates := func(label string, c *provenance.Claim) string {
		reason := reasonOnce(c.Reason)
		if reason != "" {
			reason = " (" + reason + ")"
		}
		return fmt.Sprintf("%s candidates (%d): %s%s", label, c.Count, markupLocations(c), reason)
	}
	if t != nil && t.Path != "" && strings.Contains(t.Reason, "assumed this repository's theme") {
		addReason(t.Reason, "")
	}
	if content {
		post := "a post"
		if id := m.Content.Source.ID; id > 0 {
			post = "post " + strconv.Itoa(id)
		} else if strings.Contains(m.Content.Reason, "query") {
			post += " in a query loop"
		}
		parts = append(parts, "inside the post-content output of "+post+" (database); edit it in the block editor, or in the block or plugin that renders it")
	}
	switch {
	case e != nil && e.Search != nil && !e.Search.Complete:
		parts = append(parts, "Template search: "+markupPartialSearch(e, reasonOnce(e.Reason)))
	case e != nil && e.Method == "wp-hierarchy" && len(e.Chain) > 0:
		parts = append(parts, "template "+e.Chain[0]+", inferred from the template hierarchy; a plugin can change it through template_include")
	case e != nil && e.Method == "agnt-annotation" && len(e.Chain) > 0 && (f == nil || f.Method != "agnt-annotation"):
		suffix := " (agnt annotation)"
		if e.Reason != "" {
			suffix = ", inferred: " + e.Reason
		}
		parts = append(parts, "template "+e.Chain[0]+suffix)
	case e != nil && len(e.Items) > 0:
		parts = append(parts, candidates("template", e))
	case e != nil && e.Status == provenance.NotFound:
		addReason(e.Reason, "")
	case t != nil && t.Path == "":
		if t.Search != nil && !t.Search.Complete {
			parts = append(parts, "Theme search: "+markupPartialSearch(t, reasonOnce(t.Reason)))
		} else if len(t.Items) > 0 {
			parts = append(parts, candidates("theme", t))
		} else {
			addReason(t.Reason, "")
		}
	}
	if h := m.Hint; h != nil {
		hint := "to add template mapping, put " + h.Setting + " in " + h.File
		if h.Why != "" {
			hint += ". " + h.Why
		}
		parts = append(parts, hint)
	}
	switch {
	case f != nil && f.Path != "":
		how := f.Method
		if how == "rails-annotation" {
			how = "Rails view annotation: the element is in this file's output"
		} else if how == "agnt-annotation" {
			how = "agnt annotation: the element is in this output"
		} else if f.Status == provenance.Inferred && reasonOnce(f.Reason) != "" {
			how = "inferred: " + f.Reason
		}
		description := f.Path + " (" + how + ")"
		if l != nil && (l.Search == nil || l.Search.Complete) && l.Count == 1 && len(l.Items) == 1 && l.Items[0].Line > 0 {
			description += fmt.Sprintf(", likely line %d (text match, 1 match)", l.Items[0].Line)
		} else if l != nil && (l.Search == nil || l.Search.Complete) && l.Status == provenance.NotFound {
			description += "; no line found by text match"
		}
		if e != nil && len(e.Chain) > 1 {
			var parents []string
			for i := len(e.Chain) - 2; i >= 0; i-- {
				parents = append(parents, e.Chain[i])
			}
			description += "; inside " + strings.Join(parents, " ← ")
		}
		parts = append(parts, description)
	case f != nil && f.Search != nil && !f.Search.Complete:
		parts = append(parts, "Text search: "+markupPartialSearch(f, reasonOnce(f.Reason)))
	case f != nil && f.Count == 1:
		parts = append(parts, "Element likely in "+markupLocations(f)+" (text match, 1 of 1)")
	case f != nil && f.Count > 1:
		parts = append(parts, fmt.Sprintf("Text search found %d candidates: %s", f.Count, markupLocations(f)))
	case f != nil && !content:
		addReason(f.Reason, "not found — ")
	}
	if l != nil && l.Search != nil && !l.Search.Complete {
		parts = append(parts, "Line search: "+markupPartialSearch(l, reasonOnce(l.Reason)))
	}
	for _, note := range m.Notes {
		addReason(note, "")
	}
	if len(parts) == 0 {
		return ""
	}
	return "markup: " + strings.Join(parts, ". ")
}

type attachmentToken struct {
	Name            string
	Claim           provenance.Claim
	Declared        string
	ComputedMatches *bool
}

func writeProvenance(b *strings.Builder, att attachmentInfo) {
	if raw := att.RawData["markup"]; raw != nil {
		var m provenance.Markup
		data, err := json.Marshal(raw)
		if err != nil || json.Unmarshal(data, &m) != nil || m.Validate() != nil {
			b.WriteString("  markup: not found — invalid provenance record\n")
		} else if line := formatMarkupLine(m); line != "" {
			b.WriteString("  " + line + "\n")
		}
	}
	if att.Type != "element" {
		return
	}
	if reason := getStr(att.RawData, "tokenLookupError"); reason != "" {
		fmt.Fprintf(b, "  tokens: not checked — %s\n", reason)
	}
	if att.RawData["tokens"] == nil {
		return
	}
	var tokens []attachmentToken
	data, err := json.Marshal(att.RawData["tokens"])
	if err != nil || json.Unmarshal(data, &tokens) != nil {
		b.WriteString("  tokens: invalid token records\n")
		return
	}
	for _, token := range tokens {
		c := token.Claim
		value := c.Reason
		if c.Path != "" {
			value = c.Path
			if c.Line > 0 {
				value += ":" + strconv.Itoa(c.Line)
			}
			if c.Pointer != "" {
				value += " " + c.Pointer
			}
			value += " = " + token.Declared + " (inferred, origin unknown)"
		}
		if c.Search != nil && !c.Search.Complete {
			value = markupPartialSearch(&c, c.Reason)
		} else if len(c.Items) > 0 {
			value += "; candidates: " + markupLocations(&c)
		}
		other := c.Variations[:0]
		for _, v := range c.Variations {
			if v.Path != c.Path || v.Line != c.Line {
				other = append(other, v)
			}
		}
		if n := len(other); n > 0 {
			var variations []string
			for _, v := range other[:min(n, 3)] {
				variations = append(variations, fmt.Sprintf("%s:%d = %s", v.Path, v.Line, v.Declared))
			}
			value += "; variations: " + strings.Join(variations, ", ")
			if n > 3 {
				value += fmt.Sprintf(", +%d more", n-3)
			}
		}
		if token.ComputedMatches != nil && !*token.ComputedMatches {
			value += "; the active value differs from this file; a child theme, style variation or Site Editor change may override it"
		}
		fmt.Fprintf(b, "  tokens: %s — %s\n", token.Name, value)
	}
}
