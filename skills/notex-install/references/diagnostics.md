# Site compatibility status

Automatic diagnosis is message-driven. Check on the first Notex message, on a new message after at least seven days without message activity, or after an actual Codex communication failure during message handling. Continuous regular use reuses the result; seven days since the last diagnostic alone does not trigger a check. There is no startup probe, periodic diagnostic timer or extension file watcher. Starting an agent or refreshing the Site does not trigger diagnosis.

The durable local cache survives agent restarts. Duplicate delivery retries do not count as new activity. Diagnostics run independently of the user's action. Repeated failures throttle full probes to once a minute, but that throttle never schedules a future probe: retry only with a later message. The Site card shows the last observed result, not current health. A cached compatibility warning can remain after repair until another qualifying message diagnosis; `Doctor` gives an immediate local check without changing the Site report.

`Doctor` remains a local check and now prints a compatibility code after a successful connection. A code such as `bridge_reload_required` can coexist with a working connection: installed code or extension versions differ from the running bridge. Finish active work before the user reloads VS Code. Do not reload automatically during this conversation, re-pair, change tokens, or loosen the legacy version check to remove a warning.

For `extension_unverified` or `protocol_changed`, inspect the repository's current compatibility guidance. Update only within the user's authorized scope and preserve runtime journals, pairing and conversation registrations. An unverified version is a warning, not proof that a newer Notex release fixes it.

The card links to the repository and its Issue form. Opening those links does not post an Issue or authorize you to post one. A report should contain only the diagnostic code, extension versions, relevant Notex revision and a minimal reproduction; never include credentials, private paths or conversation contents.
