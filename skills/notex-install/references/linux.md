# Linux Remote SSH work PC

Use on a Linux x64/arm64 host where the stable VS Code Remote SSH server and Codex extension run as the same user. Require Node.js 24+. This is initial Linux support: isolated Linux runtime tests are available; actual Remote SSH/Slack delivery must be verified separately. Do not substitute a new CLI conversation, resume/fork the original thread, patch the Codex extension, or move work to the desktop.

## Install and inspect

Resolve helpers relative to this skill. On the remote host:

```sh
node '<skill-root>/notex-install/scripts/install.mjs' --register-skills
node '<skill-root>/notex-install/scripts/manage.mjs' status
```

The default runtime is `${XDG_DATA_HOME:-$HOME/.local/share}/notex`. Skills go to `${CODEX_HOME:-$HOME/.codex}/skills`. A custom `--install-root` must be supplied consistently to installation and every management action. Install all three sibling skills from the same revision. Existing identical installations are reused; conflicting runtime/skill files stop before replacement. Preserve pairing and journals during a separately reviewed upgrade. No startup service is installed.

## Pair

If already paired, reuse the registration and saved Site. Otherwise obtain only the existing HTTPS Site origin. Have the user create a **work-PC code** in Site → 내 PC → 새 PC 연결 and run this themselves in the visible SSH terminal:

```sh
node '<skill-root>/notex-install/scripts/manage.mjs' connect --site-url https://YOUR-SITE-ORIGIN
```

It reads the code and existing Site service access token without echo. Do not use a Codex tool terminal, command arguments, redirected input or chat for credentials. The Linux host does not need a browser: the user can open the Site on their desktop. Pairing starts the agent but does not register a conversation.

Linux state uses owner-only directories (0700) and files (0600). Token storage relies on Linux file permissions; it is **not encrypted with Windows DPAPI**. Do not claim encryption at rest. Linked/shared credential paths are rejected. A lost enrollment response leaves `enrollment.json`; inspect the Site and local partial state before any manual recovery. Never silently retry enrollment or reset a journal.

## Bridge and desktop window

1. Verify the stable Codex extension runs on the SSH host. Run `manage.mjs bridge` there. Use `--server-root /absolute/server/root` for a nonstandard VS Code Server root.
2. The helper creates `~/.local/bin/codex` without replacing a separate CLI. Stop on a conflict. If `pathReady` is false, ensure the SSH login PATH includes `$HOME/.local/bin`. Do not change shell startup files automatically. Reconnect after active work finishes. If necessary, restart the remote VS Code Server after checking for active sessions.
3. On the desktop, a Windows Notex bridge already using `"codex"` needs no extra setup. Migrate an old Windows bridge via its own Bridge action. Otherwise run `node ./skills/notex-install/scripts/remote-window.mjs --use-path` once from the desktop checkout. It sets the application-scoped `chatgpt.cliExecutable` to `"codex"` and leaves Settings Sync preferences unchanged. No desktop agent, separate profile or SSH changes are needed. If you cannot access the desktop, give the user that step.
4. After current work finishes, fully restart desktop VS Code, connect through normal Remote SSH and open the original conversation. Do not interrupt active work. Run `manage.mjs doctor` in the remote terminal and verify the exact conversation. Do not send a synthetic prompt.

`manage.mjs bridge-disable` retains pairing and removes the verified Notex launcher from the command directory. Reload the remote window afterward.

## Manage and connect a conversation

```sh
node '<skill-root>/notex-install/scripts/manage.mjs' doctor
node '<skill-root>/notex-install/scripts/manage.mjs' watch --conversation-id "$CODEX_THREAD_ID"
node '<skill-root>/notex-install/scripts/manage.mjs' list --conversation-id "$CODEX_THREAD_ID"
```

Use `once`, `mute`, `off` as requested. An optional `--title` sets the initial title or an explicitly requested rename. Attach with `attach --conversation-id <verified-id> --file /absolute/file [--turn <exact-turn-id>]`. Keep the shared session identity and response-tag rules. `once`/`watch` reuse or start the agent. Local registration does not prove Slack delivery.

`status`, `start`, `stop`, `run` (foreground diagnostics) and `recover` are available. `stop` verifies the process user, boot identity, start time and agent command before SIGTERM; it never force-kills. `recover` removes only a stale lock whose recorded process no longer exists, retaining the journal. An unverified lock needs inspection. Make at most one startup attempt per invocation.

The agent can run detached from an SSH terminal. Its ability to control Codex still requires the original remote VS Code Codex process to remain available. Closing the editor/disconnecting does not authorize starting a replacement conversation or replaying an uncertain request.
