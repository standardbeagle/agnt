package replaytest

import (
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/standardbeagle/agnt/internal/proxy"
)

func TestIsReplaySelector(t *testing.T) {
	for _, s := range []string{
		`role=button[name="Build"]`,
		`nav >> role=button[name="Build"]`,
		`header nav[aria-label="Primary"] >> role=link[name="Home"]`,
		`main >> text="Noir"`,
		`text="Say \"hi\""`,
		`main >> role=button[name="a >> b"]`,
		`role=textbox[name="Widget name"]`,
		`main >> role=combobox[name="Color"]`,
		`role=checkbox[name="In stock"]`,
		`role=radio[name="Small"]`,
	} {
		assert.True(t, IsReplaySelector(s), s)
	}
	for _, s := range []string{
		`#create`, `button[name="Build"]`, `html > body > div:nth-of-type(2) > button`,
		`[data-testid="role=button"]`, `role=slider[name="x"]`, `text=Noir`,
	} {
		assert.False(t, IsReplaySelector(s), s)
	}
}

func TestElementJSAndQuery(t *testing.T) {
	css := `#a "b"`
	assert.Equal(t, `document.querySelector("#a \"b\"")`, elementJS(css))
	q, _ := query(css)
	assert.Equal(t, css, q)

	sel := `nav >> role=button[name="Build"]`
	js := elementJS(sel)
	assert.Contains(t, js, "function resolveReplaySelector(sel, root)")
	// json.Marshal escapes > as \u003e, which a JS string reads back as >.
	assert.Contains(t, js, "resolveReplaySelector(\"nav \\u003e\\u003e role=button[name=\\\"Build\\\"]\",document)")
	q, _ = query(sel)
	assert.Equal(t, js, q, "a replay selector is queried by its JS path")
	assert.True(t, strings.HasPrefix(clearFieldJS(sel), "(() => {\n  const el = (function(){"), "clearing a field resolves a replay selector too")
}

// A click or a typed field carries the page's replay name; the step uses
// it, and a submit
// through that button is still one step naming it.
func TestRecorderUsesReplaySelectorForClicks(t *testing.T) {
	click := ia("click", "html > body > div:nth-of-type(2) > header > nav > ul > li:nth-of-type(2) > button", 10, 1)
	click.Interaction.Target.ReplaySelector = `nav >> role=button[name="Build"]`
	typed := ia("input", "#title", 20, 2)
	typed.Interaction.Target.ReplaySelector = `main >> role=textbox[name="Title"]`
	typed.Interaction.Value = "Noir"
	subClick := ia("click", "html > body > main > form > button", 30, 3)
	subClick.Interaction.Target.ReplaySelector = `main >> role=button[name="Create"]`
	sub := ia("submit", "html > body > main > form", 31, 4)
	sub.Interaction.Submitter = `main >> role=button[name="Create"]`

	sc := AssembleScenario("nav", "http://h", []proxy.LogEntry{click, typed, subClick, sub})
	require.Len(t, sc.Steps, 4, "%+v", sc.Steps)
	assert.Equal(t, `nav >> role=button[name="Build"]`, sc.Steps[1].Selector)
	assert.Equal(t, `main >> role=textbox[name="Title"]`, sc.Steps[2].Selector, "a typed field uses its label name too")
	assert.Equal(t, StepSubmit, sc.Steps[3].Kind)
	assert.Equal(t, "html > body > main > form", sc.Steps[3].Selector)
	assert.Equal(t, `main >> role=button[name="Create"]`, sc.Steps[3].Submitter)
	assert.Equal(t, []Assertion{{Selector: `nav >> role=button[name="Build"]`, Type: AssertPresent}}, sc.Steps[0].Assertions,
		"the step before asserts the replay-named element is present")
	require.NoError(t, ValidateScenario(sc))
}
