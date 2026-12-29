package agentmsg

import (
	"context"
	"encoding/json"
)

// AuditData represents the audit data to summarize.
type AuditData struct {
	AuditType string          `json:"auditType"`
	Label     string          `json:"label"`
	Summary   string          `json:"summary"`
	Result    json.RawMessage `json:"result"`
	// ProjectPath is the project root the audit JSON and SUMMARY.md are written
	// under. It is supplied by the caller rather than resolved here so this
	// package never derives a write destination from ambient process state.
	// Empty means "do not persist"; the report is still returned.
	ProjectPath string `json:"projectPath,omitempty"`
}

// Summarizer turns an audit into a report. IsAvailable is false when there is
// none, and the audit's own summary line is sent instead.
type Summarizer interface {
	IsAvailable() bool
	SummarizeAudit(ctx context.Context, audit AuditData, userMessage string) (string, error)
}

// Event represents an event received from devtool-mcp proxy.
type Event struct {
	Type      string          `json:"type"`
	ProxyID   string          `json:"proxy_id"`
	Timestamp string          `json:"timestamp"`
	Data      json.RawMessage `json:"data"`
}

// offLayer records a shadow layer the user turned off, with its original position.
type offLayer struct {
	ID    string `json:"id"`
	CSS   string `json:"css"`
	Index int    `json:"index"`
}

type tokenDefinition struct {
	Evidence string
	Value    string
	Selector string
	Sheet    string
}

// styleChange represents a single CSS property change in a style-edit attachment.
type styleChange struct {
	Kind     string `json:"kind,omitempty"`
	Property string `json:"property"`
	Scope    string `json:"scope"`
	Original string `json:"original"`
	Current  string `json:"current"`
	// Token is the CSS custom property whose value equals Current ("--ink").
	Token            string `json:"token"`
	TokenNames       []string
	TokenDefinitions []tokenDefinition
	TokenCount       int
	// LayersOff holds shadow layers the user turned off, with their position among all layers.
	LayersOff  []offLayer `json:"layersOff,omitempty"`
	ThreeDNote string     `json:"threeDNote"`
	// TracksNote records when editing one track inside a repeat() wrote the repeat out in full.
	TracksNote string `json:"tracksNote"`
	// FontNote records when a declared web font was loaded for this preview.
	FontNote string `json:"fontNote"`
	// Source is the authored declaration the edit replaces, when the page's
	// stylesheets could be read.
	Source *styleSource `json:"source"`
	// Resize is "resize" or "move" when the change came from Inspect's
	// handles rather than a typed value (it waits in the same Attach queue).
	Resize string `json:"resize"`
	// FixedNote records when a resize turned a fluid axis (auto, %, fr) into a
	// fixed px length, e.g. "was auto; now a fixed 240px".
	FixedNote       string          `json:"fixedNote"`
	Widths          string          `json:"widths,omitempty"`
	Box             string          `json:"box,omitempty"`
	Rendered        string          `json:"rendered,omitempty"`
	RestorePrevious bool            `json:"restorePrevious,omitempty"`
	MatchesSource   bool            `json:"matchesSource,omitempty"`
	RenderedAt      string          `json:"renderedAt,omitempty"`
	HiddenBase      bool            `json:"hiddenBase,omitempty"`
	OverriddenBy    []styleOverride `json:"overriddenBy,omitempty"`
	VerifiedCount   *int            `json:"verifiedCount,omitempty"`
	OverriddenCount int             `json:"overriddenCount,omitempty"`
	OverriddenAt    string          `json:"overriddenAt,omitempty"`
	// SeenAt is the px width the edit was made at in the responsive frame (§4).
	SeenAt int `json:"seenAt,omitempty"`
	// OverridesRuleEdit is the ruleEditId this per-element change overrides (§1).
	OverridesRuleEdit string `json:"overridesRuleEdit,omitempty"`
	// OverridesRuleSelector names the rule selector being overridden (e.g. ".card").
	OverridesRuleSelector string `json:"overridesRuleSelector,omitempty"`
	// SourceMap is where the edit goes in the source (§11): a utility class
	// swap, a CSS-module or source-mapped rule, or why it is unmapped.
	SourceMap *styleSourceMap `json:"sourceMap,omitempty"`
}

