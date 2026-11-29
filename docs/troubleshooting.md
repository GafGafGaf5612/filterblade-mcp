# Troubleshooting

Start with `fb_status`. It reports the browser mode, DevTools port, profile, login flag, filter, revisions, fingerprint, and whether the app fingerprint is verified.

The server writes diagnostics to stderr only. stdout is reserved for MCP JSON-RPC.

## The MCP server does not appear in OpenCode

1. Build the server: `npm.cmd run build`. The config runs `dist/mcp/server.js`, so a stale or missing `dist/` prevents startup.
2. Check the registration: `opencode mcp list`. The server is named `filterblade`.
3. Confirm `opencode.json` has `mcp.servers.filterblade`, not a server directly under `mcp`.
4. Confirm `protocol` is `"legacy"`. The bundled SDK supports protocol revisions up to 2025-11-25; without `legacy`, OpenCode's 2026-07-28 probe can start an extra server process and race for the browser lock.
5. Config changes apply live. Use `/reload` or the `/mcps` menu if the server does not appear after saving.
6. Reproduce manually to see stderr:

   ```powershell
   node dist/mcp/server.js
   ```

   The process waits for MCP JSON-RPC on stdin. Press Ctrl+C after reading the startup error. Do not run this while OpenCode already has a working server, because both will compete for `.data/filterblade-mcp.lock`.

## `BROWSER_NOT_FOUND`

Chrome is not in a standard location. Install Google Chrome, or set an explicit path:

```powershell
$env:FILTERBLADE_CHROME_PATH="C:\Program Files\Google\Chrome\Application\chrome.exe"
```

The variable must be present in the environment OpenCode passes to the MCP server, not only in a separate terminal.

## `BROWSER_START_FAILED` or the profile is locked

The dedicated profile can only be used by one Chrome instance with remote debugging.

- Close every window using `%LOCALAPPDATA%\poe2-filter-agent\chrome-profile`.
- Do not open the same profile from your normal Chrome shortcut.
- If Chrome crashed, wait a few seconds and retry. A stale `SingletonLock` in the profile can keep it locked; remove it only after confirming no Chrome process is using that profile.
- Chrome already running on that profile **without** a DevTools port cannot be attached to. Close it completely; the MCP server will relaunch it with debugging enabled.
- If `FILTERBLADE_PROFILE_DIR` points at a normal browsing profile, change it to a dedicated directory.

## `LOCKED`

Only one MCP server may control one browser/project. The lock is `.data/filterblade-mcp.lock` and contains the pid.

- Close the other OpenCode session, terminal, or MCP server using this project.
- A lock whose pid is dead is reclaimed automatically.
- Do not delete a lock whose pid is still alive. Report the pid and stop.

## `CDP_DISCONNECTED` or Chrome was restarted

The current server holds one CDP connection. If Chrome is closed or restarted, restart the MCP server from OpenCode (config reload or `/mcps`), then log in again if needed. Automatic CDP reconnection and target reselection are future hardening.

## `ORIGIN_CHANGED`

The tab controlled by the bridge navigated away from the exact `https://www.filterblade.xyz` origin, for example to a lookalike host. The bridge refuses to inject or run there. Stop the agent, return the tab to FilterBlade, and restart the MCP server if the target is no longer valid.

## `CDP_UNREACHABLE`

`FILTERBLADE_CDP_PORT` was set, but no Chrome DevTools endpoint answered on that port.

- Start Chrome with the matching flags, for example:

  ```powershell
  & "C:\Program Files\Google\Chrome\Application\chrome.exe" `
    --remote-debugging-port=9222 `
    --user-data-dir="$env:LOCALAPPDATA\poe2-filter-agent\chrome-profile"
  ```

- Or unset `FILTERBLADE_CDP_PORT` and let the server launch Chrome itself.
- Do not point the server at your daily Chrome profile.

## Cloudflare "Checking your browser" loops on PoE OAuth

