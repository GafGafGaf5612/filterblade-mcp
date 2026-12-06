# Agent setup

This repository is a local MCP server that lets an agent edit Path of Exile 2 loot filters in a live FilterBlade page. If the user gave you this repository URL, do the following in order.

## What you need

- Windows 10/11 with Google Chrome.
- Node.js >= 22.14 (`node --version`).
- Git.
- The user's MCP client. These instructions assume OpenCode; adapt paths for another client.

Do not ask for the user's FilterBlade password, OAuth token, cookies, or npm credentials. The user logs in manually in the visible Chrome window.

## 1. Install

Use a stable install directory. On Windows PowerShell:

```powershell
$install = Join-Path $env:LOCALAPPDATA 'filterblade-mcp'
if (-not (Test-Path $install)) {
  git clone https://github.com/GafGafGaf5612/filterblade-mcp.git $install
}
Push-Location $install
npm.cmd ci
npm.cmd run build
Pop-Location
```

If `npm` works in the shell, `npm ci` is fine. Use `npm.cmd` when the PowerShell shim is blocked by execution policy.

`npm ci` needs `package-lock.json`; if it is missing, use `npm.cmd install` instead.

## 2. Register the MCP server

Merge this entry into the user's OpenCode config (`opencode.json`). Do not replace their other servers.

```json
{
  "mcp": {
    "servers": {
      "filterblade": {
        "type": "local",
        "command": ["node", "<INSTALL_DIR>/dist/mcp/server.js"],
        "cwd": "<USER_PROJECT_ROOT>",
        "protocol": "legacy",
        "timeout": {"startup": 155000}
      }
    }
  }
}
```

- Replace `<INSTALL_DIR>` with the absolute install path, using forward slashes (for example `C:/Users/me/AppData/Local/filterblade-mcp`).
- Replace `<USER_PROJECT_ROOT>` with the user's project directory. `state/`, `filters/`, and `.data/` are created there. Do not point `cwd` at the MCP install directory.
- `protocol: "legacy"` is required: without it OpenCode probes a newer protocol by starting an extra process, which can race for the browser lock.
- The long startup timeout covers the first Chrome launch.

Reload OpenCode (`/reload`) or restart it so the server is discovered.

## 3. Install the agent skill (OpenCode)

The skill contains the detailed tool workflow. Copy it into the user's project:

```powershell
$skillDir = Join-Path '<USER_PROJECT_ROOT>' '.opencode/skills/poe2-lootfilter'
New-Item -ItemType Directory -Force $skillDir | Out-Null
Copy-Item '<INSTALL_DIR>/skill/SKILL.md' (Join-Path $skillDir 'SKILL.md') -Force
```

For another client, put `skill/SKILL.md` in that client's skills directory. The server works without the skill, but the skill prevents unsafe or inefficient tool use.

## 4. First contact and login

1. Call the `filterblade` MCP tool `fb_status`.
2. The first call launches a visible Chrome window with the dedicated profile `%LOCALAPPDATA%\poe2-filter-agent\chrome-profile` and opens FilterBlade.
3. Tell the user exactly this: "A Chrome window opened. Log in to FilterBlade with PoE OAuth in that window. I will not ask for your password." Then stop and wait.
4. Poll `fb_status` every few seconds until `loggedIn` is `true` and `pendingOperation`/`recoveryRequired` are clear. Do not start a mutation before login.
5. Call `fb_self_test` once.
   - If it returns `ok: true` and `restored: true`, continue.
   - If it returns `APP_CHANGED_UNVERIFIED` or `SELF_CHECK_FAILED`, stay read-only and report the exact reason. Do not record a fingerprint unless the user is working on this repository and explicitly agrees.
   - If it returns `GOLDEN_HASH_MISMATCH`, FilterBlade updated its filter data since the repository baseline. Explain that to the user, ask permission to refresh the local baseline, then run this in the install directory and rerun `fb_self_test`:
     ```powershell
     $env:FILTERBLADE_LIVE="1"
     $env:FILTERBLADE_CDP_PORT="<port from fb_status>"
     $env:FILTERBLADE_GOLDEN_CONFIRM="1"
     npm.cmd run golden:update
     ```
     The script prints the old/new hashes, loads the fixture, and restores the user's filter afterwards. Review the diff; if any expected file changed unexpectedly, stop and report instead of recording the new truth.
6. Call `fb_status` again and report the loaded filter, strictness, revision, `unsavedChanges`, and `atRiskRules`.
7. Ask whether to load the user's existing filter:
   - local file: `fb_load_state` with the path and current `expectedRevision`;
   - cloud copy: `fb_my_filters_list`, then `fb_my_filters_load` with `saveStateName`, `expectedRevision`, and `expectedIterationCount`;
   - otherwise keep the currently loaded filter.

## 5. Tell the user what you can do

Summarize the capabilities briefly and offer concrete examples:

- Edit colors, border/background, font size, Show/Hide, sounds, beams/effects, minimap icons, `DisableDropSound`, and style combos on catalog rules and editable custom rules.
- Create, clone, rename, remove, retarget, reprioritize, and edit conditions on loaded custom rules, and move them between existing sections.
- Inspect and change BTM tiers/locks for represented base types.
- Move/add/remove/lock items in tier lists, and add/rename/remove empty custom tier entries.
- Save/load local checkpoints, list snapshots, revert, diff, and export all seven strictness levels as game-ready `.filter` files.
- List/load/save/delete My Filters cloud entries. Save requires `confirm: "SAVE"` (or `"PUBLISH"` for `isPublic: true`); delete requires `confirm: "DELETE"`.
- Run a self-test and report app/filter revision, fingerprint, and any recovery state.

Good first prompts to suggest:

- "Show my current filter status."
- "Make `Uniques Tier 1` gold, then show the diff."
- "Create a custom rule that shows valuable uniques and put it in the Gear section."
- "Move `Ring` from Uniques Tier 1 to Tier 2 and lock it."
- "Export every strictness and tell me where the files are."

## 6. Safety

- Use `dryRun: true` first for edits, inspect the diff, then apply with a fresh `expectedRevision`.
- Never read, request, or log passwords, OAuth tokens, cookies, or browser storage.
- Use only the dedicated FilterBlade Chrome profile. Do not open unrelated sites in that window.
- Do not edit `state/`, `filters/`, or exported `.filter` files by hand.
- If a mutation returns `RECOVERY_REQUIRED`, `STATE_CHANGED`, `MULTIPLE_APP_TABS`, `APP_CHANGED_UNVERIFIED`, `ROLLBACK_FAILED`, or `DIALOG_BLOCKED`, stop and report; do not retry blindly.
- Cloud saves/deletes affect the user's real FilterBlade account. Only do them on an explicit request.

## Troubleshooting

- `LOCKED`: another MCP server or a stale lock holds the project. Report the pid from `.data/filterblade-mcp.lock`; do not kill processes without asking. A crashed client should now exit on stdin EOF, so a stale lock usually means another live server.
- `CDP_DISCONNECTED`: Chrome was closed or the tab crashed. The server reconnects on the next call and reopens a missing FilterBlade tab. If reconnection fails, restart the MCP server.
- `BROWSER_NOT_FOUND` / `BROWSER_START_FAILED`: set `FILTERBLADE_CHROME_PATH` to the full `chrome.exe` path or install Chrome.
- `npm.ps1 cannot be loaded`: use `npm.cmd`.
- Multiple FilterBlade tabs: close extras; mutations refuse `MULTIPLE_APP_TABS`.

More detail: `README.md` and `skill/SKILL.md`.
