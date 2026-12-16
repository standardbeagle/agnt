package mocks

import (
	"fmt"
	"strconv"
	"strings"
)

// A small GraphQL reader for mocks of GraphQL APIs: executable documents
// (operations, fragments, aliases, arguments, variables, inline fragments,
// @skip and @include). Results are projected onto the request's selection
// set, as the GraphQL spec requires.

// Request-controlled work is bounded: a stack overflow is a fatal runtime
// error that recover cannot catch, so unbounded recursion on a document would
// take down the whole process, not just this mock.
const (
	gqlMaxDepth  = 64    // nesting of selection sets, values and type references, and of execution
	gqlMaxFields = 10000 // fields and fragment spreads expanded for one request
)

type gqlField struct {
	Alias, Name string
	Args        map[string]any // values, with variables substituted
	Sel         []gqlSel
	Line, Col   int
}

type gqlSel struct {
	Field  *gqlField
	OnType string   // inline fragment or fragment spread type condition
	Sel    []gqlSel // inline fragment or spread body
}

type gqlOp struct {
	Kind string // query or mutation
	Name string
	Vars []string // variable names declared
	Sel  []gqlSel
}

type gqlVar struct{ name string }

type gqlParser struct {
	src       string
	pos       int
	line, col int
	frags     map[string]gqlSel
	ops       []*gqlOp
	depth     int
}

// enter guards one level of nesting in the document.
func (p *gqlParser) enter() {
	if p.depth++; p.depth > gqlMaxDepth {
		p.fail("agnt mock: the document is nested more than %d levels deep", gqlMaxDepth)
	}
}

func (p *gqlParser) leave() { p.depth-- }

type gqlError struct {
	msg       string
	line, col int
}

func (e *gqlError) Error() string { return e.msg }

func (p *gqlParser) fail(format string, a ...any) {
	panic(&gqlError{msg: fmt.Sprintf(format, a...), line: p.line, col: p.col})
}

func (p *gqlParser) skip() {
	for p.pos < len(p.src) {
		c := p.src[p.pos]
		switch {
		case c == '#':
			for p.pos < len(p.src) && p.src[p.pos] != '\n' {
				p.pos++
			}
		case c == '\n':
			p.pos++
			p.line++
			p.col = 1
		case c == ' ' || c == '\t' || c == '\r' || c == ',':
			p.pos++
			p.col++
		default:
			return
		}
	}
}

func (p *gqlParser) peek() byte {
	p.skip()
	if p.pos >= len(p.src) {
		return 0
	}
	return p.src[p.pos]
}

func (p *gqlParser) eat(c byte) bool {
	if p.peek() == c {
		p.pos++
		p.col++
		return true
	}
	return false
}

func (p *gqlParser) want(c byte) {
	if !p.eat(c) {
		p.fail("Syntax Error: Expected %q", string(c))
	}
}

func isNameByte(c byte, first bool) bool {
	return c == '_' || c >= 'a' && c <= 'z' || c >= 'A' && c <= 'Z' || !first && c >= '0' && c <= '9'
}

func (p *gqlParser) name() string {
	p.skip()
	start := p.pos
	for p.pos < len(p.src) && isNameByte(p.src[p.pos], p.pos == start) {
		p.pos++
	}
	if p.pos == start {
		p.fail("Syntax Error: Expected Name")
	}
	p.col += p.pos - start
	return p.src[start:p.pos]
}

// parseGraphQL reads a document and returns the operation to run.
func parseGraphQL(src, opName string) (op *gqlOp, frags map[string]gqlSel, err error) {
	p := &gqlParser{src: strings.TrimPrefix(src, "\uFEFF"), line: 1, col: 1, frags: map[string]gqlSel{}}
	defer func() {
		if r := recover(); r != nil {
			e, ok := r.(*gqlError)
			if !ok {
				panic(r)
			}
			err = e
		}
	}()
	for p.peek() != 0 {
		if p.peek() == '{' {
			p.ops = append(p.ops, &gqlOp{Kind: "query", Sel: p.selections()})
			continue
		}
		switch kw := p.name(); kw {
		case "query", "mutation", "subscription":
			o := &gqlOp{Kind: kw}
			if isNameByte(p.peek(), true) {
				o.Name = p.name()
			}
			if p.eat('(') {
				for !p.eat(')') {
					p.want('$')
					o.Vars = append(o.Vars, p.name())
					p.want(':')
					p.typeRef()
					if p.eat('=') {
						p.value(true)
					}
					p.directives()
				}
			}
			p.directives()
			o.Sel = p.selections()
			p.ops = append(p.ops, o)
		case "fragment":
			n := p.name()
			if p.name() != "on" {
				p.fail("Syntax Error: Expected \"on\"")
			}
			t := p.name()
			p.directives()
			p.frags[n] = gqlSel{OnType: t, Sel: p.selections()}
		default:
			p.fail("Syntax Error: Unexpected Name %q", kw)
		}
	}
	if len(p.ops) == 0 {
		return nil, nil, &gqlError{msg: "The document has no operation."}
	}
	if err := p.validateFragments(); err != nil {
		return nil, nil, err
	}
	if opName == "" {
		if len(p.ops) > 1 {
			return nil, nil, &gqlError{msg: "Must provide operation name if query contains multiple operations."}
		}
		return p.ops[0], p.frags, nil
	}
	for _, o := range p.ops {
		if o.Name == opName {
			return o, p.frags, nil
		}
	}
	return nil, nil, &gqlError{msg: fmt.Sprintf("Unknown operation named %q.", opName)}
}