// styleSourceMap mirrors the editor's sourceMap object (§11).
type styleSourceMap struct {
	Kind       string   `json:"kind"`
	Framework  string   `json:"framework"`
	From       string   `json:"from"`
	To         string   `json:"to"`
	Add        string   `json:"add"`
	Value      string   `json:"value"`
	Reason     string   `json:"reason"`
	File       string   `json:"file"`
	Selector   string   `json:"selector"`
	Generated  string   `json:"generated"`
	NestedLine string   `json:"nestedLine,omitempty"`
	Line       int      `json:"line"`
	Column     int      `json:"column"`
	Classes    []string `json:"classes"`
}

type styleOverride struct {
	Element, Selector, Sheet string
}

// styleRuleEdit holds parsed data for a style-rule-edit attachment (§1).
type styleRuleEdit struct {
	NewRule   bool
	Placement string
	Selector  string
	// Scope is the state or condition the rule edit applies to (":hover",
	// "@media (min-width: 768px)", "@container card (min-width: 400px)"),
	// "" for the base rule.
	Scope      string
	Source     *styleSource
	Changes    []styleChange
	Matches    int
	Unreadable int
	Members    []styleElement
}

// styleSource is where a value was authored: the rule's selector, the
// stylesheet (a path on the page's origin), the enclosing at-rules,
// and the authored value (which may be var(--x) or clamp(...)).
type styleSource struct {
	Selector string
	Sheet    string
	Media    string
	Layer    string
	Supports string
	// Container is the enclosing @container ("@container card (min-width: 400px)").
	Container       string
	Value           string
	Important       bool
	Unreadable      int
	UnreadableHrefs []string
	// Via is the shorthand the value was authored in ("background").
	Via string
	// Base marks a state edit whose state rule does not exist yet: this is
	// the element's base rule.
	Base bool
	// None: no readable stylesheet rule sets the property (inherited or the
	// browser default).
	None bool
	// Shared is how many other elements the rule also styles.
	Shared int
	// NestedIn is the enclosing rule's selector when the rule is written
	// with CSS nesting (Selector is then as written, "&.wide").
	NestedIn string
}

// styleElement is what the element is, for finding it in the source.
type styleElement struct {
	Selector string
	Tag      string
	ID       string
	Classes  []string
	Text     string
}

// StyleSelection summarizes the selection size for a grouped style-edit block.
type StyleSelection struct {
	Selected int
}

// attachmentInfo holds parsed attachment data for non-audit attachments.
type attachmentInfo struct {
	Type     string
	ID       string
	Selector string
	Tag      string
	Text     string
	Summary  string
	Area     *screenshotArea
	FilePath string // Path to the saved file (for screenshots, sketches)
	FileName string // Just the filename for display
	RawData  map[string]interface{}

	// Style-edit fields
	StyleElement   *styleElement
	StyleElements  []styleElement
	StyleSelection StyleSelection
	StyleChanges   []styleChange
	// StyleRuleEdit holds parsed fields for a style-rule-edit attachment (§1).
	StyleRuleEdit *styleRuleEdit
	// StyleElementGone: the element left the page after the edits (a
	// navigation or re-render) and the changes were attached anyway.
	StyleElementGone bool
	// NarrowOnly marks an element found only at the narrow viewport width (§4).
	NarrowOnly       bool
	ReactComponent   string // e.g. "Button"
	ReactSource      string // e.g. "src/Button.tsx:42"
	ScreenshotBefore string
	ScreenshotAfter  string
}

// screenshotArea represents coordinates for a screenshot region.
type screenshotArea struct {
	X      int `json:"x"`
	Y      int `json:"y"`
	Width  int `json:"width"`
	Height int `json:"height"`
}

func parseStyleSource(src map[string]interface{}) *styleSource {
	if src == nil {
		return nil
	}
	ss := &styleSource{
		Selector: getStr(src, "selector"),
		Sheet:    getStr(src, "sheet"),
		Media:    getStr(src, "media"),
		Value:    getStr(src, "value"),
	}
	ss.Important, _ = src["important"].(bool)
	ss.Via = getStr(src, "via")
	ss.NestedIn = getStr(src, "nestedIn")
	ss.Container = getStr(src, "container")
	ss.Layer = getStr(src, "layer")
	ss.Supports = getStr(src, "supports")
	ss.Base, _ = src["base"].(bool)
	ss.None, _ = src["none"].(bool)
	if n, ok := src["shared"].(float64); ok {
		ss.Shared = int(n)
	}
	if n, ok := src["unreadable"].(float64); ok {
		ss.Unreadable = int(n)
	}
	if hrefs, ok := src["unreadableHrefs"].([]interface{}); ok {
		for _, value := range hrefs {
			if href, ok := value.(string); ok && href != "" {
				ss.UnreadableHrefs = append(ss.UnreadableHrefs, href)
			}
		}
	}
	return ss
}

