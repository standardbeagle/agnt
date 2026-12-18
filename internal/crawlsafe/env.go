package crawlsafe

import (
	"bufio"
	"errors"
	"fmt"
	"io/fs"
	"maps"
	"net"
	"net/url"
	"os"
	"path"
	"path/filepath"
	"slices"
	"strings"
	"unicode"

	"github.com/standardbeagle/agnt/internal/config"
	"github.com/standardbeagle/agnt/internal/mocks"
)

// EnvRecord is ephemeral input. Reports must never contain credential values.
type EnvRecord map[string]map[string]string
type assignment struct {
	source, value string
	launch        bool
}

// LaunchCredential encodes only a verdict and a public credential prefix.
// NUL cannot occur in a process environment. Dotenv assignments are always
// classified as raw input, even when they contain this sentinel.
func LaunchCredential(p Provider, value string) string {
	class := p.Classify(value)
	if p.LiveRe != nil && p.LiveRe.MatchString(value) {
		class = Live
	}
	prefix := ""
	if class == Live {
		prefix = mocks.LiveKeyPrefix(value)
	} else if class == Test && p.testPrefix != nil {
		prefix = p.testPrefix.FindString(value)
	}
	return "\x00" + p.Name + "\x00" + string(class) + "\x00" + prefix
}

// EnvFiles retains duplicate assignments so a later safe entry cannot hide
// a live key. Only B5 and B6 apply precedence.
type EnvFiles map[string][]assignment

// ReadEnvFiles scans a project filesystem. For os.DirFS use an OS-enforced
// root for the actual reads, so even replacing a checked link cannot
// redirect a read outside the project.
func ReadEnvFiles(root fs.FS, listed ...string) (EnvFiles, error) {
	if root == nil {
		return nil, fmt.Errorf("missing project filesystem for .env*")
	}
	f, err := root.Open(".")
	if err != nil {
		return nil, fmt.Errorf("cannot list .env* files: %w", err)
	}
	defer f.Close()
	local, ok := f.(*os.File)
	if !ok {
		return readEnvFiles(root, "", listed)
	}
	dir, err := filepath.Abs(local.Name())
	if err != nil {
		return nil, err
	}
	dir, err = filepath.EvalSymlinks(dir)
	if err != nil {
		return nil, err
	}
	confined, err := os.OpenRoot(dir)
	if err != nil {
		return nil, err
	}
	defer confined.Close()
	return readEnvFiles(confined.FS(), dir, listed)
}

func skipEnvDir(name string) bool {
	switch name {
	case ".git", "node_modules", "vendor", "dist", "build", ".next", ".agnt", "target", ".venv", ".cache", "__pycache__", ".tox", "coverage":
		return true
	}
	return false
}

func envLink(root fs.FS, dir, name string) (string, error) {
	var target string
	if dir != "" {
		resolved, err := filepath.EvalSymlinks(filepath.Join(dir, filepath.FromSlash(name)))
		if err != nil {
			return "", err
		}
		rel, err := filepath.Rel(dir, resolved)
		if err != nil {
			return "", err
		}
		target = filepath.ToSlash(rel)
	} else {
		link, err := fs.ReadLink(root, name)
		if err != nil {
			return "", err
		}
		if filepath.IsAbs(link) {
			return "", fmt.Errorf("%s resolves outside the project", name)
		}
		target = path.Join(path.Dir(name), filepath.ToSlash(link))
	}
	if !fs.ValidPath(target) {
		return "", fmt.Errorf("%s resolves outside the project", name)
	}
	return target, nil
}

