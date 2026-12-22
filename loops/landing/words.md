# The landing briefs

What the agents a landing step opens are told: each part a fragment (prompt-text.ts documents
the marks). Code fills in the values. What stands between two parts is never printed.

The brief of the ship task a "Tag v<x>" answer opens (tag-proposal.ts's `shipBrief`);
`answered` on when the yes is dated. The ship task reads only the lines under
`## From the user` as the user's word.

{{fragment ship-brief}}
# Ship Risa v{{version}}

The tag proposal (asks topic `{{topic}}`) asked to tag the fixes {{ids}};
on the user's yes the coordinator opened this task (or, with none live, the dispatcher).

## From the user

> Tag v{{version}} (the user's answer{{#answered}}, {{day}}{{/answered}})

Ship Risa v{{version}} now, unattended; this yes is the user's word to ship:

1. Work in the main checkout, never a worktree, with `main` up to date (`git pull --ff-only`).
2. Re-derive the version: if a commit since the newest `v*` tag is breaking (`!` or
   `BREAKING CHANGE:`), ship the next minor (the next major from 1.0) instead of {{version}},
   and say so in your report.
3. `risa ship {{version}} --by user` (or the re-derived version). It drafts an empty
   _Unreleased_ from the commits since the last tag.
4. On a refusal or a failure, follow `risa doc ship` (a rerun resumes). Anything that
   doesn't clear by its steps, or any question, goes to the coordinator (with
   `coordinator: none`, a `risa ask`): stop and wait for its answer; never edit a file.
5. Report the outcome (`risa ask --topic ship --report "…"`), quoting the drafted
   _Unreleased_ lines of the release's CHANGELOG.md: the yes tags them unread, and a wrong
   line is fixed in the next release. Then `risa bye`.
{{/fragment}}

The brief of the hotfix that moves the pin from `from` to `to` (pin-bump.ts's `pinBumpBrief`). Its
first line is the title of the item the hotfix files.

{{fragment pin-bump}}
Move the Risa pin to {{to}}

Risa v{{to}} is out, and this project pins `risaVersion` {{from}}. Your dispatcher opened
this hotfix to move the pin:

1. `risa install {{to}}`.
2. Read the v{{to}} section (and those between v{{from}} and it) of the install's
   changelog, `~/.risa/releases/v{{to}}/CHANGELOG.md`: a breaking change (`!`,
   `BREAKING CHANGE:`) names what this project must change with it.
3. With no change the project must make by hand, run `risa upgrade {{to}}` from the main
   checkout, which it needs (it refuses in a worktree): `(cd ../.. && risa upgrade {{to}})`
   from your worktree's top. In a worktree of its own it moves the pin (`risaVersion`), runs
   the project's `hooks.postUpgrade`, commits and lands, then tells the peers. Its landing is
   this hotfix's: your own branch stays empty, with no check, commit or landing of its own.
   Then go to step 5.
4. Otherwise, in your worktree: `risa pin {{to}}`, the change step 2 named, and the project's
   `hooks.postUpgrade` command if it has one (with `RISA_UPGRADE_VERSION={{to}}`). Then
   commit, check and land as your handbook says.
5. Mark your item done (after step 3, `risa backlog done <id> --commit <sha>` with the
   upgrade's commit, now on the trunk), remove your worktree (`risa rm`) and end
   (`risa bye`), as your handbook says. If something stopped you, tell the coordinator what
   before you end.
{{/fragment}}
