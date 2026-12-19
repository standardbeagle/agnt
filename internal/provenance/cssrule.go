package provenance

import (
	"strings"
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
func atomEnd(s string, i int) int {
	switch s[i] {
	case '/':
		if strings.HasPrefix(s[i:], "/*") {
			if j := strings.Index(s[i+2:], "*/"); j >= 0 {
				return i + j + 4
			}
			return len(s)
		}
	case '\\':
		return min(i+2, len(s))
	case '"', '\'':
		for j := i + 1; j < len(s); j++ {
			if s[j] == '\\' {
				j++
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
				if s[j] == ')' {
					return j + 1
				}
				if s[j] == '"' || s[j] == '\'' || s[j] == '\\' {
					j = atomEnd(s, j)
				} else {
					j++
				}
			}
			return len(s)
		}
	}
	return i + 1
}

func canonical(s string, decl bool, urls *[]string) string {
	var b strings.Builder
	gap := false
	var last byte
	const trim = "{};:,>+~"
	for i := 0; i < len(s); {
		c := s[i]
		if space(c) {
			gap = true
			i++
			continue
		}
		end := atomEnd(s, i)
		if strings.HasPrefix(s[i:], "/*") {
			i = end
			continue
		}
		if gap && b.Len() > 0 && strings.IndexByte(trim, last) < 0 && strings.IndexByte(trim, c) < 0 {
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
		last = s[end-1]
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
func ruleKey(at []string, selector, body string) cssRule {
	var r cssRule
	var b strings.Builder
	for _, a := range at {
		b.WriteString(canonical(a, false, &r.urls))
		b.WriteByte(0)
	}
	b.WriteString(canonical(selector, false, &r.urls))
	b.WriteByte(0)
	b.WriteString(canonical(body, true, &r.urls))
	r.key = b.String()
	return r
}

func locateCSS(s string, emit func(cssRule) bool) bool {
	type frame struct {
		prelude          string
		start, line, col int
		at               bool
	}
	var stack []frame
	var chain []string
	start, line, col := 0, 1, 1
	lineAt, colAt := 1, 1
	parens := 0
	for i := 0; i < len(s); {
		c := s[i]
		end := atomEnd(s, i)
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
				if len(stack) >= 64 {
					return false
				}
				pre := strings.TrimSpace(s[start:i])
				at := strings.HasPrefix(pre, "@")
				stack = append(stack, frame{pre, end, lineAt, colAt, at})
				if at {
					chain = append(chain, pre)
				}
				start = end
			case '}':
				if len(stack) > 0 {
					f := stack[len(stack)-1]
					stack = stack[:len(stack)-1]
					if f.at {
						chain = chain[:len(chain)-1]
					} else if len(stack) == len(chain) && f.prelude != "" {
						rule := ruleKey(chain, f.prelude, s[f.start:i])
						rule.line = f.line
						rule.column = f.col
						if !emit(rule) {
							return false
						}
					}
				}
				start = end
			}
		}
		for _, r := range s[i:end] {
			if r == '\n' {
				line++
				col = 1
			} else {
				col++
			}
		}
		i = end
	}
	return len(stack) == 0 && parens == 0
}
