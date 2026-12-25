# The dispatcher's briefs

Texts an agent of the dispatcher gets, that code builds: each part a fragment (prompt-text.ts
documents the marks). What stands between two parts is never printed.

The prompt of the one-shot helper that pushes a notice (session-line.ts's `helperPrompt`). `line` is the
notice, quoted.

{{fragment helper}}
You are a one-shot helper for the dispatcher. Do exactly two things and nothing else: call the PushNotification tool once with this text: {{line}}. Then run `{{prd}} end` in Bash (it ends this session).
{{/fragment}}
