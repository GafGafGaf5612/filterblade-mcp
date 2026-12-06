# Scheduled backups

FilterBlade/MCP does not run a background timer. A timer inside the MCP server would outlive the client, duplicate the single-browser lock, and keep mutating while the user is away.

Use the host scheduler instead:

1. Keep the dedicated Chrome profile and FilterBlade login available.
2. Run a scheduled job that calls the MCP tool `fb_save_state` (or `fb_list_snapshots` + `fb_save_state`).
3. Keep snapshots under `state/snapshots/`; the existing store cleanup already retains the newest 200 and removes stale test artifacts.
4. For a cloud copy, call `fb_my_filters_save` only with an explicit `confirm: "SAVE"` and a fresh `expectedRevision`.
5. Verify the job with `fb_list_snapshots` and `fb_diff` against the previous snapshot.

Example Windows scheduled task command (adjust paths):

```powershell
$env:FILTERBLADE_CDP_PORT="52629"
node --import tsx scripts\backup-once.ts
```

A one-shot `backup-once` script should call the MCP client or the existing `FilterBladeSession.saveState()` and exit; do not spawn a persistent server from the scheduler.

Retention/rotation is already handled by the snapshot store. Cloud backups are separate: delete old My Filters entries explicitly with `fb_my_filters_delete` and a local backup.
