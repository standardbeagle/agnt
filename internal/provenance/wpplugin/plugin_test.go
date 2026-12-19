package wpplugin

import (
	"os/exec"
	"testing"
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
    'script' => [ '<script><!-- <script> </script> @ --></script>' ],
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
`).CombinedOutput()
	if err != nil {
		t.Fatalf("plugin filter: %v\n%s", err, out)
	}
}
