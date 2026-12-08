---
name: notex-relay
description: Install and connect the local Windows Notex Relay work-PC agent, connect this Codex conversation to Slack, inspect status, mute notifications, or disconnect it. Use for Notex Relay setup and connection requests. Questions about Notex and edits to its source alone do not request a subscription. This skill uses an existing private Sites relay and does not set up the Slack receiver.
---

# Notex Relay

This is a Windows work-PC client for an existing private Notex Relay. A separate always-on receiver handles Slack Socket Mode. This PC agent polls the Site and dispatches work to the original local VS Code Codex conversation. It needs no Slack bot/app token. All installation resources are bundled with this skill; previous conversation history is unnecessary.

Resolve scripts relative to this SKILL.md, then invoke them by absolute path from any project. Default installation is `%LOCALAPPDATA%\NotexRelay`; keep a user-selected `-InstallRoot` consistent. Do not change the legacy Notex installation or its `notify` hook. This package does not register a login/startup task.

Invoke helper files with `powershell.exe -NoProfile -ExecutionPolicy RemoteSigned -File <absolute-script-path> ...`. This changes the policy only for that process. Respect organization-enforced policy; do not alter machine-wide policy. For an interactive pairing window, launch that command with `Start-Process` and a visible window.

## Choose the requested action

- Install/setup this PC: install the agent and guide secure pairing; do not subscribe a conversation unless requested.
- Connect this conversation / ongoing notifications: `Watch`.
- Notify once for this request: `Once`; register before the accompanying work and finish that work before the final answer.
- Mute automatic notifications: `Mute`. Explicit Slack requests remain enabled.
- Disconnect this conversation: `Off`. Do not stop the shared agent.
- Inspect status: `Status`; do not mutate registrations.
- Start an already configured agent: `Start`.

## First installation

1. Use local Windows PowerShell and Node.js 24+. WSL, SSH and cloud sessions are unsupported. Check Node first. If absent, help install Node from its official distribution using the user's normal software installation permissions.
2. Run `scripts/Install.ps1`. It verifies the bundled runtime checksums and copies an explicit file list. Re-running the same version is safe; different existing files cause a stop without overwriting state. Do not bypass this check. For upgrades, preserve the journal and stop the old agent before a separately reviewed update.
3. If the user provided a repository link before the skill was installed, install this entire `skills/notex-relay` directory into the local Codex user skill location. Use the available skill installer if present. Keep the `assets/agent`, `scripts`, and manifest together. Do not install into an arbitrary work project's folder or overwrite an existing skill silently. The installed skill will be available on the next turn.
4. Run `scripts/Manage.ps1 -Action Status`. If already paired, reuse that registration and its saved Site; never ask for credentials again. Otherwise obtain the user's HTTPS Site origin. Read only the origin from an existing Notex configuration if available; never dump credentials.
5. Explain the remaining interactive step: sign in to the existing private Site, create a work-PC code under **내 PC → 새 PC 연결**, and enter the code plus existing Site service access token in the secure PowerShell window. Receiver pairing codes are a different role. The user/operator must supply these credentials; do not create admin identity headers, use browser cookies as service credentials, or put credentials in chat, commands, files, Git or logs.
6. Open `scripts/Connect.ps1 -SiteUrl <origin>` in a visible PowerShell window because it uses `Read-Host -AsSecureString`. Use `Start-Process` with an argument array and proper quoting for paths. Open the validated Site origin in the browser if useful. This is an interactive user window, not a hidden background task. Do not claim pairing is complete until `Status` confirms it. Connect starts the paired agent in the background; it does not register a conversation.

## Connect a conversation

Run `scripts/Manage.ps1 -Action Doctor` before the first conversation registration. It only checks IPC compatibility; never send a test prompt. The bundled adapter permits only the extension versions listed in the package README. If unsupported, report the limitation without widening the version allowlist.

Require the parent conversation's `CODEX_THREAD_ID` in the local tool shell, or an exact conversation ID the user supplies. Do not infer it by scanning recent conversations, and do not register a delegated agent's thread. Call the appropriate action:

```powershell
powershell.exe -NoProfile -ExecutionPolicy RemoteSigned -File '<skill-directory>\scripts\Manage.ps1' -Action Watch -Title 'Project work'
```

Use `Once`, `Mute` or `Off` as requested. Preserve an existing title when no rename was requested. After registration, inspect only the matching row via `Manage.ps1 -Action List`; avoid unrelated conversations. `Watch` and `Once` start a configured agent if it is stopped. If the lock refers to a missing/unverified process, stop and explain recovery instead of deleting it or starting another instance.

The agent reads only registered local conversations. It reports observed completions, so notifications are not a guarantee for work completed while the agent was offline or before registration. `Off` does not cancel a Codex turn already running.

## Finish and troubleshoot

Report installation, PC pairing, process state and conversation registration separately from verified Slack delivery. A fresh paired PC gets a channel when the configured Relay processes its request. Never send a synthetic Slack message or IPC prompt unless the user requests a test.

`Manage.ps1 -Action Status` does not print token values or conversation content. Background startup has no console log capture. If startup fails, inspect status first; after confirming the old instance is gone, a user-requested foreground `agent/scripts/Start.ps1` run can show sanitized diagnostics. Make at most one startup attempt per invocation. Preserve `.agent-local/journal.json` and `sessions.json`; lost journals require revoking the old device and a new registration, not resetting history under the old token. A code whose enrollment response was lost may already be consumed: check the Site before retrying. On reboot/logoff, start through this skill again unless the user separately configured startup.
