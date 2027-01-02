# Fleet

The page rewrite-review accepted on 2026-12-22 under the user's delegation (the user has not read it). Every change here is read against it.

**What it is:** fleet knows what exists, the projects, the machines and the releases installed on them, keeps each set up, and publishes each machine's and project's facts where the others can read them. It never decides about work.

**Its door** (the only thing other code may use):

- **Seats** (lead-handover): no machine is a project's lead. Each thing a project has one of, its coordinator, tender, backlog chat and `dispatcher` (the chores that happen once a project), is a seat on the hub, held by the running launch that took it (`takeSeat`, `seatTick`), under a number that goes up each time another machine takes it. This machine's state tender beats for the seats whose holders work here (`markBeats`, `noBeatWhy`: with nothing to beat, none is taken). A seat unbeaten for 8 minutes is doubted, and 2 minutes later any machine may take it; one that gives way (`yieldSeat`, its session can't work here) is free to others after 5. All by the hub's clock. `seatLost` says whether the caller was replaced, `seatsNow` who sits where, `retireSeat` empties one. A hub that can't say is `unknown`, and nothing is taken on a guess. Who may open a session, and closing one that was replaced, is dispatch's (`loops/dispatch/step-seats.ts`).
- **Projects:** the leases (who does a project's chores, which is its `dispatcher` seat's machine, and the `inbox`'s own: its tick's step, the leases now, its take by hand, the hub operations), the inbox keeper, the peers of a checkout (the machine config's, the store's).
- **Machines:** the machine record (built from facts handed in, published, parsed, the machines now), the readiness check, the reasons behind it with which are soft and what mends each (`reasonsAll`, for `risa machine check`, which is commands': it always fetches, and a fetch that fails is a reason), the machine config shown with its passwords masked (`machineCommand`, `maskSecrets`), and the checkout gate asked before a machine claims (`checkoutFit`: the trunk fetched and fast-forwarded to origin's; a checkout off the trunk, mid-merge, dirty, ahead or diverged, or one whose fetch failed, takes no new work, and nothing in it is repaired). A configured project with no checkout is cloned (`cloneConfigured`, into a holding folder under `~/.risa/incoming`, then one rename): the user's two entries are the yes, the repo listed `work: true` in the machine config and its path given a git URL in `~/.risa/clone-urls.json` (`cloneUrls`; a file of its own, since an older release's parser refuses an unknown repo key). The failed tries are kept on the machine (`readCloneTries`, `writeCloneTries`), a clone due again an hour after it failed (`cloneDue`); dispatch's machine sweep is the caller.
- **The digest:** a project's digest built from facts handed in, its cut, its publishing when due, its parser, the digests now, the store it goes to. `shared: true` in one is how the main project learns which projects share its backlog chat (`loops/config/shared-backlog.ts` says whether one does: fleet's door is loaded by the hub's child, which needs none of it).
- **The state tender:** make sure one runs, wake it, its facts and its loop given scanners, the facts' hub operations, the state view. One scanner (`ranked`) gives each project's open questions in order as facts fleet only carries: worked out afresh each connected round and never kept, so a project it can't vouch for loses its row at that round's publish. What it says of one is logged when the round before didn't say it, line by line. Another (`usage`) is handed each connected round's facts and tells the hub of every account's limits itself: fleet doesn't know what they mean, and its fault stops neither the round nor the hub.
- **Installs:** install a release, the link and its check, the pin (which release runs, its bump), upgrade.
- **The machine's units** (`machine-unit.ts`): a service there is one of on a machine, which the system restarts, on the newest release that asked, never an older one. The watchdog keeps each (`loops/dispatch/watchdog.ts`); its `off` removes it and it stays off until `on`. They are the courier's (`courier-unit.ts`, `risa courier`), which needs a hub, and the preview server's (`preview-unit.ts`, `risa preview`), which needs the Tailscale program.
- **Workspace and autostart:** the workspace move, the autostart job (install, remove, status).

**Run by path:** the modules under the seal's `entries`, each by its own release only.

## Paths kept outside this folder

An installed release runs some of the next one's files by path, so these stay where they are, as fronts that hand in what fleet may not know and call the door:

- `loops/landing/install.ts`: `bin/risa`, an older release's ship, and `loops/commands/launch.ts`, which runs its own release's.
- `loops/dispatch/autostart.ts`: an older release's install imports it from the release it installs, and runs it.
- `loops/dispatch/dispatcher-service.ts`: dispatch's own code. An older release looks for the file in the pinned release and, without it, removes the dispatcher's unit.
- `loops/commands/state-tender.ts`: the tender's process, which hands in the scanners. The watchdog starts it through `ensureTender`, naming the file: fleet names no command. An older release's tender ran `loops/fleet/state-tender.ts`; it is found by its lock, whatever its path.
- `loops/landing/upgrade.ts` and `loops/landing/workspace.ts`: the commands' own fronts.

