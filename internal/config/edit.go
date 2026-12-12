package config

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"

	"github.com/sblinch/kdl-go"
	"github.com/standardbeagle/agnt/internal/pathutil"
)

// Surgical .agnt.kdl edits.
//
// These functions edit the config file as TEXT rather than re-marshalling the
// parsed struct. A round trip through the marshaller would drop every comment
// and reorder the file — and the shipped default config is mostly comments,
// documenting the keys a developer has not turned on yet. Losing those to a
// one-key change made from the overlay would be a poor trade.
//
// Every edit is validated by re-parsing the result before anything is written,
// and written atomically. An edit that would produce a file the daemon cannot
// load is refused, leaving the original untouched.

// proxyPropertyFields names the proxy properties these edits may write, and
// maps each one to the parsed field the daemon consumes. An edit is verified
// through that field, so a key the parser ignores cannot be written and left
// looking configured, and a removal that left the key behind is caught.
var proxyPropertyFields = map[string]func(*ProxyConfig) *string{
	"bind":       func(p *ProxyConfig) *string { return &p.Bind },
	"status-url": func(p *ProxyConfig) *string { return &p.StatusURL },
}

// SetProxyStatusURL sets the display-only `status-url` of one proxy. An empty
// url removes the key.
func SetProxyStatusURL(path, proxyID, statusURL string) error {
	return SetProxyProperties(path, proxyID, [][2]string{{"status-url", statusURL}})
}

// SetProxyProperties sets several properties of one proxy in a single atomic
// write. An empty value removes that key. The proxies block and the proxy's
// own block are created when absent, so this works on a config that has never
// declared the proxy.
//
// One write, not one per property: a caller changing where a proxy binds and
// what address it advertises is describing a single state, and a crash between
// two writes would leave the proxy bound somewhere it never advertises.
func SetProxyProperties(path, proxyID string, props [][2]string) error {
	if proxyID == "" {
		return fmt.Errorf("proxy id is required")
	}
	if len(props) == 0 {
		return fmt.Errorf("no properties given")
	}
	for _, kv := range props {
		if _, ok := proxyPropertyFields[kv[0]]; !ok {
			return fmt.Errorf("cannot set unknown proxy property %q (not written)", kv[0])
		}
	}

	original, err := os.ReadFile(path)
	if err != nil {
		return fmt.Errorf("read %s: %w", path, err)
	}

	edited := string(original)
	for _, kv := range props {
		if edited, err = setNestedProperty(edited, []string{"proxies", proxyID}, kv[0], kv[1]); err != nil {
			return err
		}
	}

	// Validate before writing: the file the daemon reads must always parse.
	cfg, err := ParseAgntConfig(edited)
	if err != nil {
		return fmt.Errorf("edit would produce an unparseable config (not written): %w", err)
	}
	pc := cfg.Proxies[proxyID]
	for _, kv := range props {
		got := ""
		if pc != nil {
			got = *proxyPropertyFields[kv[0]](pc)
		}
		if got != kv[1] {
			return fmt.Errorf("edit did not take effect for proxy %q property %q (not written)", proxyID, kv[0])
		}
	}

	return writeConfigEdit(path, original, []byte(edited))
}

// setNestedProperty sets `key value` inside the block addressed by names,
// creating the blocks it needs. An empty value deletes the key. The returned
// text keeps every other line — including comments — byte for byte.
func setNestedProperty(text string, names []string, key, value string) (string, error) {
	if len(names) == 0 {
		return "", fmt.Errorf("no block path given")
	}
	lines := strings.Split(text, "\n")

	// Walk down the block path, remembering where each level's body starts and
	// ends so a missing level can be created at the right depth.
	start, end := 0, len(lines)
	indent := ""
	for _, name := range names {
		bodyStart, bodyEnd, found := findBlockBody(lines, start, end, name)
		if !found {
			// `name { a 1; b 2; }` on one line: give it a line per child and
			// look again, so the edit lands inside it rather than beside it.
			if expanded, ok := expandOneLineBlock(lines, start, end, name); ok {
				end += len(expanded) - len(lines)
				lines = expanded
				bodyStart, bodyEnd, found = findBlockBody(lines, start, end, name)
			}
		}
		if !found {
			// Create this level and everything under it, then set the key.
			created := renderBlockPath(names, indexOf(names, name), key, value, indent)
			if value == "" {
				return text, nil // nothing to delete
			}
			lines = insertLines(lines, end, created)
			return strings.Join(lines, "\n"), nil
		}
		start, end = bodyStart, bodyEnd
		indent = leadingWhitespace(lines[bodyStart-1]) + "    "
	}

	// The block exists: replace the key in place if present, else append it as
	// the block's first entry so it lands next to its siblings.
	for i := start; i < end; i++ {
		if propertyKeyOf(lines[i]) == key {
			// A KDL line can contain several nodes. This line-based editor
			// must refuse that form rather than erase a sibling setting.
			doc, err := kdl.Parse(strings.NewReader(lines[i] + "\n"))
			if err != nil || len(doc.Nodes) != 1 || len(doc.Nodes[0].Children) != 0 {
				return "", fmt.Errorf("cannot edit %s on line %d: put the setting on its own line (not written)", key, i+1)
			}
			if value == "" {
				return strings.Join(append(append([]string{}, lines[:i]...), lines[i+1:]...), "\n"), nil
			}
			lines[i] = leadingWhitespace(lines[i]) + key + " " + quoteKDL(value)
			return strings.Join(lines, "\n"), nil
		}
	}
	if value == "" {
		return text, nil // already absent
	}
	lines = insertLines(lines, start, []string{indent + key + " " + quoteKDL(value)})
	return strings.Join(lines, "\n"), nil
}

