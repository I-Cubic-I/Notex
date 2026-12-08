# Local Codex adapter

These modules are a source snapshot from Notex's local Windows VS Code adapter. They include extension-version checks, conversation-owner discovery, status projection and exact-turn completion reading. No credentials or session records are bundled.

Supported extension versions: `26.908.40401`, `26.917.62051`, `26.1007.21434`. Do not widen the allowlist without checking and testing that extension's private IPC protocol. This is not the public Codex API and does not support cloud, WSL or SSH conversations.
