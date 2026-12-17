package config

import (
	"crypto/sha256"
	"errors"
	"fmt"
	"os"
	"path/filepath"

	"github.com/standardbeagle/agnt/internal/pathutil"
)

var (
	ErrConfigNew     = errors.New("new .agnt.kdl")
	ErrConfigChanged = errors.New("changed .agnt.kdl")
)

// One file per canonical directory: unrelated approvals and revocations never
// overwrite each other. Never fall back to shared temp or repo-relative state.
func trustPath(dir string) (string, error) {
	abs, err := filepath.Abs(dir)
	if err != nil {
		return "", err
	}
	project, err := filepath.EvalSymlinks(abs)
	if err != nil {
		return "", err
	}
	base := os.Getenv("XDG_STATE_HOME")
	if !filepath.IsAbs(base) {
		home, err := os.UserHomeDir()
		if err != nil || !filepath.IsAbs(home) {
			return "", errors.New("no absolute user state directory for agnt allow")
		}
		base = filepath.Join(home, ".local", "state")
	}
	return filepath.Join(base, "agnt", "allow", digest([]byte(pathutil.NormalizeProjectPath(project)))), nil
}

func digest(data []byte) string { return fmt.Sprintf("%x", sha256.Sum256(data)) }

func checkTrust(record string, data []byte) error {
	allowed, err := os.ReadFile(record)
	if os.IsNotExist(err) {
		return ErrConfigNew
	}
	if err != nil {
		return err
	}
	if string(allowed) != digest(data) {
		return ErrConfigChanged
	}
	return nil
}

// SetProjectAllowed is CLI-only. An MCP tool must not let the AI approve a repo.
func SetProjectAllowed(dir string, allow bool) error {
	record, err := trustPath(dir)
	if err != nil {
		return err
	}
	if !allow {
		if err := os.Remove(record); !os.IsNotExist(err) {
			return err
		}
		return nil
	}
	data, err := os.ReadFile(filepath.Join(dir, AgntConfigFileName))
	if err != nil {
		return err
	}
	return writeTrust(record, data)
}

// AllowGeneratedConfig approves the bytes agnt itself generated for dir on a
// first run the user started. It takes those bytes rather than reading the
// file back, so nothing else that lands at that path is ever approved. Like
// SetProjectAllowed it is CLI-only.
func AllowGeneratedConfig(dir string, generated []byte) error {
	record, err := trustPath(dir)
	if err != nil {
		return err
	}
	return writeTrust(record, generated)
}

func writeTrust(record string, data []byte) error {
	if err := os.MkdirAll(filepath.Dir(record), 0o700); err != nil {
		return err
	}
	return pathutil.WriteFileAtomic(record, []byte(digest(data)), 0o600)
}

// LoadAllowedConfig checks exactly the bytes it parses. Read-only consumers
// continue to use LoadAgntConfig, including the editor before approval.
func LoadAllowedConfig(dir string) (*AgntConfig, error) {
	cfg, _, err := LoadAllowedConfigHash(dir)
	return cfg, err
}

// LoadAllowedConfigHash returns the digest of the exact bytes checked and parsed.
func LoadAllowedConfigHash(dir string) (*AgntConfig, string, error) {
	data, err := os.ReadFile(filepath.Join(dir, AgntConfigFileName))
	if os.IsNotExist(err) {
		return DefaultAgntConfig(), "", nil
	}
	if err != nil {
		return nil, "", err
	}
	record, err := trustPath(dir)
	if err != nil {
		return nil, "", err
	}
	if err := checkTrust(record, data); err != nil {
		return nil, "", err
	}
	cfg, err := ParseAgntConfig(string(data))
	return cfg, digest(data), err
}
