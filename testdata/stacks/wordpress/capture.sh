#!/usr/bin/env bash
set -euo pipefail
root=$(realpath "$(dirname "$0")")
themes=(agnt-fixture-block agnt-fixture-classic agnt-fixture-classic-child)

# The only transformations, applied directly to bytes without reserializing:
# 1. Replace this origin in links, JSON, oEmbed URL parameters and DNS hints.
# 2. Redact nonce payloads only, retaining keys and attribute spelling.
# 3. Mask ISO date-time values and numeric timestamp fields, never post IDs.
# 4. Drop only asset ?ver= cache keys, preserving any remaining parameters.
normalize() {
    python3 - "$1" "$base" <<'PY'
import pathlib, re, sys
from urllib.parse import quote, urlsplit
path = pathlib.Path(sys.argv[1])
data = path.read_bytes()
origin = sys.argv[2].encode()
for slash in (b'/', br'\/'):
    data = data.replace(origin.replace(b'/', slash), b'http:' + slash * 2 + b'wp.test')
data = data.replace(quote(origin, safe='').encode(), b'http%3A%2F%2Fwp.test')
data = data.replace(b"rel='dns-prefetch' href='//" + urlsplit(origin).hostname + b"'",
                    b"rel='dns-prefetch' href='//wp.test'")
data = re.sub(rb"""(\bnonce=["']|"_?wpnonce":"|"nonce":"|[?&]_wpnonce=)[\w+/-]+=*""", rb'\g<1>NONCE', data)
data = re.sub(rb'\b\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)?', b'2000-01-01T00:00:00Z', data)
data = re.sub(rb'("timestamp":)\d+', rb'\g<1>0', data)
data = re.sub(rb'\?ver=[\w.%-]+(&(?:amp;)?)?', lambda m: b'?' if m[1] else b'', data)
path.write_bytes(data)
PY
}

get() {
    local status
    status=$(curl -q --noproxy '*' -sS --max-time 30 -o "$out/$1" -w '%{http_code}' "$base$2")
    if [[ $status != "${3:-200}" ]]; then
        echo "$2 returned $status, expected ${3:-200}" >&2
        return 1
    fi
    normalize "$out/$1"
}

fetch() {
    mkdir -p "$out"
    get front.html /
    get posts.html /posts/
    get single.html /lorem/
    get page.html /ipsum/
    get assigned.html /latum/
    get book.html /agnt_book/dolor/
    get note.html /agnt_note/amet/
    get category.html /category/lorem/
    get 404.html /missing/ 404
    get type-page.json /wp-json/wp/v2/types/page
    get type-post.json /wp-json/wp/v2/types/post
    get type-book.json /wp-json/wp/v2/types/agnt_book
    get type-note.json /wp-json/wp/v2/types/agnt_note 401
    get front.json '/wp-json/wp/v2/pages/101?_fields=slug,template'
    get single.json '/wp-json/wp/v2/posts/103?_fields=slug,template'
    get page.json '/wp-json/wp/v2/pages/104?_fields=slug,template'
    get assigned.json '/wp-json/wp/v2/pages/105?_fields=slug,template'
    get book.json '/wp-json/wp/v2/books/106?_fields=slug,template'
    if [[ $theme == agnt-fixture-block ]]; then
        get extra.css "/wp-content/themes/$theme/assets/css/extra.css"
    else
        get style.css /wp-content/themes/agnt-fixture-classic/style.css
        if [[ $theme == agnt-fixture-classic-child ]]; then
            get child.css "/wp-content/themes/$theme/style.css"
        fi
    fi
}

if [[ ${1:-} == --fetch ]]; then
    base=${AGNT_STACK_WP_URL%/}
    theme=${AGNT_STACK_WP_THEME:?}
    out=${2:?output directory required}
    fetch
    exit
fi

stack=${1:-Playground}
mode=${2:---capture}
case "$mode" in --capture|--test|--claims) ;; *) exit 2 ;; esac
golden="$root/golden"
test_stack=$stack
if [[ $stack == PluginPlayground ]]; then
    stack=Playground
    golden+=-plugin
fi
case "$stack" in
    Playground) base=http://127.0.0.1:9480 ;;
    Apache)
        base=http://127.0.0.1:9481
        golden+=/apache
        ENGINE=${ENGINE:-docker}
        export ENGINE
        if [[ ${WP_VERSION:-} == latest && ${PHP_VERSION:-} == latest ]]; then
            # The default Apache tag can lag the newest available PHP minor.
            WP_IMAGE_TAG=$(curl -fsS https://raw.githubusercontent.com/docker-library/official-images/master/library/wordpress |
                grep -oE '^[T]ags: [0-9.]+-php[0-9.]+-apache' | cut -d' ' -f2 | sort -V | tail -1)
            export WP_IMAGE_TAG
        fi
        ;;
    *) echo "usage: $0 [Playground|PluginPlayground|Apache] [--capture|--test|--claims]" >&2; exit 2 ;;