// findBlockBody locates `name { … }` between lines[from:to] and returns the
// half-open line range of its body. Nested braces are tracked so an inner block
// never terminates the search early.
func findBlockBody(lines []string, from, to int, name string) (bodyStart, bodyEnd int, found bool) {
	for i := from; i < to && i < len(lines); i++ {
		line := stripComment(lines[i])
		fields := strings.Fields(line)
		if len(fields) == 0 || !strings.HasSuffix(strings.TrimSpace(line), "{") {
			continue
		}
		if unquoteKDL(fields[0]) != name {
			continue
		}
		depth := 1
		for j := i + 1; j < len(lines); j++ {
			body := stripComment(lines[j])
			depth += strings.Count(body, "{") - strings.Count(body, "}")
			if depth == 0 {
				return i + 1, j, true
			}
		}
		return 0, 0, false // unbalanced braces: refuse rather than guess
	}
	return 0, 0, false
}

// expandOneLineBlock rewrites the first `name { child; child; }` line in
// lines[from:to] as a multi-line block, one child per line, keeping a trailing
// comment on the closing line. It reports false when there is no such line or
// the line is not a shape it can split safely; the caller's re-parse checks
// the result either way.
func expandOneLineBlock(lines []string, from, to int, name string) ([]string, bool) {
	for i := from; i < to && i < len(lines); i++ {
		code := stripComment(lines[i])
		fields := strings.Fields(code)
		if len(fields) == 0 || unquoteKDL(fields[0]) != name {
			continue
		}
		trimmed := strings.TrimRight(code, " \t;")
		open := strings.IndexByte(trimmed, '{')
		if open < 0 || !strings.HasSuffix(trimmed, "}") {
			continue
		}
		children, ok := splitKDLChildren(trimmed[open+1 : len(trimmed)-1])
		if !ok {
			return nil, false
		}
		indent := leadingWhitespace(lines[i])
		out := []string{indent + strings.TrimSpace(trimmed[:open+1])}
		for _, child := range children {
			out = append(out, indent+"    "+child)
		}
		closing := indent + "}"
		if comment := strings.TrimSpace(lines[i][len(code):]); comment != "" {
			closing += " " + comment
		}
		out = append(out, closing)
		rest := append(append([]string{}, lines[:i]...), lines[i+1:]...)
		return insertLines(rest, i, out), true
	}
	return nil, false
}

// splitKDLChildren splits a one-line block body on the `;` separators at its
// own depth, outside quoted strings. It refuses unbalanced braces and syntax
// it does not model (block comments, raw strings).
func splitKDLChildren(body string) ([]string, bool) {
	if strings.Contains(body, "/*") || strings.Contains(body, `r"`) || strings.Contains(body, "r#") {
		return nil, false
	}
	var children []string
	depth, inQuote, last := 0, false, 0
	for i := 0; i < len(body); i++ {
		c := body[i]
		switch {
		case inQuote && c == '\\':
			i++ // skip the escaped character
		case c == '"':
			inQuote = !inQuote
		case inQuote:
		case c == '{':
			depth++
		case c == '}':
			if depth--; depth < 0 {
				return nil, false
			}
		case c == ';' && depth == 0:
			children = append(children, body[last:i])
			last = i + 1
		}
	}
	if depth != 0 || inQuote {
		return nil, false
	}
	children = append(children, body[last:])
	var out []string
	for _, child := range children {
		if child = strings.TrimSpace(child); child != "" {
			out = append(out, child)
		}
	}
	return out, len(out) > 0
}

