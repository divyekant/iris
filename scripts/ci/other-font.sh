#!/usr/bin/env bash
# Runs the client tests as on a computer without the Inter font (issue #1401).
# Iris does not contain Inter, so there the pages have the wider letters of the
# system. Full CI runs this check. Local CI does not, because it needs about as
# long as the client tests. It also runs by hand, after the setup of the client
# area. The arguments are test files of client/. With none, all tests run.
set -euo pipefail
cd "$(dirname "$0")/../.."

export FONTCONFIG_FILE="$PWD/scripts/ci/other-font.conf"
for name in Inter system-ui; do
  font=$(fc-match -f '%{family}' "$name")
  if [ "$font" != "DejaVu Sans" ]; then
    echo "The font for $name is $font, not DejaVu Sans. Install the package fonts-dejavu-core." >&2
    exit 1
  fi
done

cd client
if [ $# -eq 0 ]; then
  npm test
else
  npx vite build --outDir .test-build
  node --test "$@"
fi
