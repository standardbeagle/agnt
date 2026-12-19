package provenance

import (
	"context"
	"strings"
	"unicode/utf8"
)

type cssRule struct {
	key          string
	urls         []string
	line, column int
}

func space(c byte) bool { return strings.IndexByte(" \t\r\n\f", c) >= 0 }
func ident(c byte) bool {
	return c >= 'a' && c <= 'z' || c >= 'A' && c <= 'Z' || c >= '0' && c <= '9' || c == '_' || c == '-' || c >= 128
}

// atomEnd skips anything whose contents are opaque to the rule locator.
// An unclosed string, comment or URL consumes the rest of the stylesheet.
func atomEnd(ctx context.Context, s string, i int) int {
	switch s[i] {
	case '/':
		if strings.HasPrefix(s[i:], "/*") {
			if j := strings.Index(s[i+2:], "*/"); j >= 0 {
				return i + j + 4
			}
			return len(s)
		}
	case '\\':
		j := i + 1
		for j < len(s) && j-i <= 6 && strings.IndexByte("0123456789abcdefABCDEF", s[j]) >= 0 {
			j++
		}
		if j == i+1 {
			_, size := utf8.DecodeRuneInString(s[j:])
			return j + size
		}
		// CSS Syntax preprocessing treats CRLF as one whitespace character.
		if strings.HasPrefix(s[j:], "\r\n") {
			return j + 2
		}
		if j < len(s) && space(s[j]) {
			j++
		}
		return j
	case '"', '\'':
		for j := i + 1; j < len(s); j++ {
			if (j-i)%4096 == 0 && ctx.Err() != nil {
				return len(s)
			}
			if s[j] == '\\' {
				j = atomEnd(ctx, s, j) - 1
				continue
			}
			if s[j] == s[i] {
				return j + 1
			}
		}
		return len(s)
	case 'U', 'u':
		if i+4 <= len(s) && (i == 0 || !ident(s[i-1])) && strings.EqualFold(s[i:i+4], "url(") {
			for j := i + 4; j < len(s); {
				if (j-i)%4096 == 0 && ctx.Err() != nil {
					return len(s)
				}
				if s[j] == ')' {
					return j + 1
				}
				if s[j] == '"' || s[j] == '\'' || s[j] == '\\' {
					j = atomEnd(ctx, s, j)
				} else {
					j++
				}
			}
			return len(s)
		}
	}
	return i + 1
}

type cssPart int

const (
	selectorPart cssPart = iota
	atRulePart
	declarationPart
)

// A space before a pseudo-class or pseudo-element is a combinator.
// Only declarations allow whitespace around a colon to disappear.
func canonical(ctx context.Context, s string, part cssPart, urls *[]string) string {
	decl := part == declarationPart
	var b strings.Builder
	gap := false
	lastDelimiter := false
	trim := "{};,>+~"
	if decl {
		trim += ":"
	}
	nextCheck := 0
	for i := 0; i < len(s); {
		if i >= nextCheck {
			if ctx.Err() != nil {
				return ""
			}
			nextCheck = i + 4096
		}
		c := s[i]
		if space(c) {
			gap = true
			i++
			continue
		}
		end := atomEnd(ctx, s, i)
		if strings.HasPrefix(s[i:], "/*") {
			i = end
			continue
		}
		// An escape like `\+` ends in punctuation but is part of an identifier.
		delimiter := end == i+1 && strings.IndexByte(trim, c) >= 0
		if gap && b.Len() > 0 && !lastDelimiter && !delimiter {
			b.WriteByte(' ')
		}
		gap = false
		switch {
		case (c == 'u' || c == 'U') && end-i >= 5 && s[end-1] == ')':
			arg := strings.TrimSpace(s[i+4 : end-1])
			if len(arg) >= 2 && (arg[0] == '"' || arg[0] == '\'') && arg[len(arg)-1] == arg[0] {
				arg = arg[1 : len(arg)-1]
			}
			*urls = append(*urls, arg)
			b.WriteString("url(\x00)")
		case decl && c == '#':
			for end < len(s) && ident(s[end]) {
				end++
			}
			v := s[i+1 : end]
			if (len(v) == 3 || len(v) == 4 || len(v) == 6 || len(v) == 8) && strings.Trim(v, "0123456789abcdefABCDEF") == "" {
				b.WriteString("#" + strings.ToLower(v))
			} else {
				b.WriteString(s[i:end])
			}
		default:
			b.WriteString(s[i:end])
		}
		lastDelimiter = delimiter
		i = end
	}
	v := b.String()
	if decl {
		return strings.TrimSuffix(v, ";")
	}
	return v
}

