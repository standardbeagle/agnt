package config

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

const crawlExample = `scripts {
 db-reset {
  run "reset"
 }
}
crawl {
 breakable true
 providers "stripe" "postmark"
 issuer-env "OIDC_ISSUER"
 persona-check "/api/me"
 api-origins "http://127.0.0.1:4000"
 canaries {
  stripe "GET /products"
  postmark "/mail"
 }
 credentials {
  stripe "ONE" "TWO"
 }
 base-url-env {
  stripe "BASE"
 }
 reset "db-reset"
}`

func TestCrawlConfig(t *testing.T) {
	c, e := ParseAgntConfig(crawlExample)
	if e != nil {
		t.Fatal(e)
	}
	v := c.Crawl
	if v == nil || !v.Breakable || v.EnvPrecedence != "file" || v.Canaries["stripe"] != "/products" || v.Canaries["postmark"] != "/mail" || strings.Join(v.Credentials["stripe"], ",") != "ONE,TWO" || strings.Join(v.BaseURLEnv["stripe"], ",") != "BASE" {
		t.Fatalf("%+v", v)
	}
	for _, tc := range [][3]string{
		{"providers \"stripe\"", "providers \"bad\"", "providers"},
		{"postmark \"/mail\"", "", "canaries.postmark"},
		{"issuer-env \"OIDC_ISSUER\"", "", "issuer-env"},
		{"issuer-env", "no-sign-in true\n issuer-env", "no-sign-in"},
		{"breakable true", "env-precedence \"bad\"", "env-precedence"},
		{"http://127.0.0.1:4000", "https://host/path", "api-origins"},
		{"http://127.0.0.1:4000", "//host", "api-origins"},
		{"http://127.0.0.1:4000", "ftp://host", "api-origins"},
		{"stripe \"GET", "resend \"GET", "canaries"},
		{"/mail", "mail", "canaries"},
		{"reset \"db-reset\"", "", "reset"},
		{"reset \"db-reset\"", "reset \"unknown\"", "reset"},
		{"stripe \"ONE", "bad \"ONE", "credentials"},
		{"stripe \"BASE", "bad \"BASE", "base-url-env"},
	} {
		_, e := ParseAgntConfig(strings.Replace(crawlExample, tc[0], tc[1], 1))
		if e == nil || !strings.Contains(e.Error(), tc[2]) {
			t.Errorf("%v: %v", tc, e)
		}
	}
}

func TestCrawlSafety_RefusesMutatingCanary(t *testing.T) {
	for _, s := range []string{`"POST /products"`, `"/products" method="DELETE"`} {
		_, e := ParseAgntConfig(strings.Replace(crawlExample, `"GET /products"`, s, 1))
		if e == nil || !strings.Contains(e.Error(), "canaries") {
			t.Errorf("%s: %v", s, e)
		}
	}
}

func TestCrawlCanaryMethod(t *testing.T) {
	data := strings.Replace(crawlExample, `"GET /products"`, `"/products" method="GET"`, 1)
	data = strings.Replace(data, `issuer-env "OIDC_ISSUER"`, "no-sign-in true\n env-precedence \"process\"", 1)
	c, err := ParseAgntConfig(data)
	if err != nil || c.Crawl.Canaries["stripe"] != "/products" || !c.Crawl.NoSignIn || c.Crawl.EnvPrecedence != "process" {
		t.Fatal(c, err)
	}
}

func TestCrawlEnvFilesAndCanaryTimeout(t *testing.T) {
	parse := func(setting string) (*AgntConfig, error) {
		return ParseAgntConfig(strings.Replace(crawlExample, "breakable true", "breakable true\n "+setting, 1))
	}
	cfg, err := parse("")
	if err != nil || cfg.Crawl.CanaryTimeout != 30 || strings.Join(cfg.Crawl.EnvFiles, ",") != ".env,.env.local,.env.development,.env.development.local" {
		t.Fatal(cfg, err)
	}
	cfg, err = parse("env-files \".env.dev\" \"app/.env\"\n canary-timeout 600")
	if err != nil || cfg.Crawl.CanaryTimeout != 600 || strings.Join(cfg.Crawl.EnvFiles, ",") != ".env.dev,app/.env" {
		t.Fatal(cfg, err)
	}
	for _, setting := range []string{`env-files`, `env-files "../.env"`, `env-files ".env" ".env"`, `env-files "config"`, `env-files ".env*"`, `canary-timeout 0`, `canary-timeout 601`, `canary-timeout 1.5`, `canary-timeout "30"`} {
		if _, err := parse(setting); err == nil {
			t.Errorf("accepted %s", setting)
		}
	}
}

