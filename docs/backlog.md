# Risa's backlog additions

Read after the generic backlog doc (`risa doc backlog`).

## Fix topics

This repo is all tooling, so it files fixes by urgency, not by kind (the user, 2026-11-28). These rules replace the generic `fixes-<cat>` list:

- **`fixes-test`:** a flake, the test harness, a test timing out under load. Ranked apart from other fixes.
- **`fixes-urgent`:** any work the user or the backlog session (to keep the queues moving) deems urgent, of any kind: it starts before all other work and takes the next fixes lane to free (the dispatcher's rule 5). There is one urgent topic, `fixes-urgent`. A lone urgent item goes to an agent-started hotfix, not a one-item wave; `risa dispatch --wave-go fixes-urgent --by user|coordinator --why <text>` forces a wave.
- **`fixes-bug`:** a fault an agent or the user meets in ordinary runs, with no cheap workaround.
- **`fixes-bug-later`:** a real fix with a workaround, rare, or only in an unusual setup.
- **`fixes-perf`** (speed and load) and **`fixes-nit`** (a small tidy users won't notice) stay as they are.

The fixes topics together hold at most the lane cap - 1 lanes, so one stays for other work. Never file into `fixes-tooling` here: it is retiring. Caretook keeps its own. When unsure between two urgencies, take the lower one; the user moves items up.

**A fix topic as one builder run** (on the user's word): move the fixes into it (`risa backlog set <id> prd=<topic>`), mark it while it isn't running (`risa backlog prd set <topic> flags+=builder`, with `flags-=lander` when it has that one), then lift its hold. One builder takes the waiting fixes as parts and lands them together; `flags-=builder`, while it isn't running, gives the next run back to an orchestrator.

## Follow-on topics

A new topic made from another topic's leftovers, findings or audit is added held: `hold` with `why=` naming the topic it follows and the marker "waits for the user's pick at its checkpoint". Only the user releases that hold.

**The checkpoint.** When land marks a topic done it messages you the follow-ons now due (`checkpoint due: …`); at catch-up, `node loops/store/checkpoint-due.ts` lists any missed. One whose ask is open isn't asked again. For each, write the checkpoint for a reader who has forgotten the topic, with no name the topic invented: what was asked; what was built; solved or not; what the follow-on would build, by item; what is left if it stops. Send it as one `risa ask --waits` question:

- _Stop here_ (recommended when the card's test passes): the row stays held, its `why=` rewritten to the user's stop without the marker, so no second checkpoint is sent.
- _Continue with all of it_, or _Continue with the items I name_: release the hold; items not picked move to a held "later" row.
- _Steer_: talk it through with the user in this tab.

**The safe mark.** Beside that check, at each landing and catch-up, run `risa release list`. Once R's lanes have landed on the newest release with no refusal it caused, mark it: `risa release safe <version>`. No project gets a pin bump onto a release before its mark.

**CodeRabbit's findings.** At each catch-up, run `risa coderabbit findings --last 5 --file`: it files each new CodeRabbit inline comment on a merged PR as a `fixes-bug-later` bug (RISA-4059).

A follow-on with no unfinished item can't be released (`prd set flags-=hold` refuses), and its due line says `NO ITEMS`: file its parts first (`risa card` files a card's later parts when it attaches it). A held row without the marker (`planning-gate-later`) gets no checkpoint. A follow-on gets no card of its own unless its scope changed since the checkpoint.

## Row flags

`no-card-wait` is set on the user's word only, and only once every machine running the project is on the release that carries the whole card gate (all seven card-gate slices); set earlier, an unwaited card holds nothing and a late answer is not caught.

**A late card answer** (an unwaited card answered after its plan finished, anything but "Build it as carded") holds its row from starting, shown in `risa asks`: it is yours to resolve with the user, by `flags+=replan` for a new card or `risa asks --done <id>` on the user's word that the plan stands. On a topic already running it stops nothing by tool: relay it to that topic's orchestrator at once, as any directive.

## The test line

At triage, draft a feature ask's test line (how we'll know it's solved) and write it in the item's note. When you can't, ask the user that one question before the item goes to a topic.