**Its modules:** `seats.ts` (the seats, as others use them), `seat-rules.ts` (their rules, pure), `seat-hub.ts` (their hub operations, handed what follows a takeover, and a holder that beats again after it lapsed: messaging's `returnMail`), `seat-beat.ts` (the beat's thread, with a hub connection of its own, so a slow round misses none; it beats by the hub's operations, never its own copy of them), `seat-beat-mark.ts` (whether this machine's tender beats), `lead.ts`, `lead-rules.ts` (the lease's rules, which import nothing), `lead-hub.ts` (its hub operations), `inbox-keeper.ts` and `peers.ts` (projects), `fleet-machine.ts`, `machine-show.ts` and `ready.ts` (machines), `fleet-digest.ts` (the digest), `state-tender.ts` (the loop), `state-tender-start.ts`, `tender-facts.ts` (the scanners and the facts), `checkout-releases.ts` (what release each checkout runs), `tender-tails.ts`, `tender-hub.ts` (what it puts there), `tender-text.ts`, `tender-wake.ts`, `state-accounts.ts`, `state-facts.ts` (the hub operations), `state-view.ts`, `install.ts` and `install-hooks.ts`, `link-check.ts`, `pin.ts`, `pin-write.ts`, `pin-bump.ts`, `service-root.ts`, `upgrade.ts`, `workspace.ts` and `workspace-steps.ts`, `autostart.ts`, `autostart-install.ts` and `autostart-status.ts`, `machine-unit.ts`, `courier-unit.ts`, `preview-unit.ts`, `unit-words.ts`.

## What it must never know

- Which work runs, where or next. The digest carries `next`, `offer` and `rows` as values handed in, never chosen. _Mistake: claims, the queue and budgets sat in its folder, and the peers read them._
- What a session is: its record, its heartbeat, whether it is live. Handed in, for the beats too (the `seats` scanner). _Mistake: the machine record read session records for its lanes._
- What an ask or an answer means. The digest carries both as values.
- Whether the machine is busy, what a landing or a ship is. Callbacks. _Mistake: an install asked sessions to cycle after a relink._
- The backlog's ranks and rows.
- What a usage number means, or what a turn says. Handed in.

**Others must never:**

- Build the name of `homes.json`, of a status or machine file, or of the tender's lock, log or wake file by hand.
- Build a release's folder, the link or the autostart unit's text themselves.
- Reach past the door.

## How to abstract here

Fleet publishes what it is handed and sets up what it is told exists. A fact from above (lanes, sessions, usage, turns, busy) is a value or a scanner handed in, required, with no default that reads another area; another area's act (cycle the sessions after a relink, hold a lock) is a callback. A front outside fleet gathers them.

Every start of a command and every hub call loads the door, so what is heavy loads on a call.

## Not here yet

Each stays where it is and waits:

- The reboot timer (the watchdog's) and the pin step (`loops/dispatch/step-pin.ts`): dispatch's round.
- `loops/store/db-clear.ts`, `db-drill.ts` and `loops/commands/backlog-moves.ts` name claims and budgets files.
- A split of `loops/config/machine.ts`: the base's.

## The fleet command

`risa fleet`, its joined view of digests, answers, ranks, ledger and budgets, and its written brief are commands' (`loops/commands/fleet-*.ts`), the ledger scheduling's: this folder holds fleet's own modules only. The brief's record (`fleet-brief.json`, the hub's kind `fleet-brief`) has a folder there, not an owner: whose it is isn't settled.

## Imports

Fleet imports only the base (config, shared, and of the store the modules the seal names), providers' door and jobs' door. Other code imports only its door. `pnpm contexts` fails on either, by `seal.json` in this folder; its `leaving` and `entering`, which let a module past while a rebuild is under way, are empty and stay so.

A pid lock, this release's version, a project's pin as text and the line that repairs a release's missing packages are the base's.

## Formats that must not change

- `homes.json` (written for releases before the lead only: kept in step after a take, removed once every name in it has a lease; nothing here reads it as the truth), `<project>.status.json` (`v` 1), `<machine>.machine.json` (`v` 1), `charter.md`. The machine record only gains keys: an account's `last` also says when its limit was met and when a figure of it last changed here (`limitedAt`, `changedAt`, RISA-5158; usage's own times, no clock of fleet's), and a release before them says neither.
- `~/.risa/state-tender.lock`, `.log` and `.wake`; `releases/v<version>`; the autostart unit and plist, and the two older forms still read.
- The courier's unit file and its label, and the mark that keeps it off. The preview server's too: the label `com.risa.preview`, `RISA_PREVIEW_RELEASE` in the unit, and `preview.off`, `preview-unit.lock`, `preview.log` and `preview.https` (the port of its Tailscale serve line, by which `off` knows the line is Risa's) in `~/.risa`.
- The hub's records (kinds `digest` and `machine`), `machine_facts` (`FACTS_SCHEMA` 4), the operations `facts.publish` and `facts.list`, the `leads` table (one row a project and one named `inbox`: `machine`, `since`, `renewed_at`) with `leads.edit` and `leads.list`, the `seats` and `seat_launches` tables with `seats.take`, `beat`, `yield`, `retire`, `list` and `mine` (a project's `leads` row is written by its `dispatcher` seat's take, beat and retire, for older releases and for who asks which machine does the chores; a row of another machine that an older release still renews refuses every take), and the `fleet_read` views, which risa-console reads.
- `risa lead` (`take inbox` alone: a project's seat is freed with `risa seats retire`, commands'), `machine`, `install`, `upgrade`, `pin`, `workspace`, `autostart` and `db state`.

## What keeps this page true

`page.test.mjs`, on what `seal.json` and the context map list: the door's names, that it loads with `require()` and with a project config that is missing or broken, the entries, the imports, the names no module here may use, and the file names no other code may build.
