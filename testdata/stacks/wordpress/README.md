# Agnt Fixture WordPress

This synthetic site exercises native WordPress provenance with and without an annotator.
The block theme uses template parts, a Query Loop, a custom page template and
four CSS variables. The classic child inherits its parent's enqueue hook and
specific templates. Its own index handles the posts page and missing page.
The plugin registers a book with REST base `books` and a public note hidden
from REST. Both runtimes use the same seed on fresh installations.

## Runner commands

From the repository root on a dedicated Linux runner, use Node 24 with npx,
Go from go.mod, Bash, Python 3, curl, setsid, OpenSSL, diff and Docker Compose
v2. Podman needs a compatible Compose provider and `ENGINE=podman` for direct
Apache captures. Keep loopback ports 9480 and 9481 free.

Generate the baselines only when intentionally updating the baseline.

```bash
testdata/stacks/wordpress/capture.sh Playground --capture
testdata/stacks/wordpress/capture.sh Apache --capture
testdata/stacks/wordpress/capture.sh PluginPlayground --capture
```

Run the comparisons on new installations without updating the baseline.

```bash
make test-stacks
```

For one runtime use `testdata/stacks/wordpress/capture.sh Playground --test`
or replace Playground with Apache or PluginPlayground. Each invocation runs all three themes,
starting the server before invoking Go and stopping it afterwards. For an
already seeded site, select the theme and matching test explicitly.

```bash
AGNT_STACK_WP_URL=http://127.0.0.1:9480 AGNT_STACK_WP_THEME=agnt-fixture-block \
  go test -count=1 -tags stacke2e -run '^TestStack_WordPressPlayground$' ./internal/provenance/
```

Playground uses `@wp-playground/cli@3.1.71`, WordPress 7.2 and PHP 8.3.
The [CLI server](https://github.com/WordPress/wordpress-playground/blob/trunk/packages/playground/cli/README.md)
mounts each theme and the plugin separately. The script sets the theme and
preferred versions on a temporary [blueprint](https://developer.wordpress.org/playground/blueprints/steps/).
Apache uses the official images `wordpress:7.2.0-php8.3-apache`,
`wordpress:cli-3.0.1-php8.3` and `mariadb:11.4.14`. Each Apache run creates
a disposable Compose project and removes its volumes on exit.

Weekly CI passes `WP_VERSION=latest PHP_VERSION=latest` to both comparisons.
Playground resolves the PHP alias in the blueprint. Apache takes the newest
versioned WordPress and PHP Apache pair from the official image manifest.
The database and CLI pins stay fixed. A weekly diff opens an issue with the
changed filenames. Pinned CI also fails on drift.

## Capture contract

Playground writes `golden/<theme>/`. Apache writes `golden/apache/<theme>/`
so server-specific bytes remain observable. The fetch order in `capture.sh`
is fixed. Playground can serve the default theme or dated permalinks while
the blueprint runs. Capture waits for the pinned CLI's ready message and
uses a separate warm-up request for its initial self-redirect. Every recorded
request starts without cookies and never follows redirects. Missing HTML
must return 404. The anonymous note type lookup must return 401 because
WordPress knows the type but disables REST access. All other requests must
return 200. Captures include the linked theme CSS.

Only the local origin (including encoded oEmbed URLs and DNS hints),
nonce payloads, ISO timestamps, numeric timestamp
fields and asset version query strings are normalized. The script preserves
HTML comments, whitespace, classes, other attributes, REST response order,
slugs and IDs. Inspect the changed responses before accepting a new baseline.

In `expected.json`, select a theme directory and then a page basename.
Each key under `elements` is a `data-agnt-fixture` value and its count.
All instances inherit the theme claim, page enclosing claim and corresponding
entry under `files`. The banner also uses `rule` and any `tokens`. The
content marker uses the page's content expectation. A query-loop ID of zero
means no identified post. Reasons are substrings, lines are one-based and
candidate scores are deliberately unpinned. Paths are relative to a full
WordPress install. The Go test checks the live DOM evidence for browser-owned
content inference. The source claims refer to WordPress body classes, template
lookup order, template-part rendering and post-content wrappers.

The assigned page uses slug `latum` so a slug match cannot select
`page-wide`. Its `templateClass` pins the complete body class. WordPress
7.2 removes the slash from the classic path when sanitizing the class,
yielding `page-template-templatesfull-width-php`. REST retains the path
`templates/full-width.php`. The scripts fetch the hidden note's canonical URL evidence
without requesting a nonexistent note item endpoint.

## PluginPlayground

This mode sets `WP_ENVIRONMENT_TYPE` to `development` in the disposable
blueprint and writes the shipped PHP file to the mu-plugins directory.
The block footer is a Site Editor override (ID 901) with the file’s content.
Each theme’s `plugin` expectations name the part spans, page record and
ordered post IDs. `TestStack_WordPressPluginPlayground` compares the live
output with `golden-plugin/` and checks that removing the annotation comments
restores the original HTML bytes. In both classic themes, the title stays
unchanged. A footer comment names the skipped title part so the walk can
explain why that output cannot be mapped.

Run `WP_VERSION=6.8 testdata/stacks/wordpress/capture.sh PluginPlayground --claims`
to check a different release without comparing whole pages to 7.2.
This checks the served version, claims, title and balanced annotations.
The plugin’s `versions.inferredBefore` in `expected.json` sets the cutoff for
the inferred page record. The weekly job runs this check on 6.1 and 6.8.

## Licence

This fixture, including all three themes and the plugin, is licensed under
the GNU General Public License version 2 or any later version
(SPDX-License-Identifier: GPL-2.0-or-later). See [LICENSE](LICENSE).
The agnt repository's licence is unchanged.
