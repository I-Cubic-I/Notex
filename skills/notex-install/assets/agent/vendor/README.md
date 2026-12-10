# Local Codex adapter

These modules are a source snapshot from Notex's local Windows VS Code adapter. They include extension-version checks, conversation-owner discovery, status projection and exact-turn completion reading. No credentials or session records are bundled.

Supported extension versions: `26.908.40401`, `26.917.62051`, `26.1007.21434`. Do not widen the allowlist without checking and testing that extension's private IPC protocol. This is not the public Codex API and does not support cloud, WSL or SSH conversations.

The inspected `26.1201.41126` bundle removed this named-pipe transport. Diagnosis distinguishes `IPC_TRANSPORT_UNAVAILABLE` from an unreviewed build; changing a version constant cannot restore the removed transport.

`codex-client.mjs` selects the optional local stdio bridge when enabled. This shares the App Server launched by VS Code and retains the original conversation. It uses the extension's development-only executable override; it is not an official external automation interface to the IDE. See the installation skill's bridge reference for activation, tested scope and rollback. The legacy allowlist above applies only to `codex-ipc.mjs`.
