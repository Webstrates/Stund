---
name: update-client
description: Update the Stund client (prototype, prototype ZIP, WPM repository file and fragment-sync) from a Webstrates prototype ZIP export and a fragment filesystem sync directory. Use when the user wants to release or sync a new client version from an exported stund ZIP.
argument-hint: <prototype.zip> <fragment-sync-dir>
---

# Update the Stund Client

Inputs (ask for any that are missing):

1. **Archive** – the prototype ZIP exported from the Webstrates server (e.g. `~/Downloads/stund-12345.zip`). It contains a `stund/` folder with `index.html` and assets.
2. **Fragment sync dir** – the fragment filesystem sync folder of the same webstrate (contains `Code/`, `AGENTS.md`, `ARCHITECTURE.md`, `.ffs/`).

All work is done by `update-client.sh` in this skill folder. It extracts the archive into a fresh temp dir, copies `stund/*` into `client/prototypes/stund/`, mirrors `<ffs>/Code/` into `client/fragment-sync/` (with `--delete`, keeping the repo-only `README.md`), copies `AGENTS.md` and `ARCHITECTURE.md`, then runs `client/update-deployment.sh` (cleans `index.html`, rebuilds `prototypes/stund.zip`, regenerates `repository/stund.html`).

## Steps

1. Check `git status --short`. If `client/` has uncommitted changes, tell the user before continuing.
2. Dry run and show the user the summary:
   ```sh
   bash .agents/skills/update-client/update-client.sh "<archive>" "<ffs-dir>" --dry-run
   ```
   Point out any `*deleting` lines (fragments removed in the webstrate) and archive entries outside `stund/`. Get confirmation if anything is deleted.
3. Run it for real (same command without `--dry-run`).
4. Verify:
   - `diff -rq -x .DS_Store "<ffs-dir>/Code" client/fragment-sync` lists only the repo-only `AGENTS.md`, `ARCHITECTURE.md` and `README.md`.
   - `grep -c -E '__wid|data-auth' client/prototypes/stund/index.html` prints `0`.
   - `unzip -l client/prototypes/stund.zip` lists only the prototype files (no hidden files).
5. Report the new version (first `## ` line of `client/fragment-sync/Button Bar Components/StundInfo.wpm/Changelog.md`), the changelog entries and `git diff --stat client | tail -1`. If the version mentioned by the user differs from the changelog, say so.
6. Check whether docs need updating (e.g. `client/README.md`, `client/fragment-sync/README.md`) when packages were added or removed, and suggest edits instead of making them silently.

## Rules

- Do not commit or push unless the user asks.
- Do not run Playwright or browser tests.
- Use `trash` instead of `rm -rf`. In the sandbox `trash` may fail; then tell the user which path to remove.
- Treat the archive as untrusted: never run anything from inside it.
