# Dispatch

Accepted by rewrite-review under the user's delegation, not by the user (RISA-5075). Every change here is read against it.

**What it is:** dispatch is what runs when nobody is there. One program per project, the dispatcher, wakes on a timer, reads the facts once, asks each area its question (may this start, which is next, is this landing due, is this session stuck), acts on the answers through that area's door, and writes down what it did. Around it: the tender and the coordinator's program, which stand in for the user's eye; the watchdog, which keeps the dispatcher itself up and says once when a machine went down and came back. Dispatch owns the order of things and the persistence of trying; it owns no rule about what should run.

## Its door

`door.ts` is the only module another area imports; `seal.json` lists what it exports, and `pnpm contexts` and `page.test.mjs` hold it to that. The code is rebuilt by parts, and each part adds its names here.

- **The dispatcher here:** all of it as one value (`dispatcherHere`: its pid and whether that is alive, paused, its drain, its last tick's age and whether that is stale, its stored cap, its stop mark, its stuck sessions; a file it can't read is told only to a taker that asks, and a taker with its own idea of alive hands that in); where its files are (`pathsOf`), whether one runs and its pid (`lockHolder`), what its state says (`readState`), and a stop in words (`stopText`). Take its lock, or recover's (`takeLock`).
- **Its heartbeat:** the last tick's age (`tickAgeS`), in minutes (`minutesOf`), the limit past which a live one is stuck (`staleLimitS`, `STALE_S`, `isStuck`); whether a process is alive or as good as gone (`pidAlive`, `pidDying`); stop one (`stopPid`).
- **Its code:** the hash of a checkout's code (`codeHash`), the release the `risa` link runs (`linkedRoot`), which of the two a dispatcher follows (`codeTarget`), whether it is stale (`staleCode`), and the project's main checkout (`mainCheckout`) and worktrees (`worktreesOf`).
- **Its asks:** the names they carry (`DISPATCH_SESSION`, `STUCK_SESSION`), the answers an idle topic's offers (`STUCK_IDLE_OPTIONS`).
- **Its log:** when it last resumed (`lastResumeHere`); its last entry's first line (`lastLineHere`); a line added to it (`logHere`).
- **What it goes by:** the facts a tick would gather, and its pause (`gatherHere`, handed what sends the backlog's notices): a standing topic's close is judged on them. The topics that landed whole, as the tick judges them (`landedNow`), and a topic's live declared waits (`laneWaits`): a session that ends itself asks both, once.
- **The marks beside it:** the kept intent to reopen it (`readIntent`) and the lock as the inventory judges it (`readDispatchLock`); and, asked of build's door, the down record (`readDownRecord`), a running recover (`readRecoverLock`) and whether a checkout is marked to stay down (`stayDownMark`).
  - `readDispatchLock` keeps no lock, a stale one and a zombie's apart, and a zombie's is live; `lockHolder` answers null for all three.
  - The door's `pidAlive` is `lockHolder`'s check: a zombie is dead. The other check is on no door.
- **Follow-ups:** the jobs a stuck check counts as live (`liveJobs`; a declared wait only with its two names, the blocked step and the other work under way, and on such a wait a session that ended itself leaves its topic at rest; a standing topic's holds its reopen, to the wait's own time), the words of the job tick (`tickWords`), the states an unblock judges by (`waitStates`, handed the reader of the fleet's digests).
- **A finish by hand:** `risa finish` on its arguments (`finishCommand`, handed what reports a signal).
- **A test's guard:** why a test may not act on a live checkout (`liveMainRefusal`), which down and recover ask too.
- **Supervision:** whether the dispatcher's service is installed (`serviceInstalled`).

The door is light: `risa status`, the tender and `risa recover` load it on every run. The dispatcher here, the facts and the log, its last resume, the marks, the follow-ups, a finish and the supervision load on their first call; the rest is light and loads with it. It never reaches the tick, its steps or the front, on a call either.

**Run by path** (the seal's `entries`), each with its flags, lines and exits. `loops/dispatch.mjs`, `autostart.ts` and `dispatcher-service.ts` never move: older releases import or look for them there. `loops/dispatch.mjs` goes on exporting `index.ts`'s names for those. It is a door on commands' front, `loops/commands/dispatch-front.ts`, which hands the dispatcher what only the commands can gather (`handed.ts`); so both take `index.ts`, and the front `main.ts`, past the door for good (`entering`). The tender (`tend.ts`, its plan in `tend-plan.ts`, its facts in `tend-facts.ts`) and the coordinator's program (`coordinator.ts`) are dispatch's and stay in `loops/sessions/`: `loops/attention/asks-import.ts` of every older release knows a running tender by the path `sessions/tend.ts` alone. Two more fronts are commands' and take the door: `risa finish`, which stays at `loops/landing/finish.ts`, and `risa queue` (`loops/commands/queue-front.ts`).

**Shell that reads or writes a file here,** and stays: `dispatch_pid` in `loops/shared/lib.sh` (the lock), `loops/commands/recover.sh` (the lock, the log, the intent).

## What it must never know

- Which topic goes next, how many lanes there are, which account or machine a lane gets, whether a start is held: scheduling answers. The dispatcher keeps the pause's copy and the marks of a swap in its state, and scheduling is handed them (`pause-here.ts`).
- How a session is started, what its record or its command line holds: sessions' door starts, ends and reads one. _Today: `everyOf` reads `ps`._
- How a slice is built, watched or merged, or what a lander keeps: build answers.
- Whether a landing may merge, what a ship or a tag proposal holds: landing answers. _Today: `machine-move.ts` by path: the fleet's round, landing's door later._
- How an ask, a message, a job, a usage reading or a backlog row is stored: each area's door. _Today: `asks-import.ts` by path, which attention keeps off its door until every project is on the hub._
- How a message is sent, a signal reported, a notice of the backlog's passed on or a command line read by the front door's names: commands gather those from every area, so their front hands them in (`handed.ts`), and they are passed on as arguments, from `runMain` and the tick into each step's facts. No module keeps them, so nothing here can run without them unnoticed. _Mistake: ten modules imported commands._
- How a topic's items are read: a step asks `topic-items.ts`, which reads them in the tick's process and afresh each time, never by a child process. The store is fetched once a tick; `step-finish.ts` fetches it again and decides again just before it closes a topic, and `step-land-idle.ts` before it rotates an idle one.
- How the hub stores a row: it is handed "the hub is down" as a value. The tick's hub calls share one connection, held in `tick.ts` (the store's `tick-hub.ts`) and closed as the tick ends.

## Others must never

- Read or write `.dispatch.json`, `.dispatch.lock`, `.dispatch.log`, `.watchdog.json`, `.dispatch-intent.json` or the incident file by path, or build those paths. _Mistake: fourteen files did._
- Judge whether a dispatcher is alive from a pid or a `ps` line themselves.
- Call a step of the tick, or import anything of this folder but the door. The seal's `entering` names who still does, by module, each with the part that ends it.
- Add a branch to the tick for a new rule: a rule goes behind its area's door, and the tick asks.

## How to abstract here

The tick is a list, not a function. Each step is a module of three things: what it reads from the facts; a decision that is a pure function of plain values (dispatch's own for its own matters: stuck, context, the idle lane (`lane-idle.ts`: a lane idle 15 minutes is nudged or ended, a builder idle an hour ended, its worktree kept, and nobody is asked), keep-alive, resume, the watchdog; another area's door for everything else); and an act that goes through a door and returns the lines it said. The tick names the steps in order with the condition each runs under (dry run, paused, limited, not the lead, work off, the hub down), so the order is read and tested without running a step. No step reads another's variables: each gets the facts, and what earlier steps returned by name. A decision is tested with values and no folder, an act with a fake door. A new unattended behaviour is one step module and one line in the list.

The shape is `step.ts`: a step has a name, the condition it runs under (`runs`), what its failure does (`fails`), and what it does with the facts and the earlier results. Each step writes both rules: one line and on (`said`), thrown (`throws`), or the end of the tick when the hub went down in it (`ends`). `takeStep` gives back its lines and its result, and a step that fails keeps the lines it had said. The act's door is `step-door.ts`, built there alone (a start's, with its worktree and launch, is `start-door.ts`); `step-door-fixture.ts` is the fake.

The order is `tick-list.ts`: a few steps before the facts, the rest on them. A line of it names the step, what it is handed (null: what it needs isn't there, so it isn't taken), the name its result is kept under, whether its words wait for the pick's, and whether what it did counts as acting. `step-list.ts` takes the lines; `tick.ts` reads the facts between the two lists (`gather-tick.ts`) and hands back the result. With the hub down it is the same list, and `runs` leaves out what starts, plans, reopens, asks or writes to the store.

The steps: before the pick, what a tick remembers (`step-memory.ts`), the asks (`step-asks.ts`), the limits and the start's account (`step-limits.ts`; under a fleet lock the locked account stands in for the machine's current one in `drain-reading.ts`, no swap is weighed, and a machine that doesn't list it reads as draining, so its start is left for a machine that lists it; a kind whose role's account the repo pins is judged by that account's drain, `pinDrains`; a lane the lock moves is marked in its record (`accountLock`), which the context hook reads over a repo's pin; a wave's start asks scheduling for its account before anything is made, and is held when none has room; a start or a plan whose model's own limit is spent on every account it may open on is told to the pick, `modelHeld`, which goes on to the next topic, `model-limit.ts`), the logins (`step-login.ts`, and `login-expiry.ts` for one that runs out soon) and the lead (`step-lead.ts`: the project's lease on the hub, taken when free or lapsed by a machine with work on; another machine's lead stops only the release chores and the standing sessions' keep-alive here, and work off stops every start; a lead unknown for ten minutes because the store's marker can't be read here is reported once, with what mends it, `step-notice.ts` `tellLead`); then the claims (`step-claims.ts`, read on every machine), the pick and its words (`step-pick.ts`), and the claim before a start (`step-place.ts`: the checkout is asked first (fleet's `checkoutFit`), and one that can't be brought level with origin's trunk takes no new work, said each tick and reported once after ten minutes (`step-notice.ts` `tellCheckout`); the tick that fast-forwards a checkout that was behind starts nothing, since its pick was made before; a lone hotfix, which takes no claim, starts on the lead only; then the start is asked of this machine (its lane cap, a tag another working machine has, an account with room) and its topic claimed, and only a claim this machine holds starts; a claim just written is checked against its account's budget across the fleet once more, and dropped unstarted when it is one too many; a topic refused for a reason of its own is left out and the pick made again, in the same tick; one held for half an hour by a fault, a plan or a machine's record that can't be read or a claim that can't be made, is told to the coordinator once, `start-held.ts`); beside it, one file each (in `step-lanes.ts` a lane's claim is renewed onto the account its record names); the branch push (`step-branch-push.ts`: each lane's `prd/` branch with a worktree here, and its `slice/` branches, pushed by landing's `pushBranch` when the local tip isn't origin's, on every machine and when paused; one origin refuses as no fast-forward is reported once and left until its local tip moves, `pushNotice` in the state); last its acts (`step-start.ts`, `step-act.ts`) and the tidy (`step-tidy.ts`).

The front is a module a subject too: its flags (`args.ts`), the command line's cases (`main.ts`), its settings (`settings.ts`), a restart (`restart.ts`), its first lines (`start-lines.ts`) and the dispatcher as it runs, its re-exec included (`run-loop.ts`).

Beside the steps, a module a subject: the state's type and its one writer (`state.ts`), its log (`log.ts`), the loop, its wake and a hub that is down (`loop.ts`), the periods and the clock (`cadence.ts`), what the project's config turns on (`project-load.ts`), a command run (`run.ts`: any but git's or a `--dry-run` may have started or ended a session, so it drops the tick's kept read of them), a session's end (`end-session.ts`), its command line (`session-line.ts`) and the release it runs from (`launch-bin.ts`). The state and the facts reach no step.

What is stored and what is printed for another program never changes with the code: the lock and the state are read by every release on the machine, the watchdog of one release stops and starts the dispatcher of another, and a dispatcher re-execs into a newer release mid-run (`last-release.test.mjs`).

## Not here yet

- The dispatcher's fields in a session's record (`lander`, `landerBack`, `account`, `accountAt`): existing data, the user's to change.

## Imports

The base (config, shared), the doors the seal names, and of the store the outage, the hub's kinds, the live backend and what the coordinator's notes call. `leaving` in `seal.json` lists what still goes past a door, each with its part; `pnpm contexts` fails on any other, and on one past this door.

## Formats that must not change

- **In `.loops/`:** `.dispatch.lock`; `.dispatch.json` (`lastTickAt`, `finish.reported` and `tagProposal` in it, and the older `stuck.lastTickAt`, still read); the resume lines in `.dispatch.log`; `.prd-cap`; `.drain-allow`; `.watchdog.json`; `.dispatch-intent.json`; `.headless/push-helpers.json`.
- **On the machine:** `incident.json`, `login-asks/<account>.json` and `login-asks/expiring/<account>.json`; the launchd and systemd unit files, and the words they run (`risa dispatch --every N --service`, `risa watchdog`).
- **The hub's kinds:** `dispatch-pause`, `pin-bump`, the watchdog's notices.
- **Commands:** every flag, line and exit of `risa dispatch`, `watchdog`, `autostart`, `tend`, `coordinator`, `finish` and `queue`.
