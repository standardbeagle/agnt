package progresume

import (
	"os"
	"slices"
	"testing"
)

func TestTakeTokenRemovesItFromTheEnvironment(t *testing.T) {
	t.Setenv(TokenEnv, "dummy-token-replace-me")
	if got := TakeToken(); got != "dummy-token-replace-me" {
		t.Fatal("TakeToken did not return the terminal's token")
	}
	if _, set := os.LookupEnv(TokenEnv); set {
		t.Fatal("the token is still in the environment, where children inherit it")
	}
	if TakeToken() != "" {
		t.Fatal("a second TakeToken found a token")
	}
}

func TestDropToken(t *testing.T) {
	got := DropToken([]string{"A=1", TokenEnv + "=x", TokenEnv + "_OTHER=2", TokenEnv + "=y"})
	if want := []string{"A=1", TokenEnv + "_OTHER=2"}; !slices.Equal(got, want) {
		t.Fatalf("got %d entries, want %d", len(got), len(want))
	}
}
