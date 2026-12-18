package coverage

import (
	"crypto/sha256"
	"fmt"
	"strings"
)

var escapeAtom = strings.NewReplacer("%", "%25", "|", "%7C", ",", "%2C", "=", "%3D", ":", "%3A")

func atom(value string, limit int) string {
	encoded := escapeAtom.Replace(value)
	if len(encoded) <= limit {
		return encoded
	}
	sum := sha256.Sum256([]byte(encoded))
	return fmt.Sprintf("h:%x", sum[:4])
}

// TargetKey encodes a normalized route and a model capture in v1 format.
// Reserve 160 bytes each for persona and fixture to keep the key under 600.
func TargetKey(route, persona, fixture, ui string) string {
	return "v1|" + atom(route, 200) + "|p=" + atom(persona, 160) + "|w=l|d=@seed:" + atom(fixture, 160) + "|u=" + atom(ui, 40) + "|q=-|e=-"
}
