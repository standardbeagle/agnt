package mocks

import (
	"fmt"
	"html"
	"regexp"
	"slices"
	"strconv"
	"strings"

	"github.com/standardbeagle/agnt/internal/outbox"
)

// Postmark templates.
//
// A template made through the Templates API (POST /templates) is stored and
// rendered. A send naming a template that was not made is 1101, as on Postmark
// (observed): an app that keeps its templates in Postmark's dashboard makes
// them through the API in its test setup.
//
// The captured message carries the template and its model as outbox headers
// (pmTemplateHeader, pmModelHeader), so a test can assert on them.

const (
	pmTemplateHeader = "X-Agnt-Mock-Template"
	pmModelHeader    = "X-Agnt-Mock-Template-Model"
	pmMaxBatch       = 500
	pmBounceAddr     = "hardbounce@bounce-testing.postmarkapp.com"
)

type pmTemplate struct {
	ID                                    int
	Name, Alias, Subject, HTML, Text, Typ string
	Layout                                string
}

func (t *pmTemplate) summary() object {
	return object{"TemplateId": t.ID, "Name": t.Name, "Active": true, "Alias": nullable(t.Alias), "TemplateType": t.Typ, "LayoutTemplate": nullable(t.Layout)}
}

func (t *pmTemplate) full() object {
	o := t.summary()
	o["Subject"], o["HtmlBody"], o["TextBody"], o["AssociatedServerId"] = nullable(t.Subject), nullable(t.HTML), nullable(t.Text), 1
	return o
}

func nullable(s string) any {
	if s == "" {
		return nil
	}
	return s
}

var pmAliasRe = regexp.MustCompile(`^[A-Za-z][A-Za-z0-9._-]*$`)

// template finds a made template by id or alias.
func (p *postmark) template(idOrAlias string) *pmTemplate {
	for _, t := range p.templates {
		if strconv.Itoa(t.ID) == idOrAlias || (t.Alias != "" && t.Alias == idOrAlias) {
			return t
		}
	}
	return nil
}

func pmFail(code int, msg string) (object, bool) {
	return object{"ErrorCode": code, "Message": msg}, false
}

// oneTemplated checks and captures one template send.
func (p *postmark) oneTemplated(q *Req, m object) (object, bool) {
	for _, k := range []string{"Subject", "HtmlBody", "TextBody"} {
		if v, ok := m[k]; ok && v != nil {
			return pmFail(1123, "The '"+k+"' field is not allowed when sending with a template; the template supplies it.")
		}
	}
	id, alias := str(m["TemplateId"]), str(m["TemplateAlias"])
	if id == "0" {
		id = "" // a typed client's zero value: no id
	}
	if id == "" && alias == "" {
		return pmFail(1101, "The 'TemplateId' or 'TemplateAlias' is required.")
	}
	model, present := m["TemplateModel"]
	if !present || model == nil {
		return pmFail(1120, "A 'TemplateModel' is required when using a template to send an email.")
	}
	vars := asMap(model)
	if vars == nil {
		return pmFail(1122, "The 'TemplateModel' must be a JSON object.")
	}
	if v, ok := m["InlineCss"]; ok && v != nil {
		if _, isBool := v.(bool); !isBool {
			return pmFail(300, "The 'InlineCss' field must be true or false.")
		}
		q.Note("InlineCss is accepted; the mock does not inline CSS")
	}

	var t *pmTemplate
	name := alias
	if id != "" { // Postmark uses TemplateId when both are given
		name = id
		if t = p.template(id); t == nil || strconv.Itoa(t.ID) != id {
			return pmFail(1101, "The 'TemplateId' associated with this request is not valid or was not found.")
		}
	} else if t = p.template(alias); t == nil {
		return pmFail(1101, "The Template's 'Alias' associated with this request is not valid or was not found.")
	}
	if t != nil && t.Typ == "Layout" {
		return pmFail(1101, "The template '"+clip(redact(name), 100)+"' is a layout; send with a standard template.")
	}

	modelJSON := string(jsonBytes(vars))
	msg := object{}
	for k, v := range m {
		msg[k] = v
	}
	{
		subject, htmlBody, text := pmRender(t.Subject, vars, false), pmRender(t.HTML, vars, true), pmRender(t.Text, vars, false)
		if lay := p.template(t.Layout); lay != nil && t.Layout != "" {
			htmlBody, text = pmLayout(lay.HTML, htmlBody, vars, true), pmLayout(lay.Text, text, vars, false)
		}
		msg["Subject"], msg["HtmlBody"], msg["TextBody"] = subject, pmWrapHTML(htmlBody), text
		name = orDefault(t.Alias, strconv.Itoa(t.ID))
	}
	return p.capture(q, msg, false, []outbox.Header{{Name: pmTemplateHeader, Value: redact(name)}, {Name: pmModelHeader, Value: redact(modelJSON)}})
}

