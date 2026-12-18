package config

import (
	"fmt"
	"io/fs"
	"net/url"
	"os"
	"path"
	"slices"
	"strings"

	"github.com/sblinch/kdl-go/document"
)

// CrawlConfig declares a disposable, isolated environment when breakable is true.
// Canaries accept a path or "GET /path", with optional method="GET". The loader retains just the path.
//
//	crawl {
//	    breakable true
//	    providers "stripe" "postmark"
//	    issuer-env "OIDC_ISSUER" // or no-sign-in true
//	    env-precedence "file" // default, or "process"
//	    api-origins "http://127.0.0.1:4000"
//	    canaries {
//	        stripe "/api/products"
//	        postmark "/api/mail/templates"
//	    }
//	    credentials {
//	        stripe "STRIPE_SECRET_KEY" "STRIPE_API_KEY"
//	    }
//	    base-url-env {
//	        stripe "STRIPE_API_BASE"
//	    }
//	    models "models" // project-relative
//	    statewalk "statewalk"
//	    adapters "redux" "xstate"
//	    seeds "seed-cart" // declared scripts
//	    seed-timeout 60 // 1–600 seconds
//	    persona-check "/api/me" // required for breakable sign-in
//	    persona-login-click "Sign in"
//	    max-dom-only 0.5 // optional CI threshold
//	    tlc // optional CI model check
//	    reset "db-reset" // declared script, required when breakable
//	}
type CrawlConfig struct {
	Models            string              `kdl:"models"`
	Statewalk         string              `kdl:"statewalk"`
	Adapters          []string            `kdl:"adapters"`
	Seeds             []string            `kdl:"seeds"`
	SeedTimeout       int                 `kdl:"seed-timeout"`
	PersonaCheck      string              `kdl:"persona-check"`
	PersonaLoginClick string              `kdl:"persona-login-click"`
	MaxDOMOnly        *float64            `kdl:"max-dom-only"`
	TLC               crawlFlag           `kdl:"tlc"`
	StaticAssets      string              `kdl:"static-assets"`
	Breakable         bool                `kdl:"breakable"`
	Providers         []string            `kdl:"providers"`
	IssuerEnv         string              `kdl:"issuer-env"`
	NoSignIn          bool                `kdl:"no-sign-in"`
	EnvFiles          []string            `kdl:"env-files"`
	CanaryTimeout     int                 `kdl:"canary-timeout"`
	EnvPrecedence     string              `kdl:"env-precedence"`
	APIOrigins        []string            `kdl:"api-origins"`
	Canaries          Canaries            `kdl:"canaries"`
	Credentials       map[string][]string `kdl:"credentials"`
	BaseURLEnv        map[string][]string `kdl:"base-url-env"`
	Reset             string              `kdl:"reset"`
}

const DefaultCanaryTimeout = 30
const MaxCanaryTimeout = 600

func DefaultCrawlEnvFiles() []string {
	return []string{".env", ".env.local", ".env.development", ".env.development.local"}
}

// CrawlProviders is pinned to mocks.Names by crawlsafe's tests. Importing
// mocks here would introduce a cycle through the proxy.
func CrawlProviders() []string {
	return []string{"adyen", "braintree", "mailgun", "mollie", "paddle", "paypal", "postmark", "resend", "sendgrid", "ses", "square", "stripe", "twilio"}
}

// Canaries retains GET paths by provider. A scalar map decoder rejects
// the method property before the loader can validate it.
type Canaries map[string]string

