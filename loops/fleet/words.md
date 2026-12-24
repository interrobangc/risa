# The pin's hotfix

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
