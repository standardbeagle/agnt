// Package progresume is agnt's side of OSC 7577, the sequence in which a
// program tells its terminal which command brings it back.
package progresume

import (
	"os"
	"strings"
)

// TokenEnv names the variable in which a terminal hands a program the secret it
// signs its resume reports with. Its presence is also the only sign that the
// terminal reads them.
const TokenEnv = "OSC7577_TOKEN"

// TakeToken returns the terminal's token and removes it from this process's
// environment, so that no program started from here on inherits it: whoever has
// it can name the command the terminal offers to run. Never log the value.
func TakeToken() string {
	token := os.Getenv(TokenEnv)
	_ = os.Unsetenv(TokenEnv)
	return token
}

// DropToken returns env without the token, for an environment that did not come
// from this process (one a client sent).
func DropToken(env []string) []string {
	out := make([]string, 0, len(env))
	for _, kv := range env {
		if !strings.HasPrefix(kv, TokenEnv+"=") {
			out = append(out, kv)
		}
	}
	return out
}
