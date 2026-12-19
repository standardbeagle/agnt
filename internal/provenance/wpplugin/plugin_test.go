package wpplugin

import (
	"encoding/json"
	"io"
	"os/exec"
	"strings"
	"testing"

	"golang.org/x/net/html"
)

func TestPluginLiteralContexts(t *testing.T) {
	php, err := exec.LookPath("php")
	if err != nil {
		t.Skip("PHP CLI required for the WordPress output scanner")
	}
	// Loading outside WordPress leaves hooks disabled. Exercise the same
	// marker generator and output filter used by the development hooks.
	out, err := exec.Command(php, "-r", `
namespace Agnt\Provenance;
require 'agnt-provenance.php';
$cases = [
    'attribute' => [
        '<input value="> @ <title>">',
        "<span title='> @ </script>'></span>",
        '<img alt=@>',
    ],
    'script' => [
        '<script><!-- <script> </script> @ --></script>',
        '<script>let x = "<!--";@let y = "</script><p>after</p>',
        '<script>@</script>', '<script></scr@ipt></script>',
    ],
    'title' => [ "<TiTle data-x='>'>@</TITLE >" ],
];
foreach (['title','textarea','script','style','noscript','xmp','iframe','noembed','noframes'] as $name) {
    $cases[$name][] = "<$name></{$name}x> @ </$name>";
}
foreach ($cases as $context => $examples) {
    foreach ($examples as $example) {
        $before = "<!-- <title> -->\r\n<!-- BEGIN theme:part.php -->";
        $after = '<!-- END theme:part.php -->';
        $path = 'theme:part.php';
        $inner = wrap($path, 'a&amp;b');
        $input = $before . str_replace('@', $inner, $example) . $after . $inner . marker('footer', 'record');
        $want = $before . str_replace('@', 'a&amp;b', $example) . $after .
            '<!-- BEGIN theme:part.php -->a&amp;b<!-- END theme:part.php -->' .
            '<!-- agnt-skipped theme:part.php' . ($context === 'title' ? '' : ' ' . $context) . ' -->';
        if (filter_output($input) !== $want) {
            throw new \RuntimeException("literal $context: " . filter_output($input));
        }
    }
}
$begin = marker('BEGIN', $path);
$end = marker('END', $path);
$footer = marker('footer', 'record');
$note = '<!-- agnt-skipped theme:part.php orphan -->';
foreach ([
    [$end . $footer, $note],
    [$end . $begin . $footer, $note . $note],
    [$begin . 'body', $note . 'body'],
    [$begin . marker('END','other') . $end . $footer,
        '<!-- BEGIN theme:part.php --><!-- END theme:part.php --><!-- agnt-skipped other orphan -->'],
    ['<scr' . wrap($path, 'ipt') . '>x</script>' . $footer,
        '<script>x</script><!-- agnt-skipped theme:part.php attribute -->'],
    ['<script></scr' . wrap($path, 'ipt') . '><p>' . $footer,
        '<script></script><p><!-- agnt-skipped theme:part.php attribute -->'],
    ['<script>' . wrap($path, '<!--') . 'x</script>' . $footer,
        '<script><!--x</script><!-- agnt-skipped theme:part.php script -->'],
    ['<input title="' . wrap($path, 'a>b') . '">' . $footer,
        '<input title="a>b"><!-- agnt-skipped theme:part.php attribute -->'],
] as [$input,$want]) {
    if (filter_output($input) !== $want) throw new \RuntimeException(filter_output($input));
}

function add_action($key, $callback) { $GLOBALS['hooks'][$key] = $callback; }
function add_filter() {}
function wp_doing_ajax() {}
function wp_is_json_request() {}
function is_feed() {}
function is_embed() {}
function is_robots() {}
function is_favicon() {}
function is_trackback() {}
$wp_version = '6.8';
foreach (['ob_clean','ob_get_clean'] as $clear) {
    ob_start();
    enable();
    echo $begin;
    $clear();
    echo 'body', $end;
    $hooks['wp_footer']();
    if ($clear === 'ob_clean') ob_end_flush();
    ob_end_flush();
    $got = ob_get_clean();
    if ($got !== 'body' . $note) throw new \RuntimeException("$clear: $got");
}
`).CombinedOutput()
	if err != nil {
		t.Fatalf("plugin filter: %v\n%s", err, out)
	}
}

// A marker in script data or an attribute can survive a string-based
// comparison that strips comments first. Only strip actual comment tokens.
func TestPluginInjectionTokens(t *testing.T) {
	php, err := exec.LookPath("php")
	if err != nil {
		t.Skip("PHP CLI required for the WordPress output scanner")
	}
	out, err := exec.Command(php, "-r", `
namespace Agnt\Provenance;
require 'agnt-provenance.php';
foreach ([
    '<script>let x = "<!--"; let y = "</script><p>after</p>',
    '<script><!--<script>inner</script>still data--></script>',
    '<input title="a>b" value=part><!-- ordinary --><p>text</p>',
] as $html) {
    // Put a template boundary on either side of every delimiter byte.
    for ($i = 0; $i < strlen($html); ++$i) {
        $input = substr($html, 0, $i) . wrap('theme:part.php', $html[$i]) . substr($html, $i+1);
        echo json_encode([$html,filter_output($input . marker('footer','record'))]), "\n";
    }
}
`).CombinedOutput()
	if err != nil {
		t.Fatalf("plugin injections: %v\n%s", err, out)
	}
	if len(out) == 0 {
		t.Fatal("no injection fixtures")
	}
	for line := range strings.Lines(string(out)) {
		var pair [2]string
		if err := json.Unmarshal([]byte(line), &pair); err != nil {
			t.Fatal(err)
		}
		z := html.NewTokenizer(strings.NewReader(pair[1]))
		var clean strings.Builder
		for {
			kind := z.Next()
			if kind == html.ErrorToken {
				if z.Err() != io.EOF {
					t.Fatal(z.Err())
				}
				break
			}
			raw := string(z.Raw())
			if kind == html.CommentToken && strings.Contains(raw, "theme:part.php") {
				continue
			}
			clean.WriteString(raw)
		}
		if clean.String() != pair[0] {
			t.Fatalf("marker changed tokenization of %q: %q", pair[0], pair[1])
		}
	}
}
