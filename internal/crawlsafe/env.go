package crawlsafe

import (
	"bufio"
	"fmt"
	"io/fs"
	"maps"
	"net/url"
	"slices"
	"strings"

	"github.com/standardbeagle/agnt/internal/config"
)

// EnvRecord is ephemeral input. Reports must never contain credential values.
type EnvRecord map[string]map[string]string
type assignment struct {
	source, value string
	launch        bool
}

// LaunchCredential encodes only a verdict and a short diagnostic prefix.
// NUL cannot occur in a process environment. Dotenv assignments are always
// classified as raw input, even when they contain this sentinel.
func LaunchCredential(p Provider, value string) string {
	class := p.Classify(value)
	if p.LiveRe != nil && p.LiveRe.MatchString(value) {
		class = Live
	}
	prefix := ""
	if len(value) > 6 {
		prefix = value[:6]
	}
	return "\x00" + p.Name + "\x00" + string(class) + "\x00" + prefix
}

// EnvFiles retains duplicate assignments so a later safe entry cannot hide
// a live key. File-to-file precedence is unknown, so check every candidate.
type EnvFiles map[string][]assignment

func ReadEnvFiles(root fs.FS) (EnvFiles, error) {
	if root == nil {
		return nil, fmt.Errorf("missing project filesystem for .env*")
	}
	entries, err := fs.ReadDir(root, ".")
	if err != nil {
		return nil, fmt.Errorf("cannot list .env* files: %w", err)
	}
	out := EnvFiles{}
	for _, e := range entries {
		n := e.Name()
		if !strings.HasPrefix(n, ".env") || strings.HasSuffix(n, ".example") || strings.HasSuffix(n, ".sample") || e.IsDir() {
			continue
		}
		if !e.Type().IsRegular() {
			return nil, fmt.Errorf("cannot verify non-regular %s", n)
		}
		f, err := root.Open(n)
		if err != nil {
			return nil, fmt.Errorf("cannot read %s: %w", n, err)
		}
		err = scanEnv(out, n, bufio.NewScanner(f))
		f.Close()
		if err != nil {
			return nil, err
		}
	}
	return out, nil
}

// Accept literal dotenv assignments, never execute or expand shell syntax.
// Refuse unsupported lines rather than silently dropping potential credentials.
func scanEnv(out EnvFiles, name string, s *bufio.Scanner) error {
	for line := 1; s.Scan(); line++ {
		raw := strings.TrimSpace(strings.TrimPrefix(s.Text(), "\ufeff"))
		if raw == "" || strings.HasPrefix(raw, "#") {
			continue
		}
		if strings.HasPrefix(raw, "export ") || strings.HasPrefix(raw, "export\t") {
			raw = strings.TrimSpace(raw[6:])
		}
		key, v, ok := strings.Cut(raw, "=")
		key = strings.TrimSpace(key)
		v = strings.TrimSpace(v)
		invalid := fmt.Errorf("cannot verify %s line %d", name, line)
		if !ok || key == "" || strings.ContainsAny(key, " \t'\"") {
			return invalid
		}
		if len(v) > 0 && (v[0] == '\'' || v[0] == '"') {
			value, tail, closed := strings.Cut(v[1:], v[:1])
			tail = strings.TrimSpace(tail)
			if !closed || tail != "" && !strings.HasPrefix(tail, "#") {
				return invalid
			}
			v = value
		} else {
			v, _, _ = strings.Cut(v, "#")
			v = strings.TrimSpace(v)
		}
		out[key] = append(out[key], assignment{name, v, false})
	}
	if err := s.Err(); err != nil {
		return fmt.Errorf("cannot read %s: %w", name, err)
	}
	return nil
}

func (rec EnvRecord) values(key string, files EnvFiles, precedence string) []assignment {
	file := files[key]
	if precedence == "file" && len(file) > 0 {
		return file
	}
	var process []assignment
	for _, id := range slices.Sorted(maps.Keys(rec)) {
		if v, ok := rec[id][key]; ok {
			process = append(process, assignment{id, v, true})
		}
	}
	// Each process missing this variable falls back to the files.
	if precedence == "process" && len(process) > 0 && len(process) == len(rec) {
		return process
	}
	return append(process, file...)
}

func B4(names []string, table Table, record EnvRecord, files EnvFiles) Result {
	result := pass("B4", "declared credentials checked in launch records and .env*")
	for _, name := range names {
		p := table[name]
		found := false
		for _, key := range p.CredentialVars {
			for _, a := range record.values(key, files, "all") {
				found = true
				// A documented live shape is never safe, even if configured as a token.
				if p.LiveRe != nil && p.LiveRe.MatchString(a.value) {
					return fail("B4", fmt.Sprintf("%s in %s is a live key (%s…)", key, a.source, p.LiveRe.FindString(a.value)))
				}
				class := p.Classify(a.value)
				if a.launch && strings.HasPrefix(a.value, "\x00") {
					class = Unknown
					if rest, ok := strings.CutPrefix(a.value, "\x00"+name+"\x00"); ok {
						verdict, _, _ := strings.Cut(rest, "\x00")
						class = Class(verdict)
					}
				}
				switch class {
				case Test, MockToken:
					continue
				case Live:
					return fail("B4", key+" in "+a.source+" is a live key")
				default:
					safe := "a documented test credential"
					if name == "postmark" {
						safe = "POSTMARK_API_TEST"
					}
					result = unverified("B4", key+" is not "+safe+" or the mock's token")
					result.Evidence = a.source
				}
			}
		}
		if !found {
			result = unverified("B4", "no credential verified for "+name)
		}
	}
	return result
}

func B5(names []string, table Table, mockURL func(string) string, record EnvRecord, files EnvFiles, precedence string) Result {
	if precedence == "" {
		precedence = "file"
	}
	result := pass("B5", "declared providers point at mocks")
	for _, name := range names {
		expected := mockURL(name)
		found := false
		for _, key := range table[name].BaseURLVars {
			for _, a := range record.values(key, files, precedence) {
				found = true
				if expected != "" && a.value != expected {
					return fail("B5", key+" is overridden in "+a.source)
				}
			}
		}
		if !found || expected == "" {
			result = unverified("B5", "no verified mock URL for "+name)
		}
	}
	return result
}

func B6(c *config.CrawlConfig, record EnvRecord, files EnvFiles, issuerURL string) Result {
	if c.NoSignIn {
		return pass("B6", "no sign-in declared")
	}
	precedence := c.EnvPrecedence
	if precedence == "" {
		precedence = "file"
	}
	values := record.values(c.IssuerEnv, files, precedence)
	if issuerURL == "" || len(values) == 0 {
		return unverified("B6", c.IssuerEnv+" cannot be verified against dev-oidc")
	}
	for _, a := range values {
		if a.value != issuerURL {
			origin := "unknown"
			if u, err := url.Parse(a.value); err == nil && u.Host != "" {
				origin = u.Scheme + "://" + u.Host
			}
			return fail("B6", c.IssuerEnv+" is "+origin+", not dev-oidc")
		}
	}
	return pass("B6", c.IssuerEnv+" matches dev-oidc")
}
