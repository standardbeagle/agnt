package figmaexport

import (
	"embed"
	"encoding/json"
	"fmt"
	"strconv"
	"strings"
	"unicode/utf16"
)

//go:embed runner/*.js
var scripts embed.FS

func source(name string) string {
	b, err := scripts.ReadFile("runner/" + name + ".js")
	if err != nil {
		panic(err)
	}
	var s strings.Builder
	for _, line := range strings.Split(string(b), "\n") {
		line = strings.TrimSpace(line)
		if line != "" && !strings.HasPrefix(line, "//") {
			s.WriteString(line)
			s.WriteByte('\n')
		}
	}
	return s.String()
}

// JavaScript charCodeAt hashes UTF-16 units, including for text checks.
func checksum(s string) string {
	a, b := uint32(0xdeadbeef), uint32(0x41c6ce57)
	for _, c := range utf16.Encode([]rune(s)) {
		a = (a ^ uint32(c)) * 2654435761
		b = (b ^ uint32(c)) * 1597334677
	}
	a = (a^(a>>16))*2246822507 ^ (b^(b>>13))*3266489909
	b = (b^(b>>16))*2246822507 ^ (a^(a>>13))*3266489909
	return strconv.FormatUint(uint64(b&2097151)<<32|uint64(a), 16)
}

func ascii(v any) string {
	// Only validated JSON values and finite numbers reach script generation.
	// Marshal's \u003c escaping is needed: use_figma reformats a script that
	// holds a raw tag such as <svg, and the script then fails its checksum.
	b, err := json.Marshal(v)
	if err != nil {
		panic(err)
	}
	var s strings.Builder
	for _, c := range utf16.Encode([]rune(string(b))) {
		if c < 127 {
			s.WriteByte(byte(c))
		} else {
			fmt.Fprintf(&s, "\\u%04x", c)
		}
	}
	return s.String()
}

func assemble(kind string, p object) (string, string) {
	common := source("common")
	if kind == "discard" {
		common, _, _ = strings.Cut(common, "async function recover()")
	}
	body := "async function agntStep(figma){const P=" + ascii(p) + ";\n" + common + source(kind) + "}"
	sum := checksum(body)
	return body + "\n" + source("hash") + "const s=agntStep.toString(),h=sum(s);if(h!==\"" + sum + "\")throw Error(\"agnt: this script changed on the way to Figma. Ask agnt for the step again and send it exactly as given.\");\nreturn await agntStep(figma)", sum
}