func readEnvFiles(root fs.FS, dir string, listed []string) (EnvFiles, error) {
	out := EnvFiles{}
	// Preserve configured names even when the walk visits the real directory
	// under a different path. Read explicitly listed files in skipped trees too.
	pending := map[string]bool{}
	for _, name := range listed {
		if path.Dir(name) != "." {
			pending[name] = true
		}
	}
	read := func(name, target string, mode fs.FileMode) error {
		if !mode.IsRegular() {
			return fmt.Errorf("cannot verify non-regular %s", name)
		}
		f, err := root.Open(target)
		if err != nil {
			return fmt.Errorf("cannot read %s: %w", name, err)
		}
		defer f.Close()
		return scanEnv(out, name, bufio.NewScanner(f))
	}
	seen := map[string]bool{".": true}
	todo := []string{"."}
	for len(todo) > 0 {
		current := todo[len(todo)-1]
		todo = todo[:len(todo)-1]
		entries, err := fs.ReadDir(root, current)
		if err != nil {
			return nil, fmt.Errorf("cannot list .env* in %s: %w", current, err)
		}
		for _, e := range entries {
			dotenv := strings.HasPrefix(e.Name(), ".env")
			if skipEnvDir(e.Name()) || (!e.IsDir() && e.Type()&fs.ModeSymlink == 0 && !dotenv) {
				continue
			}
			name := path.Join(current, e.Name())
			target, mode := name, e.Type()
			if mode&fs.ModeSymlink != 0 {
				target, err = envLink(root, dir, name)
				if err != nil {
					if !dotenv {
						continue
					}
					return nil, fmt.Errorf("cannot verify symlink %s: %w", name, err)
				}
				info, err := fs.Stat(root, target)
				if err != nil {
					if !dotenv {
						continue
					}
					return nil, fmt.Errorf("cannot verify symlink %s: %w", name, err)
				}
				mode = info.Mode()
			}
			if mode.IsDir() {
				if !skipEnvDir(path.Base(target)) && !seen[target] {
					if len(seen) >= 5000 {
						return nil, fmt.Errorf("cannot verify .env* at %s: limit of 5000 directories exceeded", name)
					}
					seen[target] = true
					todo = append(todo, target)
				}
				continue
			}
			if !dotenv {
				continue
			}
			delete(pending, name)
			if err := read(name, target, mode); err != nil {
				return nil, err
			}
		}
	}
	for name := range pending {
		target := name
		if dir != "" {
			resolved, err := envLink(root, dir, name)
			if errors.Is(err, fs.ErrNotExist) {
				continue
			}
			if err != nil {
				return nil, fmt.Errorf("cannot verify %s: %w", name, err)
			}
			target = resolved
		}
		info, err := fs.Stat(root, target)
		if errors.Is(err, fs.ErrNotExist) {
			continue
		}
		if err != nil {
			return nil, fmt.Errorf("cannot verify %s: %w", name, err)
		}
		if err := read(name, target, info.Mode()); err != nil {
			return nil, err
		}
	}
	return out, nil
}

// Accept literal dotenv assignments, never execute or expand shell syntax.
func scanEnv(out EnvFiles, name string, s *bufio.Scanner) error {
	s.Buffer(nil, 1<<20)
	line := 0
	for s.Scan() {
		line++
		raw := strings.TrimLeftFunc(strings.TrimPrefix(s.Text(), "\ufeff"), unicode.IsSpace)
		if raw == "" || strings.HasPrefix(raw, "#") {
			continue
		}
		if strings.HasPrefix(raw, "export ") || strings.HasPrefix(raw, "export\t") {
			raw = strings.TrimLeftFunc(raw[6:], unicode.IsSpace)
		}
		key, v, ok := strings.Cut(raw, "=")
		if !ok {
			continue
		}
		key = strings.TrimSpace(key)
		invalid := fmt.Errorf("cannot verify %s line %d", name, line)
		if key == "" || strings.ContainsAny(key, " \t'\"") {
			return invalid
		}
		value := strings.TrimSpace(v)
		if len(value) > 0 && (value[0] == '\'' || value[0] == '"') {
			// Keep trailing spaces inside a multiline value.
			value, ok = quotedEnv(strings.TrimLeftFunc(v, unicode.IsSpace), func() (string, bool) {
				if !s.Scan() {
					return "", false
				}
				line++
				return s.Text(), true
			})
			if !ok {
				return invalid
			}
		} else {
			space := false
			for i, r := range v {
				if r == '#' && space {
					value = strings.TrimSpace(v[:i])
					break
				}
				space = unicode.IsSpace(r)
			}
		}
		out[key] = append(out[key], assignment{name, value, false})
	}
	if err := s.Err(); err != nil {
		return fmt.Errorf("cannot read %s line %d: %w", name, line+1, err)
	}
	return nil
}

func quotedEnv(raw string, next func() (string, bool)) (string, bool) {
	quote, raw := raw[0], raw[1:]
	var value strings.Builder
	for {
		for i := 0; i < len(raw); i++ {
			c := raw[i]
			if c == quote {
				tail := strings.TrimSpace(raw[i+1:])
				return value.String(), tail == "" || strings.HasPrefix(tail, "#")
			}
			if quote == '"' && c == '\\' && i+1 < len(raw) {
				switch raw[i+1] {
				case '"', '\\':
					i++
					c = raw[i]
				case 'n':
					i++
					c = '\n'
				}
			}
			value.WriteByte(c)
		}
		var ok bool
		raw, ok = next()
		if !ok {
			return "", false
		}
		value.WriteByte('\n')
	}
}

