---
name: notex-connect
description: Keep the current Windows or Linux Remote SSH VS Code Codex conversation connected to Slack through Notex, inspect its registration, mute its automatic notifications, or disconnect it. Use for $notex-connect, Notex 연결해줘, 이 대화 알림 계속 켜줘, or Notex 연결 끊어줘. One-time notifications use notex; PC installation uses notex-install. Questions about Notex or source edits alone do not request a connection.
---

# Notex Connect — ongoing conversation

Use the new Sites Relay agent for this conversation. The sibling `notex-install` skill supplies the shared runtime. Do not start the retired local server or restore its `notify` hook.

Read [the shared session workflow](../notex-install/references/session-workflow.md) before acting. Select only the requested action:

| Request | Manage action |
| --- | --- |
| `$notex-connect`, connect this conversation, keep future notifications on | `Watch` |
| Stop automatic notifications / mute | `Mute` |
| Disconnect this conversation, including new Slack follow-ups | `Off` |
| Inspect this conversation's registration | `List`, filtered to its verified ID |

`Watch` persists for the conversation until changed. Register before any accompanying work, then complete that work. Preserve an existing title unless the user requests a rename. `Mute` retains explicit Slack follow-ups; `Off` blocks new ones without cancelling a Codex turn already running. Neither action stops the shared agent or changes other conversations.

For a connected conversation, read and follow [the response-tag protocol](../notex-install/references/response-tags.md). Keep this rule for its subsequent final answers and Slack follow-ups while connected. It marks an actual request for the user's go-ahead; ordinary reports and explanations have no tag.

For only the current request's completion, use [notex](../notex/SKILL.md) and `Once`. For a new PC, use [notex-install](../notex-install/SKILL.md); pairing the PC does not itself enable this conversation. Reuse existing pairing and never ask for its credentials again.

Report the chosen mode and current conversation only. A local registration or running process does not establish actual Slack delivery. Follow the shared workflow's distinction between local desired mode and the Relay's effective mode.

When a connected answer links local files or images, or the user requests an attachment, read [completion attachments](../notex-install/references/attachments.md). These use the existing notification mode and thread.
