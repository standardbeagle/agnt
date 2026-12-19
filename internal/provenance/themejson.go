package provenance

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io/fs"
	"path"
	"strconv"
	"strings"
	"time"
	"unicode"
)

type Variation struct {
	Path     string `json:"path"`
	Pointer  string `json:"pointer"`
	Line     int    `json:"line"`
	Declared string `json:"declared"`
}

var presets = map[string][3]string{
	"color":       {"color", "palette", "color"},
	"gradient":    {"color", "gradients", "gradient"},
	"font-size":   {"typography", "fontSizes", "size"},
	"font-family": {"typography", "fontFamilies", "fontFamily"},
	"spacing":     {"spacing", "spacingSizes", "size"},
	"shadow":      {"shadow", "presets", "shadow"},
}

// Match WordPress _wp_to_kebab_case word boundaries. The last capital
// of an acronym starts a new word when followed by a lowercase letter.
func kebab(s string) string {
	var b strings.Builder
	chars := []rune(s)
	var prev rune
	for i, r := range chars {
		if !unicode.IsLetter(r) && !unicode.IsDigit(r) {
			prev = 0
			continue
		}
		boundary := prev == 0 || unicode.IsDigit(prev) != unicode.IsDigit(r)
		if unicode.IsUpper(r) && (unicode.IsLower(prev) || i+1 < len(chars) && unicode.IsLower(chars[i+1])) {
			boundary = true
		}
		if b.Len() > 0 && boundary {
			b.WriteByte('-')
		}
		b.WriteRune(unicode.ToLower(r))
		prev = r
	}
	return b.String()
}

// Retain offsets from the decoder. Searching the raw text for a slug can
// land on the same key in another palette or on a reference in styles.
func jsonLines(data []byte) map[string]int {
	d := json.NewDecoder(bytes.NewReader(data))
	lines := map[string]int{}
	offset, line := 0, 1
	var walk func(string, int) bool
	walk = func(ptr string, depth int) bool {
		if depth > 128 {
			return false
		}
		tok, err := d.Token()
		if err != nil {
			return false
		}
		if tok != json.Delim('{') && tok != json.Delim('[') {
			return true
		}
		for i := 0; d.More(); i++ {
			key := strconv.Itoa(i)
			if tok == json.Delim('{') {
				k, err := d.Token()
				if err != nil {
					return false
				}
				key = k.(string)
			}
			child := ptr + "/" + strings.NewReplacer("~", "~0", "/", "~1").Replace(key)
			end := int(d.InputOffset())
			line += bytes.Count(data[offset:end], []byte("\n"))
			offset = end
			lines[child] = line
			if !walk(child, depth+1) {
				return false
			}
		}
		_, err = d.Token()
		return err == nil
	}
	if !walk("", 0) {
		return nil
	}
	return lines
}

func tokenEntry(name, file string, b []byte) (Variation, error) {
	var doc struct{ Settings map[string]any }
	d := json.NewDecoder(bytes.NewReader(b))
	d.UseNumber()
	if !json.Valid(b) || d.Decode(&doc) != nil {
		return Variation{}, errors.New("invalid theme JSON")
	}
	entry := Variation{Path: file}
	var value any
	key := ""
	if suffix, ok := strings.CutPrefix(name, "--wp--preset--"); ok {
		kind, slug, _ := strings.Cut(suffix, "--")
		fields, ok := presets[kind]
		if !ok || slug == "" {
			return Variation{}, nil
		}
		group, _ := doc.Settings[fields[0]].(map[string]any)
		list, _ := group[fields[1]].([]any)
		for i, v := range list {
			obj, _ := v.(map[string]any)
			if obj["slug"] == slug {
				entry.Pointer = "/settings/" + fields[0] + "/" + fields[1] + "/" + strconv.Itoa(i)
				key = entry.Pointer + "/slug"
				value = obj[fields[2]]
				break
			}
		}
	} else if suffix, ok := strings.CutPrefix(name, "--wp--custom--"); ok && suffix != "" {
		entry.Pointer = "/settings/custom"
		value = doc.Settings["custom"]
		for _, part := range strings.Split(suffix, "--") {
			obj, _ := value.(map[string]any)
			found := ""
			for k := range obj {
				if kebab(k) == part {
					if found != "" {
						return Variation{}, errors.New("ambiguous custom key")
					}
					found = k
				}
			}
			if found == "" {
				return Variation{}, nil
			}
			value = obj[found]
			entry.Pointer += "/" + strings.NewReplacer("~", "~0", "/", "~1").Replace(found)
		}
		key = entry.Pointer
	}
	if key == "" {
		return Variation{}, nil
	}
	switch v := value.(type) {
	case string:
		entry.Declared = v
	case json.Number:
		entry.Declared = v.String()
	default:
		return Variation{}, errors.New("missing or non-scalar declaration")
	}
	entry.Line = jsonLines(b)[key]
	if entry.Line == 0 {
		return Variation{}, errors.New("could not locate declaration")
	}
	return entry, nil
}