// LiveProvider checks the entire provider table, independent of declared variables.
func LiveProvider(table Table, value string) (Provider, bool) {
	for _, p := range table {
		if p.LiveRe != nil && p.LiveRe.MatchString(value) {
			return p, true
		}
	}
	return Provider{}, false
}

func (rec EnvRecord) values(key string, files EnvFiles) []assignment {
	var values []assignment
	for _, id := range slices.Sorted(maps.Keys(rec)) {
		if v, ok := rec[id][key]; ok {
			values = append(values, assignment{id, v, true})
		}
	}
	return append(values, files[key]...)
}

// Each backend has its own launch environment. Under process precedence
// a missing variable on one backend can still be supplied by a file.
func (rec EnvRecord) effective(key string, files EnvFiles, c *config.CrawlConfig) []assignment {
	order := c.EnvFiles
	if order == nil {
		order = config.DefaultCrawlEnvFiles()
	}
	var winner assignment
	for _, name := range order {
		for _, a := range files[key] {
			if a.source == name {
				winner = a
			}
		}
	}
	if winner.source != "" && c.EnvPrecedence != "process" {
		return []assignment{winner}
	}
	values := rec.values(key, nil)
	if winner.source != "" && (len(values) < len(rec) || len(rec) == 0) {
		values = append(values, winner)
	}
	return values
}

func liveRefusal(key, source, prefix string) Result {
	return fail("B4", fmt.Sprintf("%s in %s is a live key (%s…)", key, source, prefix))
}

func B4(names []string, table Table, record EnvRecord, files EnvFiles) Result {
	return checkCredentials(&config.CrawlConfig{Providers: names}, table, record, files, nil)
}

func checkCredentials(c *config.CrawlConfig, table Table, record EnvRecord, files EnvFiles, evidence map[string]string) Result {
	for _, id := range slices.Sorted(maps.Keys(record)) {
		env := record[id]
		for _, key := range slices.Sorted(maps.Keys(env)) {
			value := env[key]
			if strings.HasPrefix(value, "\x00") {
				_, verdict, _ := strings.Cut(value[1:], "\x00")
				if prefix, ok := strings.CutPrefix(verdict, "live\x00"); ok {
					return liveRefusal(key, id, mocks.LiveKeyPrefix(prefix))
				}
			} else if _, ok := LiveProvider(table, value); ok {
				return liveRefusal(key, id, mocks.LiveKeyPrefix(value))
			}
		}
	}
	// Check listed files in load order, then all other files by name.
	order := c.EnvFiles
	if order == nil {
		order = config.DefaultCrawlEnvFiles()
	}
	type finding struct{ key, prefix string }
	hits := map[string]finding{}
	for _, key := range slices.Sorted(maps.Keys(files)) {
		for _, a := range files[key] {
			if _, seen := hits[a.source]; seen {
				continue
			}
			if _, ok := LiveProvider(table, a.value); ok {
				hits[a.source] = finding{key, mocks.LiveKeyPrefix(a.value)}
			}
		}
	}
	if len(hits) > 0 {
		for _, name := range append(slices.Clone(order), slices.Sorted(maps.Keys(hits))...) {
			if h, ok := hits[name]; ok {
				return liveRefusal(h.key, name, h.prefix)
			}
		}
	}
	var reasons, sources []string
	for _, name := range c.Providers {
		p := table[name]
		var found, test, token bool
		for _, key := range p.CredentialVars {
			for _, a := range record.values(key, files) {
				if !a.launch && (strings.HasSuffix(a.source, ".example") || strings.HasSuffix(a.source, ".sample")) {
					continue
				}
				found = true
				class := p.Classify(a.value)
				if a.launch && strings.HasPrefix(a.value, "\x00") {
					class = Unknown
					if rest, ok := strings.CutPrefix(a.value, "\x00"+name+"\x00"); ok {
						verdict, _, _ := strings.Cut(rest, "\x00")
						class = Class(verdict)
					}
				}
				switch class {
				case Test:
					test = true
				case MockToken:
					token = true
				case Live:
					return liveRefusal(key, a.source, mocks.LiveKeyPrefix(a.value))
				default:
					safe := "a documented test credential"
					if name == "postmark" {
						safe = "POSTMARK_API_TEST"
					}
					reasons = append(reasons, key+" is not "+safe+" or the mock's token")
					sources = append(sources, a.source)
				}
			}
		}
		if evidence != nil {
			var used []string
			if test {
				used = append(used, "a documented test credential")
			}
			if token {
				used = append(used, "the mock's configured token")
			}
			evidence[name] = strings.Join(used, " and ")
		}
		if !found {
			reasons = append(reasons, "no credential verified for "+name)
		}
	}
	if len(reasons) > 0 {
		r := unverified("B4", strings.Join(reasons, "\n"))
		r.Evidence = strings.Join(sources, ", ")
		return r
	}
	return pass("B4", "declared credentials checked in launch records and .env*")
}

