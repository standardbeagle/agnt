package tools

import (
	"reflect"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
)

// The proxy accepted lost_response, but the tool's type field did not list
// it, so an agent reading the schema could not know it existed.
func TestChaosRuleInput_TypeSchemaListsLostResponse(t *testing.T) {
	f, ok := reflect.TypeOf(ChaosRuleInput{}).FieldByName("Type")
	if !ok {
		t.Fatal("no Type field")
	}
	assert.Contains(t, f.Tag.Get("jsonschema"), "lost_response")
}

// A rule's body and GraphQL-operation match must reach the daemon.
func TestInputRuleToProtocol_CarriesBodyMatch(t *testing.T) {
	got := inputRuleToProtocol(ChaosRuleInput{ID: "r", Type: "http_error", BodyPattern: `"kind":"x"`, GraphQLOperation: "CreateEntry"})
	assert.Equal(t, `"kind":"x"`, got.BodyPattern)
	assert.Equal(t, "CreateEntry", got.GraphQLOperation)
	assert.Error(t, validateChaosRuleInput("rule", ChaosRuleInput{BodyPattern: strings.Repeat("x", maxURLLength+1)}))
}