// renderBlockPath renders names[depth:] as nested blocks carrying key/value.
func renderBlockPath(names []string, depth int, key, value, indent string) []string {
	var out []string
	pad := indent
	for _, name := range names[depth:] {
		out = append(out, pad+quoteIfNeeded(name)+" {")
		pad += "    "
	}
	out = append(out, pad+key+" "+quoteKDL(value))
	for i := len(names) - 1; i >= depth; i-- {
		pad = pad[:len(pad)-4]
		out = append(out, pad+"}")
	}
	return out
}

// propertyKeyOf returns the bare key a line declares, or "" for anything that
// is not a simple `key value` entry (comments, block openers, blank lines).
func propertyKeyOf(line string) string {
	trimmed := strings.TrimSpace(stripComment(line))
	if trimmed == "" || strings.HasSuffix(trimmed, "{") || strings.HasPrefix(trimmed, "}") {
		return ""
	}
	fields := strings.Fields(trimmed)
	if len(fields) == 0 {
		return ""
	}
	return unquoteKDL(fields[0])
}

// stripComment removes a trailing `//` comment. Quoted strings are respected so
// a URL's "//" is never mistaken for one.
func stripComment(line string) string {
	inQuote := false
	for i := 0; i < len(line); i++ {
		switch line[i] {
		case '"':
			if i == 0 || line[i-1] != '\\' {
				inQuote = !inQuote
			}
		case '/':
			if !inQuote && i+1 < len(line) && line[i+1] == '/' {
				return line[:i]
			}
		}
	}
	return line
}

func leadingWhitespace(line string) string {
	return line[:len(line)-len(strings.TrimLeft(line, " \t"))]
}

func insertLines(lines []string, at int, add []string) []string {
	out := make([]string, 0, len(lines)+len(add))
	out = append(out, lines[:at]...)
	out = append(out, add...)
	return append(out, lines[at:]...)
}

func indexOf(names []string, name string) int {
	for i, n := range names {
		if n == name {
			return i
		}
	}
	return 0
}

func quoteKDL(value string) string {
	escaped := strings.ReplaceAll(value, `\`, `\\`)
	escaped = strings.ReplaceAll(escaped, `"`, `\"`)
	return `"` + escaped + `"`
}

func quoteIfNeeded(name string) string {
	if name == "" || strings.ContainsAny(name, " \t\"{}/\\") {
		return quoteKDL(name)
	}
	return name
}

func unquoteKDL(token string) string {
	return strings.Trim(token, `"`)
}

func writeConfigEdit(path string, original, content []byte) error {
	mode := os.FileMode(0o600)
	if info, err := os.Stat(path); err == nil {
		mode = info.Mode().Perm()
	}
	// Check the actual input to the edit and approve only our output, never
	// bytes another writer may have put on disk after the rename.
	var record string
	if original != nil && filepath.Base(path) == AgntConfigFileName {
		p, err := trustPath(filepath.Dir(path))
		if err != nil {
			return err
		}
		switch err := checkTrust(p, original); err {
		case nil:
			record = p
		case ErrConfigNew, ErrConfigChanged:
		default:
			return err
		}
	}
	if err := pathutil.WriteFileAtomic(path, content, mode); err != nil {
		return fmt.Errorf("replace config: %w", err)
	}
	if record != "" {
		return pathutil.WriteFileAtomic(record, []byte(digest(content)), 0o600)
	}
	return nil
}

// SaveAgntConfigText writes replacement text for a .agnt.kdl file, refusing
// anything the daemon could not load. The overlay's editor is the caller: a
// developer typing directly into the config can produce a file that does not
// parse, and writing it would take out every autostart script and proxy on the
// next reload. Validation happens before the write, and the write is atomic, so
// a rejected save leaves the file exactly as it was.
func SaveAgntConfigText(path, text string) error {
	if _, err := ParseAgntConfig(text); err != nil {
		return fmt.Errorf("not saved — config does not parse: %w", err)
	}
	original, err := os.ReadFile(path)
	if err != nil && !os.IsNotExist(err) {
		return err
	}
	return writeConfigEdit(path, original, []byte(text))
}

// ValidateAgntConfigText reports whether text would load, without writing
// anything. The editor calls it as you type so the error is visible before you
// reach for the save key.
func ValidateAgntConfigText(text string) error {
	_, err := ParseAgntConfig(text)
	return err
}
