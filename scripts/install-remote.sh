#!/usr/bin/env bash
# Install a .vsix into a VS Code Server extensions dir and register it in
# extensions.json. Pure-SSH safe: `remote-cli/code --install-extension` fails
# outside a VS Code terminal ("Command is only available in WSL or inside a
# Visual Studio Code terminal"), so this does the unzip + registration by hand.
#
# Usage:
#   bash scripts/install-remote.sh [VSIX] [--dest DIR]
#
#   VSIX      path to the .vsix (default: build one with `npm run package`)
#   --dest    extensions dir (default: ~/.vscode-server/extensions)
#             code-server / openvscode-server / Cursor use other paths.
set -euo pipefail

DEST="$HOME/.vscode-server/extensions"
VSIX=""

while [ $# -gt 0 ]; do
    case "$1" in
        --dest)
            [ $# -ge 2 ] || { echo "install-remote: --dest needs a directory" >&2; exit 2; }
            DEST="$2"
            shift 2
            ;;
        -h|--help)
            sed -n '2,12p' "$0" | sed 's/^# \{0,1\}//'
            exit 0
            ;;
        -*)
            echo "install-remote: unknown flag $1" >&2
            exit 2
            ;;
        *)
            VSIX="$1"
            shift
            ;;
    esac
done

if [ -z "$VSIX" ]; then
    echo "== package"
    npm run package
    VSIX=$(ls -t ./*.vsix 2>/dev/null | head -1 || true)
    [ -n "$VSIX" ] || { echo "install-remote: no .vsix produced" >&2; exit 2; }
fi

[ -f "$VSIX" ] || { echo "install-remote: $VSIX not found" >&2; exit 2; }
command -v unzip >/dev/null 2>&1 || { echo "install-remote: unzip not found" >&2; exit 2; }
command -v node >/dev/null 2>&1 || { echo "install-remote: node not found on PATH" >&2; exit 2; }

echo "== read manifest"
META=$(mktemp -d)
trap 'rm -rf "$META"' EXIT
unzip -q -o "$VSIX" 'extension/package.json' -d "$META"
[ -f "$META/extension/package.json" ] || { echo "install-remote: no extension/package.json in the vsix" >&2; exit 2; }

read -r NAME PUBLISHER VERSION < <(META_PATH="$META/extension/package.json" node -e "
const p = require(process.env.META_PATH);
process.stdout.write([p.name, p.publisher || 'local', p.version].join(' ') + '\n');
")

TARGET="$DEST/$PUBLISHER.$NAME-$VERSION"
echo "== extract -> $TARGET"
mkdir -p "$DEST"
rm -rf "$TARGET"
mkdir -p "$TARGET"
unzip -q -o "$VSIX" -d "$TARGET"
# The vsix nests everything under extension/; the extensions dir wants it flat.
if [ -d "$TARGET/extension" ]; then
    mv "$TARGET/extension" "$TARGET/.tmp-ext"
    find "$TARGET" -mindepth 1 -maxdepth 1 ! -name '.tmp-ext' -exec rm -rf {} +
    mv "$TARGET/.tmp-ext"/* "$TARGET/"
    rmdir "$TARGET/.tmp-ext"
fi

[ -f "$TARGET/package.json" ] || { echo "install-remote: package.json did not land in $TARGET" >&2; exit 2; }

echo "== register in extensions.json"
node -e "
const fs = require('fs');
const path = require('path');
const dest = process.argv[1];
const target = process.argv[2];
const id = process.argv[3] + '.' + process.argv[4];
const version = process.argv[5];
const file = path.join(dest, 'extensions.json');
let list = [];
if (fs.existsSync(file)) {
    fs.copyFileSync(file, file + '.bak');
    try { list = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { list = []; }
    if (!Array.isArray(list)) list = [];
}
const entry = {
    identifier: { id },
    version,
    location: { path: target, scheme: 'file' },
    relativeLocation: path.basename(target),
    metadata: { installedTimestamp: Date.now(), source: 'vsix', isMachineScoped: false },
};
const at = list.findIndex((e) => e && e.identifier && e.identifier.id === id);
if (at >= 0) list[at] = entry; else list.push(entry);
fs.writeFileSync(file, JSON.stringify(list, null, 2) + '\n', 'utf8');
process.stdout.write((at >= 0 ? 'replaced' : 'appended') + ' ' + id + ' @ ' + version + '\n');
" "$DEST" "$TARGET" "$PUBLISHER" "$NAME" "$VERSION"

echo "== done ($(du -sh "$TARGET" | cut -f1))"
echo "   reload the window (or restart the server) to activate"
echo "   extensions.json backed up to $DEST/extensions.json.bak"
echo
echo "   note: a VSIX install has no scripts/ dir, so canvas-check needs a separate"
echo "   repo checkout. If you cannot get one, the report must say 结构门禁未跑."