func (p *postmark) sendTemplate(q *Req) Reply {
	if bad := p.gate(q, pmTo(q.Form)...); bad != nil {
		return *bad
	}
	r, ok := p.oneTemplated(q, q.Form)
	if !ok {
		return Reply{Status: 422, Body: r}
	}
	return Reply{Status: 200, Body: r}
}

func (p *postmark) batchTemplates(q *Req) Reply {
	msgs, ok := q.Form["Messages"].([]any)
	if !ok {
		return pmErr(422, 300, "The 'Messages' array is required.")
	}
	if len(msgs) > pmMaxBatch {
		return pmErr(422, 410, "You may only send up to 500 messages in a single batched request.")
	}
	for _, m := range msgs {
		if bad := p.gate(q, pmTo(asMap(m))...); bad != nil {
			return *bad
		}
	}
	out := []any{}
	for _, m := range msgs {
		if len(jsonBytes(asMap(m))) > 10<<20 {
			out = append(out, object{"ErrorCode": 300, "Message": "agnt mock: this message is over 10 MB, Postmark's limit per message."})
			continue
		}
		r, _ := p.oneTemplated(q, asMap(m))
		out = append(out, r)
	}
	return Reply{Status: 200, Body: out}
}

// --- Templates API ---

func (p *postmark) templateFields(f object, t *pmTemplate, create bool) (object, bool) {
	set := func(k string, dst *string) {
		if v, ok := f[k]; ok {
			*dst = str(v)
		}
	}
	set("Name", &t.Name)
	set("Subject", &t.Subject)
	set("HtmlBody", &t.HTML)
	set("TextBody", &t.Text)
	if create {
		t.Typ = orDefault(str(f["TemplateType"]), "Standard")
		if t.Typ != "Standard" && t.Typ != "Layout" {
			return pmFail(1122, "The 'TemplateType' must be Standard or Layout.")
		}
	}
	if v, ok := f["Alias"]; ok {
		a := str(v)
		if a != "" && !pmAliasRe.MatchString(a) {
			return pmFail(1122, "The 'Alias' may hold letters, digits, '.', '-' and '_', and must start with a letter.")
		}
		if other := p.template(a); a != "" && other != nil && other.ID != t.ID {
			return pmFail(1122, "The 'Alias' '"+clip(a, 100)+"' is already in use by another template.")
		}
		t.Alias = a
	}
	if v, ok := f["LayoutTemplate"]; ok {
		t.Layout = str(v)
	}
	for _, part := range []struct{ name, src string }{{"Subject", t.Subject}, {"HtmlBody", t.HTML}, {"TextBody", t.Text}} {
		if _, bad := pmParse(part.src); bad != nil {
			return pmFail(1122, "The '"+part.name+"' could not be parsed.")
		}
	}
	switch {
	case strings.TrimSpace(t.Name) == "":
		return pmFail(1120, "The 'Name' is required.")
	case t.HTML == "" && t.Text == "":
		return pmFail(1120, "Either 'HtmlBody' or 'TextBody' is required.")
	case t.Typ == "Standard" && t.Subject == "":
		return pmFail(1120, "The 'Subject' is required for a standard template.")
	case t.Typ == "Layout" && t.Subject != "":
		return pmFail(1123, "A layout template has no 'Subject'.")
	case t.Typ == "Layout" && t.Layout != "":
		return pmFail(1123, "A layout template cannot use a 'LayoutTemplate'.")
	case t.Layout != "":
		if lay := p.template(t.Layout); lay == nil || lay.Typ != "Layout" {
			return pmFail(1101, "The layout template '"+clip(t.Layout, 100)+"' was not found.")
		}
	}
	return nil, true
}

