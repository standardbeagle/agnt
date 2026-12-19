# Design editors that bridge design and code (December 2026)

Research for agnt's on-page design tools and for the
[snapshot-to-Figma spec](../design/2026-12-18-snapshot-to-figma.md).
Checked 2026-12-18 from public sources only. Each claim carries its source.

How sources were checked:
- Official documentation and pricing pages were read directly where they
  loaded. Where only a third-party listing was found, the entry says
  "third-party".
- GitHub repository status (archived or active) was read from the GitHub API
  on 2026-12-18.
- "Not documented" means we looked and found nothing. It does not mean the
  feature is absent.
- User-reported weaknesses come from forums, Reddit, GitHub issues and review
  sites. They are anecdotes, not measurements, and each line is our summary,
  not a quotation.
- Scope: tools that move a design between a person, code and an AI, plus
  the Figma import and export surfaces agnt would build on. Vector editors
  without a code bridge and AI site generators without a design surface were
  not surveyed.
- Reddit, G2 and Product Hunt refuse automated fetches. Their threads were
  found by search, and each link resolves, but we did not re-read their full
  text.

## Why this matters for agnt

agnt's design tools exist so a developer or designer can tell the AI exactly
what a design should be. They are not meant to cover all of DevTools. The
question for each tool below is how a design gets from a person to the AI
(or into code), and how much the receiving end can trust it:
- a screenshot;
- a DOM capture;
- the tool's own model;
- a Figma file.

## Summary table

"Edits" says what the tool changes:
- **live page**: the running app in a browser;
- **own model**: the tool's canvas or document;
- **source**: files in the repository, written by the tool;
- **snapshot**: a copy of the page.

| Tool | What it is | Design → AI or code | Edits | Components / states | Figma round trip | Entry paid price |
|---|---|---|---|---|---|---|
| **Pencil** (pen.dev, was pencil.dev) | AI design canvas in the IDE and desktop | Own `.pen` JSON model in the repo, read and written over local MCP | Own model | Components, variables; state variants not documented | Import `.fig` and paste from Figma; no export documented | $16/user/mo (billing basis not stated) |
| **Onlook** | Open-source visual editor for React apps | Live app plus source | Live page and source | Repo components; pseudo-states not documented | None documented | Free (desktop); teams by quote |
| **Stagewise** | Open-source agentic IDE with a browser | Live DOM and selected-element context | Source (through its AI) | No design model | None documented | Free (AGPL); paid tiers unverified |
| **Builder.io Fusion / Visual Copilot** | Figma-to-code plus a visual editor on your repo | Figma plugin data; indexed repo | Live preview and source (PRs) | Maps Figma components and variants to repo components | Figma → code; separate free HTML-to-Figma plugin | $24/user/mo (Pro) |
| **Figma Make** | Prompt-to-app inside Figma | Prompts plus Figma frames and libraries | Own code project | Uses team libraries | Frames in; **Copy design** pastes a static snapshot back | Figma seat plus AI credits |
| **Figma Dev Mode + MCP server** | Figma's developer surface and AI bridge | Figma's own model (`get_design_context`, variables, Code Connect) | Figma file (`use_figma`, `html_to_figma`, `generate_figma_design`) | Strong on the read side; writes from HTML are plain layers | Both directions, as separate one-way tools | Third-party: Dev seat $12/mo, Full seat $16/mo (Professional, annual); MCP call caps per seat |
| **html.to.design** | Figma plugin, Chrome extension and MCP: web page → Figma | DOM capture | Snapshot in Figma | Auto layout, styles and variables; hover → component variants | Into Figma only | $12/user/mo annual, $18 monthly |
| **Anima** | Design-to-code (Figma plugin, Playground, VS Code) | Figma data, URL clone, prompts | Own code project; source via VS Code | Figma variants → code components | Both (Copy to Figma; Storybook → Figma) | Unverified (third-party figures vary) |
| **Locofy** | Figma-to-code with its own models | Figma data | Own builder; repo via CLI/MCP | Figma components → code | Into code only | Unverified (pricing page did not render; third-party: $40/mo Hobby) |
| **Framer** | Hosted visual site builder | Own model | Own model (hosted) | Components with variants and interactive states | Figma → Framer only | Third-party: $10/site/mo (Basic, annual) |
| **Webflow** | Hosted visual site builder and CMS | Own model; Figma-to-Webflow sync | Own model; DevLink to React | Components, variants, pseudo-class states | Figma → Webflow only | Site and workspace plans (May 2026 restructure) |
| **Plasmic** | Visual builder for React codebases | Own model; registered code components | Own model, synced to the repo | Component, global and interaction variants | Figma → Plasmic only | $39/mo (Starter, billed yearly) |
| **Subframe** | Code-first UI builder (React + Tailwind) | Own model; screenshots pasted from Figma | Own model, synced one way to the repo | Components; states unverified | None (screenshots only) | Unverified (vendor page links elsewhere; third-party: ~$20–29/editor/mo) |
| **Codux** (Wix) | Visual IDE for React | Source | Source | React components | None documented | **Discontinued** |
| **Penpot** | Open-source design tool built on CSS flex/grid | Own model; MCP server over its plugin API | Own model | Components, variants, tokens | Import via a community plugin; no `.fig` export | Free; third-party: $7/editor/mo (Unlimited) |
| **tldraw make-real** | Sketch → working HTML demo | Screenshot to a vision model | Generated HTML snapshot | None | None documented | Free (BYO key); repository archived |
| **v0** (Vercel) | AI app generator with Design Mode | Prompts, Figma import, screenshot plus element context | Live preview → regenerated source | Code components | Figma → v0 only | Third-party: ~$20/mo |
| **Tempo** | Visual IDE over React and other codebases | Live dev server plus repo | Source | Repo components | Figma plugin in; no export documented | Unverified (pricing page did not render) |
| **UXPin Merge / Forge** | Design canvas with real coded components | Synced component libraries | Own model → JSX export | Real component props and states | Figma → UXPin only | Third-party: $29/seat/mo (Core, annual) |
| **VisBug** | Chrome extension: point, click and restyle | None (no AI hand-off) | Live page, lost on reload | DOM only | None documented | Free; **repository archived** |
| **Polypane** | Developer browser with many viewports, now with MCP | Live DOM, audits, screenshots over MCP | Live page; the AI edits source | Forces pseudo-states | None documented | €9/mo (Individual, yearly) or €12 monthly |
| **Cursor Design Mode** | Click, draw or speak on the running app in Cursor's browser | Element details incl. computed styles plus annotations | Source, through Cursor's AI | Repo code; no state controls documented | None documented | Cursor plans |
| **Paper** | HTML/CSS-native design canvas with MCP | Own HTML/CSS model, read and written over MCP | Own model | Components with props and slots | Token sync (third-party); export not documented | $16/editor/mo annual |
| **Google Stitch** | Prompt → UI and code (Google Labs) | Own generated model; MCP | Own model | Not documented | Export to Figma (built on divRIOTS) | Unverified |
| **Magic Patterns** | AI prototyping canvas | Prompts and its own code | Own sandboxed code | Not documented | Export to Figma by paste; import unverified | $20/mo (Starter workspace) |
| **React Grab** | Pick an element, copy its React source location | React fiber → file, line, component stack | Nothing (context only) | React component tree | None documented | Free (MIT) |
| **Chrome DevTools MCP** | Google's MCP server for a live Chrome | Accessibility tree, DOM, computed styles, screenshots | Live page (scripts); the AI edits source | None | None documented | Free (BSD-3) |
| **Lovable** | AI app builder with a preview toolbar | Prompts, element selection, Figma plugin or `.fig` upload | Source in its hosted workspace | Not documented | Figma in only | Unverified |
| **agnt** (for reference) | Daemon and reverse proxy with on-page design tools | Live page plus each change's rule and stylesheet source; boards as JSON and HTML in the repo | Live page preview; the AI writes source | Design library families and variants; CSS state graph | None today (this spec proposes it) | Free; Pro for app-wide features |

