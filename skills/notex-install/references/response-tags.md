# Connected-conversation response tags

While this conversation is connected through Notex (`watch`, `once`, or `mute` for explicit Slack follow-ups), decide whether the final answer is asking the user for permission to proceed with **one concrete, described next action**. If a simple "yes, proceed" would answer that request, finish the final answer with this exact marker on its own line:

```text
설명한 변경을 적용해도 될까요?
<!-- notex:confirm -->
```

This marker is public output metadata, not private reasoning. Put it on an unindented line outside code, quotes and lists, with no content after it. The Relay removes that final marker before formatting Slack messages, then adds 🆗 to the last message. The user's click sends "네, 제안한 작업을 진행해 주세요" to the same conversation once.

Use the tag when you actually need that confirmation, regardless of the question's wording or language. Do not add it to ordinary completion reports, status updates, explanations, quoted examples, questions requesting information, or choices that need more than yes. Do not add an unnecessary permission question merely to produce a button. The marker itself grants no permission and does not answer Codex tool or execution approval dialogs.

Keep the rule in any summary of this connected conversation. Stop using it after the conversation is disconnected. Updating files does not inject instructions into other ongoing conversations: load this protocol there through `notex-connect` before expecting those conversations to emit tags. The marker may remain in the original Codex transcript; only its removal from Slack output is guaranteed.