Symptom: the `pathofexile.com/oauth/authorize` page stays on “Один момент…” / “Checking if the site connection is secure”, and the Turnstile widget never finishes.

Cause: launching Chrome with `--remote-debugging-port=0` makes Chrome set `navigator.webdriver = true`. Cloudflare Turnstile treats that as automation and can loop forever. Stage A now chooses an explicit free debug port instead, which keeps `navigator.webdriver = false`.

Fix:

1. Close the dedicated Chrome window completely.
2. Restart the MCP server from OpenCode (config reload or `/mcps`).
3. Open FilterBlade and retry the login.

A pathofexile.com tab should load normally and show the site, not the challenge loop. Do not change the launcher back to port `0` or add `--enable-automation`; both make Turnstile harder.

## `NOT_LOGGED_IN`

The dedicated browser has no valid FilterBlade/PoE session.

1. Look at the visible Chrome window.
2. Log in through the normal PoE OAuth flow.
3. Call `fb_status` again; `loggedIn` should become `true`.
4. If the session expired, repeat the login. The server never reads or logs the token.

Login is always manual. Do not ask the agent to type credentials.

## `MULTIPLE_APP_TABS`

More than one tab has the exact `https://www.filterblade.xyz` origin. Close extras and retry. An OAuth popup on `pathofexile.com`, or a lookalike hostname, is not counted.

Every mutation re-checks the tab count; read-only calls may still work.

## `FILTERBLADE_NOT_LOADED`

Chrome is running, but the page did not finish loading or `gFilterBlade` never appeared.

- Check the network and any ad-blocking/proxy software.
- Reload the FilterBlade tab.
- Confirm the URL uses `?game=Poe2`.
- If the page shows a Cloudflare or login interstitial, complete it manually and call `fb_status` again.

## `APP_CHANGED_UNVERIFIED`

The live FilterBlade build does not match any fingerprint in `state/verified-fingerprints.json`.

1. Call `fb_self_test`. It can run while any filter is loaded; it restores that filter's content afterwards.
2. If it passes (`goldenCompared: true`, `restored: true`), the new fingerprint is recorded only after the restore is verified. If `restored` is false, look at `warnings` and reload your own filter before continuing.
3. If it returns `GOLDEN_HASH_MISMATCH`, the FilterBlade app build changed. Regenerate the baseline and expected files from the live browser, then run self-test again:

   ```powershell
   $env:FILTERBLADE_LIVE="1"; $env:FILTERBLADE_CDP_PORT="<port from fb_status>"; npm.cmd run golden:update
   ```

4. If it fails with a hash mismatch or bridge error, FilterBlade probably changed its DOM or internal API. Stay read-only, report the fingerprint and app/filter versions, and update the bridge or locator table. Do not click around guessing.

Read-only tools (`fb_status`, `fb_list_rules`, `fb_get_rule`, `fb_diff`, `fb_list_snapshots`, `fb_my_filters_list`) remain available.

## `RECOVERY_REQUIRED`

An edit did not finish, usually because Chrome or the MCP server stopped between the pre-snapshot and the completed journal record.

1. Do not start another edit.
2. Read `fb_status.pendingOperation`. If the browser is unavailable, run `fb_list_operations`.
3. Compare the page with `preRevision` and `postRevision`; inspect the snapshot named by `preSnapshotId`.
4. If the page still matches the pre-edit state, call `fb_recover_operation` with `resolution: "rolled_back"`.
5. If the edit is visibly present and correct, use `resolution: "committed"`.
6. Every call needs `confirm: "RECOVER"`. If the page matches neither state, stop and report the operation id.

## `STATE_CHANGED`

The page revision differs from `expectedRevision`, usually because a human edited the filter between agent calls.

- The server records a `human@<timestamp>` snapshot of the manual state.
- Re-read `fb_status` and `fb_diff`.
- Re-plan the edit against the new revision. Do not replay the old call.

## `POSTCONDITION_FAILED`

