# Local VS Code bridge

This procedure is Windows only. For Linux Remote SSH, use [Linux setup](linux.md), including the isolated desktop user-data directory required by the application-scoped Codex executable setting.

Use for an authorized PC setup or compatibility repair when the installed extension no longer exposes the old named pipe. The bridge was checked with extension `26.1201.41126`: automated routing tests and a real, read-only App Server initialization check passed. Live Slack-to-editor round-trip validation is a separate user-requested check.

1. Preserve the paired PC's `.agent-local` directory and journal. Do not re-enroll or change Site/Slack credentials. Upgrade the agent through a reviewed file replacement while the old agent is stopped; `Install.ps1` deliberately refuses to overwrite a different installation.
2. Explain that `Manage.ps1 -Action Bridge` configures the **development-only** VS Code `chatgpt.cliExecutable` override. The extension may change this integration in future releases. It compiles a small Windows launcher locally, creates a DPAPI-protected local credential and edits only this setting in the default VS Code user settings file. Existing custom executable settings cause a stop; never silently overwrite them. VS Code Insiders, portable installations and custom profiles are not handled by this helper.
3. Run `Manage.ps1 -Action Bridge` with the existing `-InstallRoot`. No Slack or Site token is needed. Settings and bridge files stay on this PC; never publish `.bridge-local` or its executable/configuration.
4. Have the user finish active work, then run **Developer: Reload Window** in VS Code. Do not trigger the reload during the active Codex turn. Run `Doctor` afterward. A prepared launcher alone is not an active connection. Upgrading to structured question replies also needs this reload: the running bridge must advertise `questions-v1`. Until then, the agent keeps existing notifications working and treats question state as unknown. Question replies do not approve execution or permissions.
5. Use the normal `Once`/`Watch` workflow for the exact original conversation. Multiple editor processes owning the same conversation are rejected. A busy conversation is rejected; an unconfirmed turn is never automatically retried. Approvals stay in VS Code. The bridge inherits the conversation's last applied backend execution settings; unsent composer changes have not necessarily been applied.

`Manage.ps1 -Action BridgeDisable` restores this override to `null` and retains pairing/journals. Reload VS Code afterward. The new extension will still lack the legacy IPC transport; disabling the bridge does not make it compatible with that old adapter.

Do not replace the bridge with a separate `codex exec resume` process, change extension source files, loosen the legacy version gate, or send a synthetic prompt to prove installation. Report installation, activation and verified Slack delivery separately.