func (p *postmark) createTemplate(q *Req) Reply {
	if q.Form == nil {
		return pmErr(422, 402, "Invalid JSON")
	}
	if p.size() >= maxObjects {
		return pmErr(422, 300, fmt.Sprintf("agnt mock: the Postmark mock holds %d bounces, suppressions and templates, its limit; reset the mocks", maxObjects))
	}
	t := &pmTemplate{}
	if r, ok := p.templateFields(q.Form, t, true); !ok {
		return Reply{Status: 422, Body: r}
	}
	p.nextTemplate++
	t.ID = p.nextTemplate
	p.templates = append(p.templates, t)
	return Reply{Status: 200, Body: t.summary()}
}

func (p *postmark) getTemplate(q *Req) Reply {
	t := p.template(q.Path["templateIdOrAlias"])
	if t == nil {
		return pmErr(422, 1101, "The 'TemplateId' associated with this request is not valid or was not found.")
	}
	return Reply{Status: 200, Body: t.full()}
}

func (p *postmark) editTemplate(q *Req) Reply {
	t := p.template(q.Path["templateIdOrAlias"])
	if t == nil {
		return pmErr(422, 1101, "The 'TemplateId' associated with this request is not valid or was not found.")
	}
	edited := *t
	if r, ok := p.templateFields(q.Form, &edited, false); !ok {
		return Reply{Status: 422, Body: r}
	}
	*t = edited
	return Reply{Status: 200, Body: t.summary()}
}

func (p *postmark) deleteTemplate(q *Req) Reply {
	t := p.template(q.Path["templateIdOrAlias"])
	if t == nil {
		return pmErr(422, 1101, "The 'TemplateId' associated with this request is not valid or was not found.")
	}
	if t.Typ == "Layout" && t.Alias != "" && slices.ContainsFunc(p.templates, func(o *pmTemplate) bool { return o.Layout == t.Alias }) {
		return pmErr(422, 1130, "The layout template cannot be deleted because other templates use it.")
	}
	p.templates = slices.DeleteFunc(p.templates, func(o *pmTemplate) bool { return o == t })
	return Reply{Status: 200, Body: object{"ErrorCode": 0, "Message": "Template " + strconv.Itoa(t.ID) + " removed."}}
}

func (p *postmark) listTemplates(q *Req) Reply {
	f, bad := p.pmQuery(q, "Count", "Offset", "TemplateType", "LayoutTemplate")
	if bad != nil {
		return *bad
	}
	count, err1 := strconv.Atoi(f["Count"])
	offset, err2 := strconv.Atoi(f["Offset"])
	if err1 != nil || err2 != nil || count < 1 || offset < 0 {
		return pmErr(422, 1100, "The 'Count' and 'Offset' query parameters are required.")
	}
	typ := orDefault(f["TemplateType"], "All")
	if typ != "All" && typ != "Standard" && typ != "Layout" {
		return pmErr(422, 1100, "TemplateType is All, Standard or Layout.")
	}
	var match []any
	for _, t := range p.templates {
		if (typ == "All" || typ == t.Typ) && (f["LayoutTemplate"] == "" || f["LayoutTemplate"] == t.Layout) {
			match = append(match, t.summary())
		}
	}
	total := len(match)
	match = match[min(offset, total):min(offset+count, total)]
	if match == nil {
		match = []any{}
	}
	return Reply{Status: 200, Body: object{"TotalCount": total, "Templates": match}}
}

// --- rendering ---

// Mustachio, as observed on Postmark (testdata/postmark/L4_*.json):
// {{ path }} escaped, {{{ path }}} raw, dotted paths, {{#each list}} repeats
// per element with the element as scope, {{#x}}...{{/x}} renders once when x
// is truthy with x as its scope (over a list the scope is the list, so an
// element's fields are empty), {{^x}}...{{/x}} renders when x is missing,
// false or empty, and ../ reaches the enclosing scope. A missing value renders
// empty. An opened block that is never closed is a parse error.

type pmNode struct {
	kind     byte // 't' text, 'v' escaped, 'r' raw, '#' section, '^' inverted, 'e' each
	text     string
	path     string
	children []*pmNode
}

// pmParseError is a template that does not parse, with Postmark's message and
// its 1-based line and character position.
type pmParseError struct {
	msg        string
	line, char int
}

var pmTag = regexp.MustCompile(`\{\{\{\s*([^{}]*?)\s*\}\}\}|\{\{\s*([#^/]?)\s*(each\s+)?([^{}]*?)\s*\}\}`)