// spreads lists the fragment names a selection set spreads, at any depth.
func spreads(sel []gqlSel, out *[]string) {
	for _, s := range sel {
		if n, ok := strings.CutPrefix(s.OnType, "\x00spread:"); ok {
			*out = append(*out, n)
		}
		if s.Field != nil {
			spreads(s.Field.Sel, out)
		}
		spreads(s.Sel, out)
	}
}

// validateFragments applies the spec's KnownFragmentNames and
// NoFragmentCycles rules before anything runs.
func (p *gqlParser) validateFragments() error {
	for _, o := range p.ops {
		var names []string
		spreads(o.Sel, &names)
		for _, n := range names {
			if _, ok := p.frags[n]; !ok {
				return &gqlError{msg: fmt.Sprintf("Unknown fragment %q.", n)}
			}
		}
	}
	edges := map[string][]string{}
	for n, f := range p.frags {
		var names []string
		spreads(f.Sel, &names)
		for _, m := range names {
			if _, ok := p.frags[m]; !ok {
				return &gqlError{msg: fmt.Sprintf("Unknown fragment %q.", m)}
			}
		}
		edges[n] = names
	}
	// Depth-first search with an explicit stack: the chain of fragments is
	// request input too, so the search itself must not recurse on it.
	done := map[string]bool{}
	for _, start := range sortedKeys(edges) {
		if done[start] {
			continue
		}
		type frame struct {
			name string
			next int
		}
		stack, onPath := []frame{{name: start}}, map[string]int{start: 0}
		for len(stack) > 0 {
			top := &stack[len(stack)-1]
			if top.next == len(edges[top.name]) {
				done[top.name] = true
				delete(onPath, top.name)
				stack = stack[:len(stack)-1]
				continue
			}
			m := edges[top.name][top.next]
			top.next++
			if i, cyc := onPath[m]; cyc {
				var via []string
				for _, f := range stack[i+1:] {
					via = append(via, strconv.Quote(f.name))
				}
				msg := fmt.Sprintf("Cannot spread fragment %q within itself", m)
				if len(via) > 0 {
					msg += " via " + strings.Join(via, ", ")
				}
				return &gqlError{msg: msg + "."}
			}
			if !done[m] {
				onPath[m] = len(stack)
				stack = append(stack, frame{name: m})
			}
		}
	}
	return nil
}

func sortedKeys(m map[string][]string) []string {
	out := make([]string, 0, len(m))
	for k := range m {
		out = append(out, k)
	}
	return sortedStrings(out)
}

func (p *gqlParser) typeRef() {
	p.enter()
	defer p.leave()
	if p.eat('[') {
		p.typeRef()
		p.want(']')
	} else {
		p.name()
	}
	p.eat('!')
}

// directives are kept as raw (name, args) for @skip/@include; values are
// resolved at execution time.
type gqlDirective struct {
	name string
	args map[string]any
}

func (p *gqlParser) directives() []gqlDirective {
	var out []gqlDirective
	for p.eat('@') {
		d := gqlDirective{name: p.name()}
		if p.peek() == '(' {
			d.args = p.args()
		}
		out = append(out, d)
	}
	return out
}

func (p *gqlParser) args() map[string]any {
	out := map[string]any{}
	p.want('(')
	for !p.eat(')') {
		n := p.name()
		p.want(':')
		out[n] = p.value(false)
	}
	return out
}