func (paths *Canaries) UnmarshalKDL(node *document.Node) error {
	if node.Properties.Len() != 0 || len(node.Arguments) != 0 {
		return fmt.Errorf("crawl.canaries requires provider entries")
	}
	*paths = Canaries{}
	for _, n := range node.Children {
		name := nodeName(n)
		method, has := n.Properties.Get("method")
		if len(n.Arguments) != 1 || len(n.Children) > 0 || n.Properties.Len() > 1 || n.Properties.Len() == 1 && (!has || method.Value != "GET") {
			return fmt.Errorf("crawl.canaries.%s requires one path and only GET", name)
		}
		if _, duplicate := (*paths)[name]; duplicate {
			return fmt.Errorf("duplicate crawl.canaries.%s", name)
		}
		path := strings.TrimPrefix(n.Arguments[0].ValueString(), "GET ")
		if !strings.HasPrefix(path, "/") || strings.HasPrefix(path, "//") || strings.ContainsAny(path, "\\\r\n") {
			return fmt.Errorf("crawl.canaries.%s requires GET and a path starting with /", name)
		}
		(*paths)[name] = path
	}
	return nil
}

func validateCrawl(cfg *AgntConfig, names []string) error {
	c := cfg.Crawl
	if c == nil {
		return nil
	}
	switch c.StaticAssets {
	case "":
		c.StaticAssets = "on"
	case "on", "off":
	default:
		return fmt.Errorf("crawl.static-assets must be on or off")
	}
	for _, name := range c.Providers {
		if !slices.Contains(names, name) {
			return fmt.Errorf("crawl.providers: unknown mock %q", name)
		}
		if c.Breakable && c.Canaries[name] == "" {
			return fmt.Errorf("crawl.canaries.%s is required when breakable", name)
		}
	}
	if c.NoSignIn && c.IssuerEnv != "" || c.Breakable && !c.NoSignIn && strings.TrimSpace(c.IssuerEnv) == "" {
		return fmt.Errorf("crawl: choose exactly one of issuer-env and no-sign-in when breakable, never both")
	}
	if err := validateModels(cfg); err != nil {
		return err
	}
	if c.CanaryTimeout == 0 {
		c.CanaryTimeout = DefaultCanaryTimeout
	}
	if c.EnvFiles == nil {
		c.EnvFiles = DefaultCrawlEnvFiles()
	}
	seen := map[string]bool{}
	for _, file := range c.EnvFiles {
		if !fs.ValidPath(file) || strings.ContainsAny(file, "\\:*?[]\x00\r\n") || !strings.HasPrefix(path.Base(file), ".env") || seen[file] {
			return fmt.Errorf("crawl.env-files requires distinct project-relative .env filenames")
		}
		seen[file] = true
	}
	switch c.EnvPrecedence {
	case "":
		c.EnvPrecedence = "file"
	case "file", "process":
	default:
		return fmt.Errorf("crawl.env-precedence must be file or process")
	}
	for _, raw := range c.APIOrigins {
		u, err := url.Parse(raw)
		if err != nil || u.Scheme != "http" && u.Scheme != "https" || u.Hostname() == "" || u.User != nil || u.Path != "" || strings.ContainsAny(raw, "?#") || strings.HasSuffix(u.Host, ":") {
			return fmt.Errorf("crawl.api-origins requires an absolute HTTP(S) origin without a path")
		}
	}
	for name := range c.Canaries {
		if !slices.Contains(c.Providers, name) {
			return fmt.Errorf("crawl.canaries.%s must be listed in providers", name)
		}
	}
	if c.Breakable && c.Reset == "" || c.Reset != "" && cfg.Scripts[c.Reset] == nil {
		return fmt.Errorf("crawl.reset must name a declared script")
	}
	for field, overrides := range map[string]map[string][]string{"credentials": c.Credentials, "base-url-env": c.BaseURLEnv} {
		for name, vars := range overrides {
			if !slices.Contains(names, name) {
				return fmt.Errorf("crawl.%s: unknown mock %q", field, name)
			}
			if len(vars) == 0 || slices.Contains(vars, "") {
				return fmt.Errorf("crawl.%s.%s needs variable names", field, name)
			}
		}
	}
	return nil
}

// A bare tlc node opts in. The ordinary KDL bool decoder needs an argument.
type crawlFlag bool

