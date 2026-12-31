# The word of a new release

What a project's coordinator is told once a Risa release above its pin is out (pin-bump.ts's
`releaseWord`). Its opening is read back by `noticeOf`.

{{fragment new-release}}
Risa v{{to}} is out: this project pins `risaVersion` {{from}}. Whether and when to move is yours to decide; nothing upgrades by itself.{{#carries}} It carries {{carries}}, which this project waits on or reported.{{/carries}}

1. Read what changed: `risa install {{to}} --no-link`, then in `~/.risa/releases/v{{to}}/CHANGELOG.md` each section above v{{from}}'s, _Changes a project may need to act on_ first.
2. Safe: `risa upgrade {{to}}` from the main checkout, once it suits the running work. Where the project must change something by hand with it, open a hotfix that runs `risa pin {{to}}` and makes the change.
3. Dangerous (a breaking change, a change to stored data, a forced step, live apps at risk): ask the user first. No other upgrade is theirs to decide.
{{/fragment}}