func (p *gqlParser) selections() []gqlSel {
	p.enter()
	defer p.leave()
	var out []gqlSel
	p.want('{')
	for !p.eat('}') {
		if p.peek() == 0 {
			p.fail("Syntax Error: Expected \"}\"")
		}
		if p.peek() == '.' {
			if !strings.HasPrefix(p.src[p.pos:], "...") {
				p.fail("Syntax Error: Unexpected \".\"")
			}
			p.pos += 3
			p.col += 3
			s := gqlSel{}
			if p.peek() == '{' || p.peek() == '@' {
				s.Sel = p.guard(p.directives(), p.selections())
			} else if n := p.name(); n == "on" {
				s.OnType = p.name()
				s.Sel = p.guard(p.directives(), p.selections())
			} else {
				ds := p.directives()
				s.OnType = "\x00spread:" + n
				s.Sel = p.guard(ds, nil)
			}
			out = append(out, s)
			continue
		}
		line, col := p.line, p.col
		f := &gqlField{Name: p.name(), Line: line, Col: col}
		if p.eat(':') {
			f.Alias, f.Name = f.Name, p.name()
		}
		if p.peek() == '(' {
			f.Args = p.args()
		}
		ds := p.directives()
		if p.peek() == '{' {
			f.Sel = p.selections()
		}
		out = append(out, gqlSel{Field: f, Sel: p.guard(ds, nil)})
	}
	return out
}

// guard records directives on a selection as a marker entry the executor
// reads first. A directive the mock does not know fails the parse.
func (p *gqlParser) guard(ds []gqlDirective, sel []gqlSel) []gqlSel {
	if len(ds) == 0 {
		return sel
	}
	for _, d := range ds {
		if d.name != "skip" && d.name != "include" {
			p.fail("agnt mock: the directive @%s is not supported", d.name)
		}
	}
	return append([]gqlSel{{OnType: "\x00directives", Field: &gqlField{Args: map[string]any{"_": ds}}}}, sel...)
}

func (p *gqlParser) value(constant bool) any {
	p.enter()
	defer p.leave()
	switch c := p.peek(); {
	case c == '$':
		if constant {
			p.fail("Syntax Error: Unexpected variable in a constant value")
		}
		p.pos++
		p.col++
		return gqlVar{p.name()}
	case c == '"':
		return p.str()
	case c == '[':
		p.pos++
		out := []any{}
		for !p.eat(']') {
			out = append(out, p.value(constant))
		}
		return out
	case c == '{':
		p.pos++
		out := map[string]any{}
		for !p.eat('}') {
			n := p.name()
			p.want(':')
			out[n] = p.value(constant)
		}
		return out
	case c == '-' || c >= '0' && c <= '9':
		start := p.pos
		for p.pos < len(p.src) && strings.IndexByte("-+.eE0123456789", p.src[p.pos]) >= 0 {
			p.pos++
		}
		p.col += p.pos - start
		f, err := strconv.ParseFloat(p.src[start:p.pos], 64)
		if err != nil {
			p.fail("Syntax Error: Invalid number")
		}
		return f
	default:
		switch n := p.name(); n {
		case "true":
			return true
		case "false":
			return false
		case "null":
			return nil
		default:
			return n // an enum value
		}
	}
}

func (p *gqlParser) str() string {
	if strings.HasPrefix(p.src[p.pos:], `"""`) {
		end := strings.Index(p.src[p.pos+3:], `"""`)
		if end < 0 {
			p.fail("Syntax Error: Unterminated string")
		}
		s := p.src[p.pos+3 : p.pos+3+end]
		p.pos += end + 6
		p.line += strings.Count(s, "\n")
		return strings.TrimSpace(s)
	}
	p.pos++
	var b strings.Builder
	for {
		if p.pos >= len(p.src) || p.src[p.pos] == '\n' {
			p.fail("Syntax Error: Unterminated string")
		}
		c := p.src[p.pos]
		p.pos++
		p.col++
		if c == '"' {
			return b.String()
		}
		if c != '\\' {
			b.WriteByte(c)
			continue
		}
		if p.pos >= len(p.src) {
			p.fail("Syntax Error: Unterminated string")
		}
		e := p.src[p.pos]
		p.pos++
		switch e {
		case 'n':
			b.WriteByte('\n')
		case 't':
			b.WriteByte('\t')
		case 'r':
			b.WriteByte('\r')
		case 'b':
			b.WriteByte('\b')
		case 'f':
			b.WriteByte('\f')
		case 'u':
			if p.pos+4 > len(p.src) {
				p.fail("Syntax Error: Invalid unicode escape")
			}
			r, err := strconv.ParseUint(p.src[p.pos:p.pos+4], 16, 32)
			if err != nil {
				p.fail("Syntax Error: Invalid unicode escape")
			}
			b.WriteRune(rune(r))
			p.pos += 4
		default:
			b.WriteByte(e)
		}
	}
}

