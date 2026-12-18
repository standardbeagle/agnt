package config

import (
	"reflect"
	"strings"
	"testing"
)

func TestDesignLibraryExclusive(t *testing.T) {
	cfg, err := ParseAgntConfig("design-library {\n exclusive \"sm\" \"lg\"\n exclusive \"a\" \"b\"\n}")
	if err != nil {
		t.Fatal(err)
	}
	if cfg.DesignLibrary == nil || !reflect.DeepEqual(cfg.DesignLibrary.Exclusive, [][]string{{"sm", "lg"}, {"a", "b"}}) || len(cfg.Warnings) > 0 {
		t.Fatalf("%+v %v", cfg.DesignLibrary, cfg.Warnings)
	}
	for input, want := range map[string]string{
		`exclusive "a" ""`:             "nonempty",
		`exclusive " " "b"`:            "nonempty",
		`exclusive " a" "b"`:           "whitespace",
		`exclusive "a " "b"`:           "whitespace",
		`exclusive "a b" "c"`:          "whitespace",
		`exclusive "a\tb" "c"`:         "whitespace",
		"exclusive \"a\\u{1b}\" \"b\"": "control",
		"exclusive \"a\u200b\" \"b\"":  "format",
		`exclusive 1 "a"`:              "nonempty",
		`exclusive "a" "b" k="c"`:      "expected exclusive",
		`exclusive "a" "b" {
 child
 }`: "expected exclusive",
		`exclusive`:         "distinct",
		`exclusive "a"`:     "distinct",
		`exclusive "b" "b"`: "distinct",
		`bad "a" "b"`:       "expected exclusive",
		`exclusive "sm" "lg"
 exclusive "lg" "xl"`: "overlap",
	} {
		_, err := ParseAgntConfig("design-library {\n " + input + "\n}")
		if err == nil || !strings.Contains(err.Error(), want) || want == "overlap" && (!strings.Contains(err.Error(), "sm") || !strings.Contains(err.Error(), "xl")) {
			t.Errorf("%s: %v", input, err)
		}
	}
}

func TestDesignLibraryExclusiveRepeatedBlocks(t *testing.T) {
	_, err := ParseAgntConfig(`design-library {
 exclusive "a" "b"
}
design-library {
 exclusive "b" "c"
}`)
	if err == nil || !strings.Contains(err.Error(), "overlap") {
		t.Fatalf("overlap across blocks: %v", err)
	}
}

func TestDesignLibraryRejectsArgumentsAndProperties(t *testing.T) {
	for _, suffix := range []string{`"unexpected"`, `prop="value"`} {
		if _, err := ParseAgntConfig("design-library " + suffix + " {\n exclusive \"a\" \"b\"\n}"); err == nil || !strings.Contains(err.Error(), "expects exclusive") {
			t.Errorf("%s: %v", suffix, err)
		}
	}
}

func TestDesignLibraryRenderStates(t *testing.T) {
	for _, value := range []string{"true", "false"} {
		cfg, err := ParseAgntConfig("design-library {\n render-states " + value + "\n exclusive \"sm\" \"lg\"\n}")
		if err != nil {
			t.Error(value, err)
			continue
		}
		if opt := cfg.DesignLibrary.RenderStates; opt == nil || *opt != strings.HasSuffix(value, "true") {
			t.Error(value, opt)
		}
	}
	for _, value := range []string{"", "1", `"true"`, "true false", "true\n render-states false"} {
		if _, err := ParseAgntConfig("design-library {\n render-states " + value + "\n}"); err == nil {
			t.Errorf("accepted %q", value)
		}
	}
}

func TestDesignLibraryRenderStatesInline(t *testing.T) {
	cfg, err := ParseAgntConfig(`design-library { render-states true; }`)
	if err != nil || cfg.DesignLibrary.RenderStates == nil || !*cfg.DesignLibrary.RenderStates {
		t.Fatal(err)
	}
}