func mockOrigin(raw string) string {
	u, err := url.Parse(raw)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Hostname() == "" || u.User != nil || strings.ContainsAny(raw, "?#") || (u.EscapedPath() != "" && u.EscapedPath() != "/") {
		return ""
	}
	port := u.Port()
	if port == "" {
		if strings.HasSuffix(u.Host, ":") {
			return ""
		}
		port = "80"
		if u.Scheme == "https" {
			port = "443"
		}
	}
	return u.Scheme + "://" + net.JoinHostPort(strings.ToLower(u.Hostname()), port)
}

// B5 checks effective application settings on each backend.
// An injected URL cannot demonstrate that the application uses it.
func B5(c *config.CrawlConfig, table Table, mockURL func(string) string, record EnvRecord, files EnvFiles) Result {
	var missing, failures, sources []string
	for _, name := range c.Providers {
		expected := mockOrigin(mockURL(name))
		injected := "AGNT_MOCK_" + strings.ToUpper(name) + "_URL"
		check := func(key string, a assignment) {
			sources = append(sources, key+" from "+a.source)
			if expected != "" && mockOrigin(a.value) != expected {
				failures = append(failures, key+" is overridden in "+a.source)
			}
		}
		for _, a := range record.effective(injected, files, c) {
			check(injected, a)
		}
		found := false
		for _, key := range table[name].BaseURLVars {
			if strings.HasPrefix(key, "AGNT_MOCK_") && strings.HasSuffix(key, "_URL") {
				continue
			}
			for _, a := range record.effective(key, files, c) {
				found = true
				check(key, a)
			}
		}
		for _, id := range slices.Sorted(maps.Keys(record)) {
			backend := EnvRecord{id: record[id]}
			has := func(keys []string) bool {
				for _, key := range keys {
					if len(backend.effective(key, files, c)) > 0 {
						return true
					}
				}
				return false
			}
			if has(table[name].CredentialVars) && !has(table[name].BaseURLVars) && len(backend.effective(injected, files, c)) == 0 {
				missing = append(missing, fmt.Sprintf("backend %s has credentials for %s but no base URL", id, name))
			}
		}
		if !found {
			missing = append(missing, fmt.Sprintf("declare base-url-env for %s: the variable your app reads its %s base URL from", name, name))
		} else if expected == "" {
			missing = append(missing, "no verified mock URL for "+name)
		}
	}
	if len(failures) > 0 {
		return fail("B5", strings.Join(append(failures, missing...), "\n"))
	}
	if len(missing) > 0 {
		return unverified("B5", strings.Join(missing, "\n"))
	}
	return pass("B5", "declared providers point at mocks "+strings.Join(sources, ", "))
}

func B6(c *config.CrawlConfig, record EnvRecord, files EnvFiles, issuerURL string) Result {
	if c.NoSignIn {
		return pass("B6", "no sign-in declared")
	}
	for _, id := range slices.Sorted(maps.Keys(record)) {
		if len((EnvRecord{id: record[id]}).effective(c.IssuerEnv, files, c)) == 0 {
			return unverified("B6", c.IssuerEnv+" is missing on backend "+id)
		}
	}
	values := record.effective(c.IssuerEnv, files, c)
	if issuerURL == "" || len(values) == 0 {
		return unverified("B6", c.IssuerEnv+" cannot be verified against dev-oidc")
	}
	var failures, sources []string
	for _, a := range values {
		sources = append(sources, a.source)
		if a.value != issuerURL {
			origin := "unknown"
			if u, err := url.Parse(a.value); err == nil && u.Host != "" {
				origin = u.Scheme + "://" + u.Host
			}
			failures = append(failures, c.IssuerEnv+" is "+origin+", not dev-oidc (source "+a.source+")")
		}
	}
	if len(failures) > 0 {
		return fail("B6", strings.Join(failures, "\n"))
	}
	return pass("B6", c.IssuerEnv+" matches dev-oidc from "+strings.Join(sources, ", "))
}