Prices are the cheapest paid tier, checked 2026-12-18 on the vendor's page
unless the cell says "third-party" (a listing site, linked in the tool notes)
or "unverified". Third-party figures are there for scale, not to be quoted.

## Findings that matter most

1. **Getting a web page into Figma is solved, and others are ahead.**
   - html.to.design's free tier produces auto layout, text and colour styles,
     local variables, several viewports and light and dark themes. Its
     optional mode turns hover effects into components with variants.
   - Figma's own `html_to_figma` and `generate_figma_design` produce "flat
     layers, without a connection to your libraries".
   - Builder.io, Anima, Figma Make, Magic Patterns and Stitch each paste or
     export layers into Figma.

   Component-level links to code do exist (Code Connect, Anima's Storybook
   path, Builder, UXPin Merge). None of them documents a link from each layer
   property back to the CSS declaration and source line it came from, or a
   way to read a designer's edits back as changes to those declarations. An
   agnt Figma export has to win on that link, not on layer quality.
2. **Figma's MCP server is now two-way, but as separate one-way tools.**
   - Reading: `get_design_context` and `get_variable_defs` are strong, with
     Code Connect mapping components to code.
   - Writing: `use_figma` runs Plugin API code, and two tools import HTML.
   - Nothing ties a written layer back to the code it came from.
   - Calls are capped per seat: View or Collab seats get 20 a month, Dev
     seats 200 a day. That shapes any workflow built on it.
