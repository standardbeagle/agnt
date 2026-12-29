# Live demos

Each demo at `/live/<id>` runs agnt's real proxy in the visitor's browser tab,
in front of a sample app. There is no server behind it.

`build.sh` compiles the engine into `site/static/live/`. The result is not
committed; the docs build runs the script first.

## What runs where

| Part | File | Job |
|---|---|---|
| Engine | `engine/` | agnt compiled to WebAssembly. The sample app listens on `127.0.0.1:3000` and the proxy on `:8080`, on Go's in-process network |
| Worker | `static/live/worker.js`, `memfs.js` | Runs the engine off the page's thread, with a file system in memory |
| Service worker | `static/live/sw.js` | Sends the sample app's requests to the engine in the demo's own tab |
| Socket | `static/live/shim.js`, `bridge.go` | Stands in for the page's control WebSocket |
| Workbench | `static/live/live.js`, `live.css` | The guide, the app pane and the side panel |
| Demo | `static/live/demos/<id>.js` | One demo: its app, engine features, panels and steps |

Everything between the service worker and the stand-in socket is the shipped
code. A demo that needs something agnt cannot do should wait until agnt can.

## Addresses

The docs site gives the demos one directory, while the proxy and the app each
expect a whole origin. `paths.go` puts a prefix on every page and takes it off
again: `run/<sid>` for agnt's outer page, `in/<sid>` for pages framed in it,
`crawl/<sid>` for pages the design library reads, `replay/<sid>` for a page a
recording answers for.

Two rewrites depend on the exact text of agnt's own scripts:

- **`(w.location.pathname || '/'` in `internal/proxy/scripts/indicator-thread.js`.**
  The panel names the page with this expression, and the engine replaces it so
  the name has no prefix. Keep the text as it is, or change `panelPath` in
  `paths.go` with it. Otherwise messages to the AI carry the docs site's
  address.
- **The addresses agnt's scripts open in a frame**, `/__agnt/design-library/`
  and `/__devtool_outbox/view/` (`ownPage` in `paths.go`).

`paths_test.go` reads the scripts and fails when either no longer matches.

## Sample apps

`engine/apps/<name>` is the app as the visitor finds it. `engine/edits/<name>`
holds only the files the AI's edit changes; the `edit` call lays them on top,
and `edit` with `false` takes them back.

An app that needs a server has a `server.js` that exports
`async (req) => ({ status, json })`. The visitor can read and edit it. It gets
`process.env`, `fetch`, and `require` for `node:fs` and `nodemailer`; its
requests and mail go to addresses inside the engine. That is no sandbox: it is
the visitor's own code in the visitor's own tab. `server.js` and `emails/` are not
served. The older apps answer from `static/live/backends.js` instead.

Everything in them is made up. This repository is public, so no names, data or
recordings from a real app.

## Adding a demo

1. Add the app under `engine/apps/` and its edit under `engine/edits/`.
2. If it needs a part of agnt that is not on yet, add a start function to
   `features` in `engine/main.go`, and name it in the demo's `uses`.
3. Write `static/live/demos/<id>.js` and copy one of the `<id>.html` pages.
4. List it in `static/live/demos.js` and `docs/live-demos.md`, and put a
   `<LiveDemo>` on the feature's own page.
5. Write `test/<id>.mjs`, which walks the demo as a visitor would.

## Testing

```bash
site/live/build.sh
cd site && npm ci
node live/test/mocks.mjs                                        # this checkout
BUILD=1 node live/test/mocks.mjs                                # site/build, after npm run build
BASE=https://dev.standardbeagle.com node live/test/mocks.mjs    # the public site
```

A walk exits with 1 when a check fails and leaves its pictures in `$OUT`
(`out/` by default). The public site is deployed after a release, so it can lag
behind this checkout.

The public site's edge cache keeps a file for hours after a deploy. The build
therefore adds `?v=<hash>` to the address of every script, style and engine file
(`scripts/live-version.mjs`), so a page never runs with an earlier deploy's
scripts. A file a script loads by address, not by `import`, needs the version
added by hand, as `V` in `engine.js`. The walk with `BUILD=1` fails when one is
missing. After a publish, walk the public site too.
