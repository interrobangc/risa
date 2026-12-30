---
name: helpers
description: How to hand reading to a helper agent. Open it before a broad search, a survey of callers or a long log.
---

# Helpers

Give broad searches, caller surveys and long logs to a helper: Haiku to search, Sonnet to judge. Brief it with the question and where to look. Don't read the files first yourself. Ask for the conclusion only, with file and line for each claim. Read any code you will change yourself. A quick lookup in a file you already know needs no helper (the backlog session's does: its prompt says so).

**Another project's code:** fetch first and read its trunk from origin (`git -C <checkout> fetch origin`, then `git -C <checkout> show origin/<trunk>:<file>` or `git -C <checkout> grep <text> origin/<trunk>`), never the local checkout as it stands: it may be far behind. Say so in the helper's brief too.

## This project's steps

!`risa doc helpers --extras || true`