func pmParse(src string) ([]*pmNode, *pmParseError) {
	type frame struct {
		node *pmNode
		at   int
	}
	root := &pmNode{}
	stack := []frame{{root, 0}}
	pos := 0
	for _, m := range pmTag.FindAllStringSubmatchIndex(src, -1) {
		top := stack[len(stack)-1].node
		if m[0] > pos {
			top.children = append(top.children, &pmNode{kind: 't', text: src[pos:m[0]]})
		}
		pos = m[1]
		if m[2] >= 0 {
			top.children = append(top.children, &pmNode{kind: 'r', path: src[m[2]:m[3]]})
			continue
		}
		sigil, path := src[m[4]:m[5]], src[m[8]:m[9]]
		each := m[6] >= 0
		switch sigil {
		case "#", "^":
			k := byte(sigil[0])
			if each {
				k = 'e'
			}
			n := &pmNode{kind: k, path: path}
			top.children = append(top.children, n)
			stack = append(stack, frame{n, m[0]})
		case "/":
			if len(stack) == 1 {
				line, char := pmPos(src, m[0])
				return nil, &pmParseError{"A scope block was closed with '" + path + "' but none is open.", line, char}
			}
			if open := stack[len(stack)-1].node.path; strings.TrimSpace(path) != open && !(stack[len(stack)-1].node.kind == 'e' && strings.TrimSpace(path) == "each") {
				line, char := pmPos(src, m[0])
				return nil, &pmParseError{"A scope block to the following path was opened but not closed: '" + open + "', please close it using the appropriate syntax.", line, char}
			}
			stack = stack[:len(stack)-1]
		default:
			if each {
				path = "each " + path
			}
			top.children = append(top.children, &pmNode{kind: 'v', path: path})
		}
	}
	if len(stack) > 1 {
		f := stack[len(stack)-1]
		line, char := pmPos(src, f.at)
		return nil, &pmParseError{"A scope block to the following path was opened but not closed: '" + f.node.path + "', please close it using the appropriate syntax.", line, char}
	}
	if pos < len(src) {
		root.children = append(root.children, &pmNode{kind: 't', text: src[pos:]})
	}
	return root.children, nil
}

func pmPos(src string, at int) (line, char int) {
	line = 1 + strings.Count(src[:at], "\n")
	return line, at - strings.LastIndex(src[:at], "\n")
}

// pmResolve looks a path up in the innermost scope; each ../ moves one scope
// out.
func pmResolve(scopes []any, path string) any {
	i := len(scopes) - 1
	for strings.HasPrefix(path, "../") {
		path, i = path[3:], max(i-1, 0)
	}
	v := scopes[i]
	if path == "." || path == "this" {
		return v
	}
	for _, part := range strings.Split(path, ".") {
		v = asMap(v)[part]
	}
	return v
}

func pmTruthy(v any) bool {
	switch x := v.(type) {
	case nil:
		return false
	case bool:
		return x
	case string:
		return x != ""
	case []any:
		return len(x) > 0
	case float64:
		return x != 0
	}
	return true
}

func pmText(v any) string {
	switch v.(type) {
	case map[string]any, []any:
		return string(jsonBytes(v))
	}
	return str(v)
}

func pmEval(nodes []*pmNode, scopes []any, escape bool, b *strings.Builder) {
	for _, n := range nodes {
		switch n.kind {
		case 't':
			b.WriteString(n.text)
		case 'r':
			if n.path == "@content" {
				b.WriteString("{{{ @content }}}")
				continue
			}
			b.WriteString(pmText(pmResolve(scopes, n.path)))
		case 'v':
			s := pmText(pmResolve(scopes, n.path))
			if escape {
				s = html.EscapeString(s)
			}
			b.WriteString(s)
		case '#':
			if v := pmResolve(scopes, n.path); pmTruthy(v) {
				// An object or list becomes the scope (observed for a
				// list); a plain true value keeps the scope it is in.
				switch v.(type) {
				case map[string]any, []any:
					pmEval(n.children, append(scopes, v), escape, b)
				default:
					pmEval(n.children, scopes, escape, b)
				}
			}
		case '^':
			if !pmTruthy(pmResolve(scopes, n.path)) {
				pmEval(n.children, scopes, escape, b)
			}
		case 'e':
			for _, el := range asList(pmResolve(scopes, n.path)) {
				pmEval(n.children, append(scopes, el), escape, b)
			}
		}
	}
}