3. **"Edit the live app, the AI writes the code" is crowded.** Onlook,
   Stagewise, Cursor Design Mode, v0 Design Mode, Builder Fusion, Tempo and
   Lovable ([preview toolbar](https://docs.lovable.dev/features/preview-toolbar))
   all do a version of it, and several write source themselves or open pull
   requests. Several are tied to one stack: Onlook's README targets Next.js
   with Tailwind, Subframe React with Tailwind, React Grab React; Codux was
   React only. agnt does not write source: its AI does. What agnt sends is
   different: the exact property, the old and new value, the state or width
   scope, and the rule and file the value lives in.
4. **States are rarely taken from real CSS.**
   - Code-first builders (Framer, Webflow, Plasmic, Subframe, UXPin) model
     states inside their own model.
   - Figma-to-code tools (Anima, Locofy, Builder) read the states a designer
     drew in Figma.
   - Polypane and DevTools can force pseudo-states by hand.
   - html.to.design documents a hover import; we found no other state option
     documented.

   We found no surveyed tool that documents enumerating the states a
   component's existing stylesheet defines. agnt's CSS state graph is built to
   do that; its extraction and sealed rendering are built (phases S0–S2), its
   planning and findings are in progress (S3–S4).
5. **The market is unstable.**
   - Codux is discontinued.
   - The `tldraw/make-real` and `GoogleChromeLabs/ProjectVisBug` repositories
     are archived. (`penpot/penpot-mcp` is archived too, but because it moved
     into the main Penpot repository, which is consolidation, not decline.)
   - Pencil renamed itself pen.dev.
   - Stagewise went from a browser toolbar to an "agentic IDE".

   Building on documented interfaces such as Figma's MCP server and Plugin
   API is safer than building on any one product's capture format.

## Tool notes

### Pencil (pen.dev) — and which "Pencil" is which

- **Which is which.**
  - *pen.dev* (formerly pencil.dev) is the AI design canvas covered here.
    pencil.dev now redirects to pen.dev (checked 2026-12-18).
  - The *Evolus Pencil Project* is an older open-source GUI prototyping app
    with stencils ([pencil.evolus.vn](https://pencil.evolus.vn/),
    [GitHub](https://github.com/evolus/pencil)).
  - *Pencil2D* is an animation app, and *Pencil Spaces* (pencilspaces.com) is
    a virtual classroom. Neither is relevant here.
- **What it does.** An infinite canvas in the IDE and on the desktop. Designs
  live in the repo as `.pen` JSON. A local MCP server gives Claude Code,
  Codex, Cursor and other assistants read and write access. Export is "any
  frame as HTML and CSS/Tailwind in one click" ([pen.dev](https://www.pen.dev/)).
  Thoughtworks Radar placed it in "Assess" in April 2026 and noted that "unlike
  Figma … it runs a bidirectional local MCP server"
  ([Thoughtworks](https://www.thoughtworks.com/radar/tools/pencil)). Figma's
  MCP server has since gained write tools.
- **Components and states.** Components with overrides, and variables
  ([pen.dev](https://www.pen.dev/)). State variants are not documented.
- **Figma.** Imports `.fig` files and pasted Figma layers
  ([pen.dev](https://www.pen.dev/)). A Chrome extension pastes web pages onto
  the canvas. No export to Figma is documented.
- **Price.** Free; Pro $16/user/mo; Ultra $48/user/mo as displayed. The page
  has a monthly/annual toggle ("Save 20%") and does not say which billing the
  figures are ([pen.dev/pricing](https://www.pen.dev/pricing)).
- **Weaknesses users report.** Early compared with Figma: weaker auto layout,
  no state variants, no multiplayer for non-technical stakeholders
  ([r/UXDesign](https://www.reddit.com/r/UXDesign/comments/1qjlq5l/pencildev_reviews/)).

### Onlook

- **What it does.** An open-source (Apache-2.0, ~28k stars) visual editor that
  runs your React app and writes changes back to the source
  ([GitHub](https://github.com/onlook-dev/onlook)). It is now a desktop app
  for Mac, Windows and Linux
  ([pricing](https://www.onlook.com/pricing)).
- **How it works.** The README says it runs "on any Next.js + TailwindCSS
  project" ([GitHub](https://github.com/onlook-dev/onlook)). Its marketing
  pages claim wider framework support
  ([onlook.com/for/react](https://onlook.com/for/react)).
- **Components and states.** Uses the repo's components. Pseudo-state editing
  is not documented.
- **Figma.** None; the pricing page lists Next.js, React, Vite, Storybook and
  shadcn/ui as integrations.
- **Price.** Free download; teams by quote.
- **Weaknesses users report.** Install and onboarding failures on complex
  codebases, and preview disconnects
  ([issues](https://github.com/onlook-dev/onlook/issues)).

### Stagewise

- **What it does.** It began as a browser toolbar that sent a selected
  element's DOM to the AI in your IDE. Its site now describes "an open-source,
  next-generation agent orchestrator for software engineers"
  ([stagewise.io](https://stagewise.io/)). AGPL-3.0, active
  ([GitHub](https://github.com/stagewise-io/stagewise)).
- **Edits.** Source, through its AI. It has no design model or states.
- **Figma.** None documented on its site.
- **Price.** The open-source build is free. A third-party listing shows Pro
  ~$20/mo ([theaiagentindex](https://theaiagentindex.com/agents/stagewise)).
  This is unverified.
- **Weaknesses users report.** Users disliked a move away from bridging to
  Cursor and VS Code ([r/cursor](https://www.reddit.com/r/cursor/comments/1mh0n0u/do_you_know_any_alternatives_to_stagewise/)),
  and the picker sees iframes and canvas UIs as one box
  ([r/cursor](https://www.reddit.com/r/cursor/comments/1l2e3ni/ive_just_taken_my_vibe_coding_to_the_next_level/)).

### Builder.io Visual Copilot and Fusion

- **What it does.**
  - Visual Copilot turns Figma designs into code mapped to your components
    ([builder.io](https://www.builder.io/blog/figma-to-code-visual-copilot)).
  - Fusion is a visual editor over your Git repo that opens pull requests
    ([launch](https://www.builder.io/blog/introducing-fusion)).
- **Components and states.** Maps Figma components to repo components
  ([builder.io](https://site.builder.io/c/docs/figma-components)).
- **Figma.**
  - Figma → code is the core product.
  - A free Builder plugin converts "any HTML code or webpage into fully
    editable Figma designs", with auto layout support in beta
    ([builder.io](https://www.builder.io/blog/html-to-design), 2025-08-06).
- **Price.** Free; Pro $24/user/mo; Team $40/user/mo, annual
  ([pricing](https://www.builder.io/pricing)).
- **Weaknesses users report.** Setup effort, credit burn, and Figma files
  without clean auto layout producing broken layouts
  ([G2](https://www.g2.com/products/builder-io/reviews?qs=pros-and-cons)).

### Figma Make

- **What it does.** Prompt-to-app inside Figma. Its output is its own React
  project.
- **Figma.** Takes frames and libraries in. **Copy design** pastes the
  preview into Figma Design with matching variables bound, but "the layers
  are a snapshot … not linked to the Make file" and "aren't automatically
  tied to your design system"
  ([help](https://help.figma.com/hc/en-us/articles/35060759685015-Copy-a-Figma-Make-preview-as-design-layers)).
- **Price.** Included in Figma seats and metered in AI credits. Credit
  figures come from third-party write-ups
  ([genvibe](https://genvibe.pro/blog/figma-make-pricing)).
- **Weaknesses users report.**
  - Credits run out fast
    ([r/FigmaDesign](https://www.reddit.com/r/FigmaDesign/comments/1rxqv5a/figmamake_ai_credit_plan_and_prices_are_shit_in/)).
  - Output is hard to bring back into a production design system
    ([r/FigmaDesign](https://www.reddit.com/r/FigmaDesign/comments/1kx14tv/figma_make_is_impressive_but_im_struggling_with/)).

### Figma Dev Mode and the Figma MCP server

- **Read tools.**
  - `get_design_context`: reference code (React + Tailwind by default) plus a
    screenshot.
  - `get_metadata`: an XML outline of ids, names, types, positions and sizes.
  - `get_variable_defs`, `get_screenshot`.
  - Code Connect.

  Source: [tools and prompts](https://developers.figma.com/docs/figma-mcp-server/tools-and-prompts).
- **Write tools (remote server only).**
  - `use_figma` runs Plugin API JavaScript.
  - `html_to_figma` turns self-contained HTML into "plain layers only — does
    NOT use your Figma design system, components, or variables".
  - `generate_figma_design` captures a running page "as flat layers, without
    a connection to your libraries". When the target file already has
    matching library variables, it binds them
    ([code to canvas](https://developers.figma.com/docs/figma-mcp-server/code-to-canvas/)).
  - A February 2026 feature request says the capture "converts everything to
    raw Figma geometry" and ignores Code Connect-mapped components. It has
    had no staff reply
    ([forum](https://forum.figma.com/suggest-a-feature-11/figma-mcp-generate-figma-design-should-resolve-html-elements-to-existing-library-components-instead-of-raw-frames-51286)).
- **Limits.** MCP calls per seat:
  - Full seat: 5,000 a day (Professional), 7,500 (Organization), 10,000
    (Enterprise).
  - Dev seat: 200 a day (600 on Enterprise).
  - View or Collab seat: 20 a month.

  "Rate limits apply to tools that read data from Figma"; some write tools are
  exempt, and the page does not say whether `use_figma` is. Editing a design
  file needs a Full seat and edit access; a Dev seat inspects. Source:
  [rate limits](https://developers.figma.com/docs/figma-mcp-server/rate-limits-access/),
  [forum on seats](https://forum.figma.com/ask-the-community-7/edit-access-issue-with-figma-dev-mode-for-professional-plan-21564).
- **Grid auto layout** is a third auto layout flow on all plans, with
  fixed, hug and fractional tracks, spans and auto placement
  ([help](https://help.figma.com/hc/articles/31289469907863)). It is in the
  Plugin API as `layoutMode = 'GRID'`
  ([docs](https://developers.figma.com/docs/plugins/api/properties/nodes-layoutmode)).
- **Price.** Professional Dev seat ~$12/mo and Full seat ~$16/mo, annual
  (third-party: [usecarly](https://www.usecarly.com/blog/figma-pricing/)).
- **Weaknesses users report.**
  - The 200-call Dev seat cap
    ([r/FigmaDesign](https://www.reddit.com/r/FigmaDesign/comments/1xg2o4n/200_mcp_calls_a_day_is_stupid/)).
  - Context overload on large frames, and reliance on clean auto layout in the
    source file
    ([r/FigmaDesign](https://www.reddit.com/r/FigmaDesign/comments/1m2jv2c/figma_mcp_server_disappointment/)).

### html.to.design (divRIOTS)

- **What it does.** Imports a URL, a local HTML file or a Chrome-extension
  capture into Figma. It also has an MCP tab, so an AI can push HTML into
  Figma ([docs](https://html.to.design/docs/mcp-tab/)).
- **Import options** ([docs](https://html.to.design/docs/import-options/)):
  - "Use Autolayout";
  - "Create styles & variables";
  - "Use existing local styles";
  - viewports from 390 to 1920 px, light and dark themes;
  - "HTML layer names";
  - "For hover effects", which imports hover effects "as components with 2
    or more variants, linked with a prototype interaction".

  Auto layout, variables, viewports and themes are listed as core features,
  hover import under prototype features, and none of them under PRO
  ([free features](https://html.to.design/docs/free-features)). The same page
  lists "Capture as a code layer".
- **Variables.** Created from detected "colors, typography styles, spacing
  units" ([blog](https://html.to.design/blog/new-feature-create-variables)).
  The blog does not say whether it reads CSS custom properties.
- **Figma.** Into Figma only. The reverse direction is a separate product.
- **Price.** 10 free imports, then 10 a month. PRO is $18/user/mo, or $12
  annual ([pro plan](https://html.to.design/docs/pro-plan/)).
- **Weaknesses users report.** Complex sites import as "div soup" that needs
  cleanup
  ([r/UXDesign](https://www.reddit.com/r/UXDesign/comments/1efzj0o/thoughts_on_figma_htmltodesign/)).

### Anima

- **What it does.** Figma, URLs or prompts to React, Vue or HTML code
  ([animaapp.com](https://www.animaapp.com/figma)).
- **Figma.** Both directions:
  - **Copy to Figma** turns a Playground preview into layers with "frames and
    auto-layout". It needs a paid plan and costs one chat credit per export
    ([docs](https://docs.animaapp.com/docs/copy-to-figma)).
  - A Storybook-to-Figma path builds component libraries
    ([blog](https://www.animaapp.com/blog/product-updates/figma-library-from-storybook-with-anima/)).
- **Components.** Figma variants become code components
  ([support](https://support.animaapp.com/en/articles/8136746-create-and-export-reusable-figma-components)).
- **Price.** Unverified: third-party listings disagree; see
  [pricing](https://www.animaapp.com/pricing).
- **Weaknesses users report.** The free tier blocks real evaluation, and
  complex layouts need cleanup
  ([Product Hunt](https://www.producthunt.com/products/anima-app/reviews)).

### Locofy

- **What it does.** Figma to many frameworks, using its own "Large Design
  Models". It has a CLI and MCP for assistants.
- **Components.** Pushes repo components for mapping
  ([docs](https://www.locofy.ai/docs/cli/design-system/figma-components/)).
- **Figma.** Into code only.
- **Price.** Unverified: the pricing page did not render for us. A search
  summary of it gives Hobby $40/mo and Pro $80/mo, metered in tokens
  ([pricing](https://www.locofy.ai/pricing)).
- **Weaknesses users report.** Needs carefully prepared Figma files, and
  tokens drain during iteration
  ([forum](https://forum.figma.com/ask-the-community-7/is-anyone-using-the-locofy-plugin-37035)).

### Framer

- **What it does.** A hosted site builder with AI. Components have variants
  and interactive states
  ([academy](https://www.framer.com/academy/lessons/component-variants-in-framer)).
- **Figma.** Figma → Framer only.
- **Price.** Per site. Third-party: Basic $10/site/mo annual
  ([studiohuncho](https://www.studiohuncho.com/blog/framer-pricing)); listings
  disagree on the details.
- **Weaknesses users report.** No production code export (lock-in), and
  pricing changes
  ([r/framer](https://www.reddit.com/r/framer/comments/1mc7mad/any_reliable_way_to_export_framer_site_in_2025/)).

### Webflow

- **What it does.** A visual builder and CMS with Webflow AI.
  - Components have variants and pseudo-class states
    ([university](https://university.webflow.com/videos/component-variants)).
  - DevLink exchanges components with React
    ([devlink](https://webflow.com/feature/devlink)).
  - Figma-to-Webflow syncs styles, variables and auto layout in
    ([help](https://help.webflow.com/hc/en-us/articles/33961260854675-Figma-to-Webflow-plugin-and-app)).
- **Figma.** Into Webflow only.
- **Price.** Plans were restructured in May 2026
  ([help](https://help.webflow.com/hc/en-us/articles/51059955082387-Updated-pricing-and-simplified-plans-for-May-2026)).
- **Weaknesses users report.** Renewal price jumps and confusing licensing
  ([r/webflow](https://www.reddit.com/r/webflow/comments/1mdhvcx/why_does_webflow_make_hosting_so_expensive_and/)).

### Plasmic

- **What it does.** A visual builder that registers your React components.
  It has component, global and interaction variants
  ([docs](https://docs.plasmic.app/learn/variants/)).
- **Figma.** Figma → Plasmic import
  ([docs](https://docs.plasmic.app/learn/importing-from-figma/)).
  - We found no export to Figma.
  - A Plasmic staff reply from 2022 says designs cannot be resynced from
    Figma, "mainly because Figma cannot represent the needed structure and
    concepts"
    ([forum](https://forum.plasmic.app/t/can-i-resync-designs-from-plasmic-to-figma/700)).
- **Price.** Free; Starter $39/mo, Pro $103/mo, Scale $399/mo, billed yearly
  ([pricing](https://www.plasmic.app/pricing)).
- **Weaknesses users report.** A steep learning curve for data and code
  components ([G2](https://www.g2.com/products/plasmic/reviews)).

### Subframe

- **What it does.** A canvas that maps to React, Tailwind and Radix. It syncs
  one way into your repo with a CLI
  ([docs](https://docs.subframe.com/develop/concepts/syncing-components)).
  It has an MCP server.
- **Figma.** Only as pasted screenshots
  ([docs](https://docs.subframe.com/design/ask-ai/image-to-design)).
- **Price.** Free, Pro and Custom
  ([plans](https://docs.subframe.com/admin/pricing-and-plans)); the docs link
  to a pricing page we could not read. Pro ~$20–29/editor/mo is third-party
  and unverified.
- **Weaknesses users report.** Locked to React and Tailwind
  ([designwhine](https://www.designwhine.com/subframe-review-a-design-tool-production-ready/)).

### Codux (Wix)

Discontinued. The site reads "The Codux journey may be over…" and points to a
successor, DAZL ([codux.com](https://www.codux.com/)). The
`wixplosives/codux-versions` repository is archived; its last push was
2025-02-05.

### Penpot

- **What it does.** An open-source design tool whose model is CSS flex, CSS
  grid and SVG.
- **MCP server.** Penpot's MCP server lets an AI "read, edit and create across
  every project and file in your team", hosted or local
  ([penpot.app](https://penpot.app/ai/mcp-server)). The earlier
  `penpot/penpot-mcp` repository is archived; its README says its contents
  "have been fully integrated into the main Penpot repository"
  ([GitHub](https://github.com/penpot/penpot-mcp)).
- **Figma.** Import through a community exporter plugin
  ([GitHub](https://github.com/penpot/penpot-exporter-figma-plugin)).
- **Price.** Free self-hosted and free cloud tier; third-party: Unlimited
  $7/editor/mo ([community](https://community.penpot.app/t/penpots-pricing-all-you-need-to-know/8131)).
- **Weaknesses users report.** Slow on large files, and migrating from Figma
  libraries takes work
  ([r/Penpot](https://www.reddit.com/r/Penpot/comments/1ffgnfg/struggling_with_penpot_performance_what_are_your/)).

### tldraw make-real

- **What it does.** Sends a screenshot of a sketch to a vision model and gets
  a single HTML file back
  ([story](https://tldraw.dev/blog/make-real-the-story-so-far)).
- **Components, states, Figma.** None.
- **Status.** The repository is archived; its last push was 2026-02-18
  ([GitHub](https://github.com/tldraw/make-real)).

### v0 (Vercel)

- **What it does.** Design Mode selects an element in the live preview and
  edits it in a panel or in words. On **Apply**, it sends "your edits, along
  with any instructions and screenshots, to the chat", and v0 regenerates the
  project ([docs](https://v0.app/docs/design-mode)).
- **Figma.** Figma import ([docs](https://v0.app/docs/figma)). No export back
  ([community](https://community.vercel.com/t/exporting-v0-generated-designs-back-to-figma/35325)).
- **Price.** Third-party: ~$20/mo entry paid tier, credit-based
  ([emergent](https://emergent.sh/learn/v0-pricing)).
- **Weaknesses users report.** Credit loss on broken fixes
  ([r/vercel](https://www.reddit.com/r/vercel/comments/1lw0uyl/whats_everyones_experience_with_v0dev_do_you_hate/)).

### Tempo

- **What it does.** A visual IDE over a local dev server, with canvases kept in
  Git ([docs](https://docs.tempo.new/product/canvas)). Figma comes in through
  a plugin.
- **Price.** Unverified: the pricing page did not render for us.
- **Weaknesses users report.** The AI claims edits it did not make
  ([Product Hunt](https://www.producthunt.com/products/tempo-labs/reviews)).

### UXPin Merge and Forge

- **What it does.** Real coded components (Git, Storybook, npm) on a design
  canvas. Forge is the AI assistant that generates layouts from them
  ([uxpin.com](https://www.uxpin.com/merge-ai)).
- **Figma.** In only, through a copy-paste plugin
  ([docs](https://www.uxpin.com/docs/getting-started/figma-uxpin-plugin/)).
- **Price.** Third-party: Core $29/seat/mo annual
  ([better-design](https://better-design.com/blog/uxpin)).
- **Weaknesses users report.** Engineering setup to expose component
  libraries ([G2](https://www.g2.com/products/uxpin/reviews)).

### VisBug

- **What it does.** Point-and-click restyling on any page. Edits are lost on
  reload and there is no hand-off to an AI
  ([ZDNet](https://www.zdnet.com/article/google-launches-visbug-a-chrome-extension-for-point-and-click-web-design/)).
- **Status.** The repository is archived; its last push was 2026-08-03
  ([GitHub](https://github.com/GoogleChromeLabs/ProjectVisBug)).

### Polypane

- **What it does.** A Chromium-based developer browser.
  - Polypane 32 (2026-11-18) added **Automation**: an MCP server and CLI. An
    AI reads its accessibility, overflow and console reports across panes,
    fixes "a specific element you point at", and takes screenshots
    ([automation](https://polypane.app/automation/)).
  - It does not fill passwords or one-time codes.
- **States.** Forces pseudo-states
  ([docs](https://polypane.app/docs/elements-panel/)).
- **Weaknesses users report.** Subscription-only pricing, and Chromium-only
  rendering ([r/webdev](https://www.reddit.com/r/webdev/comments/ugy1ps/sizzy_vs_polypane/)).
- **Price.** 14-day trial; Individual €9/mo billed yearly (€12 monthly);
  Business €12/seat/mo yearly ([pricing](https://polypane.app/pricing/)).

### Cursor Design Mode

- **What it does.** You click an element, draw on the page or speak, and
  Cursor's AI edits the code. The AI receives element details, including
  computed styles ([blog](https://cursor.com/blog/design-mode), 2026-06-05).
- **States and Figma.** Not mentioned.
- **Weaknesses users report.** Moving from a CSS sidebar to prompts made small
  exact tweaks slower
  ([forum](https://forum.cursor.com/t/cursor-design-mode/172997)).

### Paper

- **What it does.** A design canvas that is real HTML and CSS, with a
  read-write MCP server
  ([better-design](https://better-design.com/blog/paper-design)).
- **Price.** Free with 100 MCP calls a week. Pro $16/editor/mo annual, or $20
  monthly ([pricing](https://paper.design/pricing)).
- **Components.** Components with props and slots
  ([blog](https://paper.design/blog/components)).
- **Figma.** Token sync (third-party:
  [designtools.fyi](https://designtools.fyi/tools/paper)). Layout import and
  export are unverified.
- **Weaknesses users report.** Setup needs IDE and MCP wiring, and the free
  tier's 100 MCP calls a week run out fast (third-party:
  [uxpilot](https://uxpilot.ai/paper-design)).

### Google Stitch

- **What it does.** Prompt to UI and code, from Google Labs
  ([Google](https://developers.googleblog.com/stitch-a-new-way-to-design-uis/)).
  Hands designs to coding assistants through MCP
  ([codelab](https://codelabs.developers.google.com/design-to-code-with-antigravity-stitch)).
- **Figma.** Export to Figma, powered by divRIOTS's code.to.design since
  2026-02-26 ([divriots](https://divriots.com/blog/divriots-powers-google-stitch-export-feature/)).
- **Weaknesses users report.** Output degrades after repeated small edits on
  one screen ([r/FigmaDesign](https://www.reddit.com/r/FigmaDesign/comments/1rd2a94/google_stitch_figma_make/)).

### Magic Patterns

- **What it does.** An AI prototyping canvas.
- **Figma.** **Export to Figma** by copy and paste; "every card … goes to
  Figma, laid out the same way"
  ([docs](https://www.magicpatterns.com/docs/documentation/exporting/overview)).
- **Price.** Starter $20/mo, Business $100/mo, monthly billing
  ([pricing](https://www.magicpatterns.com/pricing)).
- **Weaknesses users report.** Complex flows look generic and need cleanup
  ([r/VibeCodersNest](https://www.reddit.com/r/VibeCodersNest/comments/1sab0vo/found_an_alternative_to_magic_patterns_and_figma/)).

### Lovable

- **What it does.** An AI app builder. Its preview toolbar selects elements on
  the running preview and edits them, with the AI changing the project's
  source ([docs](https://docs.lovable.dev/features/preview-toolbar)).
- **Figma.** Figma plugin and `.fig` upload in
  ([docs](https://docs.lovable.dev/integrations/figma)); no export documented.
- **Weaknesses users report.** Credits drain in debugging loops
  ([r/lovable](https://www.reddit.com/r/lovable/comments/1le45id/the_problem_with_lovable/)).

### React Grab

- **What it does.** Pick an element in a React app to copy its file, line,
  component stack and HTML for an AI
  ([react-grab.com](https://www.react-grab.com/)). MIT, active.
- **Edits.** Nothing: it is a hand-off tool only.
- **Weaknesses users report.** Shadow DOM and iframe edge cases
  ([changelog](https://github.com/aidenybai/react-grab/blob/main/packages/react-grab/CHANGELOG.md)).

### Chrome DevTools MCP

- **What it does.** Google's MCP server for a live Chrome. It reads the
  accessibility tree, DOM, computed styles, console, network and performance,
  and runs scripts
  ([GitHub](https://github.com/ChromeDevTools/chrome-devtools-mcp), ~64k
  stars). It has no design model.
- **Weaknesses users report.** Token cost of large snapshots and tool schemas
  ([issue 340](https://github.com/ChromeDevTools/chrome-devtools-mcp/issues/340)).

## Where competitors are ahead of agnt

- **Writing source themselves.**
  - Onlook, Builder Fusion, Tempo and Subframe write or sync code directly,
    with Git branches or pull requests.
  - agnt's edits are previews plus an exact request. The AI does the writing,
    so the result is only as good as the AI applying it.
- **Framework-aware component mapping.**
  - React Grab and Onlook map an element to its React component and JSX line.
  - Builder, Anima, Locofy and Code Connect map Figma components to code
    components.
  - agnt maps a value to its stylesheet rule and source, not to a component
    file.
- **Figma, in both directions.** Anima, Builder, Magic Patterns, Figma's own
  tools and html.to.design all put layers into Figma today; agnt does not.
  html.to.design already adds auto layout, styles, variables, viewports,
  themes and hover variants.
- **Design canvases.**
  - Pencil, Paper, Penpot and Figma are full design tools: vectors, a mature
    component model and, for Figma and Penpot, multiplayer.
  - agnt's boards are layouts built from HTML and CSS stencils, with
    wireframe and hi-fi looks. They are not a vector design tool.
- **Hosting and collaboration.** Framer, Webflow and Figma are hosted and
  multiplayer. agnt is local-first; sharing goes through its publish plane.

## What agnt can do that these can't

Read this heading as "what we found no surveyed tool documenting". Absence of
documentation is not proof of absence. Each item says what is built in agnt
today and what is still in progress.

1. **Each change names the rule it belongs in.** An Inspect edit reaches the
   AI as:
   - the element, the property, and the old and new value;
   - the scope: base, a pseudo-class, a pseudo-element, `@media` or
     `@container`, or a combination;
   - the authored rule and file the value comes from, and how many other
     elements that rule styles.

   Sources: `site/docs/features/on-page-design.md`,
   `docs/design/2026-12-16-on-page-editors.md` § 0. Cursor sends computed
   styles; v0 sends edits plus screenshots; neither documents the source rule.
2. **States taken from the real stylesheet (partly built).** For one
   component (free) or a whole crawl (Pro), the CSS state graph reads the
   state space out of the CSS itself. Extraction and sealed rendering are
   built and passed in real Chrome (S0–S2, 2026-12-18); the planning, the
   Matrix view and the findings below are in progress (S3–S4). That covers classes, attributes, pseudo-classes, ancestors,
   and media and container context. It renders those states in a sealed
   headless browser and, once S4 lands, reports:
   - rules that never apply;
   - states that look identical;
   - states that fail accessibility checks.

   Source: `docs/design/2026-12-17-css-state-graph.md`. html.to.design
   captures hover only; the code-first builders model states in their own
   format.
3. **A design library from what the app renders.** A crawl groups components
   into families and variants, extracts tokens, and lists off-system values
   with the page and selector that use them. Every budget cut is stated.
   Source: `docs/design/2026-12-16-design-library.md`. Figma libraries say what
   an app was meant to be; this says what it is.
4. **Design tooling on any stack, on the real app.** agnt is a reverse proxy,
   so the design tools work on whatever the dev server serves. That includes Rails, Django, Laravel,
   Phoenix and plain HTML, not only React or Next.js with Tailwind, and the
   page keeps its real data and state. Chrome DevTools MCP, Polypane and
   Cursor's browser also work on any stack's live page, and DevTools exposes
   matched CSS rules (CDP `CSS.getMatchedStylesForNode`); what we did not find
   documented elsewhere is design editing that hands the AI those rules per
   change, with boards and the state graph on the same stack-independent
   base. The trade-off is in the previous section: agnt does not map to
   framework components.
5. **Boards in the repo with real breakpoints.** A board is JSON plus static
   HTML that uses `@container` rules, committed beside the code and editable
   by the AI. It can be drawn in place on the live page
   (`site/docs/api/frontend/boards.md`). Pencil also keeps designs in the
   repo (`.pen`), but as its own model rather than HTML and CSS.

What agnt **cannot** claim is better layer quality in Figma, framework
component mapping, or a richer canvas. The snapshot-to-Figma spec is built on
item 1 and item 2: traceability and real states, not prettier layers.