func TestCrawlConfig_StaticAssetsOnOffValidation(t *testing.T) {
	for input, want := range map[string]string{"": "on", `static-assets ""`: "on", `static-assets "on"`: "on", `static-assets "off"`: "off"} {
		cfg, err := ParseAgntConfig("crawl {\n breakable false\n" + input + "\n}")
		if err != nil || cfg.Crawl == nil || cfg.Crawl.StaticAssets != want {
			t.Fatalf("%q: want %s, got %+v, %v", input, want, cfg, err)
		}
	}
	_, err := ParseAgntConfig("crawl {\n static-assets \"yes\"\n}")
	if err == nil || !strings.Contains(err.Error(), "crawl.static-assets must be on or off") {
		t.Fatalf("unexpected error %v", err)
	}
}

func TestCrawlModels(t *testing.T) {
	parse := func(extra string) (*CrawlConfig, error) {
		cfg, err := ParseAgntConfig(strings.Replace(crawlExample, "breakable true", "breakable true\n "+extra, 1))
		if err != nil {
			return nil, err
		}
		return cfg.Crawl, nil
	}
	c, err := parse("")
	if err != nil || c.Models != "models" || c.Statewalk != "statewalk" || c.SeedTimeout != 60 || c.MaxDOMOnly != nil || c.TLC {
		t.Fatal(c, err)
	}
	c, err = parse(`models "test/models"
 statewalk "bin/walk"
 adapters "redux" "xstate"
 seeds "db-reset"
 seed-timeout 600
 persona-login-click "Sign in"
 max-dom-only 0.5
 tlc`)
	if err != nil || c.Models != "test/models" || c.Statewalk != "bin/walk" || c.SeedTimeout != 600 || c.MaxDOMOnly == nil || *c.MaxDOMOnly != 0.5 || !c.TLC || c.PersonaCheck != "/api/me" || c.PersonaLoginClick != "Sign in" || strings.Join(c.Adapters, ",") != "redux,xstate" || strings.Join(c.Seeds, ",") != "db-reset" {
		t.Fatal(c, err)
	}
	for _, bad := range []string{`models "../oops"`, `models "/tmp"`, `statewalk ""`, `adapters "other"`, `seeds "unknown"`, `seed-timeout 0`, `seed-timeout 601`, `seed-timeout 1.5`, `max-dom-only -0.1`, `max-dom-only 1.1`, `max-dom-only "bad"`, `persona-login-click ""`, `tlc true`} {
		if _, err := parse(bad); err == nil || !strings.Contains(err.Error(), strings.Fields(bad)[0]) {
			t.Errorf("%s: %v", bad, err)
		}
	}
	for _, p := range []string{"", `persona-check "//other"`, `persona-check "POST /me"`} {
		if _, err := ParseAgntConfig(strings.Replace(crawlExample, `persona-check "/api/me"`, p, 1)); err == nil || !strings.Contains(err.Error(), "persona-check") {
			t.Errorf("%s: %v", p, err)
		}
	}
	noLogin := strings.Replace(crawlExample, `persona-check "/api/me"`, "", 1)
	if _, err := ParseAgntConfig(strings.Replace(noLogin, `issuer-env "OIDC_ISSUER"`, "no-sign-in true", 1)); err != nil {
		t.Fatal(err)
	}
}

func TestCrawlModelsStayInProject(t *testing.T) {
	t.Setenv("XDG_STATE_HOME", t.TempDir())
	dir := t.TempDir()
	path := filepath.Join(dir, AgntConfigFileName)
	if err := os.WriteFile(path, []byte(crawlExample), 0600); err != nil {
		t.Fatal(err)
	}
	if _, err := LoadAgntConfigFile(path); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(t.TempDir(), filepath.Join(dir, "models")); err != nil {
		t.Skipf("symlink unavailable: %v", err)
	}
	if _, err := LoadAgntConfigFile(path); err == nil || !strings.Contains(err.Error(), "crawl.models") {
		t.Fatal("accepted escaping symlink", err)
	}
	if err := SetProjectAllowed(dir, true); err != nil {
		t.Fatal(err)
	}
	if _, err := LoadAllowedConfig(dir); err == nil || !strings.Contains(err.Error(), "crawl.models") {
		t.Fatal("approved escaping symlink", err)
	}
}
