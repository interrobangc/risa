# The release texts

What the agents a release opens are told: each part a fragment (prompt-text.ts documents the
marks). Code fills in the values. What stands between two parts is never printed.

The prompt asking the ship's drafter for a release's changelog entries (release/ship.ts's
`draftPrompt`): `several` on unless there is one commit; `listed` the commits, each a `commit`
part, a blank line between two.

{{fragment draft}}
Write the changelog entries for the next release of this tool from the {{count}} commit{{#several}}s{{/several}} since {{since}}, given below newest first (subject, then body).

Reply with the entries alone, in Markdown, nothing before or after them:
- first `{{act_on}}`: the changes a project using the tool may need to act on: every breaking commit (a `!` before the subject's colon, or `BREAKING CHANGE:` in its body) and every commit changing a config key, a command, its flags or its output; each line says what a project does (a config key, a command, or "A project does nothing");
- then `{{other}}`: the rest worth a reader's notice;
- leave out a subsection with no line, and commits with nothing for a reader (`chore`, `test`, `ci`, `style`, `docs(release)`);
- one list line per change: `- **A short title:** what changed, then the ids in the subjects in parentheses, e.g. "(RISA-12)"`; commits on one change share a line;
- take each line from its commit's subject and body only: never invent work, a reason or an effect the commit doesn't state;
- no `#` or `##` heading, no preamble, no closing remark.

{{listed}}

{{/fragment}}

One commit of the list: `n` its place, from 1; `body` on when the commit has one.

{{fragment commit}}
--- commit {{n}}
{{subject}}{{#body}}

{{body}}{{/body}}
{{/fragment}}