The edit did not produce the requested state. The server has already restored the pre-edit state in the same call.

- Do not retry automatically.
- Inspect `fb_diff` and the pre/post snapshots.
- Report the rule id, requested properties, and actual changes. This is a bridge/adapter bug, not a transient conflict.
- `EDIT_FAILED` means a batch threw and the bridge restored the pre-edit state when `rolledBack: true`; `ROLLBACK_FAILED` means it could not restore, so treat the page as partially changed and stop.

## `RULE_INACTIVE`

The rule is inactive at the current strictness, so FilterBlade may drop the delta on reload.

- Offer to switch strictness with `fb_set_strictness`.
- `allowInactive: true` only with explicit user consent, and warn that the change may disappear.
- Do not switch strictness silently.

## `CLOUD_CONFLICT`

The My Filters entry's `iteration_count` no longer matches `expectedIterationCount`.

- Do not overwrite the cloud copy.
- Call `fb_my_filters_list` and show both iteration counts.
- Ask whether to load the cloud copy, save a new entry, or abandon the update.

## `CONFIRM_REQUIRED` / `DIALOG_BLOCKED`

- My Filters deletion requires `expectedIterationCount`, the literal `confirm: "DELETE"`, and an explicit user request. Load also requires `expectedIterationCount`.
- `DIALOG_BLOCKED` means a native `confirm`/`alert` opened during an agent tool call and was dismissed with `accept: false`. The tool returns the dialog text; treat it as untrusted page data, show it to the user, and let them perform the action manually outside the tool call.

## `STATE_BASE_MISMATCH`

The save file or My Filters entry was made for a different filter version than the page.

- Prefer loading a save file that matches `filterVersion`.
- Pass `allowBaseMismatch: true` only after the user accepts that changes may be dropped or mapped incorrectly.
- The warning is included in the load result; do not hide it.

## Path and round-trip errors

- `fb_load_state` and `fb_save_state` accept paths inside `FILTERBLADE_PROJECT_ROOT` only. Traversal or an absolute path outside the project is rejected.
- `fb_save_state` only writes files ending in `.filterBladeSaveFile`; it snapshots an existing target as `pre-overwrite` before replacing it. `STATE_TARGET_INVALID` means the extension is wrong.
- `ROUNDTRIP_FAILED` means the written checkpoint did not read back with the same revision. Check free disk space, permissions, and OneDrive/antivirus interference; then retry once.
- `state/` and `filters/` are gitignored. Do not move the checkpoint into a synced folder.

## Contract and live tests

Contract tests need Chrome and run against the fake app:

```powershell
$env:FILTERBLADE_CONTRACT="1"; npm.cmd run test:contract
```

They must run sequentially; `test:contract` already passes `--test-concurrency=1`. Running two contract files in parallel can fight over Chrome and the fake app.

Live tests need a real browser. The dedicated profile uses a random DevTools port, so pass the port reported by `fb_status` (the default is 9222):

```powershell
$env:FILTERBLADE_LIVE="1"; $env:FILTERBLADE_CDP_PORT="<port from fb_status>"; npm.cmd run test:live
```

The optional My Filters live test also needs `FILTERBLADE_LIVE_MYFILTERS=1`.

## PowerShell blocks `npm`

Use `npm.cmd` instead of `npm`:

```powershell
npm.cmd run build
npm.cmd run test:unit
```

## Useful files

| Path | Contents |
|---|---|
| `state/current.filterBladeSaveFile` | Local checkpoint |
| `state/snapshots/index.jsonl` | Snapshot history and labels |
| `state/verified-fingerprints.json` | Fingerprints accepted by `fb_self_test` |
| `state/operations/` | Persistent edit operation records |
| `.data/filterblade-mcp.lock` | Server lock with pid and start time |
| `filters/manifest.json` | Exported strictness files and hashes |

Never post tokens, cookies, or account data in a bug report. The server does not log them, but screenshots of the browser can contain them.
