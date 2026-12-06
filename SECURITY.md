# Security policy

## Reporting a vulnerability

Please report security issues privately through GitHub Security Advisories for this repository. Do not open a public issue with exploit details or account data.

## Credentials

FilterBlade MCP never asks for a FilterBlade password, OAuth token, cookies, or browser storage. The user logs in manually in the visible Chrome window. The MCP server does not read or log credentials.

Do not paste tokens or cookies into issues, pull requests, logs, or test fixtures.

## Browser profile

The server uses a dedicated Chrome profile at `%LOCALAPPDATA%\poe2-filter-agent\chrome-profile`. Do not browse unrelated sites in that window, enable Chrome sync, or save passwords there.

The DevTools endpoint is loopback-only. The server enables only `Target`, `Runtime`, `Page`, and `Browser.getVersion`; it does not enable `Network`, `Fetch`, or `Storage`.

## Local data

Filter state, snapshots, operation journals, and exports stay in the project directory under `state/`, `filters/`, and `.data/`. They are excluded from git by default. My Filters save/load/delete are the only operations that touch the FilterBlade cloud account, and they require explicit confirmation tokens.
