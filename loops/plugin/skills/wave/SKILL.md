---
name: wave
description: How a topic's wave runs. For an orchestrator, open it at each wave boundary, before starting, watching, restarting or merging slices, before sending a fix back, and to report a landing. For a fix topic's builder, before choosing a batch. For a slice, before using its stack, a helper or answering a fix request.
---

# Running a wave

Commands are written `risa …`; where your prompt names the project's command, a branch prefix or the plans folder otherwise, use that. The files are `plans/<topic>-plan.md` and `plans/<topic>-prd.md`.

An orchestrator reads down to _Report a landing_. A builder of a fix topic reads _A builder's fix topic_. A slice reads _For a slice_.

## At a wave boundary

At every one, your start included:

1. `risa backlog ingest`, then `risa backlog list`.
2. **Propose the new items that belong to the topic:** `risa backlog set <id> … prd=<topic> status=triaged --note "<why>"`. The user reviews.
3. **A small fix** is `prd=fixes-<kind>`, never `quick-fixes`: `risa:filing`, _Which fix topic_.
4. **Claim items before you work them** (`risa backlog claim`).
5. **A fixes topic:** cut its wave first, _A fixes topic's wave_.

## Start the wave's slices

Start every slice whose blockers are merged, as many at once as the plan allows, on the user's go or your landing mode.

1. `risa slice <topic> <n>` for each. When it prints `started headless`, that slice runs in a session of its own: spawn no agent for it.
2. **Every other one gets one background agent.** Save `risa prompt slice <topic> <n>` to a file in your temp folder and give the agent a one-line prompt: Read that file whole first and follow it. The Agent tool runs no shell, so never `$(…)` or a placeholder: the hook refuses it.
3. **Its model** is what your handbook's _Models_ gives; note it in _Status_.

## Where a slice is

- **One of this project's** (no `Repo:` field, or one that names this project): the folder and branch your prompt gives. It merges into the topic's branch, in your worktree.
- **One whose `Repo:` field names another project** is in that project, none of it in yours. Under that project's main checkout, its worktree is `.loops/<this project>-<topic>-<n>` and the topic's there is `.loops/<this project>-<topic>`. That project's own prefixes name the branches: read each with `git -C <that worktree> branch --show-current`. Its trunk is `branches.trunk` in that project's config. It merges into the topic's branch there, in the topic's worktree there.

## Watch them

While any works, keep one `risa watch <topic> --wait` running, beside your one wait. When it prints, act on each slice's action, **marking first** (`risa watch <topic> --mark <n> <mark>`):

- **nudge:** mark `nudged`, then SendMessage the agent to say where it is. Mark `replied` when it answers.
- **restart:** mark `restarted`, stop the agent (TaskStop), then run `risa watch <topic>` until that slice reads `stopped`. Only then spawn one background agent with `risa prompt slice <topic> <n> --continue`, by file as above, in the same worktree, never reset, cleaned or removed. No stop shown means no spawn: the watch turns it into `skeptic`. A slice restarts once; the watch refuses a second mark.
- **handoff:** read it with `risa watch <topic> --handoff <n>`, then _Merge_.
- **skeptic:** _A stalled slice's skeptic_, below.
- **A finding** (all quiet at once: a usage limit or a network loss) restarts nothing.

**A prompt that waits for a slot:** when `risa prompt slice <topic> <n> --continue` says it waits for a slice slot, run it again with `run_in_background` and spawn from its output once its notification comes.

**A headless slice** (the watch prints its name): its nudge is a SendMessage to that name, and if that fails `risa message <project> --to slice-<topic>-<n> "<text>"`. Its restart is `risa slice <topic> <n> --restart`: no TaskStop, no spawn.

### A stalled slice's skeptic

1. Write the evidence to a file outside the worktree: the watch's line, the ages, the agent's last output, `git -C <worktree> status --short` and `log -3`. Paste in what the skeptic would read from the hub: `risa backlog show` of the items, `risa research show`, `risa backlog prd list --fetch`.
2. `risa prompt skeptic stall --evidence <file> > <brief file>`, then `risa skeptic run --kind stall --topic <topic> --brief <brief file> --out <answer file>` in the background (it may take 30 minutes). Read its `--out` file. Always that run, never your own agent.
3. `risa skeptic record --kind stall --slice <n> --verdict restart|leave|ask --why "<its line>" --model <the model it names> --defaults` (`--waits` for a step on the never list: then only ask).
4. **restart:** as above. **leave:** mark `left` (`--until +30m`). **ask:** file it naming "slice <n>" (`risa ask … --skeptic <id>`), attended or not, then mark `asked --ask <id>`.

