# Risa's backlog additions

Read after the generic backlog doc (`risa doc backlog`).

## Fix topics

This repo is all tooling, so it files fixes by urgency, not by kind (the user, 2026-11-28). These rules replace the generic `fixes-<cat>` list:

- **`fixes-test`:** a flake, the test harness, a test timing out under load. Ranked apart from other fixes.
- **`fixes-urgent`:** any work the user or the backlog session (to keep the queues moving) deems urgent, of any kind: what the user wants very soon, with nothing broken. It starts before all other work, with one item waiting, and takes the next fixes lane to free (the dispatcher's rule 5). An item that arrives while its builder still builds joins that run and lands with it. A hotfix is only for real breakage or the user's word "hotfix" (`risa:sessions`, _Which kind_).
- **`fixes-bug`:** a fault an agent or the user meets in ordinary runs, with no cheap workaround.
- **`fixes-bug-later`:** a real fix with a workaround, rare, or only in an unusual setup.
- **`fixes-perf`** (speed and load) and **`fixes-nit`** (a small tidy users won't notice) stay as they are.

The fixes topics together hold at most the lane cap - 1 lanes, so one stays for other work. Never file into `fixes-tooling` here: it is retiring. Caretook keeps its own. When unsure between two urgencies, take the lower one; the user moves items up.

**A fix topic as one builder run:** its fresh run marks its row `builder` by itself, and one builder takes the waiting fixes as parts and lands them together. One with `lander` stays with the lander until `flags-=lander`. `risa backlog prd set <topic> flags-=builder flags+=slices`, while it isn't running, gives the next run back to an orchestrator; `flags-=builder` alone lasts only until that run opens.

## Follow-on topics

A new topic made from another topic's leftovers, findings or audit is added held: `hold` with `why=` naming the topic it follows and the marker "waits for the user's pick at its checkpoint". Only the user releases that hold.

**The checkpoint.** When land marks a topic done it messages you the follow-ons now due (`checkpoint due: …`); at catch-up, `node loops/scheduling/checkpoint-due.ts` lists any missed. One whose ask is open isn't asked again. For each, write the checkpoint for a reader who has forgotten the topic, with no name the topic invented: what was asked; what was built; solved or not; what the follow-on would build, by item; what is left if it stops. Send it as one `risa ask --waits` question:

- _Stop here_ (recommended when the card's test passes): the row stays held, its `why=` rewritten to the user's stop without the marker, so no second checkpoint is sent.
- _Continue with all of it_, or _Continue with the items I name_: release the hold; items not picked move to a held "later" row.
- _Steer_: talk it through with the user in this tab.

**CodeRabbit's findings.** At each catch-up, run `risa coderabbit findings --last 5 --file`: it files each new CodeRabbit inline comment on a merged PR as a `fixes-bug-later` bug (RISA-4059). By hand until this repo's config sets `codeRabbit.topic`, once every project runs a release that reads it: each landing then files them.

A follow-on with no unfinished item can't be released (`prd set flags-=hold` refuses), and its due line says `NO ITEMS`: file its parts first (`risa card` files a card's later parts when it attaches it). A held row without the marker (`planning-gate-later`) gets no checkpoint. A follow-on gets a card of its own like every new topic, also when nothing changed since the checkpoint.

## Row flags

**`hold-pushes` keeps a topic's work off GitHub** until the user's yes: the dispatcher pushes every `prd/` and `slice/` branch within minutes of a commit, and a push to a public repo can't be taken back. Set it (`risa backlog prd set <topic> flags+=hold-pushes`), on the user's word or because the plan says so, before the first commit it covers and once every machine running the project is on the release that has it. A landing, `risa pr` and a CI run still push, so none before the yes; then `flags-=hold-pushes`.

`no-card-wait` is set on the user's word only, and only once every machine running the project is on the release that carries the whole card gate (all seven card-gate slices); set earlier, an unwaited card holds nothing and a late answer is not caught.

**What a topic needs of a machine** is on its row: `needs-ios-build`, `needs-iphone`, `needs-safari`, `needs-android` and `needs-local-ai`. Only a machine that offers every one starts it, and `risa backlog prd list` says under the row which machines do. A plan's landing sets them from its `Needs:` line; a standing topic is marked by hand (`flags+=needs-safari`). `on-<machine>` keeps a topic for one machine (`risa start <topic> --on <machine>` sets it), and its start there takes the mark off.

**A late card answer** (an unwaited card answered after its plan finished, anything but "Build it as carded") holds its row from starting, shown in `risa asks`: it is yours to resolve with the user, by `flags+=replan` for a new card or `risa asks --done <id>` on the user's word that the plan stands. On a topic already running it stops nothing by tool: relay it to that topic's orchestrator at once, as any directive.

## The test line

At triage, draft a feature ask's test line (how we'll know it's solved) and write it in the item's note. When you can't, ask the user that one question before the item goes to a topic.
