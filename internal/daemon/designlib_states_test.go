package daemon

import (
	"testing"

	"github.com/standardbeagle/agnt/internal/coverage/designlib"
	"github.com/stretchr/testify/require"
)

func TestResolveSheetRefs_AgainstSheetURL(t *testing.T) {
	const cdn = "https://cdn.test/css/a.css"
	const app = "http://127.0.0.1:1234"
	const local = app + "/cdn/s.css"
	refs := resolveSheetRefs(cdn, app, `@import "b.css"; @font-face{src:url(../fonts/f.woff2)}
 .btn{background:url('/img/x.png'),url(data:image/png;base64,xxx);filter:url(#shadow)}
 /* url(ignore.png) */ .btn:after{content:"url(ignored)"}`)
	require.Equal(t, []designlib.SheetRef{
		{Sheet: cdn, Authored: "b.css", Resolved: "https://cdn.test/css/b.css"},
		{Sheet: cdn, Authored: "../fonts/f.woff2", Resolved: "https://cdn.test/fonts/f.woff2"},
		{Sheet: cdn, Authored: "/img/x.png", Resolved: "https://cdn.test/img/x.png"},
	}, refs)
	require.Equal(t, []designlib.SheetRef{{Sheet: local, Authored: "./a.png", Resolved: app + "/cdn/a.png", SameOrigin: true}}, resolveSheetRefs(local, app, `a{background:url(./a.png)}`))
}
