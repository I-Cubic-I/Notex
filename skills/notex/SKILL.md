---
name: notex
description: Send this request's final text answer once through the installed Notex Relay work-PC agent. Use for $notex, 이번 작업 끝나면 Notex로 알려줘, or 이번 응답만 Slack으로 알려줘. Ongoing conversation notifications use notex-connect and PC installation uses notex-install. Questions about Notex or work on its source do not request a notification.
---

# Notex — one completion

Use the new Sites Relay agent to notify once for the current request. This skill shares the runtime provided by the sibling `notex-install` skill. It does not use the retired local server or the Codex `notify` hook.

1. Read [the shared session workflow](../notex-install/references/session-workflow.md) and use its identity, setup and compatibility checks.
2. An explicit `$notex`, including a bare invocation, selects `Once`. Register before the accompanying work. Do not enable `Watch` or send an extra synthetic report.
3. Preserve an existing conversation title unless a rename was requested. Run the shared helper with `Once` on Windows or `once` on Linux, using the verified parent conversation ID.
4. Complete the accompanying request before the final answer. An acknowledgement-only final answer can consume the pending notification. Report a setup/compatibility blocker accurately and continue any independent requested work.

Read [the response-tag protocol](../notex-install/references/response-tags.md) for this final answer and later explicit Slack follow-ups. Use the marker only when the answer actually asks for the user's go-ahead.

After the one-time completion is consumed, the Relay changes the remote mode to `mute`: automatic desktop notifications stop, while explicit Slack mentions in the existing thread can still request work. Do not disconnect the conversation or stop the agent after sending. `Once` replaces that conversation's notification mode; it is not an additional notification layered over `Watch`.

For an explicit request to keep the conversation connected, use [notex-connect](../notex-connect/SKILL.md). For mute or disconnect requests, use that skill's respective action. When the answer links local files or images, or the user requests an attachment, read [completion attachments](../notex-install/references/attachments.md).
