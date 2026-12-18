package statewalk

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"os/exec"
	"regexp"
	"strings"
)

const install = "install with dotnet tool install -g Statewalk or update with dotnet tool update -g Statewalk"

func Version(ctx context.Context, exe string) (VersionInfo, error) {
	var v VersionInfo
	if err := run(ctx, exe, &v, "--version"); err != nil {
		return v, fmt.Errorf("%w (%s)", err, install)
	}
	if v.Schema != "statewalk.version/1" {
		return v, fmt.Errorf("$.schema: expected statewalk.version/1, got %q (%s)", v.Schema, install)
	}
	return v, nil
}

// Only comparison to a fixed floor is needed. Compare digit strings against
// zero and one directly so arbitrarily large SemVer components still work.
const preID = `(?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*)`

var semver = regexp.MustCompile(`^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(-` + preID + `(?:\.` + preID + `)*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$`)

func CheckVersion(v VersionInfo) error {
	m := semver.FindStringSubmatch(v.Version)
	if len(m) == 0 || m[1] == "0" || m[1] == "1" && (m[2] == "0" || m[2] == "1" && m[3] == "0" && m[4] != "") || v.Protocol != 1 {
		return fmt.Errorf("need statewalk $.version >= 1.1.0 and $.protocol 1, got %q protocol %d (%s)", v.Version, v.Protocol, install)
	}
	return nil
}

func Contract(ctx context.Context, exe, modelPath string) (*ContractInfo, error) {
	var c ContractInfo
	if err := run(ctx, exe, &c, "contract", modelPath); err != nil {
		return nil, err
	}
	if c.Schema != "statewalk.contract/1" {
		return nil, fmt.Errorf("$.schema: expected statewalk.contract/1, got %q", c.Schema)
	}
	if c.Model == "" {
		return nil, fmt.Errorf("$.model: missing model name")
	}
	return &c, nil
}

func run(ctx context.Context, exe string, dst any, args ...string) error {
	cmd := exec.CommandContext(ctx, exe, append(args, "--json")...)
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	out, err := cmd.Output()
	if err != nil {
		var e struct {
			Schema, Message string
			Problems        []string
		}
		if json.Unmarshal(out, &e) == nil && e.Schema == "statewalk.error/1" {
			err = fmt.Errorf("%w: %s %s", err, e.Message, strings.Join(e.Problems, "; "))
		}
	} else {
		err = json.Unmarshal(out, dst)
	}
	if err != nil {
		return fmt.Errorf("%s %s: %w (%s)", exe, strings.Join(args, " "), err, strings.TrimSpace(stderr.String()))
	}
	return nil
}
