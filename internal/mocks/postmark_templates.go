package mocks

import (
	"html"
	"regexp"
	"slices"
	"strconv"
	"strings"

	"github.com/standardbeagle/agnt/internal/outbox"
)

// Postmark templates.
//
// How a template exists in the mock: a template made through the Templates API
// (POST /templates) is stored and rendered; until the first one is made, every
// TemplateAlias is accepted as is and the send is captured with its alias and
// model, so an app that keeps its templates in Postmark's dashboard can be
// tested without copying them. Once any template exists the mock answers like
// Postmark: an alias or id that names none is 1101. A TemplateId always has to
// name a made template, because Postmark assigns the ids.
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
		if _, ok := m[k]; ok {
			return pmFail(1123, "The '"+k+"' field is not allowed when sending with a template; the template supplies it.")
		}
	}
	id, alias := str(m["TemplateId"]), str(m["TemplateAlias"])
	if id == "" && alias == "" {
		return pmFail(1101, "The 'TemplateId' or 'TemplateAlias' is required.")
	}
	model, present := m["TemplateModel"]
	if !present || model == nil {
		return pmFail(1109, "The 'TemplateModel' is required, and was not received.")
	}
	vars := asMap(model)
	if vars == nil {
		return pmFail(1122, "The 'TemplateModel' must be a JSON object.")
	}
	if v, ok := m["InlineCss"]; ok {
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
			return pmFail(1101, "The template with id '"+clip(id, 40)+"' was not found.")
		}
	} else if t = p.template(alias); t == nil && len(p.templates) > 0 {
		return pmFail(1101, "The template with alias '"+clip(redact(alias), 100)+"' was not found.")
	}
	if t != nil && t.Typ == "Layout" {
		return pmFail(1101, "The template '"+clip(redact(name), 100)+"' is a layout; send with a standard template.")
	}

	modelJSON := string(jsonBytes(vars))
	msg := object{}
	for k, v := range m {
		msg[k] = v
	}
	if t == nil {
		msg["Subject"], msg["TextBody"] = "Template "+alias, modelJSON
	} else {
		subject, htmlBody, text := pmRender(t.Subject, vars, false), pmRender(t.HTML, vars, true), pmRender(t.Text, vars, false)
		if lay := p.template(t.Layout); lay != nil && t.Layout != "" {
			htmlBody, text = pmLayout(lay.HTML, htmlBody, vars, true), pmLayout(lay.Text, text, vars, false)
		}
		msg["Subject"], msg["HtmlBody"], msg["TextBody"] = subject, htmlBody, text
		name = orDefault(t.Alias, strconv.Itoa(t.ID))
	}
	return p.capture(q, msg, false, []outbox.Header{{Name: pmTemplateHeader, Value: redact(name)}, {Name: pmModelHeader, Value: redact(modelJSON)}})
}

func (p *postmark) sendTemplate(q *Req) Reply {
	if bad := p.gateFailAddr(q, pmBounceAddr, pmTo(q.Form)...); bad != nil {
		return *bad
	}
	r, ok := p.oneTemplated(q, q.Form)
	if !ok {
		return Reply{Status: 422, Body: r}
	}
	return Reply{Status: 200, Body: r}
}

func (p *postmark) batchTemplates(q *Req) Reply {
	raw, ok := q.Form["Messages"]
	msgs := asList(raw)
	if !ok || msgs == nil {
		return pmErr(422, 300, "The 'Messages' array is required.")
	}
	if len(msgs) > pmMaxBatch {
		return pmErr(422, 410, "You may only send up to 500 messages in a single batched request.")
	}
	for _, m := range msgs {
		if bad := p.gateFailAddr(q, pmBounceAddr, pmTo(asMap(m))...); bad != nil {
			return *bad
		}
	}
	out := []any{}
	for _, m := range msgs {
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
		return pmErr(422, 1101, "The template was not found.")
	}
	return Reply{Status: 200, Body: t.full()}
}

func (p *postmark) editTemplate(q *Req) Reply {
	t := p.template(q.Path["templateIdOrAlias"])
	if t == nil {
		return pmErr(422, 1101, "The template was not found.")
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
		return pmErr(422, 1101, "The template was not found.")
	}
	if t.Typ == "Layout" && slices.ContainsFunc(p.templates, func(o *pmTemplate) bool { return o.Layout == t.Alias }) {
		return pmErr(422, 1130, "The layout template cannot be deleted because other templates use it.")
	}
	p.templates = slices.DeleteFunc(p.templates, func(o *pmTemplate) bool { return o == t })
	return Reply{Status: 200, Body: object{"ErrorCode": 0, "Message": "Template " + strconv.Itoa(t.ID) + " removed."}}
}

func (p *postmark) listTemplates(q *Req) Reply {
	count, err1 := strconv.Atoi(q.Query.Get("Count"))
	offset, err2 := strconv.Atoi(q.Query.Get("Offset"))
	if err1 != nil || err2 != nil || count < 1 || offset < 0 {
		return pmErr(422, 1100, "The 'Count' and 'Offset' query parameters are required.")
	}
	typ := orDefault(q.Query.Get("TemplateType"), "All")
	var match []any
	for _, t := range p.templates {
		if (typ == "All" || typ == t.Typ) && (q.Query.Get("LayoutTemplate") == "" || q.Query.Get("LayoutTemplate") == t.Layout) {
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

// pmVar matches Mustachio's {{ path }} and {{{ path }}}. Sections and loops
// are not rendered; they are left as written.
var pmVar = regexp.MustCompile(`\{\{\{\s*([A-Za-z0-9_.@]+)\s*\}\}\}|\{\{\s*([A-Za-z0-9_.]+)\s*\}\}`)

func pmLookup(vars map[string]any, path string) string {
	var v any = vars
	for _, part := range strings.Split(path, ".") {
		v = asMap(v)[part]
	}
	switch v.(type) {
	case map[string]any, []any:
		return string(jsonBytes(v))
	}
	return str(v)
}

func pmRender(tpl string, vars map[string]any, escape bool) string {
	return pmVar.ReplaceAllStringFunc(tpl, func(m string) string {
		g := pmVar.FindStringSubmatch(m)
		if g[1] != "" {
			if g[1] == "@content" {
				return m
			}
			return pmLookup(vars, g[1])
		}
		v := pmLookup(vars, g[2])
		if escape {
			return html.EscapeString(v)
		}
		return v
	})
}

var pmContent = regexp.MustCompile(`\{\{\{\s*@content\s*\}\}\}`)

// pmLayout puts rendered content into a layout at {{{ @content }}}.
func pmLayout(layout, content string, vars map[string]any, escape bool) string {
	if layout == "" {
		return content
	}
	return pmContent.ReplaceAllLiteralString(pmRender(layout, vars, escape), content)
}