// pmRender renders a template part. A part that does not parse renders as
// written; create and validate refuse it first.
func pmRender(tpl string, vars map[string]any, escape bool) string {
	nodes, bad := pmParse(tpl)
	if bad != nil {
		return tpl
	}
	var b strings.Builder
	pmEval(nodes, []any{map[string]any(vars)}, escape, &b)
	return b.String()
}

// pmWrapHTML is a rendered HtmlBody as Postmark sends it: inside
// <html><head></head><body> when it is a fragment (observed).
func pmWrapHTML(s string) string {
	if s == "" || strings.Contains(strings.ToLower(s), "<html") {
		return s
	}
	return "<html><head></head><body>" + s + "</body></html>"
}

var pmContent = regexp.MustCompile(`\{\{\{\s*@content\s*\}\}\}`)

// pmLayout puts rendered content into a layout at {{{ @content }}}.
func pmLayout(layout, content string, vars map[string]any, escape bool) string {
	if layout == "" {
		return content
	}
	return pmContent.ReplaceAllLiteralString(pmRender(layout, vars, escape), content)
}

// pmSuggest builds the SuggestedTemplateModel for parts rendered without a
// model: every path the template uses, with "<name>_Value" placeholders
// (observed), a list with one element for an each-loop.
func pmSuggest(nodes []*pmNode, into map[string]any) {
	for _, n := range nodes {
		if n.path == "" || n.path == "@content" || strings.HasPrefix(n.path, "../") || n.path == "." {
			pmSuggest(n.children, into)
			continue
		}
		parts := strings.Split(n.path, ".")
		m := into
		for _, part := range parts[:len(parts)-1] {
			next, ok := m[part].(map[string]any)
			if !ok {
				next = map[string]any{}
				m[part] = next
			}
			m = next
		}
		last := parts[len(parts)-1]
		switch n.kind {
		case 'e':
			el := map[string]any{}
			pmSuggest(n.children, el)
			m[last] = []any{el}
		case '#':
			el, ok := m[last].(map[string]any)
			if !ok {
				el = map[string]any{}
			}
			pmSuggest(n.children, el)
			m[last] = el
		case '^':
			pmSuggest(n.children, into)
		default:
			if _, ok := m[last]; !ok {
				m[last] = last + "_Value"
			}
		}
	}
}

// validateTemplate is POST /templates/validate: each part's validity, errors
// and rendered content, and the suggested model (observed shape).
func (p *postmark) validateTemplate(q *Req) Reply {
	if q.Form == nil {
		return pmErr(422, 402, "Invalid JSON")
	}
	if v, ok := q.Form["TestRenderModel"]; ok && v != nil && asMap(v) == nil {
		return pmErr(422, 403, "Invalid request field(s): Request.TestRenderModel")
	}
	model := asMap(q.Form["TestRenderModel"])
	given := model != nil
	if !given {
		model = map[string]any{}
	}
	suggest := map[string]any{}
	all := true
	part := func(k string, escape bool) any {
		v, ok := q.Form[k]
		if !ok || v == nil {
			return nil
		}
		src := str(v)
		// An unclosed tag ("Hi {{name") is text, not a tag, so it renders as
		// written (observed); an unclosed or mismatched block is an error.
		nodes, bad := pmParse(src)
		if bad != nil {
			all = false
			return object{"ContentIsValid": false, "ValidationErrors": []any{object{"Message": bad.msg, "Line": bad.line, "CharacterPosition": bad.char}}, "RenderedContent": nil}
		}
		pmSuggest(nodes, suggest)
		use := model
		if !given {
			use = suggest
		}
		out := pmRender(src, use, escape)
		if k == "HtmlBody" {
			out = pmWrapHTML(out)
		}
		return object{"ContentIsValid": true, "ValidationErrors": []any{}, "RenderedContent": out}
	}
	// Render with suggestions needs them first: collect, then render.
	for _, k := range []string{"Subject", "HtmlBody", "TextBody"} {
		if nodes, bad := pmParse(str(q.Form[k])); bad == nil {
			pmSuggest(nodes, suggest)
		}
	}
	html, text, subject := part("HtmlBody", true), part("TextBody", false), part("Subject", false)
	var suggested any = suggest
	if given {
		suggested = model
	}
	if !all {
		suggested = nil
	}
	return Reply{Status: 200, Body: object{"AllContentIsValid": all, "HtmlBody": html, "TextBody": text, "Subject": subject, "SuggestedTemplateModel": suggested}}
}