// URL values stay separate from the lookup key. A cached rule can be served
// at several origins or wp-env mount points.
func ruleKey(ctx context.Context, at []string, selector, body string) cssRule {
	var r cssRule
	var b strings.Builder
	for _, a := range at {
		b.WriteString(canonical(ctx, a, atRulePart, &r.urls))
		b.WriteByte(0)
	}
	b.WriteString(canonical(ctx, selector, selectorPart, &r.urls))
	b.WriteByte(0)
	b.WriteString(canonical(ctx, body, declarationPart, &r.urls))
	r.key = b.String()
	return r
}

// Skip opaque strings, comments, escapes and URLs just as the locator does.
func skipCSSBlock(ctx context.Context, s string, pos int) (int, bool) {
	depth := 1
	for pos < len(s) && ctx.Err() == nil {
		switch s[pos] {
		case '{':
			depth++
		case '}':
			depth--
			if depth == 0 {
				return pos + 1, true
			}
		}
		pos = atomEnd(ctx, s, pos)
	}
	return pos, false
}

func locateCSS(ctx context.Context, s string, emit func(cssRule) bool) (nested, malformed int, complete bool) {
	type frame struct {
		prelude          string
		direct           []string
		start, line, col int
		at               bool
	}
	var stack []frame
	var chain []string
	start, line, col := 0, 1, 1
	lineAt, colAt := 1, 1
	parens := 0
	styles := 0
	nextCheck := 0
	for i := 0; i < len(s); {
		if i >= nextCheck {
			if ctx.Err() != nil {
				return nested, malformed, false
			}
			nextCheck = i + 4096
		}
		c := s[i]
		end := atomEnd(ctx, s, i)
		if i == start && (space(c) || strings.HasPrefix(s[i:], "/*")) {
			start = end
		} else if i == start {
			lineAt, colAt = line, col
		}
		if c == '(' || c == '[' {
			parens++
		} else if (c == ')' || c == ']') && parens > 0 {
			parens--
		}
		if parens == 0 {
			switch c {
			case ';':
				start = end
			case '{':
				pre := s[start:i]
				if pre == "" {
					if malformed >= 32 {
						return nested, malformed, false
					}
					var ok bool
					end, ok = skipCSSBlock(ctx, s, end)
					if !ok {
						return nested, malformed, false
					}
					malformed++
					if len(stack) > 0 {
						parent := &stack[len(stack)-1]
						parent.direct = append(parent.direct, s[parent.start:start])
						parent.start = end
					}
					start = end
					break
				}
				at := strings.HasPrefix(pre, "@")
				if !at && styles > 0 {
					nested++
				}
				if len(stack) >= 64 {
					return nested, malformed, false
				}
				if !at {
					styles++
				}
				// A nested block is a separate rule. Keep only declarations
				// directly owned by this frame in its declaration key.
				if len(stack) > 0 {
					parent := &stack[len(stack)-1]
					if part := s[parent.start:start]; strings.TrimSpace(part) != "" {
						parent.direct = append(parent.direct, part)
					}
				}
				stack = append(stack, frame{prelude: pre, start: end, line: lineAt, col: colAt, at: at})
				// Keep source nesting intact. The served selector is relative to
				// its enclosing selectors, including implicit descendants.
				chain = append(chain, pre)
				start = end
			case '}':
				if len(stack) == 0 {
					return nested, malformed, false
				}
				f := stack[len(stack)-1]
				stack = stack[:len(stack)-1]
				if len(stack) > 0 {
					stack[len(stack)-1].start = end
				}
				body := s[f.start:i]
				if f.direct != nil {
					body = strings.Join(append(f.direct, body), "")
				}
				ancestors := chain[:len(chain)-1]
				selector := f.prelude
				if !f.at {
					styles--
				} else if styles > 0 {
					// Direct declarations in a nested group apply to the
					// enclosing selector, represented by an implicit &.
					selector = "&"
					ancestors = chain
				} else {
					selector = ""
				}
				chain = chain[:len(chain)-1]
				if selector != "" && strings.TrimSpace(body) != "" {
					rule := ruleKey(ctx, ancestors, selector, body)
					rule.line = f.line
					rule.column = f.col
					if ctx.Err() != nil || !emit(rule) {
						return nested, malformed, false
					}
				}
				start = end
			}
		}
		for offset, r := range s[i:end] {
			if offset > 0 && offset%4096 == 0 && ctx.Err() != nil {
				return nested, malformed, false
			}
			if r == '\n' {
				line++
				col = 1
			} else {
				col++
			}
		}
		i = end
	}
	return nested, malformed, len(stack) == 0 && parens == 0 && ctx.Err() == nil
}
