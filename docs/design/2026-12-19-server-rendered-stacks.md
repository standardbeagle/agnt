# Server-rendered stacks: which template rendered this element

Status: draft, 2026-12-19. Nothing here is built. It extends the source
mapping in [on-page editors § 11](2026-12-16-on-page-editors.md#11-mapping-edits-to-source)
and adds one member to the per-node provenance of the "Redesign this component"
snapshot ([snapshot to Figma § 11](2026-12-18-snapshot-to-figma.md#11-open-interface-questions-snapshot-path-in-progress)),
which another worker is building now. Every framework fact below carries its
source and was checked on 2026-12-19. "Docs" means the framework's published
documentation; "source" means its public repository, used only where the docs
are silent, and said so each time.

## Why

The people who will bring agnt into existing apps run WordPress, ASP.NET
(Razor Pages, MVC, Blazor), Django, Laravel and Rails. Their markup comes from
templates: PHP theme files and blocks, Blade, Django and Jinja templates,
Razor views and components, ERB. Today agnt can tell the AI which **CSS rule**
a value comes from and, through a source map, the file and line of that rule
(on-page editors § 11). For markup it has nothing: on a React page it reads
the component from React's fiber (`detectReactComponent` in
`internal/proxy/scripts/style-editor.js`); on a server-rendered page the AI
gets the element's tag and classes and has to search the project itself.

The competing tools mostly target React and Next.js or move the code into
their own environment (§ 9). agnt sits in front of whatever dev server the
user already runs, so it can serve these stacks. It is only useful there if it
names the right template, and says plainly when it cannot.

Five rules hold everywhere in this spec:

1. **Proof and inference are labelled differently.** Every claim (component,
   enclosing template, element file, line, content source) has its own
   `status`: `mapped` (the framework said so), `inferred` (derived from a
   documented rule that a plugin or config can change), `candidates` (text
   search) or `not_found`. A guess is never presented as `mapped`.
2. **Documented interfaces only.** agnt reads framework output that the docs
   describe. Where only the source shows a detail (an exact comment format),
   agnt reads it only if the feature itself is documented, and the format is
   pinned by a golden fixture per framework version (§ 8). Undocumented
   internal formats are not read at all (§ 2.6).
3. **agnt never edits project config.** A dev-only setting that would give
   better provenance is shown to the user as a hint with the exact line, the
   file it goes in, and a **Copy** action. The AI edits the file only if the
   user asks it to (§ 6.3).
4. **"Not found" is a result, with a reason.** Every `not_found` names what
   was checked and what would change it.
5. **Correctness over completeness.** A cap that cuts a search reports how
   much it did not search. It never returns the best of a partial search as if
   it were complete.

## 0. What exists today

| Fact | Where |
|---|---|
| Detection: Django (`manage.py` → `python manage.py runserver`, port 8000), Laravel (`artisan` → `composer run dev` when composer.json declares it, else `php artisan serve`), Rails (`bin/rails` or `config/application.rb` → `bin/rails server`), .NET (solution or project file → `dotnet watch run` per nested web project, port from `launchSettings.json`, preferring http). `Metadata["framework"]` is set for django, laravel, rails; .NET sets none, so Razor Pages, MVC and Blazor are not told apart | `internal/project/detector.go:358-430,454-492`, `augment.go:176-200,317` |
| **No WordPress detection.** Nothing in `internal/project` mentions WordPress; a site without `composer.json` is not detected, and Bedrock (which has one) is detected as a generic Composer project | checked 2026-12-19 |
| The proxy already serves WordPress on another port: it sends the target's own `Host` upstream, rewrites `Location` headers and URLs in HTML, and rewrites the REST root WordPress writes into inline script | `internal/proxy/server.go:704-716`, `rewrite.go:539`, `rewrite_scripts.go:15` |
| HTTPS dev targets with a self-signed or locally trusted certificate (DDEV, Lando, Herd, `dotnet dev-certs`) are reached through a TLS fallback that applies only to hosts resolving to local addresses and raises a visible warning | `internal/proxy/tls_fallback.go:18-25,116-145` |
| Board hand-off names the stack (`detectDesignStack`), falling back to project detection for non-Node projects | `internal/proxy/board_stack.go` |
| CSS rule → original file and line through Source Map v3, with per-tool hints when a map is missing (`Vite css.devSourcemap: true`, webpack, Tailwind CLI `--map`, PostCSS, Sass). The locator works on the **served stylesheet text**, not on CSSOM serialisation | `internal/proxy/scripts/style-editor-ext-source.js:286-302`, on-page editors § 11 "Original stylesheet locations" |
| Invariant: "A stylesheet URL never establishes an original source path" | on-page editors § 11 |
| Custom properties and tokens by role | `docs/design/2026-12-16-design-library.md` |
| Snapshot per-node provenance (classes, matched rules, source locations): described, not in the tree | snapshot to Figma § 0, § 11 |
| Control WebSocket trust classification (`controlCallerTrusted`): only the local browser, an identified tailnet peer or an Access-verified caller gets session frames | `internal/proxy/ws_handler.go`, AGENTS.md § Exposure posture |

## 1. The shape of the answer

For a selected element agnt answers three questions separately:

- **Markup:** which template produced this element, and where in it. New here
  (§ 2, § 4).
- **Style:** which CSS rule sets the value, in which file and line. Exists for
  source-mapped CSS; this spec adds plain files served from static roots (§ 3).
- **Tokens:** which design token the value is, and where it is defined (§ 5).

The markup answer is a set of separate claims (§ 6.1), because one page can
give different strengths of evidence for each: a Livewire element has a
`mapped` component name but an `inferred` file; a WordPress page has an
`inferred` outer template and a `candidates` element file. Sources, strongest
first:

1. **Framework annotation** comments in the HTML (`mapped`, file only): Rails
   today; agnt's own opt-in annotators later (§ 4.6).
2. **Framework-native markers** that name a file or component (`mapped`):
   ASP.NET CSS isolation scope attributes, Livewire's documented snapshot.
3. **Documented resolution rules** (`inferred`): the WordPress template
   hierarchy.
4. **Text search** over the stack's template roots (`candidates`).
5. **`not_found`** with the reason and the hint that would help.

**No stack in this spec emits template line numbers into HTML** (each § 2
entry says what it does emit). A line is always a second step: inside a file
that is known or a candidate, agnt looks for the element's distinctive tokens
(§ 4.7). Such a line is `candidates` with its match count, never `mapped`.

## 2. Per stack: what is documented

Each entry gives detection, markup provenance (what, granularity, dev
setting), CSS and tokens.

### 2.1 Rails

**Detection.** Exists (`bin/rails` or `config/application.rb`). Add to
metadata, from `Gemfile.lock`: the Rails version, `propshaft` or
`sprockets-rails`, `tailwindcss-rails`, `cssbundling-rails`, `view_component`,
`phlex-rails`.

**Markup.** `config.action_view.annotate_rendered_view_with_filenames`:
"Determines whether to annotate rendered view with template file names. This
defaults to `false`." ([Configuring Rails](https://guides.rubyonrails.org/configuring.html#config-action-view-annotate-rendered-view-with-filenames)).
Added in Rails 6.1 ([6.1 actionview CHANGELOG](https://github.com/rails/rails/blob/v6.1.0/actionview/CHANGELOG.md)).
The generated `config/environments/development.rb` has it commented out in
6.1, 7.0 and 7.1 and **set to `true` from 7.2**
([7.2 railties CHANGELOG](https://github.com/rails/rails/blob/v7.2.0/railties/CHANGELOG.md):
"Set config.action_view.annotate_rendered_view_with_filenames to true in the
development environment"; checked in the generator template at v6.1.0, v7.0.0,
v7.1.0, v7.2.0 and v8.0.0). An app **upgraded** from an older version keeps its
old `development.rb`, so the setting is often off in brownfield apps.

- Format (source, [erb.rb](https://github.com/rails/rails/blob/main/actionview/lib/action_view/template/handlers/erb.rb)):
  `<!-- BEGIN app/views/posts/_card.html.erb -->` … `<!-- END app/views/posts/_card.html.erb -->`;
  from 8.1 the BEGIN comment has a newline before `-->`. The path is
  relative to `Rails.root` (`short_identifier`).
- Coverage (source): ERB templates whose format is `:html`, so views,
  partials and layouts; not `.json`, `.js` or `.turbo_stream` templates, and
  not other handlers (Haml and Slim do not read the flag; the fixture checks
  each handler it ships). ViewComponent reuses the flag for its ERB templates
  and inline `call` components (source,
  [view_component base.rb](https://github.com/ViewComponent/view_component/blob/main/lib/view_component/base.rb));
  Phlex does not (source).
- Granularity: **file only.** Nesting gives the chain (layout → view →
  partial). Content a view captures with `content_for` and the layout emits
  with `yield :name` sits inside the layout's span, so it is attributed to
  the layout; § 4.1 says how agnt flags that.
- Dev setting: the flag. Hint when no annotations are seen (§ 4.5), only for
  Rails ≥ 6.1 (from `Gemfile.lock`): "add
  `config.action_view.annotate_rendered_view_with_filenames = true` to
  `config/environments/development.rb`".
- Tested versus documented: the fixtures run 7.1, 7.2, 8.0 and 8.1 (§ 8).
  6.1 and 7.0 are documented to behave like 7.1 and are not run. Haml,
  Slim and Phlex are not in the fixtures; what this section says about them is
  read from their source and is unverified by agnt's tests.

**CSS.** Propshaft is the default from Rails 8 ([8.0 release notes](https://guides.rubyonrails.org/8_0_release_notes.html)),
Sprockets before. Propshaft "was explicitly not designed to provide full
transpiler capabilities" ([README](https://github.com/rails/propshaft)) and
serves digested URLs (`/assets/application-<digest>.css`) from its load paths
(`app/assets/*`, `app/assets/builds`, `vendor/assets`). It rewrites `url()`
references to digested paths in served CSS (source,
[css_asset_urls.rb](https://github.com/rails/propshaft/blob/main/lib/propshaft/compiler/css_asset_urls.rb)),
which § 3.2's comparison normalises. `app/assets/builds` holds **generated**
output (cssbundling-rails "bundle[s] app/assets/stylesheets/application.[bundler].css
into app/assets/builds/application.css", [README](https://github.com/rails/cssbundling-rails)),
so a match there is labelled generated, never offered as the file to edit.
Source maps: cssbundling-rails's Sass and Bootstrap installers pass
`--no-source-map` ([install/sass](https://github.com/rails/cssbundling-rails/blob/main/lib/install/sass/install.rb));
tailwindcss-rails passes no map flag ([commands.rb](https://github.com/rails/tailwindcss-rails/blob/main/lib/tailwindcss/commands.rb)).
Hints: "remove `--no-source-map` from `build:css` in package.json"; for
tailwindcss-rails: "no source map is produced; utility class swaps still work
(on-page editors § Utility classes), rule lines do not".

**Tokens.** Tailwind v4 CSS-first theme (`app/assets/tailwind/application.css`,
`@theme`), v3 `config/tailwind.config.js`, SCSS variables through maps (§ 5).

### 2.2 WordPress

**Detection (new).** Layout markers, checked in this order; the local stack is
detected independently:

| Layout | Markers | Notes |
|---|---|---|
| Full install | `wp-config.php`, or `wp-load.php` + `wp-includes/version.php` | `wp-load.php` also looks for `wp-config.php` one directory up ([wp-load.php](https://github.com/WordPress/WordPress/blob/master/wp-load.php)) |
| Bedrock | `config/application.php` + `web/wp/` | core in `web/wp`, content in `web/app` ([Bedrock folder structure](https://roots.io/bedrock/docs/folder-structure/)); checked before the generic Composer project |
| Theme repo | `style.css` whose header has `Theme Name:` | the common brownfield case: only the theme is versioned ([main stylesheet](https://developer.wordpress.org/themes/core-concepts/main-stylesheet/)); `theme.json`, `templates/`, `parts/` mark a block theme; `Template:` in the header names a parent theme |
| Plugin repo | a top-level PHP file with a `Plugin Name:` header | |

| Local stack | Marker | Server agnt proposes |
|---|---|---|
| `@wordpress/env` | `.wp-env.json` | `npx wp-env start`; "available at http://localhost:8888", tests on 8889; `port` in the JSON changes it ([wp-env](https://developer.wordpress.org/block-editor/reference-guides/packages/packages-env/)) |
| DDEV | `.ddev/config.yaml` with `type: wordpress` | `ddev start`; URL `https://<name>.ddev.site` ([DDEV quickstart](https://docs.ddev.com/en/stable/users/quickstart/)); reached through the existing local TLS fallback (§ 0) |
| Lando | `.lando.yml` with `recipe: wordpress` | `lando start`; `*.lndo.site` ([Lando WordPress](https://docs.lando.dev/plugins/wordpress/config.html)) |
| Docker Compose | a service on the official `wordpress` image | existing compose detection (`internal/project/compose.go`) |
| Playground CLI | none in the project; offered for a theme or plugin repo with no other stack | `npx @wp-playground/cli@latest start`, which "automatically detects whether the current directory is a plugin, theme" and serves on port 9400 by default; CI uses `server --auto-mount` for explicit mounts ([README](https://github.com/WordPress/wordpress-playground/blob/trunk/packages/playground/cli/README.md)). `@wp-now/wp-now` is deprecated in its favour |
| Local, Studio, MAMP, Valet-style hosts | none in the project | agnt cannot start these; it attaches to the URL the user gives. Studio answers only `localhost`, `127.0.0.1` or the site's own domain ([Studio sites](https://wordpress.studio/docs/sites/)), which the proxy's upstream `Host` satisfies |

WordPress redirects to the port in `home_url()` when a request's port differs
(source, [canonical.php](https://github.com/WordPress/WordPress/blob/master/wp-includes/canonical.php)).
The proxy sends the target's own `Host`, so WordPress sees its own port, and
it rewrites the `Location` of any redirect that still happens. The fixture
proves both (§ 10, Phase 1c).

**Markup, natively (no plugin).**

- **Template hierarchy** is documented: query type → ordered candidate file
  names ([template hierarchy](https://developer.wordpress.org/themes/templates/template-hierarchy/)).
  `locate_template()` checks each candidate name in that order, child theme
  then parent theme **for that name**, before moving to the next name
  ([locate_template](https://developer.wordpress.org/reference/functions/locate_template/)),
  so a parent's `single-post.php` beats a child's `index.php`; agnt follows
  the same order.
- **Inputs.** `body_class()` gives the query type and IDs: `single-{post_type}`,
  `postid-{id}`, `page-id-{id}`, `category-{slug}`, and the assigned template
  as `{post_type}-template-{slug}` ([get_body_class](https://developer.wordpress.org/reference/functions/get_body_class/);
  exact patterns from source, [post-template.php](https://github.com/WordPress/WordPress/blob/master/wp-includes/post-template.php)).
  It does **not** carry a post's or page's slug, which `page-{slug}.php` and
  `single-{type}-{slug}.php` need. agnt asks the public REST API for the slug
  and assigned `template` ("The theme file to use to display the post",
  [pages](https://developer.wordpress.org/rest-api/reference/pages/)):
  - the REST root comes from the page's `<link rel="https://api.w.org/">`,
    which works for pretty and plain permalinks
    ([discovery](https://developer.wordpress.org/rest-api/using-the-rest-api/discovery/));
  - the route is the discovered root + the type's `rest_namespace` +
    `rest_base`, both read from `/wp/v2/types/{post_type}`
    ([post types](https://developer.wordpress.org/rest-api/reference/post-types/),
    [register_post_type](https://developer.wordpress.org/reference/functions/register_post_type/));
  - `?_fields=slug,template`; a `template` of `""` or `default` means no
    assigned template, so no assigned-template candidate is generated. A
    classic theme stores a file path (`templates/full-width.php`), a block
    theme a template slug (`page-no-title` → `templates/page-no-title.html`);
    agnt handles both, and compares the body class only in its sanitised form
    (`page-template-templatesfull-width-php`: `sanitize_html_class` drops the `/`, as WordPress 7.2's output shows).
  - the lookup runs at most once per document revision and is cached with the
    § 4.1 walk.
  When REST is unavailable (disabled, type not shown in REST, unpublished
  post), the slug is read from the last path segment of the page's
  `<link rel="canonical">` when that URL has a path (pretty permalinks) and
  that input is marked `inferred`; with plain permalinks (`?p=42`) or no
  canonical link, every candidate that depends on the missing input is kept
  and the result is `candidates`.
- **Query types** follow the documented hierarchy, including the two that
  are easy to get wrong: the site front page (`front-page.php` first, then
  the page or posts-page chain, body class `home`) and the posts page
  (`home.php`, then `index.php`, body class `blog`). Archive and other query
  types use their documented chains; a body class agnt does not recognise
  gives `not_found: query type not recognised (<classes>)`.
- **Status `inferred`, and it is the enclosing template, not the element's
  file.** The `template_include` filter "filters the path of the current
  template before including it" ([template_include](https://developer.wordpress.org/reference/hooks/template_include/)),
  so a plugin can choose another file; and the element may come from a
  header, part, pattern, widget or plugin output inside that template. The
  element file is a separate claim, answered by text search (§ 4.7).
- **Theme identity** is its own claim, always `inferred`: a loaded asset
  shows a theme's files were used, not that the theme is active (a child
  theme can load only its parent's stylesheet). Evidence, in order: theme
  asset URLs (stylesheets, scripts, images) under `/wp-content/themes/<name>/`
  or the site's own content URL (Bedrock: `/app/themes/<name>/`), matched to
  theme directories in the project; a parent from the child's `Template:`
  header. A block theme can load no theme file at all (its styles inline from
  `theme.json`); then, in a theme-only repo, the project's theme is assumed
  with the note "no theme asset on this page; assumed this repository's
  theme". Several unrelated theme directories, or a parent not in the
  project, give `candidates` or "parent theme `x` is not in this project";
  the hierarchy runs only over themes agnt can see and says so.
- **Block or classic** is decided the way WordPress decides it: a theme is a
  block theme when it has `templates/index.html` or the legacy
  `block-templates/index.html`
  ([WP_Theme::is_block_theme](https://developer.wordpress.org/reference/classes/wp_theme/is_block_theme/)),
  checked through the parent for a child theme. `theme.json` alone does not
  make a block theme; it is token evidence only (§ 5).
- **Block themes:** templates are `templates/*.html`, parts are
  `parts/*.html` ([templates](https://developer.wordpress.org/themes/templates/introduction-to-templates/),
  [template parts](https://developer.wordpress.org/themes/templates/template-parts/)).
  The front end does **not** carry the `<!-- wp:… -->` delimiters: they exist
  in stored markup only, and the rendered output omits them (source,
  [class-wp-block.php](https://github.com/WordPress/WordPress/blob/master/wp-includes/class-wp-block.php)).
  A template part renders as `<header class="wp-block-template-part">` with no
  slug (source, [blocks/template-part.php](https://github.com/WordPress/WordPress/blob/master/wp-includes/blocks/template-part.php)).
- **Block names:** "Generated HTML classes for blocks follow the
  `wp-block-{name}` nomenclature", core blocks dropping the `core/` prefix
  (source docblock, [generated-classname.php](https://github.com/WordPress/WordPress/blob/master/wp-includes/block-supports/generated-classname.php));
  some core blocks (paragraph) add none. Granularity: **block type only**.
- **Database content.** Post content, and templates or parts a user changed
  in the Site Editor, live in the database: "Any changes that users make are
  saved in their site's database" ([templates](https://developer.wordpress.org/themes/templates/introduction-to-templates/)).
  Natively agnt reports database content only where a documented block marks
  it, and as `inferred`: an element inside `.wp-block-post-content` is in the
  **output** of a post's content and, when that is the page's single
  post-content block, of post `{id}` from the body class; inside a Query Loop
  it is "a post in a query loop" with no ID. Post-content output can include
  dynamic blocks, shortcodes and plugin filters on `the_content`, so the
  message says "inside the post-content output of post 42; edit it in the
  block editor, or in the block or plugin that renders it". Classic themes have no documented content wrapper, so there the
  content claim is `not_found` and text search runs as usual. A block template
  agnt infers from a file may be overridden in the database; agnt cannot see
  that without an authenticated call, so the note "a Site Editor
  customisation, if any, overrides this file" is always attached.
- **Query Monitor** documents a template panel ("Shows the template filename
  and complete template hierarchy", [README](https://github.com/johnbillion/query-monitor))
  but exposes it only as HTML in the admin bar; its documented headers and REST
  envelope do not include template data ([REST requests](https://querymonitor.com/wordpress-debugging/rest-api-requests/)).
  agnt does not scrape it.
- Dev setting: none.

**Markup, with agnt's mu-plugin (opt-in, § 4.6).** Built on documented hooks
only:

- **Paths.** Hooks pass absolute server paths, which inside DDEV, wp-env,
  Docker or Playground are container paths (`/var/www/html/wp-content/…`).
  The plugin writes **logical** paths: `theme:` + the path below
  `get_stylesheet_directory()`, `parent-theme:` below
  `get_template_directory()`, `plugin:<slug>/…` below `WP_PLUGIN_DIR`, and
  `core:` below `ABSPATH`. The daemon maps a logical path onto the project's
  layout (full install, Bedrock, theme repo) and then applies the § 3.3 path
  checks; a logical path it cannot place is `outside project`.
- `wp_before_load_template` and `wp_after_load_template` (since 6.1) fire
  around every `load_template()` with the file
  ([before](https://developer.wordpress.org/reference/hooks/wp_before_load_template/),
  [after](https://developer.wordpress.org/reference/hooks/wp_after_load_template/)).
  `get_header()`, `get_footer()` and `get_template_part()` load through
  `locate_template()` → `load_template()`, so every classic PHP header,
  footer and part gets a balanced BEGIN/END: `mapped`.
- The main template is included directly by `template-loader.php`, not
  through `load_template()`. On WordPress 6.9+, the `wp_before_include_template`
  action "fires immediately before including the template" with its path
  ([ref](https://developer.wordpress.org/reference/hooks/wp_before_include_template/)),
  which is the final value. On 6.1–6.8 the plugin reads `template_include` at
  priority `PHP_INT_MAX`, returns it unchanged, and records it as "the value
  at agnt's filter": a callback registered later at the same priority could
  still change it, and the record says so (`inferred`). The plugin writes the
  path once, in `wp_head`, as a **page record** comment
  `<!-- agnt-template theme:single.php -->`, which § 4.1 reads as the page's
  enclosing template, not as a span. A theme that never calls `wp_head` gets
  no page record. For block themes that path is
  WordPress's `template-canvas.php`, so the block template stays `inferred`.
- `render_block` "filters the content of a single block" and passes the
  parsed block ([render_block](https://developer.wordpress.org/reference/hooks/render_block/)).
  For `core/template-part` blocks its documented `slug` and `theme`
  attributes ([block.json](https://github.com/WordPress/WordPress/blob/master/wp-includes/blocks/template-part/block.json))
  name the part; `get_block_template()` ([ref](https://developer.wordpress.org/reference/functions/get_block_template/))
  says whether it comes from the theme file or the database. The plugin wraps
  the part's output: `BEGIN parts/header.html` or `BEGIN db:wp_template_part/<id>`.
- `the_content` ([ref](https://developer.wordpress.org/reference/hooks/the_content/))
  receives only the content string and can run for excerpts, feeds, REST and
  secondary queries. The plugin wraps it only inside the main loop
  (`in_the_loop()` and `is_main_query()`, [in_the_loop](https://developer.wordpress.org/reference/functions/in_the_loop/),
  [is_main_query](https://developer.wordpress.org/reference/functions/is_main_query/))
  on a front-end HTML request, as `BEGIN db:post/<get_the_ID()>`, the post
  WordPress reports as current, which inside a nested secondary loop is that
  loop's post (Phase 2 tests both). The span proves the markup is the output
  of that post's `the_content` filtering, which includes dynamic blocks and
  plugin filters; the message says so. Anywhere else the plugin writes
  nothing, and the content claim falls back to the native rules.
- Other blocks are not wrapped: `render_block` carries no source file for
  them, and the enclosing part, template or post already names it.

**CSS.** Plain theme and plugin CSS: the URL below the theme or plugin
directory is the file path (§ 3.2). `wp-includes/` and plugins outside the
project are reported as "not in this project (WordPress core / plugin `x`)".
`@wordpress/scripts` `start` emits source maps; `build` does not unless
`WP_DEVTOOL` is set (source, [webpack.config.js](https://github.com/WordPress/gutenberg/blob/trunk/packages/scripts/config/webpack.config.js));
its `build/` output is labelled generated. `SCRIPT_DEBUG` "will force
WordPress to use the 'dev' versions of core CSS and JavaScript files"
([debugging](https://developer.wordpress.org/advanced-administration/debug/debug-wordpress/));
agnt mentions it only when a minified core stylesheet is in the way.

**Tokens.** `theme.json` presets generate custom properties:
`--wp--preset--color--{slug}`, `--wp--preset--font-size--{slug}`,
`--wp--preset--font-family--{slug}`, `--wp--preset--spacing--{slug}`
([color](https://developer.wordpress.org/themes/global-settings-and-styles/settings/color/),
[typography](https://developer.wordpress.org/themes/global-settings-and-styles/settings/typography/),
[spacing](https://developer.wordpress.org/themes/global-settings-and-styles/settings/spacing/)),
and `settings.custom` generates `--wp--custom--{path}`, camelCase keys
becoming kebab-case and nesting joined by `--`
([custom](https://developer.wordpress.org/themes/global-settings-and-styles/settings/custom/));
agnt applies the same conversion when it looks a property up in the file.
WordPress merges core defaults, the parent and child theme, style variations
(`styles/*.json`) and user changes in the database
([global settings and styles](https://developer.wordpress.org/themes/global-settings-and-styles/)),
and a `spacingScale` can generate presets with no entry in any file. So a
preset is reported as `inferred` "defined in theme.json at `settings.color.palette`
(slug `primary`, line 14)", with the origin unknown, and two checks that can
only lower confidence: the browser resolves the file's value on a probe
element (the same probe on-page editors § 11 uses for `var()` and `rem`) and
compares computed values, never raw strings; a mismatch adds "the active value
differs from this file: a child theme, style variation or Site Editor change
overrides it". A preset found in no theme file is "WordPress default or
generated preset".

### 2.3 ASP.NET Core: Razor Pages, MVC, Blazor

**Detection.** Exists for the project. Add `Metadata["framework"]`:
`aspnet-razorpages` (a `Pages/` folder of `.cshtml` files with `@page`),
`aspnet-mvc` (`Views/` and `Controllers/`, including `Areas/*/Views`),
`blazor` (`.razor` components, or the `Microsoft.NET.Sdk.BlazorWebAssembly`
SDK). A project can be more than one; all are listed.

**Markup.**

- **CSS isolation scope attributes** are the one in-markup signal. "For each
  styled component, an HTML attribute is appended with the format
  `b-{STRING}`, where the `{STRING}` placeholder is a ten-character string
  generated by the framework" ([Blazor CSS isolation](https://learn.microsoft.com/en-us/aspnet/core/blazor/components/css-isolation));
  for pages and views "each page, view, or Razor component is associated with
  a scope identifier" ([Razor Pages](https://learn.microsoft.com/en-us/aspnet/core/razor-pages/#css-isolation)).
  The bundle `{ASSEMBLY}.styles.css` names each file in a comment, as both
  docs show: `/* /Pages/Index.cshtml.rz.scp.css */` followed by
  `h1[b-3xxtam6d07] { … }`. In a library bundle the comment path starts
  `_content/{PACKAGE ID}/`. With `MapStaticAssets`, `@Assets["App.styles.css"]`
  serves a fingerprinted URL; the SDK's default fingerprint pattern inserts
  the fingerprint before the extension (`app.js` → `app#[.{fingerprint}].js`,
  source, [FingerprintingPatterns.props](https://github.com/dotnet/sdk/blob/main/src/StaticWebAssetsSdk/Targets/Microsoft.NET.Sdk.StaticWebAssets.FingerprintingPatterns.props)),
  giving `App.styles.<fingerprint>.css`. agnt therefore takes any same-origin
  stylesheet link whose file name is `<name>.styles.css` or
  `<name>.styles.<fingerprint>.css` and accepts it as the scoped bundle only
  if its text contains `.rz.scp.css` file comments. The fixture golden pins
  the served form.
- agnt identifies each section's scope by **forward verification** (§ 4.2),
  never by guessing which attribute in a served selector is the scope: it
  reads the companion source file the comment names, rewrites its rules with
  a candidate scope, and accepts the scope only if that reproduces the
  section's served rules. This also finds custom identifiers set with
  `CssScope`, which need not start with `b-`. Dropping `.rz.scp.css` and
  `.css` from the comment names the view: `Pages/Index.cshtml`. Status
  `mapped`, **file only**.
- Limits, from the docs: only files that **have** a companion `.cshtml.css`
  or `.razor.css` get a scope; "Scoped CSS only applies to HTML elements and
  not to Razor components or Tag Helpers, including elements with a Tag Helper
  applied, such as `<input asp-for="..." />`"; `CssScope` with a wildcard can
  "share scope identifiers across multiple files", and then several sections
  carry one scope and the result is `candidates`. Library bundles are
  `@import`ed from `_content/{PACKAGE ID}/`; agnt follows the import on the
  same origin. A bundle whose file comments were removed by later processing
  gives `not_found: the scoped CSS bundle has no file comments`.
- **No documented setting emits view paths into HTML.** `IRazorPage.Path`
  and `ViewContext.ExecutingFilePath` are documented API
  ([IRazorPage.Path](https://learn.microsoft.com/en-us/dotnet/api/microsoft.aspnetcore.mvc.razor.irazorpage.path),
  [ExecutingFilePath](https://learn.microsoft.com/en-us/dotnet/api/microsoft.aspnetcore.mvc.rendering.viewcontext.executingfilepath));
  the `BeforeViewPage` / `AfterViewPage` diagnostic events carry the page and
  its `ViewContext` ([BeforeViewPageEventData](https://learn.microsoft.com/en-us/dotnet/api/microsoft.aspnetcore.mvc.diagnostics.beforeviewpageeventdata)).
  They are the basis of the opt-in annotator (§ 4.6).
- **Razor runtime compilation is not a provenance source**, and is obsolete:
  it "was obsoleted starting in .NET 10", "isn't supported for Razor
  components of Blazor apps" and "disables .NET Hot Reload"
  ([view compilation](https://learn.microsoft.com/en-us/aspnet/core/mvc/views/view-compilation)).
  agnt never suggests it.
- **Visual Studio Browser Link** can "select UI elements in browsers in
  real-time, see what markup and source it's correlated to in Visual Studio"
  ([Browser Link](https://learn.microsoft.com/en-us/aspnet/core/client-side/using-browserlink)).
  Its protocol is not published, so agnt does not use it (§ 2.6).
- **Blazor:** static SSR writes no component markers; interactive boundaries
  write `<!--Blazor:{…}-->` comments whose JSON is undocumented (rejected,
  § 2.6). Blazor components without a `.razor.css` get text search only.
- Granularity: **file only** for scoped elements; `candidates` otherwise. Dev
  setting: none.

**CSS.** `wwwroot` is the web root ("The default directory is
`{CONTENT ROOT}/wwwroot`", [static files](https://learn.microsoft.com/en-us/aspnet/core/fundamentals/static-files));
library assets are under `_content/{PACKAGE ID}/` ([Razor class libraries](https://learn.microsoft.com/en-us/aspnet/core/razor-pages/ui-class)).
`MapStaticAssets` (.NET 9+) fingerprints file names; agnt does not parse the
endpoint manifest (schema undocumented) and finds the rule by search under
`wwwroot` instead (§ 3.2). Scoped rules map to lines by **forward rewrite**:
once § 4.2 has verified the section, each served rule corresponds to the
source rule whose rewrite produced it, which gives `file:line`. The docs
state two rewrite rules ("`div > a` is transformed to `div > a[b-{STRING}]`";
"`div ::deep > a` is transformed to `div[b-{STRING}] > a`"). Placement before
a pseudo-element (`div::before` → `div[b-…]::before`), selector lists, rules
nested in `@media`, and unscoped `@keyframes` are not spelled out in the
docs; agnt implements them as the fixture's served bundle shows them, pinned
by a golden (§ 8). A rewrite form outside that set gives `not_found: scoped
selector form not supported (…)`, never a near match. "ASP.NET Core doesn't provide a native
bundling and minification solution"
([bundling](https://learn.microsoft.com/en-us/aspnet/core/client-side/bundling-and-minification));
Sass comes from third-party packages such as `AspNetCore.SassCompiler`, whose
source-map defaults are unverified, so agnt reads a map when one is served and
otherwise gives the generic Sass hint. Vendored libraries
(`wwwroot/lib/bootstrap`) are reported as vendor files: "override in your own
stylesheet instead of editing a vendored library".

**Tokens.** CSS custom properties; Bootstrap's `--bs-*` (vendor); SCSS
variables through maps.

### 2.4 Laravel

**Detection.** Exists. Add: the Laravel and `livewire/livewire` versions from
`composer.lock`; `laravel-vite-plugin` in `package.json` with a
`vite.config.*`; Sail (`compose.yaml` and `vendor/bin/sail`,
[Sail](https://laravel.com/php/docs/13.x/sail)); Herd (`herd.yml`,
[herd.yml](https://herd.laravel.com/docs/macos/sites/herd-yaml)); Valet
(`.valetrc`, [Valet](https://laravel.com/php/docs/13.x/valet)). Most Herd and
Valet projects carry neither file and are served by the tool at
`http(s)://<dir>.test`; agnt offers to attach to that URL when the project has
no other server and `php artisan serve` is not wanted. `composer run dev`
starts the server, queue, logs and Vite together (existing detection).

**Markup.**

- **No documented way to emit view names into HTML.** Laravel's views and
  Blade docs describe none ([views](https://laravel.com/php/docs/13.x/views),
  [Blade](https://laravel.com/php/docs/13.x/blade)). Compiled views end with a PHP
  comment `<?php /**PATH … ENDPATH**/ ?>` (source, [BladeCompiler.php](https://github.com/laravel/framework/blob/12.x/src/Illuminate/View/Compilers/BladeCompiler.php)),
  which never reaches the HTML. Blade components (`<x-alert>`) compile to
  plain HTML with no marker.
- **Per-request lists exist, for humans.** Laravel Debugbar's views collector
  shows "the currently loaded views" ([collectors](https://laraveldebugbar.com/collectors/));
  Telescope's view watcher "records the view name, path, data, and 'composers'"
  ([Telescope](https://laravel.com/php/docs/13.x/telescope#view-watcher)).
  Neither documents a machine interface, and a list of views does not say
  which one rendered a given element. agnt does not scrape them.
- **Livewire** stores a snapshot in `wire:snapshot`; its `memo` "is used to
  store the information needed to identify and re-create the component" and
  holds `name` ([hydration](https://livewire.laravel.com/docs/hydration)).
  An element inside a Livewire root is reported as component `{name}`:
  `mapped` component. The file is `inferred` from the documented convention of
  the installed major version, and agnt checks it exists:
  - v3: class `app/Livewire/{StudlyName}.php`, view
    `resources/views/livewire/{kebab-name}.blade.php` (the docs' example:
    `app/Livewire/CreatePost.php`, `resources/views/livewire/create-post.blade.php`,
    [v3 components](https://livewire.laravel.com/docs/3.x/components));
  - v4: agnt checks, in order, the single-file form
    `resources/views/components/{path}/⚡{name}.blade.php`, the multi-file
    directory `resources/views/components/{path}/⚡{name}/`, the same two
    without the ⚡ (the emoji "is completely optional" and can be turned off
    in `config/livewire.php`), and the class-based v3 layout, which v4 still
    supports ([components](https://livewire.laravel.com/docs/components)).
    The first that exists is the `inferred` file; several existing ones give
    `candidates`; none gives `not_found: no file found for Livewire component
    post.create`.
  A Livewire component's markup can itself include Blade partials and
  components, so the element file stays a separate, text-searched claim.
  Livewire 2 (`wire:initial-data`) is out of scope; its elements get text
  search only.
- **Text search** over `resources/views` (§ 4.7) for everything else.
- **No annotator recommended.** Laravel documents no hook that wraps a
  view's output; `View::composer('*')` runs before rendering and cannot add
  output. The public but undocumented `Blade::precompiler` receives only the
  template string at compile time, writes into the compiled-view cache, cannot
  see the response type, and text placed before `@extends` or outside
  `@section` changes Blade inheritance. agnt does not build on it (D3).

**CSS.** With the Vite dev server running, `@vite` "will automatically detect
the Vite development server and inject the Vite client"
([Vite](https://laravel.com/php/docs/13.x/vite)); the plugin writes the dev
server's URL to `public/hot` (source). Vite's `css.devSourcemap` defaults to
`false` ([Vite shared options](https://vite.dev/config/shared-options.html)),
and agnt already hints it. Vite can deliver CSS two ways: a CSS entry
(`@vite('resources/css/app.css')`) as a `<link>` to the Vite server, or CSS
imported from JavaScript, injected as a `<style>` element
([Vite CSS](https://vite.dev/guide/features.html#css)). The `<link>` comes
from the Vite server's own origin (`http://localhost:5173` or `[::1]`), and
on-page editors § 11 refuses another origin. **Phase 4 starts with a probe**
(`TestLaravel_ViteCSSPaths`) recording, for each delivery path, what agnt does
today, whether a map is present, and whether hand-written rules and generated
Tailwind utilities map back to `resources/css/app.css`. The fix (proxying the
Vite origin, or reading through the daemon under § 3.3's origin rule) is
chosen from that record. Built assets under `public/build/` are generated and
labelled so.

**Tokens.** Laravel ships Tailwind ("All Laravel applications already include
Tailwind", [Vite](https://laravel.com/php/docs/13.x/vite)) with
`resources/css/app.css`; Tailwind v4 `@theme` custom properties (§ 5).

### 2.5 Django

**Detection.** Exists (`manage.py`). No change.

**Markup.**

- **No built-in HTML boundary comments.** The template API exposes
  `Template.origin` with `name` ("the full path to the template") and
  `template_name` ([origin API](https://docs.djangoproject.com/en/5.2/howto/custom-template-backend/#origin-api-and-3rd-party-integration),
  [template API](https://docs.djangoproject.com/en/5.2/ref/templates/api/)),
  but nothing writes it into the output. The `debug` option gives a file and
  line **only on errors** ("the relevant snippet of the template with the
  appropriate line highlighted", [templates](https://docs.djangoproject.com/en/5.2/topics/templates/)).
- `template_rendered` "is not emitted during normal operation of a Django
  server – it is only available during testing" ([signals](https://docs.djangoproject.com/en/5.2/ref/signals/#template-rendered)).
- django-debug-toolbar's Templates panel lists "Templates and context used,
  and their template paths" ([panels](https://django-debug-toolbar.readthedocs.io/en/latest/panels.html)),
  per request, without lines, and documents no HTTP interface. agnt does not
  scrape it.
- Jinja2 templates have `filename` ([Jinja API](https://jinja.palletsprojects.com/en/stable/api/)),
  also not written to output.
- **Text search** over the template roots below (§ 4.7). Django also reads `DIRS` from settings, which agnt cannot evaluate
  without running project code, so the search says which directories it
  covered.
- **No annotator recommended.** A custom loader is documented
  ([custom loaders](https://docs.djangoproject.com/en/5.2/ref/templates/api/#custom-loaders)),
  but file-level markers in source attribute a child's overridden
  `{% block %}` content to the parent file, and block-level markers break
  blocks rendered inside `<title>` or an attribute
  (`<body class="{% block body_class %}{% endblock %}">`). agnt does not
  build it (D4).
- Granularity: `candidates`.

**Template roots.** Every `templates/` directory under the project root, and
every `jinja2/` directory, where Django's Jinja2 backend looks inside apps
([Jinja2 backend](https://docs.djangoproject.com/en/5.2/topics/templates/#django.template.backends.jinja2.Jinja2)).

**CSS.** `runserver` serves static files itself in `DEBUG` ("`runserver` will
do this automatically when `DEBUG` is set to `True`",
[static files](https://docs.djangoproject.com/en/5.2/howto/static-files/))
through the configured finders; with duplicates, "the first file that is
found will be used" ([settings](https://docs.djangoproject.com/en/5.2/ref/settings/#staticfiles-finders)).
The finder order and `STATICFILES_DIRS` live in settings, which agnt does not
evaluate, and `python manage.py findstatic`
([staticfiles](https://docs.djangoproject.com/en/5.2/ref/contrib/staticfiles/#findstatic))
runs project code, so v1 does not call it. When the rule is found in several
files they are all listed and the result says "which one Django serves
depends on STATICFILES_FINDERS; precedence unknown", so a Django match is
`inferred` at best. A collected copy is a trap (editing it does nothing). A
candidate is labelled "possible collected copy", with the indicator that
fired, when its directory holds `staticfiles.json` (written by
`ManifestStaticFilesStorage` only,
[storage](https://docs.djangoproject.com/en/5.2/ref/contrib/staticfiles/#manifeststaticfilesstorage))
or a copy of Django admin's own static files (`admin/css/base.css`). Neither indicator is proof: a
project can override admin assets in an authoring directory, and a collection
made with the default `StaticFilesStorage` and no admin app shows neither.
The authoring candidates are always kept, and the limit is stated. django-vite and django-compressor
document no source-map behaviour; with django-vite in dev mode Vite serves the
CSS and the Laravel probe's outcome applies.

**Tokens.** CSS custom properties, Tailwind if present, SCSS through maps.

### 2.6 Signals agnt does not read

Each lacks a documented format or interface; reading it would be reverse
engineering:

| Signal | Why not |
|---|---|
| Blazor `<!--Blazor:{…}-->` markers | JSON schema documented nowhere |
| django-debug-toolbar's `/__debug__/` endpoints | internal; the docs list panels, not endpoints |
| Laravel Debugbar and Telescope data | no documented machine interface |
| Query Monitor's template panel | HTML only; documented headers and envelope carry no template data |
| Visual Studio Browser Link | protocol not published |
| WordPress `<link id="{handle}-css">` ids | core source only; agnt uses the `href` |
| ASP.NET `*.staticwebassets.endpoints.json` | file name documented, schema not; rule search replaces it |
| ASP.NET scope-id hashing | SDK source only; agnt reads ids from the served bundle |
| `Blade::precompiler` | public method, not in Laravel's docs (D3) |

## 3. CSS → source on these stacks

### 3.1 Source-mapped CSS

Unchanged: on-page editors § 11 resolves rules through Source Map v3. This
spec adds the stack hints of § 2 to `mapHint`, chosen by the project's
detected framework when the page shows no bundler runtime.

### 3.2 Plain CSS from static roots: rule search

Plain files are the common case on these stacks (WordPress themes, Django
`static/`, ASP.NET `wwwroot`, Propshaft load paths). The browser cannot read
project files, so the daemon does it. Two things are kept apart: **where the
rule occurs** in the project (an occurrence) and **whether that file is what
the server served** (the origin). Only the second earns `mapped`.

1. The page sends the daemon, over the control WebSocket, the stylesheet URL
   and the rule as the on-page editors § 11 locator found it **in the served stylesheet text**:
   the raw selector prelude, the at-rule chain and the raw declaration block.
   CSSOM serialisation is not used, because it rewrites colours, shorthands,
   quotes and nesting.
2. The daemon builds **candidate roots** from the stack: WordPress theme and
   plugin directories; Django `static/` directories; ASP.NET `wwwroot` and the
   `wwwroot` of each library project in the solution; Rails `app/assets/*`,
   `vendor/assets`. The URL's path under a documented prefix names a
   **preferred file**: `/wp-content/themes/<name>/…` (WordPress serves theme
   files directly; in a theme-only repo `<name>/` maps to the repository
   root, in a full install to `wp-content/themes/<name>/`, in Bedrock to
   `web/app/themes/<name>/`), `/_content/{pkg}/…` and paths under `wwwroot` (ASP.NET),
   `/static/…` (Django, but finder precedence is unknown, so never more than
   `inferred`), `/assets/…` with the pipeline's digest removed (Propshaft,
   Sprockets).
3. It tokenises each plain CSS file with the same locator (comments skipped,
   strings kept intact) and compares selectors, at-rule preludes and
   declarations separately. Runs of whitespace collapse to one space.
   Whitespace next to `{`, `}`, `;`, `,`, `>`, `+` and `~` is dropped.
   Only declarations also drop whitespace next to `:`. In selectors,
   `.card :hover` and `.card ::before` select descendants, so they must
   stay distinct from `.card:hover` and `.card::before`, just as
   `.card .title` stays distinct from `.card.title`.
   Hex colours compare case-insensitively. The comparison ignores one
   trailing `;` before `}`. It resolves `url(…)` arguments against
   their own stylesheet and compares them as **full paths** after removing the
   detected pipeline's digest from the file name. Digest forms are those the
   fixture goldens show for Propshaft and Sprockets; a served name with a
   hyphenated suffix of another form gives `not_found: unknown asset digest
   form in <url>`, never a plain "rule not found", and the weekly
   newest-release job (§ 8) refreshes the forms. Selector, at-rule chain and every declaration must be equal.
   The plain CSS locator skips preprocessor sources and reports their count
   separately from files it could not parse. Other minifier rewrites
   (`0.5` → `.5`, quote changes) are not normalised. If the served
   `.min.css` has an unminified sibling and the only match is the served
   file itself, or there are no matches, agnt reports `candidates` with
   "the served file is minified; its source is probably <sibling>".
   Multiple occurrences and matches in other files take precedence.
4. The result:
   - one occurrence, in the **preferred file**, on a stack whose documented
     URL-to-file rule is direct (WordPress theme and plugin files, ASP.NET
     `wwwroot` and `_content`, Propshaft) → `mapped`, `file:line:column`.
     `mapped` here means "the file the documented URL rule names contains the
     served rule". An app that rewrites static paths or adds its own file
     provider (ASP.NET permits both) is outside that rule; agnt cannot see
     it, and the method name (`static-root`) says what was relied on;
   - Sprockets: the preferred file is a manifest; when it holds `require` or
     `require_tree` directives ([Sprockets directives](https://github.com/rails/sprockets#directives))
     a unique occurrence in an authoring file under `app/assets/stylesheets`
     is `inferred` with "bundled into application.css by Sprockets";
   - one occurrence elsewhere, or on Django → `inferred`, with the preferred
     file named if it disagrees;
   - occurrences only in **generated or collected** files (Rails
     `app/assets/builds`, Laravel `public/build`, WordPress `build/`,
     possible Django collected copies) → `inferred`, labelled "generated:
     edit its source", plus that tool's source-map hint;
   - several authoring occurrences → `candidates`, up to 5 named, full count;
   - none → `not_found: no CSS file under <roots> contains this rule`.
5. Exclusions, always: `.git`, `node_modules`, `vendor` (Composer), `.venv`,
   `venv`, `__pycache__`, `bin`, `obj`, `storage`, `tmp`, `log`,
   `wp-content/uploads`. Each search reports `{complete, searched, total}`;
   `total` is the number found before a directory cap stopped enumeration,
   and `null` when even that was cut.
6. Caps: § 3.3's table. Above a cap: "searched N files; stopped at the cap;
   not found in those"; a single occurrence inside a partial search is
   `candidates`, never `mapped`.

### 3.3 One access policy for every daemon provenance read

Every daemon read for provenance goes through one reader with one contract:

- **Caller:** only a connection `controlCallerTrusted` accepts, and only for
  the project and proxy session that connection belongs to. An untrusted
  tunnel visitor gets a refusal.
- **Paths come from the daemon, never from the page.** The daemon lists the
  stack's roots itself. A path the page reports (an annotation, a component
  name, a bundle comment) is evidence to check: it is mapped to the project
  layout, resolved after following symlinks, and must be a regular file under
  an **eligible root for its operation** with an eligible extension (table
  below); otherwise the claim is `outside project` or `not_found`.
- **Answers** carry paths, lines, columns, scores and at most the matched
  rule's own text, never other file contents.
- **Network reads** (Vite-served CSS, `_content/` imports, the scoped bundle,
  WordPress REST) go only to the proxy's target origin or to a dev-server
  origin named in a project file (the URL in Laravel's `public/hot`,
  django-vite's dev server) **and** resolving only to loopback addresses, so
  a checked-in or tampered file cannot point the daemon at another host.
  Redirects are followed only within those origins, at most 3; imports to
  depth 4; at most 20 requests and 20 MB per lookup.
- **Config reads** are named files only, never a directory: for Rails
  `config/application.rb`, `config/environments/development.rb` and
  `config/initializers/*.rb`; never credentials, keys, `database.yml` or any
  non-`.rb` file under `config/`.

| Operation | Eligible roots | Extensions | Max read | Timeout |
|---|---|---|---|---|
| Rule search (§ 3.2) | stack CSS roots | `.css`, `.scss`, `.sass`, `.less` | 2,000 files, 50 MB, 10,000 directory entries | 5 s |
| Template text search (§ 4.7) | stack template roots | stack template extensions (`.erb`, `.html`, `.php`, `.blade.php`, `.cshtml`, `.razor`, `.jinja`, `.j2`) | 5,000 files, 20 MB, 20,000 directory entries | 5 s |
| Annotation and component path check | stack template roots, plus `app/Livewire` (Livewire classes, `.php`), `app/components` (ViewComponent, `.rb`), project plugin directories (WordPress, `.php`); `core:` paths are display-only, never read | as above, plus those | one stat per path | 1 s |
| ASP.NET companion scoped CSS (§ 4.2) | `Pages`, `Views`, `Areas`, `Components`, `Shared` of the app and of library projects in the solution | `.cshtml.css`, `.razor.css` | 500 files, 10 MB | 2 s |
| Config text reads (§ 4.5, lockfiles, `theme.json`, `styles/*.json`, `.wp-env.json`, `public/hot`) | named files only (above) | named files only | 1 MB each | 1 s |
| Bundle, import, REST fetches | origins above | `text/css`, `application/json` | 10 MB stylesheet, 5 MB map (the on-page editors § 11 limits), 256 KB JSON | 5 s |

The security boundary review (`security-boundary-review` skill) covers this
contract in Phase 1b.

## 4. Markup → template: mechanisms

### 4.1 Comment annotations (Rails now, agnt annotators later)

agnt reads the Rails format: a comment whose text, trimmed, is `BEGIN <path>`
or `END <path>`. agnt's annotators (§ 4.6) emit the same forms with logical
or `db:` paths, plus one **page record** comment, `agnt-template <path>`,
which names the page's enclosing template and opens no span.

**What a span proves.** A balanced BEGIN/END pair proves that the element is
inside the **output** of that file. That is the `enclosing` claim, and it is
`mapped`. For the `file` claim agnt uses the innermost span too, also
`mapped`, with its meaning stated in the method (`output containment`), except
in the cases below where the framework documents that another file's markup
lands inside the span:

- the innermost span is the page's **outermost** span (the layout: Rails
  renders the view first and the layout around it, so the layout's BEGIN
  encloses every other span), and that layout file's text contains a named
  yield (`yield :name`, `content_for(:name)`, `content_for?(:name)` in Rails;
  `RenderSection` or `RenderSectionAsync` in Razor). Neither framework marks
  where yielded content lands in the HTML
  ([content_for](https://guides.rubyonrails.org/layouts_and_rendering.html#using-the-content-for-method),
  [sections](https://learn.microsoft.com/en-us/aspnet/core/mvc/views/layout#sections)),
  so agnt cannot tell a literal layout element from yielded content. The
  `file` claim is then `candidates`: the layout itself and the views that
  call `content_for :name` / `@section name`, ranked by § 4.7 text match
  (method `content-for-search`), with the note "content_for/section output
  is indistinguishable from the layout's own markup". A layout without named
  yields keeps `mapped`.

agnt does not demote a mapped file because the element's text is missing
from it: text is often database content or a translation. Script-built
elements are a known limit of the method, stated in its documentation and in
the record's `notes` when agnt's mutation tracking recorded the element's
insertion outside a navigation.

**The walk.**

- BEGIN pushes; END pops when its path equals the top. The open entries are
  the element's chain; the innermost is its span.
- An END that does not match the top, or entries still open at the end of the
  document, make the page's annotations **unbalanced**: `not_found: template
  annotations are unbalanced (END app/views/x.html.erb does not match the open
  BEGIN app/views/y.html.erb)`, never a guess.
- Comments before `<html>` (a layout's BEGIN precedes the doctype) are part of
  the walk.
- Annotation text that appears as **text** (a partial rendered into `<title>`,
  `<textarea>` or an attribute shows `<!-- BEGIN` literally) is reported,
  because the user sees it too.
- **Revisions.** The walk's result is cached per document revision. A
  MutationObserver marks the cache stale when nodes are added or removed in a
  subtree that contains annotation comments or receives them (Turbo Frame
  replacement, Livewire morph, Blazor update, a body swap); staleness is
  coalesced and the walk is redone lazily before the next lookup.
- **Budget:** 200,000 visited nodes or 200 ms per walk, and 50,000 comment
  nodes; above any of them, `not_found: page too large to walk (…)`.

### 4.2 CSS isolation scopes (ASP.NET)

1. Find the scoped bundle from the page's stylesheet links (§ 2.3), fetch it
   and its `@import`s under § 3.3, split it into sections at the file
   comments.
2. For each section, read the companion source file the comment names
   (`/Pages/Index.cshtml.rz.scp.css` → `Pages/Index.cshtml.css` in the
   project, or in the library project for `_content/{PACKAGE ID}/…`).
3. **Scope-bearing rules** are the section's style rules, including those
   nested in `@media`, `@supports`, `@container` and `@layer`. `@keyframes`
   frames, `@font-face`, `@property` and `@page` are not scoped; they are
   compared with the source as they are. **Candidate scopes** are the bare
   attribute tokens `[x]` that appear in every scope-bearing rule of the
   section and in no selector of the source file. A section with no
   scope-bearing rule has no scope.
4. A candidate is the section's scope only if rewriting every source rule
   with it (the § 2.3 rewrite set) reproduces the section's served rules,
   rule for rule. Exactly one verified candidate → the scope belongs to this
   section's view; none or several → `not_found: could not verify the scope
   of <file>`.
5. Before a scope maps one view, agnt checks that the scope token appears in
   no other section of the bundle (verified or not). If it does (a shared
   `CssScope`), every section containing it is listed: `candidates`.
6. For the element: its own verified scope attribute gives the `file` claim
   (`mapped`, `css-scope`); otherwise the nearest ancestor with one gives
   the `enclosing` claim only, and the element file is text-searched.

### 4.3 Livewire components

Nearest ancestor with `wire:snapshot`; parse its JSON; read `memo.name`. A
malformed snapshot is `not_found: wire:snapshot is not valid JSON`. The
component's file is a separate `componentFile` claim (§ 6.1); the element's
own file can be a Blade partial the component includes and is text-searched.

### 4.4 WordPress hierarchy inference

Build the documented candidate list for the query type from body classes and
the REST inputs (§ 2.2); for each name in order, child theme then parent
theme; the first that exists is the `inferred` enclosing template. Unknown
query types, unknown theme identity, or a missing input that leaves several
candidates possible → `candidates` with the reason. Database content (§ 2.2)
is reported as its own claim.

### 4.5 When no annotations are seen (Rails)

agnt reports what it observed: "No Rails view annotations on this page." It
reads the named config files of § 3.3 as text (it does not run Ruby) and
gives the
**Copy** hint when no line assigns `annotate_rendered_view_with_filenames`
outside a comment (absent, or only in a commented-out line such as the
generated 6.1–7.1 file has). When an uncommented assignment exists and the
page still has none (a non-ERB handler, a cached page, a conditional or
`false` assignment), it says "an assignment exists in <file>:<line>, but no
annotations reached this page" and gives no hint.

### 4.6 agnt annotators (opt-in, decision-gated)

Small dev-only packages the user installs on purpose, each on documented
extension points only, each emitting the § 4.1 format:

| Stack | Package | Extension points | Gives |
|---|---|---|---|
| WordPress ≥ 6.1 | mu-plugin (Phase 2) | `wp_before_load_template` / `wp_after_load_template`, `template_include` at `PHP_INT_MAX` (recorded, unchanged), `render_block` for `core/template-part`, `the_content` in the main loop | classic headers, footers and parts `mapped`; main template recorded (classic: `mapped`; block: `template-canvas.php`, so the block template stays `inferred`); template parts and main-loop post content `mapped` (theme file or `db:`) |
| ASP.NET MVC / Razor Pages | NuGet, Development only (Phase 7, probe-gated) | `DiagnosticListener` for `BeforeViewPage` / `AfterViewPage`, writing to the page's `ViewContext.Writer`; skips `_ViewStart.cshtml` | views, partials, layouts `mapped`; not Blazor components. If the probe fails, the package is dropped and ASP.NET stays at scope-based mapping |
| Django | none (D4) | | |
| Laravel | none (D3) | | |

Common rules: nothing is written outside development (the framework's own
check: `wp_get_environment_type()` is `local` or `development`;
`IsDevelopment()`); nothing is written for non-HTML responses (WordPress:
front-end requests that are not REST, feeds, AJAX or embeds; ASP.NET: the
probe establishes whether the response content type is known when a view
starts rendering and, if it is not, the package only annotates requests whose
endpoint is a page or view result and whose `Accept` includes `text/html`,
and the probe must show that rule never annotates a non-HTML response in the
fixture; otherwise the package is dropped). The WordPress plugin decides
once, at `template_redirect`, and writes nothing for REST (`REST_REQUEST`),
AJAX (`wp_doing_ajax()`), feeds (`is_feed()`), embeds (`is_embed()`),
`robots` or favicon requests. A theme template that itself prints JSON or XML
is a known limit: the fixture includes one, and the test expects the plugin's
comments there to be reported, not hidden.
Neither hook tells the plugin the HTML context it writes into, so an
annotator **cannot prevent** a comment landing inside `<title>` or an
attribute when a theme loads a template part there; the § 4.1 reader detects
it at runtime and reports the file, and the fixtures include such a case.
Comment nodes generate no boxes and `:empty` ignores them (Selectors 3), and
the annotators write no text outside the comment. A comment can still change
script behaviour that walks `childNodes`, so the Phase 2 and Phase 7 tests
compare `document.title`, the attribute values of the fixture's
template-made elements, and the framework's own DOM updates with and without
the annotator, beside the pixel diff.

### 4.7 Text match: files and lines

One matcher finds candidate files (when no file is known) and lines (inside a
known or candidate file):

- **Tokens** from the element as served: `id`; its classes, minus
  **frequent** classes (those on more than 5% of the page's elements and on at
  least 10 elements, at most 200 of them), so a class used once on the page
  is always kept; and up to 80 characters of the element's own text, as
  phrases of 3+ consecutive words and single words of 6+ letters. Tag name
  only breaks ties.
- **Qualify** by one of three paths, each enough on its own: the element's
  `id` occurs; two or more kept classes occur in one window; a 3-word phrase
  occurs together with at least one other token. An element that can take
  none of the paths (no `id`, fewer than two kept classes, no phrase)
  abstains: `not_found: too little distinctive text or classes to search`. Text that templates translate (`{% trans %}`, `__()`, `@lang`,
  `t(…)`) is not in the file; classes and ids carry the search then.
- **Search** template files under the stack's roots: Rails `app/views`,
  `app/components`; Django `templates/` and `jinja2/`; Laravel
  `resources/views`; ASP.NET `Pages`, `Views`, `Areas/*/Pages`,
  `Areas/*/Views`, `Components`, `Shared`, in the app and in library projects
  of the solution; WordPress the theme's `*.php` and `template-parts/**/*.php`,
  `templates/*.html`, `parts/*.html`, `patterns/*.php`, and plugin
  directories in the project. Same exclusions as
  § 3.2. Template syntax is not parsed: `class="card {{ extra }}"` still
  matches `card`; tokens match on word boundaries.
- **Score** per 3-line window, for ranking only: `id` 3, a phrase 2, a class
  1, a word 1, each distinct token counted once. Overlapping windows merge to
  their best line; a file's score is its best window's. A window must
  satisfy a qualifying path to count.
- **Result:** a unique top score → one candidate; ties → all, up to 5 named,
  full count. Never `mapped`; the AI is told "likely; confirm before
  editing".
- **Index:** the search runs on the § 6.4 token index, not by rescanning
  files. Phrases are not indexed; a phrase is checked at query time inside
  the windows its words' postings share.

## 5. Design tokens

| Source | How agnt maps a value to it | Status |
|---|---|---|
| CSS custom properties | existing: the declaration's `var(--x)` and the defining rule (design library; on-page editors token chips); the defining rule's file by § 3 | as § 3 |
| WordPress `theme.json` | § 2.2: preset or `settings.custom` path → the theme file and line of the entry; computed comparison through a probe element | `inferred`, origin unknown; mismatch note |
| Tailwind v4 | `@theme` in CSS defines `--color-*`, `--spacing` and others; found as custom properties | as § 3 |
| Tailwind v3 | `tailwind.config.js` is code; agnt does not run it, and names the file as where theme values live | `candidates` (file) |
| SCSS variables | compiled away. When a source map's `sourcesContent` shows the mapped declaration's original text using `$name`, agnt searches the sources for `$name:` | `candidates` with count |
| Bootstrap `--bs-*` | defining rule is in a vendored file → "vendor token; override in your stylesheet" | as § 3, labelled vendor |

## 6. How provenance reaches the AI and the snapshot

### 6.1 The record

Every element in an attachment, and every node in the Redesign snapshot,
gets one `markup` record of independent claims. Each claim is a tagged union
on `status`:

| `status` | Required fields |
|---|---|
| `mapped` | `method`, and `path` (file claims), `chain` (enclosing), `name` (component) or `source` (content) |
| `inferred` | the same, plus `reason` |
| `candidates` | `method`, `reason`, `items` (≤ 5: `{path, line?, score}`), `count` |
| `not_found` | `method` (what was tried) and `reason` |

Claims: `enclosing` (the output span or page template), `file` (the element's
own template), `line`, `component` (Livewire name), `componentFile`,
`content` (database content), `theme` (WordPress theme identity). A claim
that does not apply is omitted, not `not_found`. Every claim produced by a
search carries `search: {complete, searched, total}` for that search.
Records also carry `notes` (fixed sentences for limits) and `hint` (§ 6.3).
`methods`: `rails-annotation`, `agnt-annotation`, `css-scope`,
`livewire-snapshot`, `livewire-convention`, `wp-theme-assets`,
`wp-hierarchy`, `wp-block-class`, `wp-post-content`, `static-root`,
`text-match`, `content-for-search`.

Three examples, which are also fixtures:

```json
{ "enclosing": { "status": "mapped", "method": "rails-annotation",
                 "chain": ["app/views/layouts/application.html.erb", "app/views/posts/index.html.erb", "app/views/posts/_card.html.erb"] },
  "file":      { "status": "mapped", "method": "rails-annotation", "path": "app/views/posts/_card.html.erb" },
  "line":      { "status": "candidates", "method": "text-match", "reason": "text match",
                 "items": [{ "path": "app/views/posts/_card.html.erb", "line": 14, "score": 5 }], "count": 1,
                 "search": { "complete": true, "searched": 1, "total": 1 } } }
```

```json
{ "component":     { "status": "mapped", "method": "livewire-snapshot", "name": "post.create" },
  "componentFile": { "status": "inferred", "method": "livewire-convention", "reason": "Livewire 4 single-file convention; file exists",
                     "path": "resources/views/components/post/⚡create.blade.php" },
  "file":          { "status": "candidates", "method": "text-match", "reason": "Laravel writes no template names into HTML",
                     "items": [{ "path": "resources/views/partials/tag-picker.blade.php", "line": 9, "score": 6 }], "count": 1,
                     "search": { "complete": true, "searched": 212, "total": 212 } } }
```

```json
{ "theme":     { "status": "inferred", "method": "wp-theme-assets", "reason": "theme stylesheet loaded from this directory",
                 "path": "wp-content/themes/acme" },
  "enclosing": { "status": "inferred", "method": "wp-hierarchy", "reason": "template hierarchy; template_include can change it",
                 "chain": ["wp-content/themes/acme/templates/single.html"] },
  "content":   { "status": "inferred", "method": "wp-post-content", "reason": "inside the single post-content block; body class postid-42",
                 "source": { "kind": "wp-post", "id": 42 } },
  "notes":     ["a Site Editor customisation, if any, overrides this file",
                "post-content output can include dynamic blocks and plugin filters"] }
```

For the snapshot this record is the `markup` member of the per-node
provenance. The snapshot path owns node ids and message shape (snapshot to
Figma § 11, Q1 and Q2); this spec adds one member and changes nothing else.
A JSON Schema for the record (`markup.schema.json`) and a shared golden
(`markup-snapshot.json`, three nodes) are Phase 1a deliverables; the contract
test validates every formatter fixture against the schema and checks the
golden against whichever form the snapshot path chooses (inline member or
side table keyed by node id), so the two pieces of work cannot drift without
a failing test.

### 6.2 The message

Both message formatters (on-page editors § 11, Presentation) add one
`markup:` line per element block, before the `rule:` line. Shared fixtures
`markup-mapped`, `markup-inferred`, `markup-candidates`, `markup-not-found`,
`markup-content` pin the wording:

```text
markup: app/views/posts/_card.html.erb (Rails view annotation: the element is in this file's output), likely line 14 (text match, 1 match); inside app/views/posts/index.html.erb ← app/views/layouts/application.html.erb
markup: inside app/views/layouts/application.html.erb where it yields :sidebar (Rails view annotation); the markup likely comes from content_for :sidebar in app/views/posts/show.html.erb:3 (text search, 1 of 1)
markup: Pages/Index.cshtml (CSS isolation scope b-3xxtam6d07, verified against Pages/Index.cshtml.css); no line found by text match
markup: template wp-content/themes/acme/single.php, inferred from the template hierarchy (body: single single-post); a plugin can change it through template_include. Element likely in wp-content/themes/acme/parts/card.php:9 (text match, 1 of 1)
markup: inside the post-content output of post 42 (database); edit it in the block editor, or in the block or plugin that renders it
markup: Livewire component "post.create" (component file resources/views/components/post/⚡create.blade.php by the Livewire 4 naming convention); element likely in resources/views/partials/tag-picker.blade.php:9 (text match, 1 of 1); not proven. Laravel writes no template names into HTML
markup: no Rails view annotations on this page; to add them, put config.action_view.annotate_rendered_view_with_filenames = true in config/environments/development.rb. Text search found 2 candidates: app/views/posts/_card.html.erb:14, app/views/shared/_teaser.html.erb:6
```

### 6.3 Surfacing a dev setting

agnt never edits project files. When a `hint` is present, the Inspect panel
shows one muted row per page, "Map elements to templates: <setting> in
<file>", with **Copy**, **Dismiss** (remembered per project) and **Ask AI to
add it**. The row is generic: it renders any record's `hint`. On WordPress
the first hint is the dev plugin's install line (Phase 2); in Phase 1 the row
is exercised by fixture hints. The same hint
appears once in the AI message. **Ask AI to add it** (D6) drafts that
request for the AI; the AI makes the change through its normal,
user-approved edit. agnt has no apply button and edits nothing itself.

The `currentpage` tool reports the page's provenance sources so the AI can
plan before the user selects anything:
`markup_sources: {rails_annotations: "on", css_scopes: 3, livewire: 0, wp_hierarchy: "n/a", annotator: "none"}`.

### 6.4 Cost bounds for a whole snapshot

A Redesign snapshot can ask for hundreds of nodes at once, so work is shared
and bounded:

- **One comment walk per document revision** (§ 4.1) produces the element →
  chain map; per-node lookups read it.
- **One token index per project.** The daemon builds an inverted index over
  the template roots (class, id and word tokens → file and line; phrases are
  checked at query time, § 4.7) and
  a rule index over the CSS roots (canonical rule key → file and line). Both
  are built lazily on the first request, under § 3.3's read caps.
  - Memory: 64 MB per project and 256 MB per daemon; least recently used
    projects are evicted first. An index that hit a cap is **partial**, and
    every answer from it carries `complete: false`.
  - Freshness: before answering, the daemon re-lists the roots when the last
    listing is older than 2 s, picking up new, deleted and renamed files, and
    re-reads files whose size or modification time changed.
  - A snapshot's 1,000 lookups become posting-list intersections, not 1,000
    file scans.
- **Deduplication:** nodes with identical token sets, and rules with
  identical canonical text, are looked up once.
- **Budgets:** provenance for at most 1,000 nodes and 10 s per snapshot.
  Nodes past either get `not_found: snapshot provenance budget reached (N of
  M nodes resolved)`, in the record and in the snapshot's limits list. A newer
  selection or snapshot cancels outstanding work for an older one.
- **Measured, not assumed:** `BenchmarkSnapshotProvenance` runs on a
  synthetic project of 5,000 template files and 500 stylesheets (generated,
  no real app data) with a 1,000-node snapshot, cold and warm. Phase 1b is
  done only when the warm run resolves every node within the budget on a
  fleet runner and the cold run resolves at least 90% of them; the numbers go
  in the phase report. After Phase 1b the benchmark runs in the nightly stack
  E2E job (`make bench-provenance`) and fails on a regression past those
  thresholds.

## 7. What is achievable, per stack

| Stack | Element → file, no setup | With one dev setting | With agnt's annotator | Lines | Plain CSS | Tokens |
|---|---|---|---|---|---|---|
| Rails ≥ 7.2 new app | **mapped** (on by default): the element is in that file's output; content_for content gives candidates | n/a | not needed | candidates (text match) | rule search; builds labelled generated | Tailwind v4, custom properties |
| Rails older / upgraded | candidates | **mapped** (one line in development.rb) | not needed | candidates | as above | as above |
| WordPress block theme | template inferred, block type, post content in post-content blocks; element file candidates | none | parts and main-loop post content mapped; block template inferred | candidates | rule search | theme.json presets inferred with checks |
| WordPress classic theme | template inferred; element file candidates | none | main template, headers, footers, parts, main-loop content **mapped** | candidates | rule search | theme.json if present |
| ASP.NET Razor Pages / MVC | **mapped** for elements with a verified scope; candidates otherwise | none | views, partials, layouts mapped (probe-gated; dropped if the probe fails) | candidates; scoped CSS rules to line | rule search | custom properties, Bootstrap vendor |
| Blazor | mapped for scoped components; candidates otherwise | none | not planned | candidates | as above | as above |
| Laravel | Livewire component mapped, file inferred; candidates | none | not planned (D3) | candidates | rule search; Vite after the probe | Tailwind v4 |
| Django | candidates | none | not planned (D4) | candidates | rule search, `inferred` at best (precedence unknown) | custom properties |

## 8. Fixtures

One small app per stack, written for this test, synthetic content only, under
`testdata/stacks/<stack>/`, each with its own `LICENSE` and a lockfile pinning
every dependency. Same shape everywhere:

- a layout, a page that extends it, a partial or component included twice
  with different arguments, content captured for the layout (`content_for`,
  `@section`, `{% block %}`) and one element built by script after load;
- one plain stylesheet from the static root, a scoped or component stylesheet
  where the stack has them, a compiled stylesheet with a source map where the
  stack's default tooling makes one, and a generated copy (build output or
  collected copy);
- two design tokens the stack's way;
- a generic `<div>` and a utility-only element, for the abstain rule; an
  element whose text comes from the database; a template part loaded inside
  `<title>` (for the literal-annotation check);
- an **expected-outcome table** (`expected.json`): per fixture element, the
  expected status, method, path, line and reason of each claim. Done-when
  criteria in § 10 refer to it. Each entry names the **source claim** it pins
  where that claim comes from framework source rather than docs (for example
  `rails-8.1-begin-newline`, `livewire-4-single-file-path`,
  `wp-body-class-template-pattern`, `aspnet-scope-pseudo-element-placement`),
  so a golden difference says which claim it invalidates.

| Stack | Contents | Runs with | Licence |
|---|---|---|---|
| Rails | ERB layout/view/partial, one ViewComponent, Propshaft, tailwindcss-rails; matrix: 7.1 generated (annotations commented out), 7.2, 8.0 and 8.1 (BEGIN-comment newline) | `ruby:3.4` image, `bin/rails server` | fixture Apache-2.0; Rails MIT |
| WordPress | a block theme (templates, parts, `theme.json` with `settings.custom`, one style variation), a classic child theme of a classic parent, a custom post type shown in REST and one not, posts of lorem ipsum; the mu-plugin for Phase 2 | Playground CLI `server` with explicit `--mount` of each theme (and the mu-plugin) under `wp-content`, pinned `--wp` and `--php` versions (PHP in WebAssembly, SQLite); a second job on the official `wordpress` + `mariadb` images with the same mounts for the Apache path. Both jobs run the child-theme cases | theme GPL-2.0-or-later in its own directory (D5); WordPress GPL |
| ASP.NET | a solution with a Razor Pages app (an MVC area, a Blazor component page) and a Razor class library with its own scoped component and `wwwroot`; `.cshtml.css` and `.razor.css` with `::deep`, a pseudo-element, a selector list, `@media` and `@keyframes`; a shared and a custom `CssScope`; one view with no scoped CSS; a `@section`; Bootstrap in `wwwroot/lib`; `MapStaticAssets` on | `mcr.microsoft.com/dotnet/sdk:10.0`, `dotnet run --no-launch-profile` with `ASPNETCORE_ENVIRONMENT=Development` on http | fixture Apache-2.0; ASP.NET MIT; Bootstrap MIT |
| Laravel | Blade layout/view/component, a Livewire 3 and a Livewire 4 variant, Vite + Tailwind v4 with both CSS delivery paths | `php:8.4-cli` + Composer + Node; `php artisan serve` and `npm run dev` as two processes (no `pcntl` dependency) | fixture Apache-2.0; Laravel and Livewire MIT |
| Django | DTL templates with `extends`, an overridden `block`, `include`; one Jinja2 template; a project `static/` and an app `static/` with a same-named file; a collected copy with admin static | `python:3.13` image, `manage.py runserver` | fixture Apache-2.0; Django BSD-3 |

**Two tiers.**

- **Host-safe (default suite):** golden HTML and CSS captured from each
  running fixture are checked in (`testdata/stacks/<stack>/golden/`), and jsdom
  and Go tests run against them. No framework needed.
- **Stack E2E (`stacke2e` build tag, `make test-stacks`):** runs each fixture
  in its container on a fleet runner, regenerates the goldens with a fixed
  capture script (`testdata/stacks/capture.sh`: fixed request order, fixed
  seed data, a fixed port, cookies cleared) and fails on any difference after
  normalising only volatile values, each by a named rule: CSRF tokens, nonce
  values, Livewire ids and snapshot checksums, asset digests, ports, and
  timestamps. Comment text, class names, attribute names and every attribute
value not covered by a named rule are never normalised.
  A loud skip without Docker or Podman, like `make test-ssh`. CI runs it
  nightly and on changes under `testdata/stacks/` or the provenance code.
- **Catching new framework releases:** pinned locks cannot see a release by
  themselves, so a weekly job runs the stack E2E tier once more with the
  locks updated to the newest releases of the pinned major versions and opens
  an issue on any golden difference.

## 9. Competitors and these stacks

Checked 2026-12-19, from each vendor's public pages.

| Tool | How it works | Server-rendered stacks |
|---|---|---|
| v0 | "VM-backed chats in v0 run inside an isolated virtual machine"; "v0 detects Next.js, Vite, and generic Node.js projects" ([sandbox](https://v0.app/docs/sandbox)) | no PHP, Python, Ruby or .NET |
| Bolt | WebContainers in the browser; "Bolt only supports JavaScript-based backends, so languages such as PHP or Python aren't compatible" ([supported technologies](https://support.bolt.new/reference/supported-technologies)) | no |
| Lovable | own sandbox; new projects are TanStack Start, earlier "React + Vite" ([blog](https://lovable.dev/blog/building-apps-using-tanstack-start)); visual edits inside its preview ([blog](https://lovable.dev/blog/introducing-visual-edits)) | no |
| Builder.io | Visual Copilot generates code for many JS frameworks and HTML ([docs](https://www.builder.io/c/docs/generate-code)); Fusion connects to a Git repository ([blog](https://www.builder.io/blog/introducing-fusion)) | not documented for Rails, Django, PHP or .NET templates |
| Onlook | now a desktop canvas that starts your own dev server and hands edits to Claude Code or Codex: "it works with all web frameworks or languages your dev server already supports" ([README](https://github.com/onlook-dev/onlook)) | runs them; documents no element-to-template mapping. The closest competitor in shape |
| Stagewise | the injected toolbar packages are deprecated ("replaced by the stagewise CLI", [npm](https://www.npmjs.com/package/@stagewise/toolbar)); now an agentic IDE with a built-in browser ([README](https://github.com/stagewise-io/stagewise)) | framework-agnostic browser; template mapping not documented |
| React Grab, LocatorJS, click-to-component | read React (LocatorJS also Preact, Solid, Vue, Svelte) dev-mode source metadata for `file:line` ([React Grab](https://github.com/aidenybai/react-grab), [LocatorJS](https://github.com/infi-pc/locatorjs), [click-to-component](https://github.com/ericclemmons/click-to-component)) | no |
| WordPress Site Editor | WordPress's own visual editor for block themes; changes are "saved in their site's database" ([templates](https://developer.wordpress.org/themes/templates/introduction-to-templates/)) | WordPress only; edits the database, not theme files |
| Visual Studio Browser Link | select an element, see "what markup and source it's correlated to in Visual Studio" ([docs](https://learn.microsoft.com/en-us/aspnet/core/client-side/using-browserlink)) | ASP.NET only, Visual Studio only |
| Laravel Boost | an MCP server giving coding assistants "your app's schema, logs, and exact package docs" ([Boost](https://laravel.com/php/ai/boost)) | Laravel; no browser or element view. Complementary |

The gap: tools that run any dev server (Onlook, Stagewise) do not document
mapping an element to a server template; tools that map elements to source
do it for JS component frameworks; the stack-native tools serve one stack
each. agnt's claim, once Phases 1–3 ship, is narrow and checkable: on Rails
and ASP.NET it names the template file where the framework marks it, on
WordPress it names the template and says it is inferred, and on every stack
it says how it knows.

## 10. Phases, named tests, done-when

All tests use the § 8 fixtures; done-when criteria mean "matches
`expected.json`", which encodes the allowed fallbacks (an annotations-off page
expects candidates, a shared scope expects candidates). Every guard is
mutation-checked once (break it, see a behavioural assertion fail, restore).

Order (user decision D1, 2026-12-19): **WordPress first**, then its dev
plugin, then ASP.NET, Laravel and Django; **Rails last**. The shared pipeline
is proven on WordPress rather than on Rails, the cheapest stack, because
WordPress is the most valuable: "WordPress is used by 57.3% of all the
websites whose content management system we know. This is 37.6% of all
websites" ([W3Techs](https://w3techs.com/technologies/details/cm-wordpress), 2026-12-19).
Rails moves forward only if the shared pipeline needs proving on a stack with
native annotations before the WordPress plugin lands.

| Phase | Content | Depends on |
|---|---|---|
| 1 | Shared pipeline (1a record, 1b reader and searches) and WordPress native | nothing |
| 2 | WordPress dev plugin, with the comment walk | 1 |
| 3 | ASP.NET | 1 |
| 4 | Laravel | 1 |
| 5 | Django | 1 |
| 6 | Rails | 1, and the comment walk from 2 |
| 7 | ASP.NET annotator: only if its probe passes and a user asks for it | 3 |

### Phase 1a: shared record, proven on WordPress

The record and its JSON Schema (§ 6.1), `markup-snapshot.json`, the
`markup:` message line, the hint row with **Copy**, **Dismiss** and **Ask AI
to add it** (D6), `currentpage` sources, and the fixture harness, run against
**checked-in WordPress golden HTML**. The record is standalone: agnt attaches
it to an element in the AI message now, and to the snapshot's per-node record
when the snapshot path takes it (§ 6.1). It starts with a
**contract-and-counterexample gate**: the schema, the golden, `expected.json`
for the WordPress goldens, and a shared negative-outcome table (partial
searches, semantically different CSS that canonicalises closely, conflicting
theme signals, REST unavailable) are written and reviewed first. No later
phase ships while any row of that table yields a `mapped` claim.

Tests: schema validation of every `markup-*` formatter fixture; the
`markup-snapshot.json` contract test; `TestNegativeOutcomes_NoFalseMapped`;
`markup-hint.test.js` (Copy, Dismiss remembered per project, Ask AI drafts
a request and edits nothing).

Done when: WordPress golden pages give every claim status the native
mechanisms produce in both formatters, all fixtures validate against the
schema, and the negative table yields no `mapped` claim.

### Phase 1b: reader, indexes and searches

The access contract (§ 3.3), the indexes and rule search (§ 3.2, § 6.4), the
text matcher (§ 4.7).

Tests: `TestRuleSearch_{UniqueInPreferred,PreferredDisagrees,GeneratedOnly,TwoCopies,DigestedURL,UnknownDigestForm,SameBasenameDifferentURL,DescendantVsCompound,MinifiedSibling,StringWhitespaceKept,CapIsPartial}`;
`TestProvenanceReader_{SymlinkOutsideRoot,PageSuppliedPathOutside,WrongExtension,ConfigSecretsRefused,UntrustedCallerRefused,ForeignOriginRefused,NonLoopbackDevOriginRefused,RedirectOffOrigin,AggregateCap}`;
`TestTextMatch_{TieListsAll,AbstainsOnGenericDiv,IdAloneQualifies,TwoClassesQualify,SingletonClassKept,FrequentClassDropped,CapIsPartial}`;
`TestIndex_{NewFileSeen,DeletedFileDropped,MemoryCapMarksPartial}`;
`TestSnapshotProvenance_{BudgetNodes,BudgetTime,CancelOnNewSelection}`;
`BenchmarkSnapshotProvenance`.

Done when: the reader refuses every case above; the benchmark meets § 6.4's
numbers on a fleet runner; the security boundary review is recorded;
`make test-js` and the touched packages pass with `-race`.



### Phase 1c: WordPress (native)

Tests: `TestDetect_WordPress{FullInstall,Bedrock,ThemeRepo,ChildThemeRepo,PluginRepo,ClassicThemeWithThemeJSON}`,
`TestDetect_WPLocalStacks` (wp-env with and without `port`, DDEV, Lando,
compose), `TestWP_LocalHTTPSTLSFallback` (a self-signed local HTTPS upstream
standing in for DDEV; real DDEV is not run in CI), `TestWP_NoPortRedirectThroughProxy`,
`wp-hierarchy.test.js` (single, page with assigned template, `template:
"default"`, `page-{slug}` via REST, custom post type via `rest_base`, type not
in REST → canonical-link slug marked inferred, nothing available →
candidates, parent's specific template beats child's `index.php`, missing
parent theme), `wp-content.test.js` (post-content block with one post, query
loop without ID, classic theme → content `not_found`),
`TestWP_ThemeJSONTokens` (preset, `settings.custom`, style-variation mismatch
note, core default preset), stacke2e `TestStack_WordPress{Playground,Apache}`.

Done when: a theme repo opened in agnt starts or attaches to WordPress
through the proxy without a port redirect, and every fixture element on both
themes matches `expected.json`.

### Phase 2: WordPress dev plugin (D2)

This phase also builds the comment walk (§ 4.1), which the plugin's spans
need and Rails reuses in Phase 6. Walk tests: `markup-annotations.test.js`
(balanced, nested, unbalanced END with both paths in the reason,
pre-doctype BEGIN, literal annotation text in `<title>`, subtree
replacement marks the walk stale, node and time budgets).


Tests: `TestWPPlugin_LogicalPaths` (theme, parent theme, plugin, core;
container paths in both jobs), `TestWPPlugin_LoadTemplateSpansBalanced`,
`TestWPPlugin_TemplateIncludeRecordedLast` (another filter at a lower
priority changes the template; the record shows the final value),
`TestWPPlugin_TemplatePartThemeAndDB`, `TestWPPlugin_ContentMainLoopOnly`
(excerpt, REST, feed and a secondary query outside the main loop
unannotated), `TestWPPlugin_NestedSecondaryLoopInsideMainLoop` (the span
names the nested loop's post), `TestWPPlugin_LaterSamePriorityTemplateFilter`
(6.8: recorded as `inferred`; 6.9: the final value), `TestWPPlugin_FilteredContent`
(a plugin filter adds markup inside the span; the message names filters),
`TestWPPlugin_JSONPageTemplate`,
`TestWPPlugin_NoOutputOutsideDevelopment`, `TestWPPlugin_TitlePartDetected`
(the reader reports the literal comment), pixel diff with and without the
plugin, `document.title` and template-made attribute values unchanged,
block-editor preview still loads.

Done when: every element the plugin covers (§ 4.6) is `mapped` per
`expected.json`, other elements keep their Phase 1c status, and the pixel diff
is zero.

### Phase 3: ASP.NET

Tests: `TestDetect_AspNetFrameworks` (pages, MVC with area, Blazor),
`aspnet-scope.test.js` (view, Blazor component, Tag Helper element without
scope, custom `CssScope` id, shared scope → candidates, attribute selector in
the authored rule not taken for the scope, library bundle `@import` with a
`_content/` comment, fingerprinted bundle URL, bundle without comments →
not_found), `TestAspNet_ScopedRuleForwardRewrite` (plain, `::deep`,
pseudo-element, selector list, `@media`, `@keyframes` unscoped, unsupported
form → not_found), `TestAspNet_WwwrootRuleSearch`, `TestAspNet_VendorLabel`,
stacke2e `TestStack_AspNet`.

Done when: every fixture element matches `expected.json`: elements with a
uniquely verified scope map to their view or component, shared scopes and
unscoped elements give candidates with reasons, and scoped rules map to their
source line.

### Phase 4: Laravel

Tests: `TestLaravel_ViteCSSPaths` (first: records, for the `<link>` entry
and the JS-imported `<style>` path, today's behaviour, map presence, and
whether hand-written rules and generated utilities map; then asserts the
chosen fix), `livewire-name.test.js` (v3 layout, v4 single-file, multi-file,
non-emoji, class-based in v4, nested components, malformed snapshot, no file
→ not_found), `TestDetect_LaravelStacks` (Sail, Herd, Valet attach),
`TestLaravel_TextMatchCandidates`, stacke2e `TestStack_Laravel`.

Done when: every fixture element matches `expected.json`; with
`css.devSourcemap` on, hand-written rules in `resources/css/app.css` map to
their lines on every delivery path the probe kept, and generated Tailwind
utilities take the utility-class path of on-page editors § 11; with it off,
the hint appears.

### Phase 5: Django

Starts with a probe, `TestDjango_PublicAppsProbe`: text match and rule search
run against two public open-source Django projects pinned by commit (for
example Wagtail's bakerydemo and djangoproject.com's own site; both are
public BSD-licensed repositories, so no private app data), recording how
many sampled elements get a candidate and how many static rules are
`inferred` versus `candidates`. If text match yields a usable top candidate
for fewer than half the sampled elements, the phase ships the host-safe tier
and Phase 1b's generic behaviour only, and the container E2E job is deferred.

Tests: `TestDjango_StaticDuplicatesPrecedenceUnknown`,
`TestDjango_PossibleCollectedCopy` (manifest indicator, admin-copy indicator,
`TestDjango_AdminOverrideIsNotProofOfCollection`, default storage without
admin → no label and the stated limit), `TestDjango_TextMatchExtendsBlock`
(element from an overridden block → the child template ranks first),
`TestDjango_Jinja2Root`, stacke2e `TestStack_Django`.

Done when: every fixture element matches `expected.json`; authoring
candidates are always kept beside possible collected copies; duplicates say
precedence is unknown.

### Phase 6: Rails

Tests: `TestRails_AnnotationGoldens` (7.2, 8.0, 8.1), `rails-chain.test.js`
(on the Phase 2 comment walk: layout → view → partial, partial used twice, `content_for` element →
candidates from `content-for-search`, database text does not demote the
file), `TestRails_NoAnnotationsHint` (generated 7.1 file with the
commented-out line → hint; uncommented `true` with no annotations → "an
assignment exists" and no hint), `TestRails_PropshaftDigestRuleSearch`,
`TestRails_SprocketsRequireTree` (on a Sprockets variant of the fixture),
`TestRails_BuildsLabelledGenerated`, `TestRails_TailwindRailsNoMapHint`,
stacke2e `TestStack_Rails`.

Done when: every fixture element matches `expected.json` on all four Rails
versions, and a plain stylesheet rule maps to `file:line`.

### Phase 7: ASP.NET annotator (probe-gated, on request)

Probe first: comments land around views, partials and layouts and never
inside Tag Helper output; `_ViewStart` is skipped; the content-type question
in § 4.6 is answered. If the probe fails, the package is dropped and § 7's
cell says so. Then: environment guard, non-HTML responses untouched, pixel
diff, `@section` content (`aspnet-section.test.js`, expecting the
`content-for-search` candidates of § 4.1).

Done when: views, partials and layouts in the fixture are `mapped` per
`expected.json`, other elements keep their Phase 3 status, and the pixel diff
is zero.

## 11. Risks

| Risk | Containment |
|---|---|
| A framework release changes a comment or class format | goldens per version; nightly regeneration; weekly newest-release job |
| Hierarchy inference is wrong because a plugin filters the template | `inferred` status and the note; the mu-plugin records the final template |
| Containment attributes `content_for` / `@section` content to the layout | layout-yield rule gives `content-for-search` candidates (§ 4.1); script-built elements noted when tracking saw them |
| Text match points at the wrong file | `candidates`, "not proven" wording, ties listed, abstain rule |
| A unique rule match is in a copy, not the source | occurrence and origin kept apart; `mapped` only for a direct URL-to-file stack and the preferred file; copies labelled |
| Daemon reads become a way to read the project from a tunnel | one access policy (§ 3.3): trusted callers, under-root files, locations not contents |
| Annotator comments break pages | non-HTML skipped; literal-text check; layout and DOM-update tests |
| Snapshot provenance is slow on large projects | shared index, deduplication, node and time budgets with loud `not_found` |
| Brownfield apps with several stacks (a Django API and a WordPress front end) | detection lists every stack found; each page reports the stack whose markers it carries |

## 12. Decisions (user, 2026-12-19)

1. **D1, order.** WordPress first, then ASP.NET, Laravel and Django. Rails
   only if the shared pipeline needs proving first; otherwise last (§ 10).
2. **D2, annotators.** The WordPress dev plugin: yes, right after the
   WordPress phase (Phase 2). The ASP.NET helper only if its feasibility
   probe passes and someone asks for it (Phase 7).
3. **D3, Laravel annotator:** no. Laravel stays at Livewire names and
   candidates.
4. **D4, Django annotator:** no.
5. **D5, WordPress test theme:** kept in this repository with its own
   GPL-2.0-or-later `LICENSE` file, in its own directory; test data, never
   built into agnt.
   The dev mu-plugin that agnt prints (`internal/provenance/wpplugin`) is
   MIT, decided 2026-12-19: MIT is GPL-compatible, which is what WordPress
   asks of plugins, and it keeps GPL code out of the Apache-2.0 binary.
6. **D6, hint actions:** **Copy**, **Dismiss** and **Ask AI to add it**,
   which drafts the request for the AI. agnt edits nothing itself.
7. **D7:** all of this is free.
8. **D8, container tests:** nightly (and on changes to the fixtures or the
   provenance code), plus a weekly run against the newest framework
   releases.

## Non-goals

- Editing templates. agnt names the location; the AI edits.
- Reading databases. WordPress content and Site Editor customisations are
  named, not fetched; the only WordPress data agnt requests is a published
  post's `slug` and `template` from the public REST API.
- Running project code to learn configuration (`manage.py`, `rails runner`,
  `php artisan`) in v1.
- Production servers. Everything here is for the dev server the user runs.
- WordPress multisite in v1. A network's per-site `home_url()` and REST roots
  interact with the proxy's host handling; until a fixture covers a
  subdirectory network, agnt says "multisite detected (`MULTISITE` in
  wp-config.php): provenance is untested here" and otherwise behaves as for
  a single site.
