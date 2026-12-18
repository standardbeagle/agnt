package crawlmodel

import (
	"os/exec"
	"path/filepath"
	"testing"

	"github.com/standardbeagle/agnt/internal/config"
	"github.com/standardbeagle/agnt/internal/mocks"
	"github.com/standardbeagle/agnt/internal/statewalk"
)

func TestCheckoutBindings(t *testing.T) {
	exe, err := exec.LookPath("statewalk")
	if err != nil {
		t.Skip("checkout bindings require statewalk on PATH:", err)
	}
	base := filepath.Join("..", "..", "testdata", "webapps", "crawl", "models", "checkout")
	c, err := statewalk.Contract(t.Context(), exe, base+".kdl")
	if err != nil {
		t.Fatal(err)
	}
	set, err := mocks.Open(mocks.Options{NoListen: true, Services: []mocks.ServiceConfig{{Name: "stripe"}, {Name: "postmark"}}})
	if err != nil {
		t.Fatal(err)
	}
	defer set.Close()
	cfg := config.CrawlConfig{Providers: set.Services(), Seeds: []string{"crawl-seed"}}
	_, problems := Load(base+".agnt.json", c, LoadEnv{Crawl: cfg, Scripts: cfg.Seeds, Services: set.Services(), Personas: []string{"member", "admin"}, Outbox: true, KnownMock: set.KnownOperation})
	for _, p := range problems {
		t.Errorf("%s: %s", p.Path, p.Message)
	}
}
