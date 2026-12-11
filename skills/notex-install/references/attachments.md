# Completion attachments

Read this when a connected request produces files or asks for an attachment. Local Markdown file/image links in the final answer are uploaded to the conversation's existing Slack thread. Web URLs and code examples are excluded. Relative links use that exact turn's working directory; line anchors attach the whole file. Only link files intended for that Slack audience. The agent does not inspect arbitrary document contents for secrets.

To attach without a local link in the final answer, register a snapshot before finishing:

```powershell
powershell.exe -NoProfile -ExecutionPolicy RemoteSigned -File '<skill-root>\notex-install\scripts\Manage.ps1' -Action Attach -ConversationId $env:CODEX_THREAD_ID -FilePath 'C:\work\output\report.pdf'
```

Resolve the helper from the installed sibling skill directory. Preserve any custom `-InstallRoot`. Use only the verified parent conversation. The helper requires a registered conversation and checks its active turn. If it cannot verify an active turn, supply an exact known `-TurnId`; do not guess a recent turn. Registration creates a local snapshot, not an immediate Slack post. Do not enable or change a notification mode just to register a file.

On Linux Remote SSH, use `node '<skill-root>/notex-install/scripts/manage.mjs' attach --conversation-id "$CODEX_THREAD_ID" --file /absolute/remote/file` and optional `--turn <exact-turn-id>`. The file must be on the Linux host; preserve any custom `--install-root`.

Limits: 20 MiB per file, ten files per turn; no directories, empty files, UNC/network shares or known credential/cache paths. A frozen or already-notified turn cannot accept additional files. Explicit snapshots keep their registered bytes even if the source changes. Automatic attachments snapshot at completion processing time. Slack renders its own image previews; do not post extra image blocks or duplicate reports.

A failed attachment is noted without blocking completion text. Unknown transmission outcomes are not automatically retried; verify the Slack thread before asking for a fresh turn. A successful registration or local agent status does not prove upload delivery. Slack-to-PC incoming files are outside this feature.
