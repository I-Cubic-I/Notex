# Shared Relay conversation workflow

This resource is used by the sibling `notex` and `notex-connect` skills. Resolve `notex-install/scripts/Manage.ps1` (Windows) or `notex-install/scripts/manage.mjs` (Linux) relative to their shared parent skill directory, then call it by absolute path. These three skills must be installed from the same release. If the shared helper is missing, use `notex-install` to complete installation instead of falling back to a legacy server command. For Linux commands, setup and desktop-window requirements, read [Linux Remote SSH](linux.md); the PowerShell examples below are Windows only.

## Before registration

- Require a Windows local or Linux Remote SSH VS Code Codex conversation. On Linux, run the helper as the remote user that owns Codex. WSL, standalone SSH CLI and cloud execution are unsupported.
- Use the parent tool environment's `CODEX_THREAD_ID`, or the exact ID supplied by the user. Do not discover a target by scanning recent conversations or register a delegated agent's thread.
- Run `Manage.ps1 -Action Status`. Reuse a configured PC. If setup is missing, read [the install skill](../SKILL.md) and perform only the setup authorized by the request. Credentials belong in its secure setup window, never in chat or command arguments.
- For `Once` or `Watch`, run `Manage.ps1 -Action Doctor` before the first registration in this invocation. This read-only check sends no prompt. For a removed transport or inactive bridge, follow the install skill's [bridge procedure](vscode-bridge.md) within the authorized setup scope. Do not edit the legacy version allowlist or repeatedly ask for pairing credentials. `Mute`, `Off` and registration inspection do not need a working local connection.
- Use the existing installation root, including the user's custom `-InstallRoot` when applicable. Do not modify global Codex hooks or revive a retired bridge.

## Run the chosen action

```powershell
powershell.exe -NoProfile -ExecutionPolicy RemoteSigned -File '<skill-root>\notex-install\scripts\Manage.ps1' -Action Once -ConversationId $env:CODEX_THREAD_ID
```

Substitute `Watch`, `Mute`, `Off` or `List` according to the selected skill and user request. Linux equivalents are `node <helper> once|watch|mute|off|list --conversation-id "$CODEX_THREAD_ID"`; use `status` and `doctor` for the same preflight. Keep arguments separately quoted. An optional `-Title` (Linux `--title`) should name a first registration or a requested rename; omit it to preserve an existing title.

Check the exit status. Then use `List -ConversationId <verified-id>` to inspect only that local registration. `List` reads local desired state; after a one-time report is consumed, that local row can still say `once` while the Relay's effective mode is `mute`. Do not claim that another one-time notification is pending based on this row alone. A fresh explicit request may register `Once` again.

`Once` and `Watch` start a configured agent if stopped. Reuse a running instance. A stale or unverified lock needs inspection; do not delete the journal, kill an unverified PID, or start a second agent. Make at most one startup attempt per invocation.

## Reporting

Complete accompanying work before the final answer, especially for `Once`. Do not send a synthetic Slack report or IPC prompt merely to verify a subscription. Distinguish registration from confirmed delivery and phone notification. If registration is blocked, report the blocker and continue independent requested work without claiming an active subscription.

The polling agent reports observed completions and pinned current turns. It cannot guarantee notification for work completed while offline, before registration, or too quickly to observe. It dispatches only to locally registered conversations; neither `Mute` nor `Off` cancels an already running Codex turn.
