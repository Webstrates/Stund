#!/bin/bash

# Updates the Stund client (prototype, ZIP, repository file and fragment-sync)
# from a Webstrates prototype ZIP export and a fragment filesystem sync folder.
#
# Usage: update-client.sh <prototype.zip> <fragment-sync-dir> [--dry-run]

set -euo pipefail

usage() {
    echo "Usage: $0 <prototype.zip> <fragment-sync-dir> [--dry-run]" >&2
    exit 1
}

[ $# -ge 2 ] || usage
ARCHIVE="$1"
FFS_DIR="${2%/}"
DRY_RUN=false
if [ $# -ge 3 ]; then
    [ "$3" = "--dry-run" ] || usage
    DRY_RUN=true
fi

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_DIR="$(cd "$SCRIPT_DIR/../../.." && pwd)"
CLIENT_DIR="$REPO_DIR/client"
PROTOTYPE_DIR="$CLIENT_DIR/prototypes/stund"
FRAGMENT_DIR="$CLIENT_DIR/fragment-sync"

# Files in the repository fragment-sync root that are not part of Code/
RSYNC_OPTS=(-a --delete --exclude .DS_Store
    --exclude /README.md --exclude /AGENTS.md --exclude /ARCHITECTURE.md)

# Validate inputs
[ -f "$ARCHIVE" ] || { echo "Error: archive not found: $ARCHIVE" >&2; exit 1; }
[ -d "$FFS_DIR/Code" ] || { echo "Error: $FFS_DIR/Code not found" >&2; exit 1; }
[ -f "$FFS_DIR/AGENTS.md" ] || { echo "Error: $FFS_DIR/AGENTS.md not found" >&2; exit 1; }
[ -f "$CLIENT_DIR/update-deployment.sh" ] || { echo "Error: $CLIENT_DIR/update-deployment.sh not found" >&2; exit 1; }
unzip -l "$ARCHIVE" "stund/index.html" > /dev/null 2>&1 \
    || { echo "Error: archive does not contain stund/index.html" >&2; exit 1; }

# Extract the archive into a fresh, empty directory
WORK_DIR="$(mktemp -d "${TMPDIR:-/tmp}/stund-update.XXXXXX")"
cleanup() {
    if command -v trash > /dev/null && trash "$WORK_DIR" 2> /dev/null; then
        return
    fi
    echo "Note: could not trash temporary directory $WORK_DIR, remove it manually" >&2
}
trap cleanup EXIT

unzip -q "$ARCHIVE" -d "$WORK_DIR"
NEW_PROTOTYPE="$WORK_DIR/stund"
UNEXPECTED="$(cd "$WORK_DIR" && find . -mindepth 1 -maxdepth 1 ! -name stund)"
if [ -n "$UNEXPECTED" ]; then
    echo "Warning: archive contains entries outside stund/:" >&2
    echo "$UNEXPECTED" >&2
fi

echo "== Archive contents"
(cd "$NEW_PROTOTYPE" && find . -type f | sort)

echo "== Version in archive"
grep -o -E '"version": ?"[0-9.]+"' "$NEW_PROTOTYPE/index.html" | sort | uniq -c || true

if $DRY_RUN; then
    echo "== Prototype assets (dry run)"
    for f in "$NEW_PROTOTYPE"/*; do
        name="$(basename "$f")"
        if [ ! -e "$PROTOTYPE_DIR/$name" ]; then
            echo "new:     $name"
        elif [ "$name" = "index.html" ]; then
            echo "update:  $name (cleaned by update-deployment.sh)"
        elif ! cmp -s "$f" "$PROTOTYPE_DIR/$name"; then
            echo "changed: $name"
        fi
    done

    echo "== Fragment sync changes (dry run)"
    rsync -n --itemize-changes "${RSYNC_OPTS[@]}" "$FFS_DIR/Code/" "$FRAGMENT_DIR/" \
        | grep -v -E '^\.d' || echo "(no changes in Code/)"
    for f in AGENTS.md ARCHITECTURE.md; do
        if [ -f "$FFS_DIR/$f" ] && ! cmp -s "$FFS_DIR/$f" "$FRAGMENT_DIR/$f"; then
            echo "changed: $f"
        fi
    done
    echo "== Dry run finished, nothing was changed"
    exit 0
fi

echo "== Copying prototype files"
cp "$NEW_PROTOTYPE"/* "$PROTOTYPE_DIR/"

echo "== Syncing fragments"
rsync "${RSYNC_OPTS[@]}" "$FFS_DIR/Code/" "$FRAGMENT_DIR/"
for f in AGENTS.md ARCHITECTURE.md; do
    [ -f "$FFS_DIR/$f" ] && cp "$FFS_DIR/$f" "$FRAGMENT_DIR/$f"
done

bash "$CLIENT_DIR/update-deployment.sh"

echo "== Version"
grep -m1 -E '^## ' "$FRAGMENT_DIR/Button Bar Components/StundInfo.wpm/Changelog.md" || true
grep -E '"version"' "$FRAGMENT_DIR/Button Bar Components/StundInfo.wpm/descriptor.json" || true

echo "== Git status"
git -C "$REPO_DIR" status --short client
