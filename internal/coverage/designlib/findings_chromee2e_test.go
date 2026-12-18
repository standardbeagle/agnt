//go:build chromee2e

package designlib

import (
	"strings"
	"testing"

	"github.com/stretchr/testify/require"
)

func TestFinding_StableRelationPrerequisites(t *testing.T) {
	p := stateHTML(t, `<style>.btn{color:black}.card .btn--link:hover{color:blue}.group:hover .btn{color:red}.peer + .btn:active{color:green}.card > :is(.nested .btn):focus{color:orange}</style>
 <div class=card><button id=plain class=btn>Plain</button></div>
 <button id=link class="btn btn--link">Link</button>`)
	raw := p.js(StatesJS() + `
 window.__agnt_cssstates.extract({probePrerequisites:true,variants:[
 {family:"buttons",fp:"a",examples:["#plain"]},
 {family:"buttons",fp:"b",examples:["#link"]}
 ]})`)
	page, err := ParseBrowserStatesPage(raw)
	require.NoError(t, err)
	v := classifiedPage(t, page).Variants[1]
	require.True(t, hasWitness(v, "ancestor(.group).pseudo.hover=on"))
	relations := map[string]string{}
	for _, w := range v.Witnesses {
		if w.Requires != "" {
			relations[strings.ReplaceAll(w.Selector, " + ", "+")] = w.Requires
		}
	}
	require.Equal(t, map[string]string{".card .btn--link:hover": "needs ancestor .card", ".peer+.btn:active": "needs sibling .peer"}, relations)
}
