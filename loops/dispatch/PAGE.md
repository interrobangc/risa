# Dispatch

Accepted by rewrite-review under the user's delegation, not by the user (RISA-5075). Every change here is read against it.

**What it is:** dispatch is what runs when nobody is there. One program per project, the dispatcher, wakes on a timer, reads the facts once, asks each area its question (may this start, which is next, is this landing due, is this session stuck), acts on the answers through that area's door, and writes down what it did. Around it: the tender and the coordinator's program, which stand in for the user's eye; the watchdog, which keeps the dispatcher itself up and says once when a machine went down and came back. Dispatch owns the order of things and the persistence of trying; it owns no rule about what should run.

## Its door

`door.ts` is the only module another area imports; `seal.json` lists what it exports, and `pnpm contexts` and `page.test.mjs` hold it to that. The code is rebuilt by parts, and each part adds its names here.

- **The dispatcher here:** all of it as one value (`dispatcherHere`: its pid and whether that is alive, paused, its drain, its last tick's age and whether that is stale, its stored cap, its stop mark, its stuck sessions; a file it can't read is told only to a taker that asks, and a taker with its own idea of alive hands that in); where its files are (`pathsOf`), whether one runs and its pid (`lockHolder`), what its state says (`readState`), and a stop in words (`stopText`). Take its lock, or recover's (`takeLock`).
- **Its heartbeat:** the last tick's age (`tickAgeS`), in minutes (`minutesOf`), the limit past which a live one is stuck (`staleLimitS`, `STALE_S`, `isStuck`); whether a process is alive or as good as gone (`pidAlive`, `pidDying`); stop one (`stopPid`).
- **Its code:** the hash of a checkout's code (`codeHash`), the release the `risa` link runs (`linkedRoot`), which of the two a dispatcher follows (`codeTarget`), whether it is stale (`staleCode`), and the project's main checkout (`mainCheckout`) and worktrees (`worktreesOf`).
- **Its asks:** the names they carry (`DISPATCH_SESSION`, `STUCK_SESSION`), the answers an idle topic's offers (`STUCK_IDLE_OPTIONS`).
- **Its log:** when it last resumed (`lastResumeHere`); a line added to it (`logHere`).
- **What it goes by:** the facts a tick would gather, and its pause (`gatherHere`): a standing topic's close is judged on them.
- **The marks beside it:** the down record (`readDownRecord`), the kept intent to reopen it (`readIntent`), a running recover (`readRecoverLock`), whether a checkout is marked to stay down (`stayDownMark`), and the lock as the inventory judges it (`readDispatchLock`).
  - `readDispatchLock` keeps no lock, a stale one and a zombie's apart, and a zombie's is live; `lockHolder` answers null for all three.
  - The door's `pidAlive` is `lockHolder`'s check: a zombie is dead. The other check is on no door.
- **Follow-ups:** the jobs a stuck check counts as live (`liveJobs`), the words of the job tick (`tickWords`), the states an unblock judges by (`waitStates`).
- **Supervision:** whether the dispatcher's service is installed (`serviceInstalled`).

The door is light: `risa status`, the tender and `risa recover` load it on every run. The dispatcher here, the facts and the log, its last resume, the marks, the follow-ups and the supervision load on their first call; the rest is light and loads with it. It never reaches the tick, its steps or the front, on a call either.