// ThemeToken returns the first base declaration and every variation, since
// the files alone cannot identify the Site Editor's active value.
func ThemeToken(name string, t ThemeRef) (Claim, string) {
	const method = "wp-theme-json"
	dirs := []string{t.Dir}
	if t.parentDir != "" {
		dirs = append(dirs, t.parentDir)
	}
	l := ProjectLayout{root: t.root}
	for _, dir := range dirs {
		l.Themes = append(l.Themes, ThemeRef{Dir: dir})
	}
	r := l.reader()
	ctx, cancel := context.WithTimeout(context.Background(), time.Second)
	defer cancel()
	s := Search{Complete: !t.partial, cause: t.partialCause, Total: new(int)}
	var base Variation
	var variations []Variation
	var items []Candidate
	check := func(file string, variation bool) {
		if ctx.Err() != nil {
			s.stop("timed out after 1 s")
			return
		}
		b, err := r.readNamed(ctx, file)
		if errors.Is(err, fs.ErrNotExist) {
			return
		}
		(*s.Total)++
		if err != nil {
			s.readFailure()
			return
		}
		v, err := tokenEntry(name, file, b)
		if err != nil {
			s.stop("invalid theme JSON")
			return
		}
		s.Searched++
		if v.Path == "" {
			return
		}
		items = append(items, Candidate{Path: file, Line: v.Line})
		if variation {
			variations = append(variations, v)
		} else if base.Path == "" {
			base = v
		}
	}
	for _, dir := range dirs {
		check(path.Join(dir, "theme.json"), false)
	}
	for _, dir := range dirs {
		folder := path.Join(dir, "styles")
		entries, err := r.readDir(ctx, folder, 10000)
		if errors.Is(err, ErrCap) {
			s.stop("directory entry cap reached")
		} else if err != nil && !errors.Is(err, fs.ErrNotExist) {
			s.stop("directory unreadable")
		}
		for _, e := range entries {
			if ctx.Err() != nil {
				break
			}
			if !e.IsDir() && path.Ext(e.Name()) == ".json" {
				check(path.Join(folder, e.Name()), true)
			}
		}
	}
	if ctx.Err() != nil {
		s.stop("timed out after 1 s")
	}
	if !s.Complete {
		s.Total = nil
		return partialClaim(method, items, s), ""
	}
	reason := "defined in theme.json; active origin unknown"
	if base.Path == "" && len(variations) > 0 {
		reason = "defined in a theme.json style variation; active origin unknown"
		if len(variations) > 1 {
			c := choices(method, "several theme.json style variations define this token; active variation unknown", items)
			c.Search = &s
			c.Variations = variations
			return c, ""
		}
		base = variations[0]
		variations = nil
	}
	if base.Path == "" {
		c := miss(method, "WordPress default or generated preset; no match in theme.json or styles/*.json")
		if t.Parent != "" && t.parentDir == "" {
			c.Reason += "; parent theme " + t.Parent + " is not in this project"
		}
		c.Search = &s
		return c, ""
	}
	return Claim{Status: Inferred, Method: method, Reason: reason, Path: base.Path, Pointer: base.Pointer, Line: base.Line, Variations: variations, Search: &s}, base.Declared
}