func parseStyleChanges(changesRaw []interface{}) []styleChange {
	var out []styleChange
	for _, c := range changesRaw {
		cm, ok := c.(map[string]interface{})
		if !ok {
			continue
		}
		sc := styleChange{
			Kind:                  getStr(cm, "kind"),
			Property:              getStr(cm, "property"),
			Scope:                 getStr(cm, "scope"),
			Original:              getStr(cm, "original"),
			Current:               getStr(cm, "current"),
			Token:                 getStr(cm, "token"),
			ThreeDNote:            getStr(cm, "threeDNote"),
			TracksNote:            getStr(cm, "tracksNote"),
			FontNote:              getStr(cm, "fontNote"),
			Resize:                getStr(cm, "resize"),
			FixedNote:             getStr(cm, "fixedNote"),
			OverridesRuleEdit:     getStr(cm, "overridesRuleEdit"),
			OverridesRuleSelector: getStr(cm, "overridesRuleSelector"),
		}
		if tie, ok := cm["token"].(map[string]interface{}); ok {
			names, _ := tie["names"].([]interface{})
			for _, name := range names {
				if str, ok := name.(string); ok {
					sc.TokenNames = append(sc.TokenNames, str)
				}
			}
			definitions, _ := tie["definitions"].([]interface{})
			for _, raw := range definitions {
				site, _ := raw.(map[string]interface{})
				sc.TokenDefinitions = append(sc.TokenDefinitions, tokenDefinition{
					Evidence: getStr(site, "evidence"),
					Value:    getStr(site, "value"), Selector: getStr(site, "selector"), Sheet: getStr(site, "sheet"),
				})
			}
			count, _ := tie["count"].(float64)
			sc.TokenCount = int(count)
		}
		if m, ok := cm["sourceMap"].(map[string]interface{}); ok {
			var sm styleSourceMap
			if b, err := json.Marshal(m); err == nil && json.Unmarshal(b, &sm) == nil {
				sc.SourceMap = &sm
			}
		}
		if n, ok := cm["verifiedCount"].(float64); ok {
			v := int(n)
			sc.VerifiedCount = &v
		}
		if n, ok := cm["overriddenCount"].(float64); ok {
			sc.OverriddenCount = int(n)
		}
		if losses, ok := cm["overriddenBy"].([]interface{}); ok {
			for _, item := range losses {
				if loss, ok := item.(map[string]interface{}); ok {
					sc.OverriddenBy = append(sc.OverriddenBy, styleOverride{Element: getStr(loss, "element"), Selector: getStr(loss, "selector"), Sheet: getStr(loss, "sheet")})
				}
			}
		}
		sc.Box = getStr(cm, "box")
		sc.Rendered = getStr(cm, "rendered")
		sc.RestorePrevious, _ = cm["restorePrevious"].(bool)
		sc.MatchesSource, _ = cm["matchesSource"].(bool)
		sc.RenderedAt = getStr(cm, "renderedAt")
		sc.HiddenBase, _ = cm["hiddenBase"].(bool)
		sc.Widths = getStr(cm, "widths")
		sc.OverriddenAt = getStr(cm, "overriddenAt")
		if n, ok := cm["seenAt"].(float64); ok && n > 0 {
			sc.SeenAt = int(n)
		} else if n, ok := cm["seenAt"].(int); ok && n > 0 {
			sc.SeenAt = n
		}
		if loRaw, ok := cm["layersOff"].([]interface{}); ok {
			for _, item := range loRaw {
				lm, ok := item.(map[string]interface{})
				if !ok {
					continue
				}
				ol := offLayer{
					ID:  getStr(lm, "id"),
					CSS: getStr(lm, "css"),
				}
				if idx, ok := lm["index"].(float64); ok {
					ol.Index = int(idx)
				}
				if ol.CSS != "" {
					sc.LayersOff = append(sc.LayersOff, ol)
				}
			}
		}
		if src, ok := cm["source"].(map[string]interface{}); ok {
			sc.Source = parseStyleSource(src)
		}
		out = append(out, sc)
	}
	return out
}