esac
work=$(mktemp -d "$root/.capture.XXXXXXXX")
pid=
drain=
project=
stop() {
    if [[ -n $pid ]]; then
        kill -TERM -- "-$pid" 2>/dev/null || true
        wait "$pid" || true
        # npm can exit before its server releases the port and closes stdout.
        if [[ -n $drain ]]; then wait "$drain"; drain=; fi
        pid=
    fi
    if [[ -n $project ]]; then
        "$ENGINE" compose -f "$root/compose.yaml" down -v
        project=
    fi
}
trap 'stop; rm -rf -- "$work"' EXIT
trap 'exit 130' INT TERM

playground() {
    local wp=${WP_VERSION:-7.2} php=${PHP_VERSION:-8.3} dir
    local args=(server --port=9480 "--wp=$wp" "--blueprint=$work/blueprint.json")
    # latest is supported by preferredVersions, but --php takes numeric minors.
    if [[ $php != latest ]]; then args+=("--php=$php"); fi
    python3 - "$root/blueprint.json" "$theme" "$wp" "$php" "$test_stack" "$root/../../../internal/provenance/wpplugin/agnt-provenance.php" > "$work/blueprint.json" <<'PY'
import json, pathlib, sys
bp = json.load(open(sys.argv[1]))
bp['steps'][0]['themeFolderName'] = sys.argv[2]
bp['preferredVersions'] = dict(wp=sys.argv[3], php=sys.argv[4])
if sys.argv[5] == 'PluginPlayground':
    bp['steps'][:0] = [
        dict(step='defineWpConfigConsts', consts=dict(WP_ENVIRONMENT_TYPE='development')),
        dict(step='writeFile', path='/wordpress/wp-content/mu-plugins/agnt-provenance.php',
             data=open(sys.argv[6]).read()),
    ]
    seed = pathlib.Path(sys.argv[1]).with_name('seed-plugin.php').read_text()
    bp['steps'].append(dict(step='runPHP', code="<?php require '/wordpress/wp-load.php';" + seed.removeprefix('<?php')))
json.dump(bp, sys.stdout)
PY
    for dir in "$root"/themes/* "$root"/plugins/*; do
        args+=("--mount=$dir:/wordpress/wp-content/${dir#"$root"/}")
    done
    # Express listen(port) otherwise binds all interfaces. Limit this process tree.
    cat > "$work/loopback.cjs" <<'JS'
const { Server } = require('node:http');
const listen = Server.prototype.listen;
Server.prototype.listen = function (port, ...rest) {
    if (typeof port === 'number' && typeof rest[0] !== 'string') {
        rest.unshift('127.0.0.1');
        this.maxConnections = 32;
        this.setTimeout(30000);
        this.prependListener('request', (req) => {
            if (req.headers['transfer-encoding'] || Number(req.headers['content-length']) > 1048576) {
                req.destroy();
            }
        });
    }
    return listen.call(this, port, ...rest);
};
JS
    # HTTP starts serving the default theme before the blueprint has finished.
    local log_fd line
    exec {log_fd}< <(NODE_OPTIONS="--require=$work/loopback.cjs" exec setsid npx --yes @wp-playground/cli@3.1.71 "${args[@]}" 2>&1)
    pid=$!
    while IFS= read -r -t 150 line <&"$log_fd"; do
        printf '%s\n' "$line"
        if [[ $line == *"Ready! WordPress is running on $base "* ]]; then
            cat <&"$log_fd" &
            drain=$!
            exec {log_fd}<&-
            # Playground can redirect its first request to itself, even after Ready.
            curl -q --noproxy '*' --max-time 30 -fsS "$base/" -o /dev/null
            return
        fi
    done
    echo "Playground did not report readiness on $base" >&2
    return 1
}

failed=0
for theme in "${themes[@]}"; do
    if [[ $stack == Playground ]]; then
        playground
    else
        project="agnt-wp-$(openssl rand -hex 6)"
        FIXTURE_PASSWORD=$(openssl rand -hex 24)
        export COMPOSE_PROJECT_NAME="$project" FIXTURE_PASSWORD
        "$root/seed.sh" "$base" "$theme"
    fi
    curl -q --noproxy '*' --retry 90 --retry-delay 2 --retry-all-errors --retry-max-time 180 \
        --max-time 30 -fsS "$base/" -o "$work/front"
    grep -Fq "/themes/$theme/" "$work/front" || { echo "Expected $theme on $base" >&2; exit 1; }
    if [[ $mode == --test || $mode == --claims ]]; then
        echo "$theme $mode $(grep -oE 'WordPress [0-9.]+' "$work/front" | head -1)"
        AGNT_WP_MODE="$mode" WP_VERSION="${WP_VERSION:-7.2}" \
        AGNT_STACK_WP_URL="$base" AGNT_STACK_WP_THEME="$theme" \
            go test -count=1 -tags stacke2e -run "^TestStack_WordPress${test_stack}$" ./internal/provenance/ || failed=1
    else
        out="$work/$theme"
        fetch
    fi
    stop
done
if (( failed )); then exit 1; fi
if [[ $mode == --capture ]]; then
    mkdir -p "$golden"
    for theme in "${themes[@]}"; do
        if [[ -d $golden/$theme ]]; then mv "$golden/$theme" "$work/old-$theme"; fi
        if ! mv "$work/$theme" "$golden/$theme"; then
            if [[ -d $work/old-$theme ]]; then mv "$work/old-$theme" "$golden/$theme"; fi
            exit 1
        fi
    done
fi
