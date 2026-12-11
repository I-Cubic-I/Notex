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

1. Confirm Codex is installed in the SSH host's extension group. Run `manage.mjs bridge`. Default server root is `~/.vscode-server` (or `VSCODE_AGENT_FOLDER`); use `--server-root /absolute/server/root` for a nonstandard stable server location. Insiders and custom extension registries are not auto-selected.
2. Save the returned non-secret `launcher` path. `chatgpt.cliExecutable` is **application-scoped** in the reviewed extension. Remote Machine settings and ordinary VS Code profiles cannot isolate this override. The Linux helper therefore does not edit those settings.
3. On the desktop, use `node` with the bundled `scripts/remote-window.mjs --ssh-host <existing-alias> --remote-folder <absolute-linux-folder> --bridge-launcher <returned-path>`. It prepares a separate VS Code user-data directory under `~/.notex-remote-ssh` and returns `extensionArgs` and `codeArgs`. Pass those argument arrays to the installed VS Code `code` command to install Remote SSH for that directory and open its remote window. In PowerShell, parse its JSON into `$notexRemoteWindow` with `ConvertFrom-Json`, then run `& code @($notexRemoteWindow.extensionArgs)` followed by `& code @($notexRemoteWindow.codeArgs)`, checking each exit status. See the [desktop command example](https://github.com/I-Cubic-I/Notex/blob/main/docs/setup/04-linux.md). Do not change the desktop's normal Codex executable setting or SSH authentication.
4. Creating a separate window must not close/reload an active conversation. After current work finishes, the user should open the original remote conversation in the new window and close its duplicate old remote view. For later bridge upgrades, reload only that remote window after current work finishes.
5. In the remote terminal run `manage.mjs doctor`. Confirm the local connection, then register only the verified parent conversation. Do not send synthetic prompts to prove installation.

The desktop helper needs a checkout or installed copy of this skill on the desktop, but that alone does not require a desktop work-PC agent. If the remote Codex agent cannot operate the desktop, provide that one desktop step to the user and continue independent setup; do not pretend it has been completed. The separate window has separate VS Code preferences, so do not copy the user's entire settings or secrets automatically.

`manage.mjs bridge-disable` retains pairing and disables the bridge. After reloading the remote window, the prepared launcher passes through to the bundled Codex. It does not restore a removed legacy transport.

## Manage and connect a conversation

```sh
node '<skill-root>/notex-install/scripts/manage.mjs' doctor
node '<skill-root>/notex-install/scripts/manage.mjs' watch --conversation-id "$CODEX_THREAD_ID"
node '<skill-root>/notex-install/scripts/manage.mjs' list --conversation-id "$CODEX_THREAD_ID"
```

Use `once`, `mute`, `off` as requested. An optional `--title` sets the initial title or an explicitly requested rename. Attach with `attach --conversation-id <verified-id> --file /absolute/file [--turn <exact-turn-id>]`. Keep the shared session identity and response-tag rules. `once`/`watch` reuse or start the agent. Local registration does not prove Slack delivery.

`status`, `start`, `stop`, `run` (foreground diagnostics) and `recover` are available. `stop` verifies the process user, boot identity, start time and agent command before SIGTERM; it never force-kills. `recover` removes only a stale lock whose recorded process no longer exists, retaining the journal. An unverified lock needs inspection. Make at most one startup attempt per invocation.

The agent can run detached from an SSH terminal. Its ability to control Codex still requires the original remote VS Code Codex process to remain available. Closing the editor/disconnecting does not authorize starting a replacement conversation or replaying an uncertain request.