// extractStyleEditData populates style-edit fields on attachmentInfo from raw data.
func extractStyleEditData(info *attachmentInfo, data map[string]interface{}) {
	if changesRaw, ok := data["changes"].([]interface{}); ok {
		info.StyleChanges = append(info.StyleChanges, parseStyleChanges(changesRaw)...)
	}
	info.StyleElementGone, _ = data["elementGone"].(bool)
	info.NarrowOnly, _ = data["narrowOnly"].(bool)
	if el, ok := data["element"].(map[string]interface{}); ok {
		se := parseStyleElement(el)
		if se.Tag != "" {
			info.StyleElement = &se
		}
	}
	if elsRaw, ok := data["elements"].([]interface{}); ok {
		for _, item := range elsRaw {
			em, ok := item.(map[string]interface{})
			if !ok {
				continue
			}
			se := parseStyleElement(em)
			if se.Tag != "" || se.Selector != "" {
				info.StyleElements = append(info.StyleElements, se)
			}
		}
	}
	if selRaw, ok := data["selection"].(map[string]interface{}); ok {
		if n, ok := selRaw["selected"].(float64); ok {
			info.StyleSelection.Selected = int(n)
		}
	}

	if rp, ok := data["reactProps"].(map[string]interface{}); ok {
		info.ReactComponent = getStr(rp, "component")
		info.ReactSource = getStr(rp, "source")
	}

	if ss, ok := data["screenshots"].(map[string]interface{}); ok {
		if before, ok := ss["before"].(string); ok {
			info.ScreenshotBefore = before
		}
		if after, ok := ss["after"].(string); ok {
			info.ScreenshotAfter = after
		}
	}
}

// extractStyleRuleEditData populates style-rule-edit fields on attachmentInfo from raw data.
func extractStyleRuleEditData(info *attachmentInfo, data map[string]interface{}) {
	re := &styleRuleEdit{
		Selector: getStr(data, "selector"),
		Scope:    getStr(data, "scope"),
	}
	if re.Selector == "" {
		re.Selector = info.Selector
	}
	if n, ok := data["unreadable"].(float64); ok {
		re.Unreadable = int(n)
	} else if n, ok := data["unreadable"].(int); ok {
		re.Unreadable = n
	}
	if n, ok := data["matches"].(float64); ok {
		re.Matches = int(n)
	} else if n, ok := data["matches"].(int); ok {
		re.Matches = n
	}
	if src, ok := data["source"].(map[string]interface{}); ok {
		re.Source = parseStyleSource(src)
	}
	key := "changes"
	if info.Type == "style-new-rule" || getStr(data, "type") == "style-new-rule" {
		re.NewRule = true
		key = "declarations"
		re.Placement = getStr(data, "placement")
	}
	if changesRaw, ok := data[key].([]interface{}); ok {
		re.Changes = parseStyleChanges(changesRaw)
	}
	if memsRaw, ok := data["members"].([]interface{}); ok {
		for _, item := range memsRaw {
			em, ok := item.(map[string]interface{})
			if !ok {
				continue
			}
			se := parseStyleElement(em)
			if se.Tag != "" || se.Selector != "" {
				re.Members = append(re.Members, se)
			}
		}
	}
	info.StyleRuleEdit = re
}

// parseStyleElement decodes one styleElement object from attachment JSON.
func parseStyleElement(el map[string]interface{}) styleElement {
	se := styleElement{
		Selector: getStr(el, "selector"),
		Tag:      getStr(el, "tag"),
		ID:       getStr(el, "id"),
		Text:     getStr(el, "text"),
	}
	if cl, ok := el["classes"].([]interface{}); ok {
		for _, c := range cl {
			if cs, ok := c.(string); ok && cs != "" {
				se.Classes = append(se.Classes, cs)
			}
		}
	}
	return se
}

// getStr safely extracts a string from a map.
func getStr(m map[string]interface{}, key string) string {
	v, _ := m[key].(string)
	return v
}

// truncateText truncates text to maxLen runes, adding "..." if truncated. It
// counts runes (not bytes) so multibyte content is measured by visible length
// and never sliced mid-rune into invalid UTF-8.
func truncateText(s string, maxLen int) string {
	return TruncateRunes(s, maxLen, "...")
}

// clip shortens s to maxLen bytes with an ellipsis.
func clip(s string, maxLen int) string {
	if len(s) <= maxLen {
		return s
	}
	return s[:maxLen-3] + "..."
}