// gqlExec resolves variables and projects results onto selection sets.
type gqlExec struct {
	vars     map[string]any
	frags    map[string]gqlSel
	missing  map[string]bool // Type.field asked for that the mock does not model
	expanded int             // fields and spreads expanded so far
	depth    int
}

// grow counts expansion work and nesting, and stops a request that asks for
// too much of either.
func (x *gqlExec) grow(n int) {
	if x.expanded += n; x.expanded > gqlMaxFields {
		panic(&gqlError{msg: fmt.Sprintf("agnt mock: the query expands to more than %d fields and fragment spreads", gqlMaxFields)})
	}
}

func (x *gqlExec) enter() {
	if x.depth++; x.depth > gqlMaxDepth {
		panic(&gqlError{msg: fmt.Sprintf("agnt mock: the query is nested more than %d levels deep once its fragments are expanded", gqlMaxDepth)})
	}
}

func (x *gqlExec) resolve(v any) any {
	switch t := v.(type) {
	case gqlVar:
		return x.vars[t.name]
	case []any:
		out := make([]any, len(t))
		for i, e := range t {
			out[i] = x.resolve(e)
		}
		return out
	case map[string]any:
		out := map[string]any{}
		for k, e := range t {
			out[k] = x.resolve(e)
		}
		return out
	}
	return v
}

// included applies @skip and @include.
func (x *gqlExec) included(sel []gqlSel) ([]gqlSel, bool) {
	if len(sel) == 0 || sel[0].OnType != "\x00directives" {
		return sel, true
	}
	for _, d := range sel[0].Field.Args["_"].([]gqlDirective) {
		b, _ := x.resolve(d.args["if"]).(bool)
		if d.name == "skip" && b || d.name == "include" && !b {
			return nil, false
		}
	}
	return sel[1:], true
}

// fields flattens a selection set for an object of the given type.
func (x *gqlExec) fields(sel []gqlSel, typ string) []*gqlField {
	x.enter()
	defer func() { x.depth-- }()
	var out []*gqlField
	for _, s := range sel {
		body, ok := x.included(s.Sel)
		if s.Field != nil {
			if ok {
				x.grow(1)
				f := *s.Field
				f.Args = x.resolve(f.Args).(map[string]any)
				out = append(out, &f)
			}
			continue
		}
		if !ok {
			continue
		}
		x.grow(1)
		on := s.OnType
		if n, spread := strings.CutPrefix(on, "\x00spread:"); spread {
			fr, found := x.frags[n]
			if !found {
				panic(&gqlError{msg: fmt.Sprintf("Unknown fragment %q.", n)})
			}
			on, body = fr.OnType, fr.Sel
		}
		if on == "" || on == typ || x.implements(typ, on) {
			out = append(out, x.fields(body, typ)...)
		}
	}
	return out
}

// implements reports interface conditions the mocks' types satisfy.
func (x *gqlExec) implements(typ, iface string) bool {
	switch iface {
	case "Node":
		return typ == "Transaction" || typ == "Refund"
	case "PaymentStatusEvent":
		return strings.HasSuffix(typ, "Event")
	case "TransactionReversal":
		return typ == "Transaction" || typ == "Refund"
	}
	return false
}

// project returns the parts of v the selection asks for.
func (x *gqlExec) project(v any, sel []gqlSel) any {
	x.enter()
	defer func() { x.depth-- }()
	switch t := v.(type) {
	case []any:
		x.grow(len(t))
		out := make([]any, len(t))
		for i, e := range t {
			out[i] = x.project(e, sel)
		}
		return out
	case map[string]any:
		typ := str(t["__typename"])
		out := map[string]any{}
		for _, f := range x.fields(sel, typ) {
			key := f.Alias
			if key == "" {
				key = f.Name
			}
			val, ok := t[f.Name]
			if !ok && f.Name != "__typename" {
				x.missing[typ+"."+f.Name] = true
			}
			if f.Name == "__typename" {
				val = typ
			}
			if f.Sel != nil && val != nil {
				val = x.project(val, f.Sel)
			}
			out[key] = val
		}
		return out
	}
	return v
}
