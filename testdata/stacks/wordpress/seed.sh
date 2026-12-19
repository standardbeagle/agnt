#!/usr/bin/env bash
set -euo pipefail
# capture.sh supplies a unique Compose project with fresh volumes.
compose=("${ENGINE:?}" compose -f "$(dirname "$0")/compose.yaml")
"${compose[@]}" up -d --wait wordpress
"${compose[@]}" run --rm --no-deps cli sh -ec '
    wp core install --url="$1" --title="Agnt Fixture" --admin_user=fixture \
        --admin_email=fixture@wp.test --skip-email --quiet >/dev/null
    wp theme activate "$2"
    wp plugin activate agnt-fixture-types
    wp eval-file wp-content/plugins/agnt-fixture-types/seed.php
    wp rewrite flush --hard
' seed "$1" "$2"
