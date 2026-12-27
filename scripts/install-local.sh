#!/usr/bin/env bash
# Rebuild and sideload this extension into the WSL VS Code Server extensions dir.
# Usage: bash scripts/install-local.sh   (then: Command Palette -> Developer: Reload Window)
set -euo pipefail
cd "$(dirname "$0")/.."
ROOT=$PWD

if ! command -v node >/dev/null 2>&1; then
    echo "install-local: node not found on PATH. Install Node >= 18 or put it on PATH first." >&2
    exit 2
fi

echo '== build'
npm run build

name=$(node -e "process.stdout.write(require('./package.json').name)")
publisher=$(node -e "process.stdout.write(require('./package.json').publisher||'local')")
version=$(node -e "process.stdout.write(require('./package.json').version)")
dest="$HOME/.vscode-server/extensions/$publisher.$name-$version"
echo "== sideload -> $dest"
# VS Code loads the highest semver, so a leftover older/newer directory would win over
# the one we are installing. Remove every version of THIS extension id first.
rm -rf "$HOME/.vscode-server/extensions/$publisher.$name"-*
mkdir -p "$dest/out" "$dest/media/dist"
cp package.json "$dest/package.json"
cp -r out/. "$dest/out/"
cp media/dist/canvas.js "$dest/media/dist/canvas.js"
mkdir -p "$dest/media/canvas"
cp -r media/canvas/. "$dest/media/canvas/"
if [ -d skills ]; then cp -r skills "$dest/skills"; fi
if [ -d media/schemas ]; then mkdir -p "$dest/media"; cp -r media/schemas "$dest/media/schemas"; fi
if [ -d scripts ]; then
  mkdir -p "$dest/scripts"
  for f in install-cli.sh install-remote.sh; do
    if [ -f "scripts/$f" ]; then cp "scripts/$f" "$dest/scripts/$f"; fi
  done
fi
echo "== done ($(du -sh "$dest" | cut -f1)); reload the VS Code window to activate"