**Run by path** (the seal's `entries`), each with its flags, lines and exits. `loops/dispatch.mjs`, `autostart.ts` and `dispatcher-service.ts` never move: older releases import or look for them there. `loops/dispatch.mjs` goes on exporting `index.ts`'s names for those. The tender (`tend.ts`, its plan in `tend-plan.ts`, its facts in `tend-facts.ts`) and the coordinator's program (`coordinator.ts`) are dispatch's and stay in `loops/sessions/`: `loops/attention/asks-import.ts` of every older release knows a running tender by the path `sessions/tend.ts` alone. `risa finish` (`loops/landing/finish.ts`) stays at its path, a program over `finish-facts.ts`, `finish.ts` and `finish-act.ts`.

**Shell that reads or writes a file here,** and stays: `dispatch_pid` in `loops/shared/lib.sh` (the lock), `loops/commands/recover.sh` (the lock, the log, the stay-down mark, the intent), `loops/commands/down.sh` (the stay-down mark).

## What it must never know

- Which topic goes next, how many lanes there are, which account or machine a lane gets, whether a start is held: scheduling answers. The dispatcher keeps the pause's copy and the marks of a swap in its state, and scheduling is handed them (`pause-here.ts`).
- How a session is started, what its record or its command line holds: sessions' door starts, ends and reads one. _Today: five modules take `loops/commands/launch.ts`; `everyOf` reads `ps`._
- How a slice is built, watched or merged, or what a lander keeps: build answers. _Today: `steps.ts`, `tick.ts` and `tick-jobs.ts` read the lander's store and model._
- Whether a landing may merge, what a ship or a tag proposal holds: landing answers. _Today: `machine-move.ts` by path._
- How an ask, a message, a job, a usage reading or a backlog row is stored: each area's door. _Today: `asks-import.ts` and six modules of `loops/commands/` by path._
- How the hub stores a row: it is handed "the hub is down" as a value.

## Others must never

- Read or write `.dispatch.json`, `.dispatch.lock`, `.dispatch.log`, `.watchdog.json`, `.stay-down.json`, `.dispatch-intent.json` or the incident file by path, or build those paths. _Mistake: fourteen files did._
- Judge whether a dispatcher is alive from a pid or a `ps` line themselves.
- Call a step of the tick, or import anything of this folder but the door. The seal's `entering` names who still does, by module, each with the part that ends it.
- Add a branch to the tick for a new rule: a rule goes behind its area's door, and the tick asks.

## How to abstract here

The tick is a list, not a function. Each step is a module of three things: what it reads from the facts; a decision that is a pure function of plain values (dispatch's own for its own matters: stuck, context, keep-alive, resume, the watchdog; another area's door for everything else); and an act that goes through a door and returns the lines it said. The tick names the steps in order with the condition each runs under (dry run, paused, limited, home elsewhere, the hub down), so the order is read and tested without running a step. No step reads another's variables: each gets the facts, and what earlier steps returned by name. A decision is tested with values and no folder, an act with a fake door. A new unattended behaviour is one step module and one line in the list.

The shape is `step.ts`: a step has a name, the condition it runs under, and what it does with the facts and the earlier results; `takeStep` gives back its lines and its result, and a step that fails keeps the lines it had said. The act's door is `step-door.ts`, built there alone; `step-door-fixture.ts` is the fake. A step whose failure must end the tick says so (`throws`). _So far: the starts cut off part way (`launch-left.ts`), the pause that lifts itself (`step-hold.ts`), the logins (`step-login.ts`), the drain's ends and the account swap (`step-drain.ts`, `step-end.ts`), the resume (`step-resume.ts`), the context follow-up (`step-context.ts`), the stuck check (`step-stuck.ts`), the pushes (`step-push.ts`), the finish (`step-finish.ts`), the dead lanes (`dead-lane.ts`), the land-idle backstop (`step-land-idle.ts`), the keep-alive (`step-keep-alive.ts`, `tender-wait-step.ts`), the message watcher (`watcher.ts`), the start watch (`step-watch.ts`), the pin bump (`step-pin.ts`), the digest (`step-digest.ts`), the machine's record (`step-machine.ts`), the unblock pass (`step-unblock.ts`), the lanes' accounts and claims (`step-lanes.ts`) and the swap's reopen (`step-reopen.ts`). The placement (`place.ts`), the rest of `steps.ts` and `tick-steps.ts`, and the tick itself are not in this shape yet._

Beside the steps, a module a subject: the state's type and its one writer (`state.ts`), its log (`log.ts`), the loop, its wake and a hub that is down (`loop.ts`), the periods and the clock (`cadence.ts`), what the project's config turns on (`project-load.ts`), a command run (`run.ts`), a session's end (`end-session.ts`), its command line (`session-line.ts`) and the release it runs from (`launch-bin.ts`). The state and the facts reach no step.

What is stored and what is printed for another program never changes with the code: the lock and the state are read by every release on the machine, the watchdog of one release stops and starts the dispatcher of another, and a dispatcher re-execs into a newer release mid-run (`last-release.test.mjs`).

## Not here yet

- The lander (`lander*.ts`), one topic's wave: build's second topic, its merge verdict asked of landing's door and its review of review's. Only its import lines change here.
- `loops/fleet/fleet.ts`, `fleet-brief.ts`, `fleet-view.ts`, `fleet-records.ts` and `rank-checks.ts`: a proposal of their own, once scheduling's topic has ended.
- The dispatcher's fields in a session's record (`lander`, `landerBack`, `account`, `accountAt`): existing data, the user's to change.

## Imports

The base (config, shared), the doors the seal names, and of the store the outage, the hub's kinds, the live backend and what the coordinator's notes call. `leaving` in `seal.json` lists what still goes past a door, each with its part; `pnpm contexts` fails on any other, and on one past this door.

## Formats that must not change

- **In `.loops/`:** `.dispatch.lock`; `.dispatch.json` (`lastTickAt`, `finish.reported` and `tagProposal` in it, and the older `stuck.lastTickAt`, still read); the resume lines in `.dispatch.log`; `.prd-cap`; `.drain-allow`; `.watchdog.json`; `.dispatch-intent.json`; `.stay-down.json`; `.headless/push-helpers.json`.
- **On the machine:** `incident.json`, `login-asks/<account>.json`; the launchd and systemd unit files, and the words they run (`risa dispatch --every N --service`, `risa watchdog`).
- **The hub's kinds:** `dispatch-pause`, `pin-bump`, the watchdog's notices.
- **Commands:** every flag, line and exit of `risa dispatch`, `watchdog`, `autostart`, `tend`, `coordinator`, `finish` and `queue`.
