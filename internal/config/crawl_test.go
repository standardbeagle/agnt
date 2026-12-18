package config

import (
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
