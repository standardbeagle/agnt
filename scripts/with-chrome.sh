#!/bin/sh
# Runs a command with a Chrome the real-browser tests can find.
#
#   scripts/with-chrome.sh go test -tags=chromee2e ./internal/daemon/
#
# Those tests start the browser through PATH and skip when it has none, so on a
# machine whose only browser is Playwright's a run was green with every browser
# test skipped. This uses the browser on PATH, else Playwright's newest
# Chromium, and fails when there is neither. SKIP_BROWSER_TESTS still skips.
set -eu

[ "$#" -gt 0 ] || { echo "usage: $0 <command> [args...]" >&2; exit 2; }
[ -z "${SKIP_BROWSER_TESTS:-}" ] || exec "$@"

for name in google-chrome google-chrome-stable chromium chromium-browser; do
	if command -v "$name" >/dev/null 2>&1; then exec "$@"; fi
done

newest=''
newest_revision=-1
for chrome in "${PLAYWRIGHT_BROWSERS_PATH:-$HOME/.cache/ms-playwright}"/chromium-*/chrome-linux*/chrome \
	"${PLAYWRIGHT_BROWSERS_PATH:-$HOME/Library/Caches/ms-playwright}"/chromium-*/chrome-mac*/*.app/Contents/MacOS/*; do
	[ -x "$chrome" ] || continue
	revision=${chrome##*/chromium-}
	revision=${revision%%/*}
	case $revision in '' | *[!0-9]*) continue ;; esac
	if [ "$revision" -gt "$newest_revision" ]; then
		newest=$chrome
		newest_revision=$revision
	fi
done
if [ -z "$newest" ]; then
	echo "$0: no Chrome or Chromium on PATH and none from Playwright: the browser tests would all skip." >&2
	echo "Install one (npx playwright install chromium), or set SKIP_BROWSER_TESTS=1 to skip them on purpose." >&2
	exit 1
fi

# scripts/playwright-chrome/google-chrome starts it. exec, with nothing left to
# clean up, so a signal reaches the command and not a shell in front of it.
echo "browser: $newest" >&2
AGNT_PLAYWRIGHT_CHROME=$newest
PATH="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)/playwright-chrome:$PATH"
export AGNT_PLAYWRIGHT_CHROME PATH
exec "$@"
