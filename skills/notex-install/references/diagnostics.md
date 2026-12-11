# Site compatibility status

For a paired PC, the running agent sends a read-only compatibility report about once a minute. The Site PC card distinguishes PC connectivity from Codex health. Unknown or stale diagnostics are not treated as healthy. The Site cannot receive errors from an unpaired PC or a script that cannot run.

`Doctor` remains a local check and now prints a compatibility code after a successful connection. A code such as `bridge_reload_required` can coexist with a working connection: installed code or extension versions differ from the running bridge. Finish active work before the user reloads VS Code. Do not reload automatically during this conversation, re-pair, change tokens, or loosen the legacy version check to remove a warning.

For `extension_unverified` or `protocol_changed`, inspect the repository's current compatibility guidance. Update only within the user's authorized scope and preserve runtime journals, pairing and conversation registrations. An unverified version is a warning, not proof that a newer Notex release fixes it.

The card links to the repository and its Issue form. Opening those links does not post an Issue or authorize you to post one. A report should contain only the diagnostic code, extension versions, relevant Notex revision and a minimal reproduction; never include credentials, private paths or conversation contents.
