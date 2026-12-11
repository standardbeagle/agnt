package config

import (
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func TestReplaytestRedactParses(t *testing.T) {
	cfg, err := ParseAgntConfig(`
replaytest {
    redact {
        fields "email" "full_name"
        patterns {
            email "[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\\.[A-Za-z]{2,}"
        }
        keep-query "build" "page_id"
        defaults "on"
    }
}
`)
	require.NoError(t, err)
	require.NotNil(t, cfg.Replaytest)
	r := cfg.Replaytest.Redact
	require.NotNil(t, r)
	assert.Equal(t, []string{"email", "full_name"}, r.Fields)
	assert.Equal(t, []string{"build", "page_id"}, r.KeepQuery)
	assert.Equal(t, `[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}`, r.Patterns["email"])
	assert.False(t, cfg.Replaytest.DefaultsOff())

	off, err := ParseAgntConfig("replaytest {\n redact {\n  defaults \"off\"\n }\n}\n")
	require.NoError(t, err)
	assert.True(t, off.Replaytest.DefaultsOff())

	none, err := ParseAgntConfig("")
	require.NoError(t, err)
	assert.False(t, none.Replaytest.DefaultsOff(), "no block: defaults on")
}

func TestReplaytestRedactRejectsRulesThatCannotRun(t *testing.T) {
	for name, body := range map[string]string{
		"defaults":    `defaults "maybe"`,
		"bad regex":   `patterns { x "([a-z"; }`,
		"empty match": `patterns { x "a*"; }`,
		"empty field": `fields ""`,
		"empty keep":  `keep-query ""`,
		"bad name":    `patterns { "a b" "x"; }`,
	} {
		kdl := "replaytest {\n    redact {\n        " + body + "\n    }\n}\n"
		_, err := ParseAgntConfig(kdl)
		assert.Error(t, err, name)
	}
}
