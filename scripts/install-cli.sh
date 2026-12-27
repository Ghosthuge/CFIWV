#!/usr/bin/env bash
# scripts/install-cli.sh — put a `cfiwv` command on PATH for an installed extension.
#
#   bash scripts/install-cli.sh                       # auto-detect extension + node, write /usr/local/bin/cfiwv
#   bash scripts/install-cli.sh --dest ~/.local/bin   # write somewhere else (no sudo needed)
#   bash scripts/install-cli.sh --ext /path/to/ext --node /path/to/node
#
# Why this exists: installing the VSIX drops the CLI at <extension>/out/cli/cfiwv.js, but VSIX
# installation never puts anything on PATH (package.json `bin` is an npm concept). Every new
# machine / agent then has to hunt for the file and for a node binary. This script resolves both
# and writes a plain `sh` wrapper; re-run it after upgrading the extension because the versioned
# extension directory changes.
#
# Resolution order (extension):
#   1. --ext DIR   2. $CFIWV_EXT
#   3. auto-detect: the newest out/cli/cfiwv.js among this checkout and installed extensions
#      matching *cpp-code-graph-cfiwv-* under ~/.vscode-server/extensions, ~/.vscode/extensions,
#      ~/.vscode-server-insiders/extensions, ~/.cursor-server/extensions,
#      ~/.vscode-remote/extensions, /root/.vscode-server/extensions
#
# Resolution order (node):
#   1. --node PATH   2. $CFIWV_NODE   3. node on PATH
#   4. newest ~/.vscode-server/bin/*/node (VS Code Server's own node) and /root/.vscode-server/bin/*/node
#
# The wrapper is a 3-line `sh` script that calls the two absolute paths; it never depends on the
# repository checkout or the current directory. Nothing else is modified.
set -euo pipefail

usage() {
    cat <<'USAGE'
usage: bash scripts/install-cli.sh [--dest DIR] [--ext DIR] [--node PATH] [--force] [--no-verify]

  --dest DIR     directory for the wrapper (default: /usr/local/bin when writable, else ~/.local/bin)
  --ext DIR      extension root that contains out/cli/cfiwv.js
                 (default: auto-detect the newest one among this checkout and installed extensions)
  --node PATH    node binary (default: node on PATH, else ~/.vscode-server/bin/*/node)
  --force        overwrite an existing file at <dest>/cfiwv that is not a cfiwv wrapper
  --no-verify    do not run the new wrapper's --version before exiting
  -h, --help     show this help
USAGE
}

EXT=""
NODE_BIN=""
DEST=""
FORCE=0
VERIFY=1
SCRIPT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)

while [ $# -gt 0 ]; do
    case "$1" in
        --ext) EXT=${2:?"--ext needs a directory"}; shift 2 ;;
        --ext=*) EXT=${1#*=}; shift ;;
        --node) NODE_BIN=${2:?"--node needs a path"}; shift 2 ;;
        --node=*) NODE_BIN=${1#*=}; shift ;;
        --dest) DEST=${2:?"--dest needs a directory"}; shift 2 ;;
        --dest=*) DEST=${1#*=}; shift ;;
        --force) FORCE=1; shift ;;
        --no-verify) VERIFY=0; shift ;;
        -h|--help) usage; exit 0 ;;
        *) printf 'install-cli: unknown argument %s\n\n' "$1" >&2; usage >&2; exit 2 ;;
    esac
done

has_cli() {
    [ -n "${1:-}" ] && [ -f "$1/out/cli/cfiwv.js" ]
}

# Newest versioned extension directory under one extensions root that actually has the CLI.
newest_ext_in() {
    local root=$1 candidate
    [ -d "$root" ] || return 1
    # -t sorts by mtime; a reinstall touches the newest version dir, and the versioned dir name
    # already contains the version, so the newest install wins.
    for candidate in $(ls -dt "$root"/*cpp-code-graph-cfiwv* 2>/dev/null || true); do
        if [ -d "$candidate" ] && has_cli "$candidate"; then
            printf '%s\n' "$candidate"
            return 0
        fi
    done
    return 1
}

# Candidate roots that can hold a cfiwv CLI: this checkout plus every installed extension.
BEST_EXT=""
BEST_CLI_TIME=-1

cli_mtime() {
    stat -c %Y "$1/out/cli/cfiwv.js" 2>/dev/null || stat -f %m "$1/out/cli/cfiwv.js" 2>/dev/null || printf '0'
}

consider_ext() {
    local dir=$1 time
    has_cli "$dir" || return 0
    dir=$(CDPATH= cd -- "$dir" && pwd)
    time=$(cli_mtime "$dir")
    [ "$time" -gt "$BEST_CLI_TIME" ] || return 0
    BEST_EXT=$dir
    BEST_CLI_TIME=$time
}

find_ext() {
    local root candidate
    if [ -n "$EXT" ]; then
        has_cli "$EXT" || { printf 'install-cli: %s/out/cli/cfiwv.js not found (build the extension first: npm run build)\n' "$EXT" >&2; return 1; }
        printf '%s\n' "$(CDPATH= cd -- "$EXT" && pwd)"
        return 0
    fi
    if [ -n "${CFIWV_EXT:-}" ] && has_cli "$CFIWV_EXT"; then
        printf '%s\n' "$(CDPATH= cd -- "$CFIWV_EXT" && pwd)"
        return 0
    fi
    # Auto-detect: the newest out/cli/cfiwv.js wins, whether it belongs to this checkout or to an
    # installed extension. A fresh `npm run build` therefore beats a stale installed VSIX, while a
    # machine that only has the VSIX (no checkout) is still handled. The wrapper embeds absolute
    # paths, so the chosen root must exist on the installed machine.
    consider_ext "$SCRIPT_DIR/.."
    for root in \
        "$HOME/.vscode-server/extensions" \
        "$HOME/.vscode/extensions" \
        "$HOME/.vscode-server-insiders/extensions" \
        "$HOME/.cursor-server/extensions" \
        "$HOME/.vscode-remote/extensions" \
        "/root/.vscode-server/extensions"; do
        [ -d "$root" ] || continue
        for candidate in $(ls -dt "$root"/*cpp-code-graph-cfiwv* 2>/dev/null || true); do
            [ -d "$candidate" ] && consider_ext "$candidate"
        done
    done
    if [ -n "$BEST_EXT" ]; then
        printf '%s\n' "$BEST_EXT"
        return 0
    fi
    printf 'install-cli: no cfiwv CLI found (neither this checkout nor an installed extension).\n' >&2
    printf '  pass --ext <extension dir> (it must contain out/cli/cfiwv.js), or run this from the plugin checkout.\n' >&2
    return 1
}

# Print the major version of a node binary (empty when it cannot run).
node_major() {
    "$1" -v 2>/dev/null | sed 's/^v//' | cut -d. -f1
}

# cfiwv is a Node >= 18 bundle; a too-old PATH node (WSL's default node 12 was a real trap)
# must not win over the VS Code Server's own node.
node_ok() {
    local major
    [ -x "$1" ] || return 1
    major=$(node_major "$1")
    [ -n "$major" ] && [ "$major" -ge 18 ] 2>/dev/null
}

find_node() {
    local root candidate major
    if [ -n "$NODE_BIN" ]; then
        node_ok "$NODE_BIN" || { printf 'install-cli: --node %s is not an executable node >= 18 (reports %s)\n' "$NODE_BIN" "$(node_major "$NODE_BIN" 2>/dev/null || printf 'nothing')" >&2; return 1; }
        printf '%s\n' "$NODE_BIN"
        return 0
    fi
    if [ -n "${CFIWV_NODE:-}" ] && node_ok "${CFIWV_NODE}"; then
        printf '%s\n' "$CFIWV_NODE"
        return 0
    fi
    if command -v node >/dev/null 2>&1; then
        candidate=$(command -v node)
        if node_ok "$candidate"; then
            printf '%s\n' "$candidate"
            return 0
        fi
        printf 'install-cli: PATH node %s reports v%s (< 18); looking for a newer node...\n' "$candidate" "$(node_major "$candidate")" >&2
    fi
    for root in "$HOME/.vscode-server/bin" "/root/.vscode-server/bin"; do
        [ -d "$root" ] || continue
        for candidate in $(ls -dt "$root"/*/node 2>/dev/null || true); do
            if node_ok "$candidate"; then
                printf '%s\n' "$candidate"
                return 0
            fi
        done
    done
    printf 'install-cli: no node >= 18 found (PATH and ~/.vscode-server/bin/*/node).\n' >&2
    printf '  pass --node <path> or install Node first.\n' >&2
    return 1
}

