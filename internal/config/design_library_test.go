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
		`exclusive "a" ""`:  "nonempty",
		`exclusive " " "b"`: "nonempty",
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