## Merge

Finished slices go into the topic's branch in plan order:

`git -C <the topic's worktree> merge --no-ff -m "feat(<topic>): <what it adds> (slice <n>, <id>)" <the slice's branch>`

_Where a slice is_ gives both, also for a slice in another project.

- **Not merged but built again:** a hand-off with exactly `rerun on opus` under its first line, or one whose `--handoff` read prints `the check failed twice (…): run … --redo check-failed-twice`, whatever its text says: `risa slice <topic> <n> --redo check-failed-twice`. One with `rerun on opus (stepped-up)` there: `risa slice <topic> <n> --redo stepped-up`. Commit _Status_ before either.
- **No local quick check** after a merge or a sync when a CI run follows: that run is the gate.
- **An item is done only at the last slice naming it:** run `risa backlog done` once the merged slice is the plan's last whose heading or `Build (…)` line names it, every other such slice already merged (read the slice sections and _Status_). An item an unmerged slice still names stays `in-progress`.
- **A merged slice keeps its worktree and branch until the wave's verdict is green.** Run `risa rm <topic>-<n>` then, not at the merge.

Then land the wave by `risa:landing`: open it once the slices are merged.

## Send a fix back

A failure or a finding goes to the agent whose slice it names:

- **a subagent:** SendMessage;
- **a headless slice:** `risa message <project> --to slice-<topic>-<n> "<text>"`. Once its session has ended, as a headless one does after its hand-off, then `risa slice <topic> <n> --restart`, which reads its mailbox first.

## A fixes topic's wave

Before each wave, an orchestrator of a fixes topic cuts it from the waiting items:

1. **Append one slice per item it takes** (`risa backlog list`, status triaged, prd=<topic>), urgent first, as many as fit one landing, about 100 changed files, to the plan. Number on from `risa status-trim <topic> --next`, which counts the history. Each has `Reads: plans/fixes-rules.md`.
2. **_Status_** keeps its slice table's header and separator with no slice in flight; note an idle hand-over beside them.
3. **Leave for a later wave** any fix that would touch a running topic's hot files (`risa backlog prd list --fetch`).
4. **Every other item: _An item you don't take_.**
5. **Set your row's hot files** to the slices' path prefixes: `risa backlog prd set <topic> hot=<path prefixes>`.
6. **On `fixes-urgent`,** in a wave you run by hand, read the waiting items again before the landing call: each new one that fits joins the wave as one more slice. Take too a claim a hotfix left, as _A builder's fix topic_ step 1 says.

### An item you don't take

An item neither taken nor left for a later wave or batch never stays triaged: it restarts the topic. Do one of these:

- **It waits on something:** `risa backlog set <id> waits=<id> --note "<what unblocks it>"`. The id is the item it waits on, the `risa ask` filed for the user's call (`a<n>`), or the `risa message` that sent the request to its project (the id it printed). Another project's item ends the wait once a release of that project carries it; one no release names, though it landed, you unblock by hand (`waits=`).
- **`risa job watch` sees its release:** declare it with `--tell backlog --note "<id>"`, which holds the item past your close. A wait that tells `orchestrator:<topic>` ends at the close; a label, or a wait that tells the coordinator, holds nothing.
- **It waits only on a recurrence:** drop it with a refile-if-it-recurs note.
- **Declined:** `status=dropped --note "<why>"`.

## The lander

For a topic whose row has the flag `lander`: code runs its waves (`risa doc orchestrator "A lander topic"`). At your start run `risa lander state <topic>`, then by what it prints:

