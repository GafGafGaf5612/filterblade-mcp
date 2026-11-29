# FilterBlade MCP

Local MCP server for agent-assisted editing of PoE2 loot filters through a live FilterBlade session.

The agent edits the same save state you can open and tweak by hand in FilterBlade. The live page is the working copy; `state/current.filterBladeSaveFile` is a checkpoint; exported `.filter` files are artifacts.

## Status

Stage A (foundation) is in progress. See:

- Design: `docs/superpowers/specs/2026-11-29-filterblade-agent-design.md`
- Plan: `docs/superpowers/plans/2026-11-29-filterblade-mcp-foundation.md`
- FilterBlade API notes: `docs/rea-notes.md`

## Requirements

- Windows 10/11 with Google Chrome.
- Node.js >= 22.14 (`node --version`).
- A FilterBlade account; you log in manually in the visible browser.

## Setup

```powershell
npm.cmd install
npm.cmd run build
```

The MCP server is registered in `opencode.json` as `filterblade`. It launches a dedicated Chrome profile at:

```
%LOCALAPPDATA%\poe2-filter-agent\chrome-profile
```

The profile is used only for FilterBlade. Do not browse other sites in that window.

## First run

1. Start the MCP server through OpenCode (or `npm.cmd start`).
2. Call `fb_open`; a visible Chrome window opens FilterBlade.
3. Log in with PoE OAuth manually.
4. Load the current state with `fb_load_state` (or `fb_my_filters_load`).
5. Ask the agent to make changes; review with `fb_diff`.
6. Export with `fb_export_all`. Files are written under `filters/` with the filter's real name.

## Safety

- Every mutation requires `expectedRevision`, takes snapshots before/after, checks postconditions, and rolls back on unexpected changes.
- Manual edits made between agent calls are detected as `STATE_CHANGED`; the agent must re-read.
- The OAuth token is never read or logged.
- No generic JS-eval tool; only the fixed bridge.
- The debug port is loopback-only and the browser profile is separate from your daily Chrome.

## Development

```powershell
npm.cmd run test:unit
npm.cmd run build
```

Live tests require a logged-in browser:

```powershell
$env:FILTERBLADE_LIVE="1"; npm.cmd run test:live
```