func (f *crawlFlag) UnmarshalKDL(n *document.Node) error {
	if len(n.Arguments) != 0 || n.Properties.Len() != 0 || len(n.Children) != 0 {
		return fmt.Errorf("crawl.tlc takes no arguments")
	}
	*f = true
	return nil
}

// Check the original node before trusting KDL's scalar coercions.
func checkModelNode(n *document.Node, seen map[string]bool) error {
	name := nodeName(n)
	switch name {
	case "models", "statewalk", "adapters", "seeds", "seed-timeout", "persona-check", "persona-login-click", "max-dom-only", "tlc":
	default:
		return nil
	}
	if seen[name] || len(n.Children) > 0 || n.Properties.Len() != 0 {
		return fmt.Errorf("invalid or duplicate crawl.%s", name)
	}
	seen[name] = true
	if name == "tlc" {
		return nil
	}
	if len(n.Arguments) == 0 || len(n.Arguments) > 1 && name != "adapters" && name != "seeds" {
		return fmt.Errorf("invalid number of arguments for crawl.%s", name)
	}
	for _, a := range n.Arguments {
		switch name {
		case "seed-timeout": // checkTypedIntNodes checks the range and type.
		case "max-dom-only":
			switch a.Value.(type) {
			case int, int64, float64:
			default:
				return fmt.Errorf("crawl.max-dom-only must be numeric")
			}
		default:
			if v, ok := a.Value.(string); !ok || strings.TrimSpace(v) == "" {
				return fmt.Errorf("crawl.%s requires nonempty strings", name)
			}
		}
	}
	return nil
}

func validateModels(cfg *AgntConfig) error {
	c := cfg.Crawl
	if c.Models == "" {
		c.Models = "models"
	}
	if !fs.ValidPath(c.Models) || strings.ContainsAny(c.Models, "\\:\x00\r\n") {
		return fmt.Errorf("crawl.models must stay inside the project")
	}
	if c.Statewalk == "" {
		c.Statewalk = "statewalk"
	}
	if c.SeedTimeout == 0 {
		c.SeedTimeout = 60
	}
	for _, a := range c.Adapters {
		if a != "redux" && a != "xstate" {
			return fmt.Errorf("crawl.adapters: unknown adapter %q", a)
		}
	}
	for _, s := range c.Seeds {
		if cfg.Scripts[s] == nil {
			return fmt.Errorf("crawl.seeds: %q must name a declared script", s)
		}
	}
	if c.MaxDOMOnly != nil && !(*c.MaxDOMOnly >= 0 && *c.MaxDOMOnly <= 1) {
		return fmt.Errorf("crawl.max-dom-only must be between 0 and 1")
	}
	if c.PersonaCheck != "" || c.Breakable && !c.NoSignIn {
		p := c.PersonaCheck
		if _, err := url.ParseRequestURI(p); err != nil || !strings.HasPrefix(p, "/") || strings.HasPrefix(p, "//") || strings.ContainsAny(p, "\\#\r\n") {
			return fmt.Errorf("crawl.persona-check requires a same-origin GET path starting with /")
		}
	}
	return nil
}

// Resolve existing links when the project root is known. The driver must also
// open files beneath the root at use time, since links can change after approval.
func parseProjectConfig(dir string, data []byte) (*AgntConfig, error) {
	cfg, err := ParseAgntConfig(string(data))
	if err != nil || cfg.Crawl == nil {
		return cfg, err
	}
	root, err := os.OpenRoot(dir)
	if err != nil {
		return nil, fmt.Errorf("crawl.models: %w", err)
	}
	defer root.Close()
	info, err := root.Stat(cfg.Crawl.Models)
	if err != nil && !os.IsNotExist(err) {
		return nil, fmt.Errorf("crawl.models: %w", err)
	}
	if err == nil && !info.IsDir() {
		return nil, fmt.Errorf("crawl.models: %q is not a directory", cfg.Crawl.Models)
	}
	return cfg, nil
}