# Single-quote a value for safe embedding in the generated sh wrapper.
sh_quote() {
    printf "'%s'" "$(printf '%s' "$1" | sed "s/'/'\\\\''/g")"
}

EXT=$(find_ext)
NODE_BIN=$(find_node)
NODE_VERSION=$("$NODE_BIN" -v 2>/dev/null || true)
node_ok "$NODE_BIN" || {
    printf 'install-cli: %s reports %s; cfiwv needs Node >= 18 (set --node to a newer one)\n' "$NODE_BIN" "${NODE_VERSION:-nothing}" >&2
    exit 2
}

if [ -z "$DEST" ]; then
    if [ -d /usr/local/bin ] && [ -w /usr/local/bin ]; then
        DEST=/usr/local/bin
    else
        DEST="$HOME/.local/bin"
    fi
fi
mkdir -p "$DEST"
DEST=$(CDPATH= cd -- "$DEST" && pwd)
TARGET="$DEST/cfiwv"

if [ -e "$TARGET" ] && [ "$FORCE" -eq 0 ] && ! grep -q 'CFIWV_CLI=' "$TARGET" 2>/dev/null; then
    printf 'install-cli: %s already exists and is not a cfiwv wrapper; re-run with --force to replace it\n' "$TARGET" >&2
    exit 2
fi

TMP="$TARGET.tmp.$$"
trap 'rm -f "$TMP"' EXIT
{
    printf '#!/bin/sh\n'
    printf '# Generated by cfiwv scripts/install-cli.sh; re-run after upgrading the extension.\n'
    printf 'CFIWV_NODE=%s\n' "$(sh_quote "$NODE_BIN")"
    printf 'CFIWV_CLI=%s\n' "$(sh_quote "$EXT/out/cli/cfiwv.js")"
    printf 'exec "$CFIWV_NODE" "$CFIWV_CLI" "$@"\n'
} >"$TMP"
chmod 0755 "$TMP"
mv -f "$TMP" "$TARGET"
trap - EXIT

printf 'cfiwv wrapper: %s\n' "$TARGET"
printf '  extension:   %s\n' "$EXT"
printf '  node:        %s (%s)\n' "$NODE_BIN" "$NODE_VERSION"
case ":$PATH:" in
    *":$DEST:"*) : ;;
    *) printf '  note:        %s is not on PATH; add: export PATH="%s:$PATH"\n' "$DEST" "$DEST" ;;
esac

if [ "$VERIFY" -eq 1 ]; then
    if ! VERSION=$("$TARGET" --version 2>&1); then
        printf 'install-cli: wrote %s but it failed to run:\n%s\n' "$TARGET" "$VERSION" >&2
        exit 1
    fi
    printf '%s\n' "$VERSION"
fi