- **`running` or `landing`:** code has the wave. Touch nothing of it (no merge, no check, no landing, no slice restart). Answer what you were opened for and run `risa end`. To take the wave over, run `risa lander back <topic> --why "<text>"`, and act only once the state reads `back`.
- **`landed`, and _Status_ shows no later wave cut:** close the wave: fold the docs, `risa status-trim <topic>`, save. Then `risa rotate` when the row is held or the wave minimum doesn't hold (its standing close removes the topic and frees the lane), else cut the next.
- **`landed` or no wave, and _Status_ shows a later wave cut with its slices started** (a start that didn't finish): run `risa lander start` for that wave.
- **`back`:** finish that wave yourself, as a standing orchestrator, by the sections above.

**After cutting a wave and starting its slices:** `risa lander start <topic> --wave <n> --slices <n>:<id>,… [-m "<subject>"]`, each slice's number and its item. If it refuses, run the wave by hand. You run a wave by the sections above only then, or when the state reads `back`.

## Report a landing

Run-through, each landing files a report: `risa ask --topic <topic> --report "<text>"`. It is never pushed.

- **It holds** the `risa ready` summary, the link to try it, and what to try by hand.
- **It names** the topic, what landed and the landing report `risa land` printed: in the inbox store, opened with `risa landings show <name>`, or `to-test/<date>-<time>-<topic>.md` in the main checkout. Never edit or delete those files.
- **It stands alone:** the user reads it later from the asks list, when your session may have ended or rotated, so nothing they need may live only in your conversation.

## A builder's fix topic

A standing fix topic never finishes, a numbered one (its row not standing) once none of its items waits: you build one batch of its waiting fixes and land them together. Where the plan says slice, read part.

1. **The batch:** the waiting items (`risa backlog list`, status triaged, prd=<topic>), urgent first, as many as fit one landing, about 100 changed files. Claim only those (`risa backlog claim`). Leave for a later batch any fix that would touch a running topic's hot files (`risa backlog prd list --fetch`). Every other one: _An item you don't take_, above. On `fixes-urgent` take too a claim a hotfix left: an in-progress one whose last such note says `Hotfix hotfix-<name> opened by … on <this machine>` and whose worktree `.loops/hotfix-<name>` in the main checkout is gone; one opened on another machine is that machine's.
2. **The parts:** one `## Part <n>: <title> (<item id>)` per item, numbered on from `risa status-trim <topic> --next`, each with its row in _Status_, in a table headed `| Part | Title | Wave | State | Merge |` that replaces the empty slice table. The batch's rows all carry one new wave number. Retitle an unstarted `## Slice` section and its row to a part. Read `plans/fixes-rules.md` when the project has it: its _Tests_ and _Checks_ bind each fix. Then set your row's hot files to the paths the parts touch: `risa backlog prd set <topic> hot=<path prefixes>`.
3. **The work:** each fix in commits of its own, naming its item. A fix that won't come right doesn't hold up the rest: revert its commits, take out its row and section, put its item back (`risa backlog set <id> status=triaged owner= --note "<what was tried>"`), and go on.
   - **On `fixes-urgent`, new items join the run,** so they land together: list the waiting ones again as each part is done, and once more right before the landing call. Take each that fits by steps 1 and 2, in the same wave. Once the landing call has started, a new one waits for the next batch.
4. **The landing:** first mark each item done (`risa backlog done <id> --commit <sha>`) and its part `done` with its last commit as `Merge`, then make the landing call.
5. **The end:** mark the parts `landed`, run `risa status-trim <topic>`, save the plan, then a plain `risa rotate <topic>`, never `rm`. It closes the topic when too little waits, else opens a fresh builder for the next batch: say nothing after it.

## For a slice

A rule you need that neither your handbook nor your Reads field gives: the agents doc's _Area index_ finds it.

### Its stack

- **With one:** its slot and ports are in `.env.loop`, and in the file your prompt names (`WEB_PORT`). `risa serve` runs your dev server in the background.
- **With none:** `risa check` still runs everything it needs: where the project has a shared test Postgres (`risa test-db status`), integration tests use your own database on it, created on first use. Where it has none, they run on what the project gives them, and may skip those that need a real one: name each skipped test in your hand-off as not run. The dev server and browser checks need a stack: `risa stack up` adds one (tell your orchestrator), and your hand-off's read takes it down.

### A helper

A helper starts in your orchestrator's checkout, not yours. Open every helper's brief with "Your cwd is <your worktree>: `cd` there first in every shell and use absolute paths inside it; change no file outside it". One that writes anything writes only inside your worktree. A read-only one gets the path too: its answers cite files, and the other checkout lacks your slice's edits.

### A fix request

These steps and nothing else:

1. `risa stack up`, if your slice uses a stack.
2. `git merge --no-ff -m "chore(<topic>): merge prd/<topic> for a fix" prd/<topic>`: the one merge you make.
3. A new commit with the fix.
4. `risa check --quick "slice fix"`, by `risa:check`.
5. A new hand-off line. Your orchestrator merges it again.

## This project's steps

!`risa doc wave --extras || true`
