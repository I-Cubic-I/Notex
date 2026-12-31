---
name: notex-install
description: Install or pair a Windows work PC or Linux Remote SSH host with an existing Notex, start its agent, or diagnose PC setup. Use for Notex installation, PC pairing, agent startup and PC-level status requests. One-time completion notifications use notex; ongoing conversation connections use notex-connect. Installation alone does not subscribe a conversation or set up the Slack receiver.
---

# Notex Install

This work-PC client connects an existing private Notex Site to the original VS Code Codex conversation on Windows or a Linux Remote SSH host. A separate always-on receiver handles Slack Socket Mode. No Slack bot/app token is needed on a work PC. Installation resources are bundled; previous conversation history is unnecessary.

Determine where Codex actually runs. On Linux Remote SSH, read [Linux installation and management](references/linux.md) and use its Node helpers **on the Linux host**, including user-scope skills there. The PowerShell workflow below is Windows only. Linux support has isolated runtime tests; real Remote SSH/Slack delivery still needs verification on the user's host. WSL, standalone SSH Codex CLI, cloud sessions and headless resumption are outside this implementation.

Resolve scripts relative to this SKILL.md, then invoke them by absolute path from any project. Default installation is `%LOCALAPPDATA%\NotexRelay`; keep a user-selected `-InstallRoot` consistent. Do not change the legacy Notex installation or its `notify` hook. This package does not register a login/startup task.

Invoke helper files with `powershell.exe -NoProfile -ExecutionPolicy RemoteSigned -File <absolute-script-path> ...`. This changes the policy only for that process. Respect organization-enforced policy; do not alter machine-wide policy. For an interactive pairing window, launch that command with `Start-Process` and a visible window.

## Choose the requested action

- Install/setup this PC: install the agent and guide secure pairing; do not subscribe a conversation unless requested.
- Inspect status: `Status`; do not mutate registrations.
- Start an already configured agent: `Start`.
- One-time completion notification: use the sibling [notex skill](../notex/SKILL.md).
- Ongoing conversation connection, mute or disconnect: use the sibling [notex-connect skill](../notex-connect/SKILL.md).

## Optional shared Windows bridge

For a requested Prodexy migration or an already enrolled PC, see [Prodexy](references/prodexy.md). Check the installed version, agent lock and active work first. Use the shared diagnostic and enrollment commands for that installation. Keep the previous agent and the original pairing. Do not enable a second launcher or retry a job with an unknown outcome.

## First Windows installation

1. Use local Windows PowerShell and Node.js 24+. For Linux Remote SSH use the linked Linux workflow instead. Check Node first. If absent, help install Node from its official distribution using the user's normal software installation permissions.
2. Run `scripts/Install.ps1`. It verifies the bundled runtime checksums and copies an explicit file list. Re-running the same version is safe; different existing files cause a stop without overwriting state. Do not bypass this check. For upgrades, preserve the journal and stop the old agent before a separately reviewed update.
3. Install the three sibling directories `skills/notex-install`, `skills/notex`, and `skills/notex-connect` from the same repository revision into the local Codex user skill location. Use the available skill installer if present, with all three paths. Keep `notex-install/assets/agent`, `scripts`, `references`, and the manifest together. Do not install into an arbitrary work project's folder or silently overwrite a skill. If older local-server skills already use these names, identify them, retain a backup outside skill discovery, and replace them only within an authorized migration. These are new Relay skills; do not restore the old local server or its notify hook. The installed skills will be available on the next turn.
4. Run `scripts/Manage.ps1 -Action Status`. If already paired, reuse that registration and its saved Site; never ask for credentials again. Otherwise obtain the user's HTTPS Site origin. Read only the origin from an existing Notex configuration if available; never dump credentials.
5. Explain the remaining interactive step: sign in to the existing private Site, create a work-PC code under **내 PC → 새 PC 연결**, and enter the code plus existing Site service access token in the secure PowerShell window. Receiver pairing codes are a different role. The user/operator must supply these credentials; do not create admin identity headers, use browser cookies as service credentials, or put credentials in chat, commands, files, Git or logs.
6. Open `scripts/Connect.ps1 -SiteUrl <origin>` in a visible PowerShell window because it uses `Read-Host -AsSecureString`. Use `Start-Process` with an argument array and proper quoting for paths. Open the validated Site origin in the browser if useful. This is an interactive user window, not a hidden background task. Do not claim pairing is complete until `Status` confirms it. Connect starts the paired agent in the background; it does not register a conversation.

## Compatibility diagnosis

For a Site PC warning, read [Site compatibility status](references/diagnostics.md). Automatic diagnostics run only while handling Notex messages: first use, after at least seven idle days, or after actual Codex communication failures. Starting an agent alone does not run a diagnostic.

Run `scripts/Manage.ps1 -Action Doctor` before the first conversation registration. It checks the local connection without sending a prompt. Older supported extensions use the legacy adapter; its version allowlist must not be widened during diagnosis.

For an extension that removed the old transport (`IPC_TRANSPORT_UNAVAILABLE`), use [the local VS Code bridge procedure](references/vscode-bridge.md) within an authorized installation or compatibility repair. The bridge delivers follow-ups to the same loaded conversation. It does not create, resume or fork a separate conversation. Enabling it appends a private command directory to the Windows user PATH and sets the development-only `chatgpt.cliExecutable` to `"codex"`. Have the user finish active work, close all VS Code windows and reopen from the Start menu. Never interrupt an active conversation. `IPC_BRIDGE_NOT_RUNNING` means no ready bridged VS Code process is connected, not that PC pairing needs to be repeated.

Installation and pairing do not select a conversation. After setup, explain `$notex` for one completion and `$notex-connect` for ongoing conversation notifications. Only follow [the session workflow](references/session-workflow.md) when the user also requests a conversation action.

## Finish and troubleshoot

Report installation, PC pairing, process state and conversation registration separately from verified Slack delivery. A fresh paired PC gets a channel when the configured Relay processes its request. Never send a synthetic Slack message or IPC prompt unless the user requests a test.

`Manage.ps1 -Action Status` does not print token values or conversation content. Background startup has no console log capture. If startup fails, inspect status first; after confirming the old instance is gone, a user-requested foreground `agent/scripts/Start.ps1` run can show sanitized diagnostics. Make at most one startup attempt per invocation. Preserve `.agent-local/journal.json` and `sessions.json`; lost journals require revoking the old device and a new registration, not resetting history under the old token. A code whose enrollment response was lost may already be consumed: check the Site before retrying. On reboot/logoff, start through this skill again unless the user separately configured startup.
