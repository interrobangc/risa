# Changelog

Each release's changes. Its behaviour changes a project may need to act on come first, under `### Changes a project may need to act on`, each saying what a project does (a config key, a command, nothing); `risa ship` fills it from `git log <prev>..HEAD` before tagging (`loops/docs/ship.md`). A change to a generic role doc's `##` headings or its last section (`loops/docs/*.md`; a project's additions name them) gets a line here naming the doc and the heading, or `pnpm check` fails (`loops/docs-headings.mjs`).

## Unreleased

### Changes a project may need to act on

- **The asking skill is now five:** `asking` (a session's own question), and the new `relaying` (the backlog session, other sessions' questions), `orders` (an order to question, or not finished), `writing` (to the user, and reports) and `ringing` (a ping, an alarm). A project with steps of its own in `roles.asking.additions` moves those of a new skill's moment to `roles.<skill>.additions`; one that names a section of `risa:asking` which moved names the new skill. Without either it does nothing (RISA-6317)
- **Away mode no longer changes how a session asks:** a question is text, and files itself when nobody answers, away or not. While it is on, the coordinator keeps the lanes going, files what needs the user and works round it; cards still wait for the user, or the session they named. A project does nothing (RISA-6317)
- **Files an agent sends you are copied to the hub:** a file sent with Claude Code's own send-a-file tool, in a project switched on to phone chat, has its copy on the hub for 14 days, at most 10 MB a file and 500 MB in all, left out of every dump, so Risa Console can show it while that Mac sleeps. Its name and what became of it stay 30 days. The hub needs migration 044 (`risa ship` runs it; else `risa db migrate`): until then files wait on their Mac. `HubReader` (`types/hub-read`) gains `sent_files()`, so a project with a fake reader of its own adds it; nothing else to do (RISA-6387)
- **Work stopped at an account's limit goes on where there is room:** an orchestrator or a planner ended or stopped at its account's limit stayed down until that account's reset, even with another account free. It now moves to an account with room and carries on there at once, in a fresh conversation; only with no such account does it wait. The skill `risa:lanes` tells the coordinator the same of a move by hand. A project does nothing (RISA-6378)
- **A Codex session that can't run Risa's hooks doesn't start:** it ran with none of Risa's guards, and only its driver's log said so. Its start now fails and says why, as any failed start does. A project does nothing (RISA-6389)
- **A Codex session opened again runs as a new one would:** resumed after an upgrade, it kept the access, hooks and settings of the release that first started it, so a hotfix or a builder begun before v0.70.1 stayed in Codex's sandbox. Each is now worked out anew; its conversation, model and account stay. A project does nothing (RISA-6394)
- **A hotfix can remove itself from its own worktree:** `risa rm` refused it there and named a command its brief forbids. A hotfix an agent started now runs `risa rm hotfix-<name>` as its last step, which ends its session too; one the user started is refused as before, as they may still be talking to it (RISA-6400)
- **Services restart on landings from another Mac too:** a service with `restartOnLand` was restarted only by a landing on its own machine, so one landed elsewhere left it on the old code. The dispatcher's tick now restarts it once the main checkout has the new commits. Where the new commits need an install that has not run, it restarts nothing and a notice says to install first. A project does nothing (RISA-6403)

## v0.70.3

### Changes a project may need to act on

- **A card shows in the console as soon as it arrives:** outside away mode the backlog session judges every complete card `now`, urgent or not, so Risa Console shows it with its options to tap. The user's phone may ring for it once they have written nothing to that session for 10 minutes. A project does nothing (RISA-6330)
- **Risa's hooks run in Codex sessions:** Codex held them as untrusted, so in a background Codex session the guards on kills, stdin and heavy checks stopped nothing, and no heartbeat or context size was read. Each session now trusts the hooks Risa started it with, and no others: your own and the project's stay as Codex has them. A session already open gets them at its next start. A project does nothing (RISA-6376)
- **A change to `agents` in `machine.json` moves the sessions already there:** an orchestrator or a planner kept the program it was recorded on through every hand-over and reopening. Once the setting names another program for its role, or none, it goes there in a fresh conversation, at its next hand-over or when it is opened again after it ended, and at once where it waits on the old program's usage limit. One started on a `--model`, or on a model its topic's row sets, stays. A project does nothing (RISA-4383)
- **A session on Codex may use Codex's own helper agents:** its prompt told it to do a subagent's work itself. Now it names Codex's helpers, and what a helper says stays out of the session's chat, size and turns; the commands it runs are on record as before. They spend Codex usage of their own. A project does nothing (RISA-6373)
- **One topic's builder or planner can run on Codex:** the row flags `builder-codex` and `planner-codex` (`risa backlog prd set <topic> flags+=builder-codex`) put that topic's session on `gpt-6.3-astra` from its next fresh start or hand-over, whatever the machine's setting; take the flag off to go back. `builder-codex` is refused beside `builder-fable`; `planner-codex` beside `design-fable` leaves the reviews on Fable. A planner on Codex runs without Codex's sandbox, as a builder does; `"builder": { "sandbox": true }` puts it back. Set a flag only once every machine that works on the project runs this release: an older one refuses it (RISA-6374)
- **A question with options from a Codex session the user talks to is a card** they can answer in Risa Console: the session files it at once instead of writing it in its reply, and the answer, wherever it is given, starts its next turn. An open question stays in its reply. A session already open gets this at its next start. A project does nothing (RISA-6042)

## v0.70.2

### Changes a project may need to act on

- **A lead can run on Codex, on one machine:** `risa session request lead <area> --brief <file> --model gpt-6.3-astra --effort high --here`. `--effort` sets its reasoning effort; `--here` keeps it on the machine it is asked for on, the only one that opens it, whichever leads the project, through hand-offs and restarts. Both are kept with the lead. Ask for one with `--here` only once every machine that works on the project runs this release: an older one doesn't know the mark and may open it. A lead on Codex runs without Codex's sandbox, as a builder does; `"builder": { "sandbox": true }` puts it back (RISA-6379)
- **A Codex session the user talks to is told that its plain replies reach them** in Risa Console, which shows them. A project does nothing (RISA-6023, RISA-6027)

## v0.70.1

### Changes a project may need to act on

- **Builders and hotfixes on Codex run without Codex's sandbox:** they, and the jobs they start, can now do what a Claude session can (a browser check, `ps`, a landing), which the sandbox refused. Codex's own reviewer judges the commands Codex flags; slices, orchestrators, planners, skeptics and reviews keep the sandbox. Every command of every Codex session is on record in the main checkout's `.loops/.sessions/.headless/codex-commands.jsonl`. A project does nothing; `"builder": { "sandbox": true }` in `machine.json` puts the sandbox back, once every project on the machine pins this release or later (RISA-6046)

## v0.70.0

### Changes a project may need to act on

- **No machine leads a project any more (breaking):** its coordinator, its tender, its backlog chat and its dispatcher's once-per-project chores each have a seat of their own on the hub, and any machine that can do the work takes an empty one. A machine that stops loses its seats after ten minutes; one whose account is at its limit or logged out gives up that session's seat after five. From then on what the earlier session sends, lands or ships is refused, it is closed, and its unread mail goes to the new one. `risa seats` lists them, `risa seats retire <role>` frees one. `risa lead take <project>` is refused and names that; `risa lead take inbox` stays. A project does this once, in this order: `risa db migrate` (older releases go on working), this release installed on every machine, then the project's pin raised. Until then the machine that leads keeps everything, so switch a project's work on for another machine only once both have the release. A coordinator, tender or backlog session opened in a terminal before the upgrade has no seat: close it once, and a new one opens by itself. Two projects' own moves to a second machine wait for RISA-6354 and RISA-6355. In `loops/docs/hub.md` the heading "The claims and the lead" is now "The claims and the seats" (RISA-6352, RISA-5448, RISA-5481)
- **A wait that only tells somebody no longer holds an item back:** any live `risa job watch` whose label, note or command named a backlog item kept a standing topic from starting on it, so a coordinator's watch for that very start held it for ever. A label now holds nothing, nor does a wait that tells the coordinator or another topic's session. An item named in the note of a wait that tells the backlog session (`--tell backlog --note "<id>"`), or its own topic's, is held as before. A project that held an item by a label, or by telling its coordinator, names it in such a note, or uses `risa backlog set <id> waits=<id>` (RISA-6359)
- **`risa machine check` asks for the login of a project's own account folder too:** the one `claude.configDir` in its config names, where sessions open on it: no `accounts` in `machine.json` and no folder of its own there for that project. A project does nothing (RISA-6363)

## v0.69.2

### Changes a project may need to act on

- **A hand-off follows the fleet's lock:** under `fleet-locked`, a builder or any other session that handed off, rotated or was started afresh reopened on the account its record named, so a lane never left its old account. A fresh session now opens on the locked one; a dead session that goes on with its own conversation stays where it is kept. On a machine that doesn't list the locked account a hand-off is refused before the old session ends. A project does nothing (RISA-6345)
- **`risa ask` refuses where nobody would see the question:** in a checkout whose old asks are still in files while its project's are on the hub, it filed into that folder and said nothing. It now files nothing, exits 1 and names the coordinator to write to. `risa asks --move` in that checkout, at the user's word, mends it for good (RISA-6350)
- **A hotfix that follows a finished topic keeps to its machines:** the needs marked on the topic's row (`needs-safari`) counted only until the row was archived. A project does nothing (RISA-6346)

## v0.69.1

### Changes a project may need to act on

- **A landing takes out the quarantine lines it made stale:** a test the trunk listed as flaky after the branch's last sync, and the branch had renamed or removed, left a line naming no test, which failed the project's own check on every later run. Past its merge, a landing puts the lines of the test files it changed to `hooks.quarantineCheck`, one by one; one refused (exit 1) leaves the list, with a note on its item and a line in the landing report. A project with no such hook sees no change (RISA-6347)

## v0.69.0

### Changes a project may need to act on

- **A topic can say what it needs of a machine,** and only a machine that offers it starts it: `ios-build`, `iphone`, `safari`, `android` or `local-ai`, marked on its row (`risa backlog prd set <topic> flags+=needs-safari`; only once every machine is on this release). A machine finds Xcode, Safari's driver and the Android emulator by itself; `tags` in its `machine.json` adds one (`iphone`, `local-ai`) or takes one off (`-safari`). `risa backlog prd list` says which machines a topic waits for. `risa start`, `risa plan <topic>` and a hotfix check too, and a start by hand now claims its topic first, so it is refused while the hub is down or another machine has it. `risa start <topic> --on <machine>` keeps a topic for that machine (RISA-6299)
- **A plan carries one more line,** `Needs: none` or the needs it has (`Needs: ios-build, safari`), and its landing marks the topic by it. A draft in hand at the upgrade is refused once at its landing: add the line, save the plan and land again (RISA-6299)
- **An empty standing lane no longer ties its topic to one machine:** a fix topic's folder left at rest (its session ended, nothing uncommitted, unlanded or claimed) kept the topic's claim for ever, so no other machine could start or land it. Its machine now gives the claim up at its next tick and doesn't take it back; the folder, its stack and its test database stay. A topic branch that holds nothing `main` lacks is no longer pushed. A project does nothing; the machine with the folder needs this release (RISA-6336)

## v0.68.1

### Changes a project may need to act on

- **Each live session now says which model it is really running:** a new field `liveModel` in `risa activity --json` and `risa context --all --json`, and a last column `live_model` in the view `fleet_read.session_list`, hold the full id (`claude-opus-5-6`, a Codex model's own). It follows a switch made in the session from the next answer on (a conversation reopened on another model shows the former one until then), and is null when not known: before the first answer, from a machine on an older release, or for a Codex session an older release started. `model` stays as it was: what the session was started with, often an alias. After installing, run `risa db migrate` on the hub's machine; a project does nothing else (RISA-6329)
- **A background session that died can be brought back whole:** Risa deleted the record of a researcher, a task or an extra backlog session within the hour it died, so one revived with `claude respawn` ran unknown to Risa: no mail, no wait, no hand-off. The record of one that died without signing off now stays 7 days, and the revived session has it again by itself. The project's coordinator gets one message once such a session, or a background hotfix, has been down for 10 minutes, with the line that goes on with its conversation. A session whose record is already gone stays unknown: open a fresh one. A project does nothing (RISA-6327, RISA-6328)
- **A reply to a session that isn't live says so:** `risa message --reply` sends it and adds "no session … is live here: nothing reads this until it starts", as `--to` does. A project does nothing (RISA-6328)

## v0.68.0

### Changes a project may need to act on

- **Your phone rings for four things only, all sent by risa-console:** a question the backlog session judged `now`, a ping you asked an agent for, an alarm for an outage, and the usage notice. A question nobody judged never rings, whether or not a backlog session runs. No session sends Claude's own push: a hook refuses `PushNotification`, and the dispatcher's fallback push is gone. After installing, run `risa db migrate` on the hub's machine (a new table and the view `fleet_read.phone_notices`; no stored row changes), then move risa-console's own pin to this release: until then pings and usage notices wait, and alarms come from a machine's own sender alone. A `sessions.tenderTools` list that names PushNotification can drop it. A console reads the view by `phone_notices()` of `HubReader` (`PhoneNoticeRow`, `types/hub-read.d.mts`), and claims with `risa fleet push --notice <id>` (RISA-6310, RISA-6311)
- **`risa ping "<text>" --said "<your words>"` rings your phone** when you told an agent "ping me when you're done"; a tap opens its chat. **`risa alarm "<text>"`** is an agent's word that something is badly broken, one open at a time, ended by `risa alarm --over`. The skill `risa:asking` says when. A project does nothing (RISA-6310, RISA-6312)
- **An outage rings after 10 minutes, once, with one line when it is over:** the hub, a dispatcher (one that kept failing too), a project's backlog session, or another machine that leads a project. The question that asked about what was still down after 15 minutes is gone. To let a machine ring by itself while the hub or the console is down, set `phone` in its `machine.json` (README), only once every project there pins a release that reads it (RISA-6312)
- **`usage.notice` takes several percents a window,** `"weekly": [90, 97]`, each told once. Set a list only once every project on the machine pins a release that reads one (RISA-6314)

## v0.67.2

### Changes a project may need to act on

- **A check that still prints runs on past its budget:** the budget comes from past runs, so on a busy machine a full check whose tests were still reporting was stopped (at 614 s of a run that had taken 1016 s there) and its results were lost. It now goes on while it prints, up to the hard limit (`RISA_CHECK_LIMIT`, 2400 s for a full check, 1200 s else), and says so; one that has printed nothing for the silence limit is stopped at its budget as before. A project whose full check may need over 40 minutes on a busy machine sets `RISA_CHECK_LIMIT`; any other does nothing (RISA-6307)
- **Queued jobs and browser runs wait while the machine is far too busy:** over a 5-minute load of six times the cores, a heavy command started by `risa job` or `risa lease run`, and a `risa browser` run, started at once, so typechecks and simulators raised a load of 700 further. They now wait up to 10 minutes (`RISA_LOAD_WAIT`), as checks and slice starts do, then go ahead and report it. A simulator counts only where its command is in `commands.heavy` and starts as a job (RISA-6305)

### Other changes

- **Codex's limits stay current with no Codex session open:** the hub's figure moved only when one of Risa's own Codex sessions reported it, so an idle Codex stood still (56% shown, 85% used) and its use elsewhere never showed. Each machine's state tender now asks Codex every 30 minutes, as it asks Claude, starting no thread and no turn. A limit Codex doesn't give, or a machine where its command isn't found, has a problem in words, never a 0. A project does nothing (RISA-6315)
- **Background jobs find Codex wherever it is installed:** the PATH that `risa autostart install` and `risa service` write into a unit held Claude's folder but not Codex's, so where the two were installed apart, the jobs said Codex wasn't installed. `risa autostart status` now lists Codex too; a machine without it still passes. If Codex sits in a folder of its own, run `risa autostart install`, then `risa service restart <name>` for each service; a state tender already running takes the new PATH only once it starts again (the next release or a reboot). Else do nothing (RISA-6318)
- **A failed check says when the machine's browser timers are slow:** when a test timed out, Risa measures the project's own Playwright Chromium and prints a line if its timers take twice their usual time or more, as they can on a Mac whose display is off. Before, it looked like a fault in the branch. A project does nothing (RISA-6296)

## v0.67.1

### Changes a project may need to act on

- **The time you last typed in a session is yours alone:** the prompt Risa opens a session with, and mail that came while a session worked, both set it (`userAt` in `risa context --all --json`), so sessions you never wrote to read as just used by you, and Risa took you for present. It holds for sessions started on this release: one open since before keeps the old rule until it is restarted. A project that reads `userAt` does nothing else (RISA-6286)
- **A preview's link goes by the machine's Tailscale HTTPS name** (`https://<machine>.<tailnet>.ts.net:8791/…`), not an address over http. The preview server sets one `tailscale serve` line for it by itself, on the first free port from 8791 to 8799, on your tailnet only and never by funnel; it reads what is served first and changes no other line. Where the tailnet has no HTTPS certificates or Tailscale refuses, the link goes by the address as before and the command says why. Links given before still open. `risa preview off` removes that line too. A project does nothing (RISA-6293)

### Other changes

- **A check on a very busy Mac waits again:** over the load ceiling, macOS's own bash stopped with `what?: unbound variable`, so the check failed before any test ran. A project does nothing (RISA-6284)
- **What a code review leaves of a finished topic is filed where it gets built:** its small findings became items of the topic itself, which never starts again once it has landed whole. They now go to `fixes-bug`, or to triage where that topic is on hold or missing; a fix topic, or one with parts left, keeps its own. Items already filed in a landed topic stay there: move them by hand (`risa backlog set <id> prd=<topic>`) (RISA-6291)

## v0.67.0

### Changes a project may need to act on

- **An agent shows you a picture or a mock by a link:** `risa preview <file or folder>` copies it into a temporary store on the machine and prints a link you tap on your phone, on Tailscale. Before, a question about a look gave a file path, or an agent set up a web server of its own. A preview is deleted after 14 days, and the new skill `risa:preview` tells agents when to use it and to keep anything lasting elsewhere. **A small server now starts by itself on every machine with Tailscale,** read only, on port 8790 of its Tailscale address and no other; `risa preview off` stops it on a machine and `risa preview status` says whether it runs. Risa changes no Tailscale setting. A project does nothing (RISA-6280)

## v0.66.0

### Changes a project may need to act on

- **A topic named `fixes-…` asks Codex as a fix topic does:** `codexReview.fixTopic` counted only a standing row, so with fixes off and topics on, a one-time fix topic (`fixes-tooling-24`) still had Codex asked and waited for. With topics off and fixes on it is the other way round: such a topic now asks Codex and waits for it. `codexReview.fixTopic` decides for both kinds (RISA-6276)
- **risa-console can show away mode and turn it on or off:** the view `fleet_read.away_mode` (`AwayModeRow`, and `away_mode()` in `HubReader` of `types/hub-read.d.mts`) has the setting, and the channel `away` tells of each change. `risa away --console` takes a tap signed with the console key as your own, and Risa then messages each project's live backlog session and coordinator. A tap that comes twice, late or after a newer change does nothing. After installing, run `risa db migrate` on the hub's machine (040: a view and a trigger, no stored row changes); the console's own change follows. Any other project does nothing (RISA-5792)

### Other changes

- **`risa land` takes `--order <p-id>`:** a topic built in slices, past its review rounds, had no way to land on a standing order of yours, as `check-and-land` refuses it. That refusal now names the two commands, and `land`'s help lists `--order` and `--local-check`. A project does nothing (RISA-6040, RISA-6275)
- **Another session's message no longer counts as you typing:** one that came as plain text set the time of your last prompt, so sessions you never wrote to read as just used by you. A project does nothing (RISA-6272)

## v0.65.3

### Changes a project may need to act on

- **A plain `risa land` runs your `hooks.landCheck`:** only `risa check-and-land` did, and it takes no topic built in slices, so such a topic landed without its browser checks and nothing said so. `land` now runs the hook on the exact commit, up to 45 minutes, before it joins the landing queue, and refuses when it fails or leaves the topic's worktree changed; `--force` skips it, and the landing report says which it was. A project with the hook checks that it leaves the worktree it is given unchanged, and need not run it by hand any more (RISA-4968)
- **A topic's branches can be kept off GitHub until your yes:** the dispatcher pushes each topic's branch within minutes of a commit, to a public repo too, so a plan's "push nothing before the user's yes" couldn't be kept. With `risa backlog prd set <topic> flags+=hold-pushes`, set before the first commit, it pushes none of that topic's branches until `flags-=hold-pushes`; a landing, `risa pr` or a CI run still pushes. A project sets it only once every machine that runs it has this release. While the topics' rows can't be read (the hub down), no branch is pushed, and the dispatcher's log says so. The builder handbook has a new section, `loops/docs/builder.md` _Your branch is pushed_ (RISA-6231)
- **The backlog session says which questions need you now:** `risa asks --now <ids> --later <ids>` judges each open question, cards too, and only one judged `now` goes to your phone. One it hasn't judged is pushed after 10 minutes, 2 when it blocks now, and at once when no backlog session was live as it was filed. Before, pushes went out seconds before the backlog session had read the question. The relay also names, at each question but a card, the command to answer it by a standing order of yours. For a console, `fleet_read.asks_open` gains `verdict`, `verdict_at` and `show_at`, and `risa fleet push` can refuse a claim with `waits`: ask again later. After installing, run `risa db migrate` on the hub's machine (RISA-6249)
- **A question says which options need your own words:** `risa ask --own-words "<option>"` marks one ("Other", say), and a card's _Steer_ is marked by itself, so a console can ask for the words instead of guessing by the option's name. The mark is in `asks --json` and the fleet digest as `ownWords`, and in `fleet_read.asks_open` and `asks_needs_user` as `own_words`, null for a question an older release filed. After installing, run `risa db migrate` on the hub's machine; a console reads the new column (RISA-6110)
- **Another machine's planner, or its topic at rest, no longer takes a lane:** each machine counted every topic another one held as a running lane, so at a cap of one an idle machine refused ready work while the other only planned. A claim now says what it is for, and only a lane counts. Run `risa db migrate` on the hub's machine once this is installed (039: one new column, no stored row changes); until then every claim counts as a lane, as before (RISA-5449)
- **Each project's coordinator is told of a new Risa release and decides when to upgrade; nothing upgrades by itself:** the dispatcher opened a hotfix to move the pin, but only to a release marked safe, and none has been marked since v0.20.7, so no project heard of one. Now the project's lead tells its coordinator once a release, the newest only, to read the changelog and run `risa upgrade <version>` when it is safe, and to ask you only if it is dangerous. `risa release safe` is retired: it says so and does nothing. `risa release list` shows no mark (RISA-5650)
- **An item that waits on another project's item is unblocked once a release of that project carries it,** not when it lands: work started on something no machine had yet. A project that ships no release with `risa ship` is waited for as before, by landing; a dropped item, or one done by hand with no commit, still ends the wait (RISA-6212)
- **A project can have CodeRabbit's findings filed by its landings:** set `codeRabbit.topic` to a topic and each landing through a PR files the new inline comments on the last five merged PRs there, once the landing is over and waiting for nothing. Unset, nothing changes: no landing asks CodeRabbit, and `risa coderabbit findings --file` files in `fixes-bug-later`. Set it only once every machine's pin reads it (RISA-4756)
- **A second checkout of a project whose questions are on the hub uses them there:** it went on reading its own old ask files, and `risa asks --move` filed those as open questions. The command now sends nothing from such a checkout: its old files go to `.loops/.asks/aside`, none deleted. While a question among them still awaits an answer it refuses and names it. A checkout with no old files needs no command. In a checkout that still reads old questions, run `risa asks --move` (RISA-5641)

### Other changes

- **A failed start no longer holds up everything else while its worktree is removed:** the dispatcher waited up to 10 minutes for that, and longer where it was cut off and tried again, so other starts and session requests stood still. The removal now goes on by itself, and only its own topic waits for it. A project does nothing (RISA-4785)
- **A hotfix or a recovery in the background shows its state and size:** it ran without the context watch, so the console showed it as unknown for as long as it lived. It still isn't told to hand off at a size. A project does nothing (RISA-6061)
- **`risa check-and-land` says where its checks' logs are, and the GitHub tests' log says what it is doing after a failure:** telling whether a failure is the trunk's may wait minutes for a run there, and nothing was written meanwhile, so it looked stuck. A project does nothing (RISA-5672)
- **A flake filed at a landing says when it may be the branch's own:** its note and the landing report name the changed files the flaky test imports, through other packages too. It is still filed and still lands. A project does nothing (RISA-4133)
- **The slice's instructions no longer promise a shared test Postgres where a project has none:** a slice names in its hand-off the tests skipped for want of one (RISA-4385)
- **No session files an ask while you are talking with it:** it waited 30 seconds, less than it takes to read a reply. The question now stays in its text until you have been quiet for 10 minutes, in away mode too, and on the console and the phone. A project does nothing (RISA-6201)
- **A card sent with `--defaults` is refused with the way that works:** when you said not to wait for your answer, the refusal names the topic's `no-card-wait` flag and `--no-wait`; a planner had to find them by hand. A project does nothing (RISA-4089)
- **An item can wait on a message you sent to another project:** `risa message` now prints the message's id, and `risa backlog set <id> waits=<that id>` blocks the item until the message is replied to, marked done or dropped there. Before, only a message received here could be waited on, so such items stayed ready to build. A project does nothing (RISA-2891)
- **The dispatcher's questions about a stuck or overfull session stay with a live coordinator for an hour, not 15 minutes:** a coordinator in one long turn let them through to you. One that dies still lets go at once; `RISA_COORDINATOR_MIN` sets the time (RISA-5243)
- **A Codex session goes on with what it was given when its login was refused:** a message, or its first prompt, that came in a turn the login cut off counted as read, and nothing worked on it again. The next turn that can run now picks it up, within 15 minutes of the login's repair. A phone message is still told as maybe not answered, never sent twice (RISA-6265)
- **`hooks.landed` ends with its landing:** a landing killed outright left the command running with no time limit, while `--resume` started it again. It is now ended within seconds, as is any hook with a time limit whose caller dies; what a finished hook leaves running stays (RISA-6266)
- **The question about a refused Codex login closes by itself once a turn succeeds,** also where nothing on that machine runs on Codex any more: it stayed open (RISA-6267)
- **Every session's prompt says that an unattended one files an ask when it holds a dangerous order;** it only said to hold it (RISA-6268)
- **Work can land while GitHub refuses a private project's jobs for billing:** such a run read as "no verdict", and only `--force` got past it. The refusal now says why, and `risa check-and-land` and `risa land` take `--local-check <p-id>`: on an order of yours that covers the project, a full `risa check` recorded as passed on the very commit, which holds all of the trunk, stands in for GitHub's tests. GitHub is asked first each time, and the first landing it tests again asks for one CI run of the trunk. A project does nothing (RISA-6077)
- **A project can run its own command after each landing:** set `hooks.landed` and it runs in the main checkout with the branch, the commit and the trunk, once any landing is in and the install is done. If it fails, or the main checkout doesn't hold the landing, the landing report and the coordinator say so, and the landing stands. A project that sets none does nothing (RISA-4755)
- **A Codex login that is refused while a session works is caught within that turn:** `codex login status` reads only what is stored, so with a revoked login Codex sessions failed each turn in silence, and new ones kept starting. A refused turn now holds Codex's starts and asks you once to log in; your answer, or a later turn that works, ends it. A project does nothing (RISA-4289)
- **Sessions tell a thought of yours from an order, and ask when an order isn't finished:** on "probably", "should" or a complaint they answer and wait; on an order two people could build differently they ask one to three questions. An item filed on your words says what you said, what the agent filled in and what is still open (`risa backlog add --said --filled --open`), and one with an open question is blocked on it, so no builder starts first (RISA-6021)
- **A planner is told when its checkout is behind the trunk,** as it prints the plan's checklist and the plan pass's brief, with what landed since and the command that brings it up. Plans were written, and judged, against old code (RISA-3415)
- **A card answered in another project can be attached:** `risa card <topic> --ask <project>/<id>` reads the question and the user's answer from that project's store on the hub, in away mode too, and files a copy as the topic's card. An approved topic whose card was asked elsewhere couldn't land its plan. `--ask` now refuses an answer older than the topic's newer card, and names that one. A project does nothing (RISA-6232)
- **`risa check-and-land` says why GitHub's copy of the branch couldn't be read before its PR step,** a look that ran out of time or was refused: it pushed the tip again with no word of it (RISA-6226)
- **A tag proposal weighs a landing's breaking words by whose they are:** with one item of a landing taken back, a breaking subject that speaks of the other's work still counts, so a breaking change can't go out as a patch (RISA-5898); and an older fix put back alone no longer brings the breaking words of what landed beside it (RISA-5899)
- **The slow-test review sees a row added to a tagged table,** `it.each` with a template: it was left out (RISA-6096)
- **A rule on how Risa's sessions behave becomes a Risa fix, not a preference:** the backlog session's desk skill now asks first where a rule belongs, and saves a stand-in only when you ask for one. A project does nothing (RISA-6019)
- **A topic whose slices are all handed off or merged can end at rest:** any slice worktree counted as one in flight, so a topic waiting on something named was reopened as if it had died, and kept its lane for hours with nothing to do. A slice counts now only while it is worked on: its session or an agent at work, a file not committed, or no hand-off of its last commit (RISA-6259)
- **Mail held because nobody can tell whether its session still runs is said:** once a message in the message watcher's log, and after 30 minutes in a report to you. It waited on the hub in silence. A project does nothing (RISA-6148)
- **A project the machine sweep cloned gets its first start even if the first try fails:** a failed job install or dispatcher start is reported once and tried again, the start each hour. Only the sweep that cloned it ever tried, so the project stayed idle with one line in a log (RISA-5470)
- **A lane that changes account takes its place there first:** two machines moving lanes at once could both take the last place of an account's lane budget. The hub now holds a move to the budget as it does a start; a lane it refuses stays where it is, and says so. With the hub silent a lane still moves (RISA-5357)
- **No start takes a place on an account whose lanes the hub may count too few of,** also on a tick that couldn't read the claims, or where another project on the machine moved the lane (RISA-6261)
- **The report of a finished topic isn't lost when it can't be filed:** it is kept in `.loops/.finish-unfiled/` and filed by a later tick. Its worktree is gone by then, and only the dispatcher's log had it (RISA-5675)
- **`risa cost --lanes` no longer says "built nothing" of a topic that landed work:** what landed in the topic's name counts for it, wherever its items are filed since, by commit where it names none; and an item still open isn't listed as landed (RISA-5931)
- **`risa check-and-land` no longer says "Codex: passed" when Codex reviewed nothing:** its lines, its summary and the landing report's times say `not asked` where the config or the change turned it off, and `no review` where it was asked and gave none. A project does nothing (RISA-6262)
- **An item isn't let into a topic on hold on an older copy of your orders:** with a project's preferences not fetched, the move is refused and says so, as a new order may name the item. A review still gets the older copy's orders, named as such (RISA-5888)
- **A queued backlog move into a topic on hold isn't refused for good by a command that can't read your orders,** such as CI's filing: it waits, with what was queued after it, for the next `risa backlog` (RISA-5891)
- **Mail nobody takes is told to you:** a message to a project's backlog or coordinator session waits on the hub while no such session is live on any machine, and nothing showed it. The project's lead now files one report once it has waited about 35 minutes, and `risa message` says it waits only when no such session is known live. A project does nothing (RISA-5461)
- **A long dispatcher tick asks again whether it still leads:** one that stood still for over ten minutes could open a standing session, or serve a request, beside the machine that had taken the lead meanwhile. A project does nothing (RISA-5482)
- **A review model that keeps failing is told to you:** a refused model, a 403 or a 5xx fails every check that wants the model, and only each run's own error said so. The third failure in a row files one report and tells the coordinator, once until that model answers. A project does nothing (RISA-5459)

## v0.65.2

### Other changes

- **A landed topic on hold is kept:** the dispatcher's finish, and `risa finish` by hand, removed its worktree, its stack and its test databases though its row was on hold. Now its sessions, worktree and stack stay until the hold is lifted, and its last landing leaves the hold on, not marking it done; `risa rm` still removes it on your word. A project that wants to keep a landed topic's stack sets its row on hold (RISA-6159)
- **A chat's turns wait for less, and an old one isn't sent again:** an older release's turns file that can't be renamed holds back only the threads it still owes turns of, no longer every Codex chat of the project; a thread the hub already has later turns of doesn't wait ten minutes again after a restart; a turn the hub has trimmed isn't sent again as the newest where its time is far on in the file; a new session's draft isn't removed for the old one's; and why the order can't be told is logged. A project does nothing (RISA-6120, RISA-6124, RISA-6129, RISA-6130, RISA-6131, RISA-6132, RISA-6133, RISA-6134)
- **`risa check-and-land` says at its start when GitHub's copy of the branch has commits yours lacks** (one pushed, then amended here), naming them and how to merge them. It failed at the push before, after the sync and every prepare step. That look asks for no password and gives up after a minute; a copy it can't read is said with git's reason. A project does nothing (RISA-6210, RISA-6220, RISA-6221)
- **`risa wait any` tells the end of the last running job at its timeout too,** where it ended and was listed between two of its looks, and of several that did (RISA-6197, RISA-6219)
- **`risa tidy` goes on when a project's session records can't be read any more part way,** and says which folder: a simulator is then named only after a day (RISA-6198)
- **A landing on the user's order goes on past its own commit of the trunk's CI lists:** a test quarantined on the trunk while the checks ran took both yeses away, so nothing landed (RISA-6126)
- **Codex's findings below P1 no longer stop a landing after its own sync:** `risa land` files them as backlog items and resolves their threads, as `risa check-and-land` does on its first look (RISA-6054)
- **What a review leaves unfixed on `fixes-urgent` is filed in `fixes-bug`,** or for triage where that topic isn't running: each batch's small findings opened the next (RISA-5863)
- **A card takes the user's own words in away mode:** `risa answer <id> <option> --said "<their words>"`, a steer or a stop too, from the main backlog session or a coordinator (RISA-6078)
- **A fix topic with nothing to land closes:** one whose fresh branch held only a commit and its revert opened a builder at each `risa rotate` (RISA-5580). One that ended itself is no longer said to have died, and `risa end` says what becomes of it: its lane is free, its worktree stays (RISA-5658)
- **A fix topic started by hand before the main checkout pulled gets its one builder:** the trunk's own newer commits read as unlanded work (RISA-6038)
- **A heavy check in a heredoc's body waits its turn:** `cat <<EOF` with `$(pnpm test)` in its text runs the suite, and was let through; a body whose delimiter is quoted is still plain text (RISA-6140). A `<(…)` typed onto the end of a light entry of several commands no longer passes for it (RISA-6195)
- **A parked topic that can't come back is told of:** where its last launch may have left a session up, the coordinator gets one message after 30 minutes; only the dispatcher's log said so (RISA-6209). Its lane's place is kept while a start claim can't be read, for the ten minutes a launch counts at most (RISA-6205)
- **The load's brake counts no core it can't use:** on Linux, with the dispatcher held to some of the cores, an idle one out of its reach could let a start go over the load limit (RISA-6141)
- **A project can have shorter code reviews:** with `landing.shortReviews` a review sends work back only for what breaks in normal use, loses or exposes data, or misses what the item asked. It reads the work twice at most, the second time only for the faults it named; a change to sign-in, saved data, privacy, or one that deletes keeps three rounds and the full bar, so a rare fault can still block there. Of its small findings only the likely ones become backlog items, the rest stay in the landing's report. `risa skeptic list` says how many rounds each review left. Off by default: a project that wants it sets the key once its pin reads it; any other does nothing (RISA-6229, RISA-6234)

## v0.65.1

### Other changes

- **A courier's beat says why a session can take no phone message now:** each entry of `couriers.runs` gets `closed`, a text, while the session is signed off, being replaced or over, or its chat file can't be read; one that can take mail has no such field. The console can then send that message another way, where it waited up to 24 hours. A project does nothing (RISA-6112)
- **`risa wait any` no longer ends for a passed job the session has listed** (`risa job list --mine`) while another of its jobs runs: a wait for a landing ended at once for a type check read long before. The passed one is told with the next result, or two hours after it started. A failed job ends the wait as before, and so does a passed one when nothing else runs. A project does nothing (RISA-5933)
- **`risa tidy` names an iOS simulator left up:** one that booted over an hour ago and before every session now running on the machine began, or that has been up for over a day, with the command that shuts it down. It is only reported, never shut down. A project does nothing (RISA-6174)
- **A light check of several commands is known with more after it:** with `pnpm lint && node tidy.mjs` in `commands.light`, `pnpm lint && node tidy.mjs --all` was refused. The line must begin with the entry as it is written, and what comes after it is judged by itself. A project does nothing (RISA-6192)
- **A Codex session outside a lane that is killed is told of:** a hotfix, a researcher, a task or an extra backlog session whose driver went without an end stayed down in silence. The project's coordinator now gets one message, with the line that goes on with its conversation. It isn't reopened by itself. A project does nothing (RISA-6101)
- **Two projects' starts no longer share a machine's last lane:** a start takes its place before its worktree is made, not only once its session has a record. The place is a small file beside the machine config (`.lane-place.<id>.json`), and a dispatcher that is gone holds none. A project does nothing (RISA-6164)
- **A lane that moves to another account counts there at once,** so a parked topic coming back can't take that account's last place in between (RISA-6165)
- **A parked topic whose launch was cut off keeps its place while that launch may still come up,** and one that came up is put in its record. One that died too often is asked about though every lane is taken (RISA-6156)
- **Four rare misreadings of who holds a lane are gone:** a fixes topic on hold that another machine runs keeps its share in a hand-over; "nobody is at work" isn't told while the limit of a topic's own program is what holds it; a sessions folder that can't be looked at stops the tick, never frees its lanes; and a machine with a private store and no hub set reopens no worktree it has no claim of its own on. A project does nothing (RISA-6186, RISA-6187, RISA-6189, RISA-6190)
- **The code review comes before a landing's other checks, and can run ahead of the landing:** `risa check-and-land <topic> --review-only` reviews the committed work while the builder's own checks end, pushing and landing nothing, and its go counts for the landing's call on that commit. In the call itself the PR is opened, and the GitHub tests, Codex and `hooks.landCheck` start, only once the review has said go; they ran beside it, so a failed review threw their runs away. A review run ahead counts as a round, never as a landing try: the run log has it as `land-review`. A project does nothing (RISA-6200)

## v0.65.0

### Changes a project may need to act on

- **A project can name its own heavy scripts:** `commands.heavy` in its config, a list like `commands.light`, for a script whose name doesn't tell that it is heavy (one that boots a simulator). Each is one plain command; a longer line goes in a script of its own first. Such a command, whatever follows it, waits for a check lease in a job and is refused straight in a session's shell, with the line that queues it. A project with such scripts names them once its pin reads the key; any other does nothing (RISA-6150)

### Other changes

- **A slice start and a check, a small one too, wait while the 5-minute load is over six times the cores,** whatever slots are free: a slice start for up to `RISA_SLICE_WAIT` (30 minutes), a check for up to `RISA_LOAD_WAIT` (10), then they go ahead, said in a report to the project's backlog session. Those held start one in each half minute, oldest first. Under it nothing changes. A heavy check typed straight in a headless slice's shell is refused with the line that queues it, as in any other session, and one that `xcrun` runs counts as heavy. A project does nothing (RISA-6117)
- **A session's Bash calls start sooner:** the context hook runs its guards itself, not each in a Node process of its own, over a second less a call on a busy machine (RISA-6103)
- **A launch that came to nothing no longer holds other starts for ten minutes** where the dispatcher could tell so only a tick later (RISA-6145)
- **A phone message may carry up to four pictures** (PNG, JPEG, WebP or GIF, 2 MB each), or be pictures alone, for Claude and Codex sessions on any machine: the agent is given each one's path there. The hub's copy goes as the message is handed over, a machine's 7 days later, and `risa tidy` lists and removes what is left behind. Nothing sends one yet: a console does once its chat uses the courier. A project does nothing (RISA-6059)
- **`risa status` counts only the lanes somebody holds:** a worktree nobody is in, which takes no lane since v0.64.1, was still counted there. Each is now named on a line of its own, `parked: <topic>`, beside the `down:` lines of the topics at rest (RISA-5999, RISA-6163)
- **The coordinator is told when nobody is at work and work is left:** after 30 minutes with every lane free, nothing that may start, and work in topics that are parked, on hold, landed with items waiting or closed, it gets one message that names them, and no other until somebody was at work again. A project does nothing (RISA-5999)
- **Three rare miscounts of a parked worktree are gone:** one whose topic runs on another machine no longer cancels that machine's lane, and isn't reopened beside it; one whose session record can't be read counts as occupied; and a fixes topic's hand-over no longer closes it because of a parked fixes topic. A project does nothing (RISA-6160, RISA-6161, RISA-6162)
- **The state tender reads less:** a session's or a job's record is opened again only once it changed, and each project's folder is listed once a round, not once for each project. On a machine with about 3,000 records those reads take a round about a quarter of the processor time they did. A project does nothing (RISA-6106)

## v0.64.1

### Other changes

- **Parked worktrees give up their place:** a worktree nobody is in holds no lane and waits its turn when it comes back, and a parked worktree counts in no budget, claim or digest (RISA-6014, RISA-6066)
- **Safer return of parked topics:** a parked topic comes back through a start's gate, taking the machine's lane and its account in one step, and parks whatever holds its reopen. If the return's launch fails, it asks for the lane again with its place marked meanwhile, and a topic that parks after a failed return gives the lane back (RISA-6014, RISA-6066)
- **Review case detection:** a list in a function declared in a suite's body no longer makes a case (RISA-6004)

## v0.64.0

### Changes a project may need to act on

- **A heavy check typed straight into a session's shell is refused,** in every project, for Claude and Codex sessions alike: a type check, a build, a whole lint or formatting, a folder of tests, and the checks the config names. The refusal gives the line that queues it (`risa job start -- <the command>`). Tests and lint on files named one by one, `risa`'s own checks, and what jobs, landings, hooks and scripts start underneath run as before; so does a command that can't be read, and a headless slice's. A project whose own light check is refused (`pnpm format:check`) names it in its config's `commands.light`, once its pin reads that key (RISA-6020)
- **Free words on a card are no go by themselves:** only _Build it as carded_ and _Build it without the added parts_ are. An answer in the user's own words ("yes, but smaller", "please don't"), or such words a session gave with `--said`, holds the plan, as does any answer but those two to a question that is no card, until the planner attaches it with `risa card <topic> --go "<all their words>"` (with `--ask <id>` for a question that is no card), which the PRD then says, or sends a redraft. A plan already attached to such an answer runs that command before it lands (RISA-6111)

### Other changes

- **A session's turns that can't be sent no longer hold back what is said later:** one turns file the hub refused at every try kept the rest of its conversation out of the console for good, with only a log line. After ten minutes the later files go on without it, its project gets a report a day that names the file, and its turns are still stored once they can be. On a machine put back to an older release, the files set aside by this one stay unsent until a newer one runs there again. A project does nothing (RISA-6070)
- **A high load alone no longer keeps a lane from starting:** over twice the cores, the dispatcher looks at the machine, and starts one lane at a time while the CPU was at least 20% idle over the last minute or more and memory is free. A load over six times the cores still holds everything, whatever `RISA_LOAD_BUSY` allows, and so does a reading it can't make. Its log line gives the numbers. No lane count changes, and checks wait for the load as before. A project does nothing (RISA-6015)
- **`risa browser --changed` asks for no check where only the Risa pin moved** (`package.json`, `pnpm-lock.yaml`), whatever the project's rules say of those files. A project does nothing (RISA-6072)
- **A worktree nobody is in no longer takes a lane:** a topic on hold, signed off, landed, waiting on something named, or opened by hand and left, counted against the lane cap, the fixes' share and an account's budget, so a free machine started nothing (`no free slot (7 of 5 running)`). It keeps its worktree, its branch and its hot files. When it may come back it waits its turn, first in the queue, and never goes over the cap, the machine's lanes or its account's budget; a session that crashed, is being rotated or waits for a limit's reset still holds its lane. A lane parked on another machine is still counted. A project that raised its cap to make up for parked worktrees lowers it again (RISA-6014, RISA-6066)

## v0.63.1

### Other changes

- **A phone chat switch to on counts from when it takes effect:** it counted from before it waited for the messages under way, so what a Codex session said in that wait could be hidden (RISA-6080). And `risa courier project <name> on` of a project that is on already says so on a machine that doesn't know the project, where it refused the name (RISA-6084). A project does nothing

## v0.63.0

### Changes a project may need to act on

- **No session opens a question dialog any more,** in any project, away mode or not: a hook refuses each, as the console can't show one and its session takes no message until it is answered. A question comes as text, and is filed with `risa ask` after 30 seconds without an answer. A project whose preferences still allow dialogs takes that out (RISA-6062)

### Other changes

- **A Codex session keeps its conversation through a restart:** once its driver was stopped or killed, all that was said afterwards on the same thread was missing from the console, until there was as much of it as before. A message it had been about to read when it was killed reaches it after all, and a half-written reply goes. A project does nothing (RISA-6043)
- **`risa courier project <name> on|off|status`** switches one project's phone chat to the couriers and back, for the whole fleet, from any machine with the hub. Off ends the messages nobody had picked up as not delivered and leaves the picked-up ones; a run's publishing then ends with no fault. A message the courier brings is answered in the session's normal reply, and every other message from the console, a picked question card too, now by `risa message --reply`, by the coordinator as well, which filed a report. A project does nothing: none is on until it is switched (RISA-6067)
- **The hub has every account's limits, with their history and burn rate:** `HubReader` (`types/hub-read`) gains `provider_usage()`, a row for each machine, account and limit (Claude's 5-hour, weekly and Fable's weekly, Codex's 5-hour and weekly) with its percent, reset, burn rate, when it runs out and whether it lasts, or why it can't be read, and `provider_usage_history()`, each changed figure for 90 days. Each machine's state tender runs Claude Code's `/usage` for one Claude account at a time, every 30 minutes. A project does nothing; the hub needs `risa db migrate` (RISA-6060)

## v0.62.0

### Other changes

- **A send says when it can't tell who leads:** its line reads `lead: not known: <why>` where the store or the hub couldn't be read, no longer `none yet`; and a console's message for the backlog or the coordinator then goes over the hub, where it was filed on a machine whose session might never see it. A project does nothing (RISA-5465, RISA-5447)
- **`risa session mark` run again tells a session that wasn't told of its mark,** once; and a session past its hand-over's grace is marked only where its process is seen to run. The main backlog session is told that a hand-over left a session unmarked only where one did, and once (RISA-5755, RISA-5756, RISA-5764)
- **A message to a topic named like a researcher's old name reaches the topic's orchestrator,** and the refusal of such an old name no longer takes it for the researcher's (RISA-5761, RISA-5762)
- **A project whose store name isn't only small letters, digits and single hyphens has a backlog note of its own:** two such names could share one. The main backlog session's prompt names it. A project does nothing (RISA-5843)
- **A change of a shared backlog chat is told once where the lead moves to another machine midway** (RISA-5844)
- **What a change is decides which reviews its landing waits for,** a topic's and a hotfix's alike: ordinary docs and a move of the Risa pin alone have none; prompts, skills, role docs (the files the config's `roles` names too), and docs and tooling that propose no CI tier have the code review and no Codex; the rest has both. A pin bump no longer waits for a review, and a Markdown-only change of a prompt, a skill or a role doc now needs a code review, where it had none. A `--local` landing asks for what it did. A project does nothing (RISA-5872)
- **A removal keeps the worktree of a Codex session that runs with no record,** its start cut off before that was written, and names its process: `risa rm` and a finish removed the folder under it. A project does nothing (RISA-5990)
- **A git fetch that ignores its stop no longer holds the dispatcher's tick or a start:** it is killed two seconds later. A new worktree refused because its fetch took over 60 s now gives the command that lets the fetch end first (RISA-5692, RISA-5586)
- **A hand-over that can't read the session's record again says so,** and which value it goes by; and a start given `--came-unmarked` with no hand-over behind it goes on without it, saying so (RISA-6007, RISA-6006)
- **A change to an `AGENTS.md` or a `CLAUDE.md`, in any folder, now needs the code review,** as a prompt does; Codex isn't asked. A project does nothing (RISA-6002)
- **Blockers recorded for a hotfix or a fix topic while its landing waits stop it,** where its code review stood in for Codex: they were read only for a topic's. And what a change is owed is judged on the very commit that merges, never on a branch that moved meanwhile (RISA-6011, RISA-6012)
- **`risa check-and-land` runs no static check where a full `risa check` already passed on the same commit,** by the record the worktree keeps. A project does nothing (RISA-6013)
- **A Codex session shows what it does and how full it is:** the hub's session list says working or idle and gives its context size by its driver's own files, where it said unknown and none, and the machine's session scan lists it. A project does nothing (RISA-6029)
- **A message reaches a hotfix that runs on another machine:** `risa message <project> --to hotfix-<slug>`, or any session whose name holds no topic, finds it in the hub's session list, where it was refused as not live. A project does nothing (RISA-6036)
- **The coordinator no longer narrates in its own chat:** unless the user writes to it there, it gives no commentary and no summary, and sends the backlog session what the user would want to know (RISA-6018)
- **What a hung git fetch had started is killed with it,** also where git itself had gone at its stop (RISA-6026, RISA-6031, RISA-6032)
- **A store whose remote was emptied says when its old copy is read still** (RISA-6033)

### Changes a project may need to act on

- **`fixes-urgent` starts with one item waiting, in its own lane, and the dispatcher no longer opens a hotfix for a lone urgent item.** Items that arrive while its builder still builds join that run and land with it. The shipped guides say what a hotfix is for: real breakage (lanes stalled, data at risk, the trunk or a release broken) or the user's word "hotfix". What the user wants very soon with nothing broken goes to `fixes-urgent`. `risa backlog prd add fixes-urgent` now makes a standing topic, as the other fix topics are; a project whose row isn't standing sets `flags+=standing`. A new fix topic in a project whose plans are in its repo starts with a plan, committed on its branch. An item a hotfix left in progress before this release, its worktree gone, is set back by hand once (`risa backlog set <id> status=triaged`): its note names no machine, so nothing takes it. A project that wrote either rule in its own preferences or docs takes it out (RISA-6003)

## v0.61.0

### Changes a project may need to act on

- **A coordinator's hand-off is its own call:** the context watch gives it what to weigh from 250k of context, tells it at 325k to hand off at the next safe point, and holds it to no hard limit (it was 60k/90k/110k). A project with `roles.coordinator.context` in its config takes it out, or keeps its own `soft` and `urgent`; a `hard` there does nothing now (RISA-5877, RISA-4767)
- **A private store needs the hub:** claims, messages, digests, machine records and the answers given from another machine are now read and written only on the hub (Postgres); the copies in the store's git repo are read by nothing, and neither is its marker `fleet-live.json`. A fleet whose five kinds are on the hub already does nothing. One with a private store (`inbox.repo`) and no hub starts nothing, and its dispatcher says so, naming `hub.url`: set one up with `risa db setup` first (`risa doc hub`). One whose claims, digests, machine records or answers are still in git moves them with `risa db cutover` of v0.60.0 before it upgrades. A project with no private store does nothing (RISA-1827, RISA-5496)
- **`risa db cutover` is gone, and `risa db clear marker` is new:** once every project and machine runs this release, `risa db clear <kind>` removes the files an older release left in the store, and `marker` its marker; it refuses while one runs an older release. In `hub.md` (`risa doc hub`) the heading "The cutover" is now "The claims and the lead" and "Clearing the old files": a project whose own docs name it changes them (RISA-1827, RISA-5511)
- **A session needs the user's word to answer their question or to pause the dispatcher.** `risa answer` and `risa fleet answer`, run by a session on a question that is the user's (marked, a card, or one that waits), are refused without `--said "<their words>"` or `--order <p-id>`, a standing order of theirs in the ledger that still holds for the project; an order never approves a card or says yes to a tag proposal. The ask keeps what was given, and an answer on an order is listed under "decided for you". `risa dispatch --pause`, from any session and no longer the coordinator alone, takes their words quoted with their date in brackets right after (`"<their words>" (YYYY-MM-DD)`), no older than the last resume, or `--order <p-id>`. The user's own terminal and the console give nothing, as before. Until a project's dispatcher runs this release, a session of another project answers its questions with `--said` alone. While an answer on an order waits to be applied, a terminal on v0.60.0 doesn't see it, and a second answer it files is refused as it is applied. A project whose own docs tell a session to run one of these commands adds the word there (RISA-5747, RISA-5748)

### Other changes

- **A lead can be put in charge of one area:** ask the backlog session for one. It is opened by the coordinator (`risa session request lead <area> --brief <file>`), agrees a charter with you in one short talk (`risa session charter`), works through the coordinator and reaches you through the backlog session. It comes back after a crash, a restart or a usage limit, its mail kept, until its own `risa bye` or `risa session close lead-<area> --by "<your words>"`; `risa session leads` lists them. It needs the hub and a private store. Close any lead before going back to an older release, which doesn't know the role. A project does nothing (RISA-1427)
- **A slice's session that goes on reads the plan as saved now:** `risa slice <topic> <n> --restart`, and a hand-over, bring the worktree's copy of a store topic's plan up first. Where it can't be (the store away, edits of its own in the copy, or no such slice in the saved plan) the copy is left as it was: a restart is refused, exit 3, and the session it would have ended goes on; a hand-over, a rerun or `--continue`, whose old session is gone, starts all the same, its session told first. A restart whose session's record doesn't say when it started, or can't be read, stops nothing. The check's format of a plan copy and a pull of it no longer write over each other, nor does a trim, a card or the lander. The stop of a Codex session never ends the one that replaced it. A project does nothing (RISA-5744, RISA-5768, RISA-5822)
- **The tag proposal and a release's items leave out what a revert took back, or a merge that kept a branch's work for later**, and the proposal names the landed features by title. A release's record, and who is told of it, go by the same rule: an item counts once it has landed, by its own commit where no subject names it. A project does nothing (RISA-5673)
- **A session keeps the model it was asked for:** `risa open <name> --model <model>` starts a stopped session on that model, and `risa rotate <name> --model <model>` hands a live orchestrator or planner over to it (`rotate --self --model` in one of those or a backlog session; the coordinator, the tender, the inbox, a recovery, a task and a slice keep their own). The session keeps it at every later start, restart and hand-over until another is named or its topic closes, also over its row's flags; so does a model named on `risa plan`, `risa hotfix` or a session request. A restart and a hand-over now always choose the same model, and a flag taken off a topic's row (`builder-fable`, `design-fable`, `lander`) no longer leaves its session on that model, but for one started by an older release, whose record doesn't say what put it there.
- **The user's standing orders on how agents work are in the prompts and skills:** every session pushes back on a faulty, dangerous or contradictory order before acting on it, and writes to the user so they can skim it (both in full in `risa doc asking`). A question in a live talk is asked in plain text, with a dialog only after 30 seconds without an answer, or when the user wants to step through several. A code fix is a hotfix only when urgent or on the user's word, else an item in its fix topic. Another project's code is read from origin, never from its checkout as it stands. The plan pass also looks for follow-through nobody carries, data with no home or end, and options nobody asked for. A project does nothing; one whose preferences say the same can take those lines out once it runs this release (RISA-5877, RISA-5737)
- **The backlog session replies before it runs anything:** it runs only quick asks, items, preferences and messages itself, and hands every lookup to a helper or the coordinator, which answers its questions on the project first. The coordinator now turns away mode on and off, on the user's words that backlog passes on. A question dialog is refused where away mode can't be read. A project does nothing (RISA-5876)
- **A coordinator and a tender are watched for context again:** since launches moved to the background they got the inbox recorder in place of the context watch, so they were never sized, warned or told to hand off. They now run the watch in the background as in a terminal, with the limits of `roles.<role>.context`. A project does nothing (RISA-4767)
- **A wait on another project's item clears where that project's digest is cut for size:** `risa backlog unblock` asks the hub for the statuses of just the items waited on, and names each wait it still can't tell of, with why (RISA-5754)
- **A coordinator's message to its own project's `backlog`, in a project that shares another's backlog chat, is refused** and names the chat to write to: it came back to the coordinator, who was never shown it. One sent just before the sharing began comes back to the coordinator, or, where the old chat had taken it, the message that tells of the sharing says to send it again (RISA-5878)
- **The fleet brief reads the newest of the user's words:** the ledger's entries still in force, newest first, where it was cut to its oldest (RISA-5884)
- **In away mode `risa answer --settled` on a card is refused again,** never filed as an acceptance (RISA-5823)
- **A hotfix in a terminal whose pid file is gone when it ends** no longer reads as never started, so its opening words stay for its review (RISA-5893)
- **A branch that changes docs alone lands without the whole static check, and a Markdown-only hotfix without Codex:** `risa check-and-land` checks only the docs' format from the first call on, where it did so only on a later one, and a hotfix whose whole diff is Markdown waits for no Codex review. It then lands with no review at all, as a Markdown-only topic already did: a code review was never asked for on docs alone. A project does nothing (RISA-5787, RISA-5778)
- **A landing's static check tells the check queue how long it takes,** by its last runs in the project, so a short one no longer waits as if it took ten minutes (RISA-5869)
- **`risa fleet prefer drop <id>…` takes several entries in one write,** and drops none when one can't be dropped (RISA-5894)
- **A landing of a standing topic starts its checks up to two minutes sooner:** whether an earlier code review still covers the tip is asked of all the topic's old reviews at once, where each cost some twenty git commands, and the GitHub tests and Codex start before it is asked. `risa land` and `risa ready` ask the same, so they are as much quicker (RISA-5958)
- **A landing's log says how long each slow step before its checks took,** and how much of the static check's time was the wait for its turn, however short (RISA-5849, RISA-5959)
- **A wait on a commit's CI ends when its only run was cancelled,** saying so, where it waited for ever (RISA-5796); a note of a wait that can't be written or removed no longer hides its answer (RISA-5797)
- **`risa wait any` no longer wakes for a job whose end was read with `risa job show`** (RISA-5933)
- **A Codex finding is never filed twice because the backlog couldn't be read:** its thread stays open and the next call tries again (RISA-5800)
- **A landing's routine waits go to the coordinator, not the user:** a check or Codex's review out a second time, and a third round of Codex's findings, in `risa:landing` (RISA-5779)
- **`risa backlog unblock` names each wait** on a project no fleet digest names, not the prefix alone (RISA-5932), and **`risa report file` says why** a reopened item went to the inbox instead of its topic (RISA-5892)
- **A finish no longer removes a worktree under a session that has just opened there:** `risa rm` holds the worktree until it ends: a session that would start in it, whatever its name, or be rotated there is refused. Where one is starting, being rotated or has just started, the worktree is kept, exit 3, a cross-repo topic's sides too; the dispatcher's finish then looks again at its next tick, and ends only the very process it found idle. A project does nothing (RISA-5882)
- **A landed topic's session that was restarted and never heard from since is reported after three hours,** where its finish waited for it with no end and its worktree stayed (RISA-5991)
- **`risa plan` with no topic starts the backlog session on the model it was last asked for,** as every other start does (RISA-5902)
- **A prompt that fails before a live Codex session is given it** no longer makes that session count as just opened, so a landed topic's finish isn't held up by it (RISA-5993)
- **`risa fleet answer --help` prints its own forms,** `--said` and `--order` among them (RISA-5941), and `risa backlog unblock` says several waits "stay" unknown (RISA-5956)
- **A preferences doc behind a folder that can't be read is named as unread,** not taken for a project with no orders (RISA-5890), and `risa init` finds the never list by the same rule as a review's brief (RISA-5889); a list of periods alone is none (RISA-5996)
- **A closed lead's leftovers never reach the lead that replaced it, nor its mail the closed one:** a message for the new lead, one from the console too, waits for it while the closed one is still up on another machine (RISA-5970), and stays on the hub where the leads can't be read (RISA-5969); a stop or a crash question of the closed one no longer keeps the new one from being opened again (RISA-5971)
- **A planner reads the mail left for it at its start,** and is told how to answer it (RISA-2970); the backlog session's prompt no longer names budget calls among the coordinator's, as they are the user's (RISA-3950)

## v0.60.0

### Changes a project may need to act on

- **A landing can leave the static check to GitHub:** `risa check-and-land` ran the project's whole `commands.staticCheck` on the machine, and the CI run it then waits for made the same check again. Name the lowest CI tier whose run makes all of that check in the tier data (`"staticTier": "static"`), and the landing no longer runs it locally where that run is on the very commit that lands, after its sync. It still runs on the machine with no `staticTier`, no CI workflow, a tier `none` or a verdict carried from an earlier commit. A project does nothing to keep today's local run; set the key only after moving its pin, since an older release refuses it (RISA-5774)
- **One queue for checks and browser runs per machine, across its projects:** leases are in `~/.risa/leases`, no longer in each main checkout's `.loops/.lease`, so the slots (`RISA_CHECK_SLOTS` and the like) are shared by every project on the machine. `risa status` names another project's holder as `<project>/<worktree>`. A project does nothing but move its pin: one on an older release still keeps a queue of its own, and its old `.loops/.lease` can be deleted once no check of that release runs (RISA-5771)

### Other changes

- **A job's heavy command waits its turn in the check queue:** `risa job start` and `job run` take a check lease for a folder of tests, more than ten named test files, a whole lint or formatting, a type check, a build or the project's own check commands, and for a `--then` follow-up; tests, lint and formatting on named files start at once, and `RISA_LEASES=off` turns it off. One command mixing a heavy check with one that takes its own lease (`risa check`, `risa lease run`) is refused, naming the way. One that gets no lease in 30 minutes ends with 75. `builder.md` has a new section, "Checks while building". A project does nothing (RISA-5772)
- **One backlog session can serve several projects:** with `"shared": true` under `backlog` in its config, a project keeps no backlog session of its own, and the main project's (the one that sets `tool.self`) serves it. Its backlog mail goes to its coordinator, its questions reach you through the main session as `<project>/<id>`, and one is pushed to you when that session isn't open or hasn't relayed it in 10 minutes. `risa asks --go-between` has a third word for it, `away`. It is off by default. It needs the hub and an inbox store: without either it counts as off, and the dispatcher says why. Keep a coordinator with it, since backlog mail waits until one is open. A project does nothing; to turn it on, see `risa doc desk`, _Close a project's own chat_ (RISA-1426)

## v0.59.0

### Changes a project may need to act on

- **`risa prompt backlog --guide <task>` is gone:** a task's rules are a section of the new skill `risa:desk` (`risa doc desk`), and the old command says which. A project whose own docs name it changes them. A project can add its own steps to each of the six new skills (`desk`, `lanes`, `planning`, `takeover`, `waits`, `wave`) with `roles.<skill>.additions` in its config, as to the others (RISA-5736)
- **`check-and-land --order <p-id>` takes only an entry marked as such an order:** `risa fleet prefer past-rounds <id>`, by the backlog or coordinator session, where the entry's words are one. Once for the whole fleet: mark the order that holds now, or each `--order` is refused, saying so (RISA-5766)

### Other changes

- **A second landing call that adds only docs no longer reruns the checks:** `risa check-and-land` asked GitHub for the tier's whole run on any new commit, though the landing's own gate carries a green verdict past docs, and ran the project's whole static check again. It now reads the verdict by the gate's rule, so a run is asked for only where the gate would ask for one (a sync that brought code may need a lower tier alone), and where only Markdown changed since a tip that passed the static check, with no sync between, it checks those files' format with the project's Prettier, beside the doc budget. A changelog, Markdown under the project's tooling folders, or a project without Prettier, gets the whole check as before. A project does nothing (RISA-5751)
- **Every role starts on a shorter prompt:** it holds who the session is, what it owns, its rules, its guards and when to open each skill; the steps moved into skills, opened when their moment comes. Each kind has a word limit that a test holds. A session is told after a compaction to open its skill again, and one that calls EnterWorktree is refused with what to do instead. A planner reads the two sections of its handbook it starts with (`risa doc planner --start`), and prints what its plan is judged by with `risa prompt skeptic plan --topic <t> --checklist`. A project does nothing (RISA-5736, RISA-4714)
- **A project can land over a moved trunk with no second test run:** where main had changed a file the branch also changed, or a risky one, a landing merged main in and ran the tests again (39 of 227 landings in a week, 10.7 minutes against 1.6). With `landing.skipRetest: true` in `risa.json`, it lands as soon as that merge is free of conflicts and passes its type check. A conflict, a failed type check, a brake or a `--fixes` landing goes as before. Two changes that pass alone may break together: the merge's message says _no second test run_, so such landings can be counted. Off unless set, and a project sets it only once its pinned release reads it (RISA-5785)
- **A Codex finding below P1 no longer holds a landing:** `risa check-and-land` filed such findings only from a PR's third Codex pass; it now does from the first, once every other check has passed. Each goes to the project's `fixes-bug` topic where that runs, else to triage, and its thread is answered and resolved; one that looks like an existing item is filed with that item named. P0, P1 and a finding with no priority still hold it. A project does nothing (RISA-5786)
- **A landing try ends as soon as its code review fails:** `risa check-and-land` gave the review's findings only once the GitHub tests and Codex had ended too, 9 to 15 minutes later. It now ends the other checks at once and reports, exit 1, for a topic and a hotfix alike, and cancels the GitHub run if this try asked for it: one it joined goes on. What had ended by then is in the report. Past round-3 blockers, the yeses an order needs are asked for at once, and the GitHub tests and Codex run on the call that carries the order (the `landing` skill). Nothing lands on less: the version that lands still needs every check green. A project does nothing (RISA-5770)
- **A hotfix past its review rounds lands on an order of the user's too:** `risa check-and-land hotfix/<name> --order <p-id>`, on the same two yeses, in place of `--by-user`. The order stands in for its code review, never for a review Codex can give. A project does nothing (RISA-5767)

## v0.58.2

### Other changes

- **A landing past its review rounds needs two yeses, not three:** the coordinator's and a fresh Fable skeptic's own run (`risa skeptic run --kind land --past-rounds <tip>`); no Opus skeptic's. A no goes back to the builder, and to the user only where the builder still disagrees after a fix. A yes a Fable session recorded under v0.58.0 no longer counts; its no does. A project whose own docs name a third reader drops it (RISA-5745)

## v0.58.1

### Other changes

- **An open session can be made interactive on your word:** `risa session mark <session> --interactive` (`--unmark` takes it back), for a researcher or an extra backlog session, tells the session and is kept over its hand-overs; run it from a terminal, or tell the main backlog session or the coordinator. A session opened before there were marks could talk to you itself and comes out of its first hand-over unmarked: the main backlog session is now told so, and with which command to change it. A project whose user talks to such a session marks it once upgraded (RISA-5749)
- **Mail to a researcher's old name says the new one:** a message or a reply to `backlog-<name>` is refused, naming `researcher-<name>`, where that one is up on the machine and no session has the old name; it was kept unread before. A project does nothing (RISA-5749)
- **`risa hotfix <name> --follows <topic>` is taken again:** the command's flag check refused it. A project does nothing (RISA-5741)

## v0.58.0

### Changes a project may need to act on

- **You talk only to the sessions you asked for as interactive:** a researcher, an extra backlog session or a hotfix opens interactive only on your word "interactive" (`--interactive` on `risa session request` and `risa hotfix`); any other sends its questions and findings through the main backlog session. A backlog session no longer opens a session itself: its command asks the coordinator, live or not, which opens it with `risa session open <rN>`, and a message brings the outcome; `--now`, on your "now", opens it at once while no coordinator is live. Researchers and tasks are named `researcher-<name>` and `task-<name>`, no longer `backlog-<name>`. `risa status` shows each session's role and marks the interactive ones, and the hub's `activity` fact has both (`role`, `interactive`). What a project does: a script or a role addition that runs `risa session request backlog <name>` adds `--for triage|items|card|prd`; one in a Claude session that passes `risa hotfix --by user` passes `--interactive` instead, or nothing; one that finds a task or a researcher by `backlog-<name>` uses the new name. Sessions already open keep their name, and talk to you until their next hand-over (RISA-5728)

### Other changes

- **The dispatcher reads the reports on sessions that were down once a tick:** it asked the hub once for each kind of session that is open, on every tick; one read now serves them all. A project does nothing (RISA-5667)
- **The state tender lists an account's sessions about once a minute:** it ran `claude agents` for each account in every round, some 2.5 s of processor time every few seconds on every machine. A listing now serves the rounds after it for a minute. Each round still looks at a listed session's process and asks again at once when it has ended, and a session missing from a listing is asked about once more before it counts as gone; so only a session Claude's daemon dropped with its process still running can show as live, for up to a minute longer. The scan also no longer opens the records of ended sessions. A project does nothing (RISA-5647)
- **A session has one `risa wait any` at a time:** a new one now takes the place of the session's earlier one, which ends itself and says so; before, each went on until its own end, and 19 piled up under one session. A wait also no longer runs `claude agents` on each pass: while the session's process runs it asks once in five minutes, so a session that Claude's daemon dropped with its process still running keeps its wait up to five minutes longer. A project does nothing (RISA-5646)
- **The review of a branch that took a fix back out reads no finding into the revert:** a code review past an earlier go read only what changed since, so code put back as the trunk has it came up as missing. Such files are now left out, and the review's evidence says so. A project does nothing (RISA-5639)
- **Phone pushes for a project that runs on another machine, the hub's half:** `fleet_read.asks_ranked` has one more column, `home`: whether the row's machine is the project's home, null when no digest says or two machines claim it. A reader pushes by the `home` row alone, and first claims each question with the new `risa fleet push <project> <ask id>` (then `--sent`), so that two consoles push it once; an unsent claim ends after two minutes. A project whose backlog is still in git has a row too, while its machine fetched the store in the last five minutes, else the tender's log says once why not. A machine's rows come from its state tender, so its projects are covered once that runs this release, by the newest pin among them. `node loops/commands/state-tender.ts ranked` prints what a tender would rank and at what cost, changing nothing. A project does nothing (RISA-5638)
- **The code reviewer blocks only on real harm:** its brief now says what counts as a blocker (lost data or messages, work stopped or done twice, a security hole, another project broken, a promise of the card not met), and to list every other fault as a follow-up, which becomes a backlog item once landed. From round 2 on it blocks only for a blocker not fixed, one the fix caused, or a missed one that would block even if rare. A project does nothing (RISA-5670)
- **A hung command no longer holds the dispatcher's finish of a landed topic for good:** ending its sessions, removing its worktree, filing its report and git's reading of its branch and worktree now have a limit. A topic git gives no answer on there waits, said in the log and by `risa finish`, and holds up no other; a worktree git can't read is reported, never taken for a clean one. A topic's report that couldn't be filed is tried again next tick and holds up no other. A project does nothing (RISA-5585)
- **`risa dispatch --restart` leaves a dispatcher running past a long tick:** one still in its tick after three minutes is told to start again by itself, in its own place, once that tick ends; before, it ended with none after it. The command still exits 1 then, and says so. It never kills one, as its tick may be landing or starting a session. A dispatcher of an older release can't be told: the command says none was started, so run it again once that one has exited. A project does nothing (RISA-5585)
- **Phone chat's other half, switched on for no project:** in a project switched on to phone chat, each machine's courier now puts what an agent answers on the hub within about two seconds, once, whatever is restarted, and marks a message from the phone seen when it is in the agent's conversation. What is typed while an agent is busy comes too; a line that can't be read, and a finished answer that never reached the conversation's file, are shown as that. New hub tables and read views `run_turns` and `run_logs` (a migration: `risa db migrate`), with `run_turns()` and `run_logs()` on `HubReader` in `types/hub-read`: a project's own fake `HubReader` adds the two. Nothing changes for a project not switched on, which is all of them (RISA-5549)
- **Work past its three code review rounds can land on a standing order of the user's:** `risa check-and-land … --order <p-id>` does what `--by-user` does, where the order in the ledger of the user's words holds for the project (`risa fleet prefs`) and the coordinator, the Fable reviewer and an Opus skeptic have each recorded a yes to that very commit: the first two from their own sessions (`risa skeptic record --kind land --action past-rounds --as coordinator|fable …`), the skeptic by its own run (`risa skeptic run --kind land --past-rounds <tip> …`). A no, a missing yes, a new commit or a dropped order refuses, asked again up to the merge. It replaces the review rounds only, for a topic, never a hotfix or a release; the user gets a report naming the order and the three. A project with no such order does nothing (RISA-5627)
- **A hung git call no longer holds the dispatcher's tick on one topic:** the reads that tell which topics have landed, each topic's plan and the process list now have a limit (the process list's, 20 seconds, holds for every command that reads it, not the tick alone). A topic git gives no answer on is taken neither for landed nor for not landed: it isn't started, reopened or finished, and a topic that waits on it waits, while the others go on. One still unread after 30 minutes is told to the coordinator once, with git's error. The same holds where git fails at once: before, a finished topic could then be started again. A project does nothing (RISA-5617)
- **Codex sessions take phone chat, switched on for no project:** in a project switched on to it, a phone message reaches a Codex session at most once, is marked seen when Codex itself says it is in the conversation, and the session's replies are on the hub within about two seconds; a finished reply that couldn't be saved is shown as missing. Where Codex gave no sign that it got a message, Risa never sends it again by itself: it is told as one that may not have been answered. A Codex session started before this release goes on refusing phone chat until it is restarted. A project does nothing (RISA-5633)
- **An end that doesn't come leaves no mark of one:** `risa end` marked the session as ended by itself, and its topic as at rest, before it looked at the topic and stopped the session. An end refused after that, or cut off during the look (up to two minutes), left the marks on a session that went on, so its later death was read as an end on purpose and nobody opened it again. The marks are now written once the look is over, and taken back when the end then fails, a `risa bye`'s sign-off with them. An end that can't tell whether its session runs, as `ps` or the session's service gives no answer, now says so and exits 1, where it said the session isn't running and exited 0; stopping a background session likewise no longer records an end it couldn't confirm. A project does nothing (RISA-5629, RISA-5630)
- **A program that is out is told of once:** the report that a reviewer's program is logged out or spent is filed under the outage's own key (`risa ask --report … --once <key>`, new), in the project that saw it first, so two runs at once, a teller that died or a hub that is down no longer make two; one filed before notifies nobody again. The coordinator's message carries the same key, and what a run left untold a later one tells. It is filed while the next reviewer runs, no longer before it, and stopped with it at the time limit. A run ended by a signal is never read as an outage. An outage left untold for five days goes to the user alone, and one message put in a mailbox by two processes at once is there once. A project does nothing (RISA-5453, RISA-5454, RISA-5455, RISA-5460)
- **A chat file's held lock delays its own session alone:** the machine's courier has one thread, and waited up to five seconds in it for a session's lock, so every other session's phone messages and replies waited too. It now waits with the thread free, or leaves that session to its next look, and tells of a lock that stays held. A project does nothing (RISA-5697)
- **Phone chat publishes every file a conversation was in:** a session woken under its old launch id in another folder has its conversation in another file, and after a restart of the courier that one was read from the old one's place, so an answer could be skipped; it is now read from its start. A file from before, an older run's or the same launch's, is read to its end too, and its run file kept until then. A project does nothing (RISA-5678, RISA-5679)
- **A Codex session's helper that was given up is tried again every five minutes** while it is owed the end of a turn or of a text: before, a phone message Codex had answered was told as maybe unanswered when the helper had died five times in a row and the session went on. A project does nothing (RISA-5698)
- **A phone chat file that can't be read costs its own session alone, and is told of:** it stopped the courier's look at its whole project, so no session there was woken or marked, and only the courier's log said so. Its session's messages now wait, every other goes on, and the project gets one report naming the file. A project does nothing (RISA-5618)
- **A phone chat courier that can't be started is told to the user:** only the watchdog's log said it. Once it has failed for ten minutes, one report says why; the watchdog goes on trying every five minutes. A project does nothing (RISA-5619)
- **Several landed topics with a hung git no longer delay the dispatcher's pick for minutes:** the finish's read of what has landed gave each of a topic's git calls up to two minutes, before the pick. All of one topic's calls now have 20 seconds together, and all topics' two minutes; one not read waits for the next tick, and is said. A project does nothing (RISA-5694)
- **Phone chat's loose ends before it is switched on:** the hub itself refuses a conversation of a project that isn't switched on; a session's file keeps the notes of its last 200 answers at most, where they grew for good with no courier; and a courier told to stop gives a write to the hub two seconds, not twenty, and the next one goes on from there. A project does nothing (RISA-5680, RISA-5681, RISA-5682)
- **A rotation no longer ends a background session by signal when its stop was never tried:** where `ps` or the program's service gave no answer just before the stop, the old session was signalled, and its service may start such a one again beside the fresh one. The stop is now tried once more, then the rotation gives up, says so and leaves the session running. And a process that outlives a kill is no longer recorded as ended. A project does nothing (RISA-5708, RISA-5709, RISA-5710)
- **An interrupted review stops telling of an outage too:** the report that a reviewer's program is out runs in a process group of its own, so a Ctrl-C or a TERM to the review left it, and a notification command that hung, running on. A project does nothing (RISA-5720)
- **A closed fix topic's background session is ended by its program's own stop:** a rotation run from outside the session read the session's record after the close had removed it, so it signalled the session, which its service may start again with no worktree. A session whose stop could not be tried is left running, and the command says so and exits 1. A project does nothing (RISA-5723)
- **`risa recover` leaves a stack alone in a project with no `stackStart` hook:** it failed there, and still told the sessions that their stacks were back. It now names each such stack with the command that starts it, which is no failure, and the recovery agent and the sessions it writes to are told what isn't known to be up. A project that wants its stacks started after a restart sets `hooks.stackStart` (RISA-5725)
- **The watchdog waits out a `risa dispatch --restart`:** it ran a recovery while the new dispatcher was still starting. That one now has two minutes to take its lock; after them the watchdog brings it back as before. A project does nothing (RISA-5726)
- **Ended inbox sessions leave Claude Code's session list:** a rotated or signed-off one stayed in it for good. The dispatcher now removes each from the list once it has ended; its conversation is kept. One started before this release stays. A project does nothing (RISA-5727)
- **A topic git gives no answer on is told of with its own cause,** also when the read that all topics rest on fails at the same time. A project does nothing (RISA-5695)

## v0.57.0

### Other changes

- **Phone chat's delivery, switched on for no project:** each machine with a hub now runs one more service, the courier (`risa courier status`, `off`, `on`), started by the watchdog within five minutes of the upgrade, and every Claude session a hook that takes messages sent from the phone into its conversation. Until a project's messages are switched to it nothing is delivered this way. Replacing a session whose turn holds such a message waits for that turn, 3 minutes at most. New hub read views `console_mail`, `console_projects` and `couriers`, with `console_mail()`, `console_projects()` and `couriers()` on `HubReader` in `types/hub-read`: a project's own fake `HubReader` adds the three (RISA-5548)
- **A builder that only waits gives its lane back:** one idle for an hour on a wait it declared was never told or ended, as the `risa job wait` its one wait runs for it counted as work. A job of its own that still runs keeps the lane as before. A project does nothing (RISA-5624)
- **A model limit ends when its message says:** the reset is read from the limit's own text ("resets 4am"), where the account's weekly reset was taken for it; that one still counts when the text can't be read. A project does nothing (RISA-5622)
- **The ranked question list on the hub:** a new hub read view, `fleet_read.asks_ranked`, with `asks_ranked()` on `HubReader` in `types/hub-read`: each project's open questions, most urgent first, with the reasons and whether to push each now, as each machine's state tender works them out with the command's own rule every few seconds. No row for a project means nobody can vouch for it (the tender is stopped, or couldn't read it): the reader then runs `risa asks --relay --json`. It reaches the hub with the release that carries it. A project does nothing (RISA-5543, RISA-5544)
- **A session is told of an account swap once, not each of its successors:** where the fleet was locked to one account and a machine's own current one was another, each fresh session opened on the locked account and was told to hand off for the old swap again, before any work. A session now hears only of a swap made after it was launched. It holds for sessions this release launches. A project does nothing (RISA-5636, RISA-5571)
- **No account swap while the fleet's lock can't be read:** the dispatcher took an unread lock for none, so a hub that was out could let the automatic swap move a locked fleet, and a dry run announced such a swap. It now makes none, ends no session for one under way, and says so. A project does nothing (RISA-5607, RISA-5614)
- **A hub that goes down in the middle of a tick starts nothing more in it:** a second pick no longer goes on with this machine's own kept claims alone, which could start one lane too many. A project does nothing (RISA-5611)
- **A limit's reset read a moment late is not the next one:** a message read just after the time it names was taken for a day, a week or a year later, holding the model's new starts that long. A time up to ten minutes past now counts as that one, and a reset more than eight days out as none. A project does nothing (RISA-5644)
- **The state tender asks each account for its sessions once a round:** one round of its scan, with the open questions' ranking after it, ran `claude agents` up to seven times and some 90 `ps`, on every machine, all day. All a round's readers now share one listing an account, made in it, which calls a session ended only when it had started five seconds before; a listing that fails leaves the account's sessions unknown for the round. About half the processor time. A project does nothing (RISA-5652)
- **A ranked question's row says how old it may be:** a reader of `fleet_read.asks_ranked` takes a row whose `seen_at` is over 30 seconds old as no row, as a hung tender leaves its last one for up to a minute. A project does nothing (RISA-5653)
- **A standing session that is down and can't open is reported:** a project's backlog, coordinator or tender session that has been down for ten minutes because the account is out of usage or logged out, or because `RISA_KEEP_SESSIONS=off`, gets one report naming the session, the machine, the cause and what opens it again, with `risa lead take` where another machine works on the project too. It ends by itself once the session is open, and is told again after two days if the session is still down, unless you dismissed it. A project does nothing (RISA-5515)

## v0.56.0

### Changes a project may need to act on

- **A timing check waits for a quiet machine:** a check marked `yes` in a new fifth column, `timing`, of the browser-check manifest runs only once the 1-minute load is down to the machine's cores (`RISA_BROWSER_TIMING_LOAD` sets another), and holds new browser takes off meanwhile, for up to 20 minutes. If the load stays up it isn't run: `NOT-RUN`, exit 75 (a table's run, 1). A failure stands, with no retry. A project with a check that judges times adds the column to that check's line; the others need none (RISA-5521)

### Other changes

- **A browser check that ran out its `--timeout` isn't retried:** the retry had the same number and mostly ran it out again, with the browser lease held. That holds on a busy machine too, where the retry used to wait for the load to drop and could pass: give such a check more seconds, or run it again. A check killed at its own cap, or for silence, is retried as before. A project does nothing (RISA-4951)
- **A review run again knows why the last answer was refused:** where a code review's answer can't be read or recorded for a fault of its own, the topic's next review is told the line at fault and why, so it doesn't repeat it. A finding above a review's whole answer now refuses it, where one of the same level in the same file could hide it. A project does nothing (RISA-5566, RISA-5567)
- **One model's own weekly limit stops only the sessions on it:** where Claude Code says a session hit its Fable, Opus, Sonnet or Haiku limit, that session waits for the week's reset, or until it runs on another model, and every other session on the account goes on; before, the dispatcher took it for the whole account's and ended them all. `risa usage` and `risa status` name it apart. A project does nothing (RISA-5303)
- **A topic that can't start on a machine holds up no other:** where one is refused for a reason of its own (a tag another machine has, a claim another machine holds, no account with room), the dispatcher picks again without it in the same tick, until one starts or none is left. Before, it picked the same topic each tick and started nothing below it. A project does nothing (RISA-5466)
- **A start waits while it can't be told what the topic needs:** a plan that can't be read no longer counts as one that needs nothing, nor a machine's record that can't be read as a machine without the tag; before, such a topic could start on a machine that can't build it. Only that topic waits, others start past it. The reason stands beside the topic in `risa dispatch --dry-run`, and after half an hour the coordinator is told once. A project does nothing (RISA-5484)
- **No branch is cut while origin can't say whether it has one:** a new `prd` or `slice` worktree is refused, with git's reason, while origin is out of reach. Before, it was cut from the base as if origin had no such branch, and its push was refused later if origin did. A project does nothing (RISA-5471, RISA-5475)
- **A session is taken up again only when it is surely the one:** where another Claude session's folder can't be read, a requested session cut off in its start is no longer matched to the one that can be. A project does nothing (RISA-5444)
- **A session that ends itself leaves its topic at rest:** `risa end` from a topic's own session looks once at what the topic waits for: its open question, a wait declared with both its names, or a topic its row is after. With one of these, or with nothing in hand (no message, slice, uncommitted file, unsaved plan or commit not landed), the topic is down as after an idle end: its lane is free, nothing counts as a death, and it comes back on what it waits for, a message, a go or a new item. Else the command says why, and a fresh session is opened as before. The coordinator is told once of a topic at rest that named nothing. A topic that is down no longer counts in its account's budget. A project does nothing (RISA-5225, RISA-5570)
- **A code review's answer loses no finding:** of an answer given twice the last counts, but one that leaves out a finding or an unmet goal given above it is now refused: the landing ends with the review as not run, naming the line at fault, and the review must be run again; before, a go could hide a blocker. A go with any line beside its form (the verdict, its why, findings, goals) is refused too. Blockers under a sentence of the reviewer's own now count; a go there is still refused. A project does nothing (RISA-5561, RISA-5520)
- **A start waits for its own model's limit:** once a session of this machine meets one model's own weekly limit, a new topic or plan on that model (a `builder-fable` or `design-fable` row) opens on another account, or waits for the reset with none left, while topics on other models go on; before, it opened, met the limit at once and kept its lane. The machine forgets the limit when the session that met it moves to another model or opens again; the next start on that model then meets it once more. A project does nothing (RISA-5612)
- **A standing session opened again on a spent model is told of:** the backlog session and the other kept ones still come back when their model's own weekly limit is spent, and one report until the reset says so and names `/model`. A project does nothing (RISA-5613)
- **A landing stopped with Ctrl-C ends only once its worktree is put back:** stopped while it typechecked a temporary merge with the trunk, `risa land` could end some seconds too early on a busy machine. The topic's worktree then still showed that merge, or missed an edit made during the typecheck, until a process left behind had put it right. So since v0.46.6. A project does nothing (RISA-5643)

## v0.55.0

### Other changes

- **The question list on the hub:** two new hub read views, `fleet_read.asks_open` (each project's open questions and reports, unranked) and `fleet_read.reports_held` (the reports the tender holds now, and when each passes to the coordinator), with `asks_open()` and `reports_held()` on `HubReader` in `types/hub-read`; they reach the hub with the release that carries them. The console's reader (`fleet_read`) can now read the text and options of every open ask of every project, where it read only the questions marked as needing the user. A project does nothing (RISA-5393)
- **A lead that stays unknown is reported:** when a machine can't read the inbox store's marker for 10 minutes, it files one report naming the reason and the repair. A project does nothing (RISA-5512)
- **A job that ends as it starts is never refused as lost:** its record is read again before the start is judged, so one that ended well is taken and one that failed is told as failed. A project does nothing (RISA-5513)
- **A restarted dispatcher isn't called stuck:** it is judged from its own start, not by the last tick of the one before it, and one that hangs before its first tick is now seen as stuck. A project does nothing (RISA-5522)
- **A lead stays the lead through a failed step:** an error after a machine took or renewed a project's lead no longer makes it leave the lead's work undone; what failed is said in a line. A project does nothing (RISA-5483)
- **A tick leaves ended sessions' files closed:** the dispatcher no longer opens the heartbeats of sessions that ended, and opens a usage file again only once it has changed. On a checkout with 4,500 heartbeat and 2,500 usage files, at a load of about 10, reading one session's heartbeats took 6 to 24 ms where it read the whole folder in 0.6 to 0.8 s, and the usage folder 0.06 to 0.13 s from the second read on, against 0.22 to 0.35 s; a real tick wasn't timed. No file is removed. A project does nothing (RISA-5559)
- **A trunk conflict ends the checks when nobody can act on it:** `check-and-land` lets its checks finish only when the builder's session is live to read of the conflict; with that session down they end at once. A project does nothing (RISA-5509)
- **Fewer findings with nothing to fix:** a code review raises none for an edit outside the plan's named files that the plan or a commit's message explains, and one for all the others together. A project does nothing (RISA-5506)

## v0.54.0

### Other changes

- **A lighter dispatcher tick:** a tick reads each topic's items in its own process, no longer starting a backlog command for each, and leaves the archive's items unread. It reads Claude's sessions once per account until it acts on one, fetches the private store once, and makes its hub calls on one connection. `risa dispatch --dry-run` took a median of 15.8 s against v0.53.1's 27.5 s, five runs of each in turn at a load of about 12; a real tick wasn't timed. The price: a session Claude's daemon drops during a tick, while a child of it keeps its pid running, reads live until that tick ends, so it is reopened one tick later. A project does nothing (RISA-5272)
- **A tick ends nothing on facts it can't be sure of:** just before it closes a finished topic or rotates an idle standing one, it now looks again at the store and the sessions; an idle lane's last look, there before, checks more. Where the store can't be fetched, a topic's items can't be read or it can't tell whether a session is live, it leaves the topic and says so. A project does nothing (RISA-5272)
- **`risa status` reads the topic table alone:** its held topics no longer cost a read of the backlog's items. A small gain: `risa status --short` took a median of 4.2 s against v0.53.1's 5.0 s over eight runs of each in turn, and an earlier measurement gained 0.3 s, slower in two of eight. A project does nothing (RISA-5273)

## v0.53.1

### Other changes

- **Trunk conflicts reach the builder sooner:** a trunk conflict is told to the builder at once and the checks finish; a queued message tells nobody of the conflict, and the conflict stops the filing of late findings, including one already under way (RISA-5451)
- **Handed-over items are claimed first:** an item handed over is claimed before it is built, under a now shorter rule (RISA-5477)
- **Safer reading of leads:** a store marker that can't be read is an unknown lead, never no lease in use; every read of the leads is strict, and a user's take is kept (RISA-5481, RISA-5486)
- **Narrower fetching for store markers:** only a store with no local copy is fetched for its marker, not one with no inbox file (RISA-5486)

## v0.53.0

### Changes a project may need to act on

- **Landing hooks get a worktree of the landing's own:** `check-and-land` works at the commit it was started on in a worktree of its own, so a builder goes on editing and committing meanwhile. Start it with `risa job start`, which prints the job's id once the landing holds that commit, and is refused where the landing is. `landPrepare` and `landCheck` get that worktree, on no branch: packages installed, no stack, no `.env.loop`, nothing uncommitted. A project whose hook reads the builder's stack or env file changes the hook; a database it makes for the worktree is dropped through its `testDb` hook (RISA-4996, RISA-5166, RISA-5168)

### Other changes

- **Faster session listings:** `risa asks --json`, `context --all --json` and `activity --json` no longer open every session record a checkout ever had: `asks` opens its askers' records, the other two those of sessions that haven't ended. Medians against main before the change, run in turn at a load of 40 to 50: asks 3.3 to 2.6 s, `context --all` 5.9 to 3.9 s; `activity --json` (4.65 to 4.45 s) and `activity --session` (8.2 to 6.1 s) are within the noise. What it does for a click in the console isn't measured. Each `.loops/.sessions` folder gains an index file of its ended sessions, which Risa keeps itself; a project does nothing (RISA-5323)

## v0.52.1

### Changes a project may need to act on

- **Release named in attention reports:** a report names its own reporter's release, a release the reporter names stands, the version (build tags included) is read whole, and a failed look is said; a report from a release that lacks the fix notes the finished item, tagged or not. Pass `--risa` to add the running release (RISA-5462)
- **Whole-suite warning in `anchors`:** `anchors` now warns when a slice's point asks for the whole tooling suite, reading every kind of list item. Run `anchors` to see the warning (RISA-3802)
- **Service restarts wait for the port:** a restart now waits for the service's port to be free and says what it couldn't check; an unchecked port is never recorded, and a refused load keeps the port's warning. A project does nothing (RISA-4671)
- **Sends that have to wait:** a send of mail for a backlog or coordinator that no machine takes now says it waits, and a queued send names its reader. A project does nothing (RISA-5461)

### Other changes

- **Lander program limits and logins:** a lander topic is held by the drain and login of the program its setting names, and that program's limit holds an offer placed here; a handed-back wave's recorded program has its login read, and programs in use are read by the pick's own worktree names (RISA-5425)
- **Lander setting with the usual model:** a lander setting that names the role's usual model now counts too (RISA-5433)
- **Watchdog job across releases:** an older process no longer treats a newer release's watchdog job as a fault, and the job's release is told by the installed folder's real path (RISA-5458)

## v0.52.0

### Changes a project may need to act on

- **`risa home` is gone, `risa lead` replaces it (breaking):** no machine is a project's home any more; every working machine claims a topic on the hub and then starts it into its own free lanes, and one machine holds the project's lead lease on the hub for what must happen once (release chores, the standing sessions, a lone hotfix). Use `risa lead` to see who leads and `risa lead take <project>` to move it; drop `risa home` from scripts and notes. `homes.json` is kept in step with the leases for older releases and deletes itself once every name in it has a lease (RISA-1333)
- **Every machine of a project upgrades together (breaking):** an older dispatcher still running once `homes.json` is gone sees no home and does the release chores and reopens standing sessions beside the lead. Stop or upgrade every machine's dispatcher, for every project, before the last name in `homes.json` takes its lease, and don't run `risa lead take <project>` from this release for a project whose other machines are still on an older one (RISA-1333, RISA-5452)
- **The first machine to tick takes a free lease:** whatever `homes.json` names. A project whose home is another machine has that machine upgrade first, or take the lead with `risa lead take <project>` (RISA-1333)
- **Backlog and coordinator mail:** it is taken by any machine on this release where that session is live, and waits on the hub while no such session is live there, so also when it is live only on a machine on an older release that isn't the home; a topic's mail goes to the machine that holds its claim. A project keeps its backlog and coordinator sessions on machines on this release (RISA-1333)
- **The fleet digest has no `offer`:** a machine no longer offers a topic to another, since each claims for itself; a project that reads the digest's `offer` drops that read (RISA-1333)
- **A project whose claims aren't on the hub has no lease:** it runs on one machine as before; a project does nothing, and moves its claims to the hub to work on more than one machine (RISA-1333)
- **A checkout that can't be brought level takes no new work:** before a start the trunk is fetched and fast-forwarded and new work is cut from origin's trunk; a checkout that is off the trunk, dirty in tracked files, ahead of or diverged from origin starts nothing new, says why each tick and reports it once after ten minutes, while its running lanes go on. A project clears the checkout it names (RISA-1333)
- **A configured project with no checkout is cloned:** a machine whose config names a project with work on and no folder clones it from the URL in `~/.risa/clone-urls.json` (`{ "<path>": "<git url>" }`), installs its job and starts its dispatcher; a failed clone is reported once and tried again no sooner than an hour on. A project adds its URL to that file on each machine that should clone it, or does nothing (RISA-4170)
- **Topic branches reach origin by themselves:** each tick pushes a topic's and its slices' branches that moved, never with force, and a refused push is reported once; a topic's worktree whose folder is lost is made again from origin's branch at the next rotation, and removing a finished topic takes origin's copy of its branch with it when origin holds nothing past it. A project does nothing, and never force-pushes a topic branch (RISA-4171)
- **A sync keeps a branch's change to a released changelog section:** `risa sync` now carries it over instead of dropping it; where the trunk changed the same lines, the trunk's text stands and the lost lines are printed. A project adds again any printed line that still holds, else does nothing (RISA-5457)
- **An inbox on another program is kept open:** whether its folder is trusted is read from the program `sessions.inboxModel` runs on, not always Claude Code; a project does nothing (RISA-5427)
- **A fixes wave takes what fits one landing:** the orchestrator's prompt says urgent first, about 100 changed files, not every waiting item; a project does nothing (RISA-3606)

### Other changes

- **A topic that needs a tag:** it is left to another working machine that has the tag and started here when none has it; machine records that can't be read are said (RISA-1333)
- **A lone hotfix starts on the lead only:** it takes no claim, so one machine starts it (RISA-1333)
- **The tick that fast-forwards a checkout starts nothing:** its pick was made before; the next tick picks again (RISA-1333)
- **Lease renewals:** a lease is renewed at most once a minute, and a `homes.json` that isn't an object of names is left as it is and said (RISA-1333)
- **A finished topic's leftover on origin is no start:** a new worktree for a reused topic name is cut from the trunk when origin's branch is all in it, and a git that couldn't answer ends the start (RISA-4171)
- **Clone bookkeeping:** an unreadable record of failed clones is said and never keeps a clone's dispatcher from starting (RISA-4170)
- **Test durations table:** refreshed from the topic's CI run (RISA-1333)
- **An agent job's reviewer:** a skeptic run from a one-shot agent job now counts the work as the program the job ran on, so another program reviews it (RISA-5426)
- **A reopened planner's checkout:** moving it to the trunk no longer overwrites an ignored file the trunk now tracks; it stays where it is and says why (RISA-5442)
- **The lander's review:** a machine config that doesn't load is now always said, on stderr when there is no log (RISA-5435)

## v0.51.1

### Changes a project may need to act on

- **Failed or cut-short migrations during ship:** A project does nothing: a migration cut short now stops the ship and the wait is said, a phase's lines are printed as they come, and every failed migrate says what may be unapplied (RISA-5410)

### Other changes

- **Test hub migration failures:** A test hub whose migration fails now drops its database instead of leaving it until `risa tidy`, and a migration that times out part-way is tried again (RISA-5417)
- **v0.50.0 changelog entry:** The entry for listed accounts, dropped by the sync, is back, and v0.50.0 now says how starts and swaps behave on those accounts (RISA-5410)

## v0.51.0

### Changes a project may need to act on

- **Skeptics run on their own (breaking):** every skeptic is now a run of its own, on a model from another program than its author's, and sessions are no longer handed skeptic agent definitions; pass `--kind <ask|land|plan|stall|hard|code>` to `risa skeptic run`, which also takes `--topic`, `--model` and `--minutes` (RISA-4345, RISA-4114)
- **One choice of program by model:** every start now chooses its program the same way, an adapter says which models it runs, a model no program runs is refused (including in a session request), and the role table names the skeptic and review models; a project does nothing (RISA-4345, RISA-4391, RISA-5439)
- **Machine entry with a model alone:** a machine entry can now name just a model; a project does nothing (RISA-4345, RISA-4391)
- **Machine config faults and the lander:** the lander's review follows the machine's entry, a machine config that doesn't load is reported on a start's line, and the drain read reports an entry the choice refuses; a project does nothing (RISA-4345)
- **Reviewer outages:** while Codex is out, checks run on the next reviewer; a program that is out is passed over, work from every reviewer's program gets the first reviewer, and each outage is told once, including when a spend cap causes it; a project does nothing (RISA-5438, RISA-5440)
- **Out-of-credits text:** it now names a skeptic's run, which passes over Codex; a project does nothing (RISA-5441)
- **Closed topics and tag proposals:** a closed topic is recognised by its items' landings, including items naming several commits, and a tag proposal offers a minor when a topic closed since the last tag; a project does nothing (RISA-5423)
- **Diffs with no CI tier:** the output now says no GitHub test ran and what `land` runs instead; a project does nothing (RISA-5290)
- **Browser check helpers:** a helper beside the browser checks now proposes the tier that runs them; a project does nothing (RISA-4741)
- **Plan checks and copies:** a missing Check file is warned of before a slice starts, and an older plan copy is pulled again and formatted as the first was; a project does nothing (RISA-4501, RISA-4465)
- **Compile cache size:** a session's compile cache is started afresh once it is too big, and a full cache that can't be moved is reported; a project does nothing (RISA-5234)
- **Watcher follows the pinned release:** a hook starts the watcher of the release its project pins, and reports a pin its watcher can't follow; a project does nothing (RISA-5318)

### Other changes

- **Waiting on jobs:** a wait can now be for another job's end (RISA-4333)
- **Follow-up hotfixes:** they run on the program of the model they follow (RISA-4345)
- **Session launches and adoption:** a launch gets five minutes, a requested session that comes up past its limit is adopted, new sessions are told apart across accounts, and a session found while another account can't be read isn't adopted (RISA-4787, RISA-5034)
- **Cut-off start removals:** removals now count as heartbeats, while a failing gather still reads as stuck (RISA-4750)
- **Dialogs for away users:** neither the soft limit's reminders nor anything past the urgent limit opens a dialog for a user who is away (RISA-4949)
- **Planner checkouts:** a reopened planner's checkout moves to the trunk, and only a planner that isn't live is moved, to the newest trunk known locally (RISA-4752)
- **Commits with no workflow:** they get no CI run, and a request for which no run started can be dropped (RISA-3172)
- **Hub read retries:** a plain read that didn't get through is asked once more, but never a write's own read or one that timed out (RISA-3898)
- **Lost file text:** a strict read of a file whose text is lost now throws (RISA-5409)
- **Release detection:** `here.ts` now recognises a release under any `HOME` (RISA-5408)

## v0.50.0

### Changes a project may need to act on

- **Fleet account mode:** `risa fleet account-mode <mode> [<account>] --why` sets the mode on the hub, and the mode in force is a fleet lock, else the machine's `accountMode`, else the fleet's, else `balanced`; `accountMode` also takes `round-robin` and refuses `fleet-locked`, naming the command to use. A project sets the fleet's mode with `risa fleet account-mode`, or a machine's with `accountMode` (RISA-2660)
- **Starts and swaps on listed accounts:** on a machine that lists `accounts`, with no account mode set too, a start with no usable account is now held rather than opened on the current one; while the hub's account mode can't be read, no orchestrator starts and no lane changes account; and a backup account last read over its line is no swap target until its reset is seen, so a lane at its limit stops rather than moves to it. A project does nothing (RISA-1782, RISA-2660, RISA-5155, RISA-5156, RISA-5157, RISA-5158)
- **Account status:** `risa account status` shows the mode in force and each account's lanes across the fleet. A project does nothing (RISA-1782, RISA-2660, RISA-5155, RISA-5156, RISA-5157, RISA-5158)
- **Hook stdin in stack and reclaim:** a status or leftovers hook run from Node now gets end of file on stdin instead of the script's own stdin. A project with such a hook that reads stdin changes the hook (RISA-5140)
- **Slot number refusal:** `--slot 08` or `09` now prints only "slot must be 1-19", without bash's "value too great for base". A project does nothing (RISA-5140)
- **Slot failure wording:** a failing `slot-front.ts` now names the word `free` where it named `lease <n>`. A project does nothing (RISA-5140)
- **Reclaim's cache order:** Vite caches two folders down are listed in byte order instead of the locale's order. A project does nothing (RISA-5140)
- **Login expiry warning:** a question now comes days before a Claude login runs out. A project does nothing (RISA-5320)
- **Account link problems at install:** a machine's account link problem no longer stops the relink, the restart gets its time, and link problems keep their exit where no link is made. A project does nothing (RISA-3270, RISA-5394)
- **Failed job's last line:** a failed job's exit is now the last line its wait says. A project does nothing (RISA-4736)
- **Bare wait in a slice:** a slice's bare wait is now told so too. A project does nothing (RISA-5295)
- **Unlisted account lock notice:** a lock on an unlisted account is said in every drain state, and its mark goes when the lock lifts, including a planner's and a dead lane's. A project does nothing (RISA-5374, RISA-5375, RISA-5376)
- **Outage lines:** unread machine records are said once per outage, as one line whatever its words, and each outage of the records at a due swap is said. A project does nothing (RISA-5379, RISA-5368, RISA-5049, RISA-5392)
- **Reopened reports:** a report reopened in the inbox says why, including when no topic is named. A project does nothing (RISA-5345, RISA-5346)
- **Idle time in usage:** an open lane counts no idle time while its topic had no worktree. A project does nothing (RISA-5285)
- **Anchors and bare names:** `anchors` takes a bare name that the code quotes as a run-time file. A project does nothing (RISA-4270)
- **Lease wait queue:** a lease wait says the queue again inside its estimate. A project does nothing (RISA-4039)
- **Relay line:** it now says a wait may still ask for a push. A project does nothing (RISA-3301)

### Other changes

- **Account modes for starts and launches:** they follow the account mode, a fleet lock holds every launch to one account, and a start with no usable account is held and offered at the home instead of opening on the current account (RISA-2660, RISA-1782)
- **Lane budgets and offers across the fleet:** budgets hold across the fleet, a claim over budget is dropped unstarted, and a machine with no usable account leaves an offered topic for another (RISA-1782, RISA-2660, RISA-5155, RISA-5156, RISA-5157, RISA-5158)
- **Fleet lock follow-ups:** the home offers a start under a lock on an account it doesn't list, budgets are enforced in the claim's own write, and a lane the lock moves is marked so a pinned repo's lane is told to hand off (RISA-1782, RISA-2660)
- **Account swaps:** a due swap reads the fleet's figures before ruling out a target (RISA-5155)
- **Accounts judged for a start:** a start is judged on the account it opens on, an allowed topic up to the stop line, and a role with a pinned account by that account's drain; no pin never means the default folder's account, and the stored allowance counts (RISA-5363, RISA-5366, RISA-5392, RISA-5403)
- **Refused and logged-out logins:** no session starts on an account whose login was refused, and the machine leaves a logged-out account by itself (RISA-4672, RISA-4277, RISA-5107)
- **Unlisted lock and the tick:** a fleet lock on an unlisted account no longer stops the tick (RISA-5369)
- **Reading waits as the shell does:** pipes, `&`, groups, substitutions, quoting, comments and nested text are read more accurately, so lanes at work are not taken for idle and waiting lanes are not taken for working (RISA-5333, RISA-5334, RISA-5335, RISA-5359, RISA-5360, RISA-5361, RISA-5362, RISA-5390, RISA-5391, RISA-5398, RISA-5399, RISA-5400)
- **Long `timeout` commands:** a `timeout` with many bare flags is now read at once (RISA-5414)
- **Restarts and hand-offs:** a restart outwaits a tick, a hand-off outwaits a slow end, and replacing a slow state tender leaves a start behind (RISA-5049, RISA-4939, RISA-5047)
- **Console messages to idle-ended sessions:** the message is filed and brings its topic back (RISA-5336)
- **Migration time limits:** migrations have their own longer deadline, a ship's migration uses the migrate's limits, and each pending migration and an autostart restart get their own time, including when the hub can't be read first (RISA-4408, RISA-5383, RISA-5404, RISA-5394)
- **Strict store reads:** they now throw on lost objects across many files and on a clone git can't read (RISA-4669)
- **PRDs not pulled:** a prompt reads them from the store, and a store that can't be read never reads as no PRD (RISA-4700)
- **Slice commits and user stories:** a slice commits under the item its user story names, and a topic with no item takes none from a user story (RISA-5204)
- **Reading plans and cards:** a slice's Build is read past a `#` line in a fenced block, and a card's bold labels ending in a full stop are read (RISA-5348, RISA-5179)
- **Unedited fixes plans:** an unedited skeleton no longer counts as unsaved work (RISA-4636)
- **Releases under any HOME:** a release is recognized as one, so a test's own never reaches the live project (RISA-5343)
- **CI jobs cut in setup:** a job cut at its time limit in a setup step, including a project's own setup action, is treated as infra and rerun once (RISA-4589, RISA-2836)
- **CI gate and branches:** the gate waits for a run of the tip already going, and a branch only origin has is fetched and run (RISA-4697, RISA-4238)
- **Candidates and test commits:** a candidate takes a test commit as it takes a fix (RISA-4450)
- **Moved tests:** checks better recognize a test that was only moved, keep a moved quarantined test skipped, and run one that reads its own place through `import.meta.url` (RISA-3206, RISA-5382, RISA-5368)
- **Start guard:** it skips comments inside a call and reads a `join()` that holds other calls (RISA-3810)
- **CI tier:** a `package.json` description no longer asks for one (RISA-3974)
- **Faster commands:** mail and asks listings load less, the state scan reads only live sessions, and `pnpm format` runs in shards with the check's cache (RISA-5323, RISA-5297, RISA-5282)
- **Stack, gc and reclaim internals:** `stack.sh`, `gc.sh` and `reclaim.sh` now ask TypeScript rules and only sequence the steps (RISA-5140)
- **Test hub reliability:** connects wait according to load, and set-up and migration are retried (RISA-5250, RISA-4997, RISA-5251)
- **Working docs:** commits name their files, `AGENTS.md` lists its pages one per line, the Markdown rule names the tests that read role docs, and a backlog topic's row is held before removal (RISA-2864, RISA-4942, RISA-4667, RISA-4132)

## v0.49.7

### Changes a project may need to act on

- **Backlog fields, reports and fix topics:** a repeated field is now refused, a report's ids and notify hold, and fix topics take what is filed. A project gives each field only once. (RISA-5306, RISA-5307, RISA-5308, RISA-2701, RISA-2680, RISA-3180, RISA-3351)
- **Tidy and launch jobs:** `tidy` keeps a release that any project's launch job names, a job file gone since the listing no longer hides those after it, and a systemd path is read as it is escaped. A project does nothing. (RISA-5316, RISA-5317, RISA-4137, RISA-5274)
- **Slices with no Build paragraph:** only a draft plan is now flagged for one. A project does nothing. (RISA-4278)
- **The tests-beside check:** it now reads an import with no extension and a test not yet tracked. A project does nothing. (RISA-3477, RISA-4488)

### Other changes

- **Reports on finished or closed work:** a finished item's report reopens it in its own topic when no fix topic is open, while a report never reopens an item in a closed topic, which the inbox takes instead. (RISA-3180, RISA-3351)
- **Waits:** a wait can now tell the coordinator. (RISA-4622)
- **Plan reading:** a plan's Blocks field, plain Build label, folded slice and numbered rows are now read. (RISA-4607, RISA-4278, RISA-4312, RISA-4663)
- **Fix topic planning:** a fix topic's planner and its plan's review no longer ask for a PRD or a card. (RISA-4326)

## v0.49.6

- `loops/docs/builder.md`: new heading _An idle lane_ (RISA-5240, RISA-5242).
- **An idle lane gives up its place:** the dispatcher nudges a run-through topic's session idle 15 minutes, and ends it when it stays idle, waits on a question, or is a builder idle an hour. The worktree and branch stay as they are; the lane is free, and the topic comes back in its worktree on the answer, the wait's end, a message from a session or the user, or new work. A lane whose last turn failed is never ended. `risa status` lists it as down. `RISA_LANE_IDLE=off` turns it off (RISA-5240, RISA-5242).
- **`risa hotfix --follows <topic>`** opens a small follow-up on the model that topic's builder runs on (RISA-5242).

## v0.49.5

### Changes a project may need to act on

- **Empty hand-over exits 1:** A hand-over that hands nothing over now exits 1. A project does nothing. (RISA-4822)
- **Replies to program notices refused:** A reply to a program's notice is now refused. A project does nothing. (RISA-3484)
- **Sends to a session that isn't live:** A send to a topic's session that isn't live now says so. A project does nothing. (RISA-3289)
- **Replaced card's answer:** A replaced card's answer is now said as the card is replaced. A project does nothing. (RISA-5253)

### Other changes

- **Filing a card's later parts:** Later parts are filed once, unwaited and by the project's own ids too. A part moved into the carded topic isn't filed again, and a part whose look-alike can't be read is not filed. (RISA-3000, RISA-3280, RISA-3348, RISA-3596)
- **Numbered steers and redrafts:** A numbered steer is no go, and a redraft can replace a card put off in words. (RISA-3263, RISA-5253)

## v0.49.4

## v0.49.3

### Changes a project may need to act on

- **Declared waits need both names:** a declared wait quiets the stuck alarm only with both the blocked step and the other work, and the words telling a session to keep one name both; a bare wait is told so and named in the question, with the bare-wait line only for an orchestrator's wait and none on a planner's stall. A project declares a wait with both `--blocked` and `--meanwhile`. (RISA-5239, RISA-5126, RISA-5225)
- **Lanes report:** `risa cost --lanes` opens a night or morning report with each lane's landed items, unlanded commits, working time and idle time, longest idle first; an open lane starts at its worktree's making, unswept hotfix work is read, and a git failure shows git's line, never a guessed zero. A project runs `risa cost --lanes`. (RISA-5241)
- **Closing and reopening items:** `done` and `reopen` clear a wait, `reopen` takes `--prd`, and the status refusal names `done --no-commit`. A project closes an item by hand with `done --no-commit`. (RISA-2925, RISA-2631, RISA-4795)
- **Reports that name an item:** a report naming an item's id stops on it, its title names items by the project's own prefix alone, and `report file` reopens a finished item in the topic named. A project does nothing. (RISA-4757, RISA-2631)
- **Waits that are refused:** an item can't wait on a report, which is never answered, and a wait on an ask that can't be read is refused, saying so. A project does nothing. (RISA-3215)
- **Ship notices:** a ship's notice to a waiting project now fits a message. A project does nothing. (RISA-5229)

### Other changes

- **Reopening sessions on a named wait:** a named wait holds the reopen only of a session that ended itself, never one that died, and a time wait past a day still holds. (RISA-5225)
- **Lander reorganized:** the wave lander moved to `loops/build` and was split by subject into smaller modules, and an older release's lander process is still read as the lander's command. (RISA-5139, RISA-5134, RISA-5173, RISA-5178, RISA-5175)

## v0.49.2

### Changes a project may need to act on

- **PRD cap read as decimal:** a cap with a leading zero in `RISA_MAX_PRDS` or the stored cap is now decimal (`010` is 10, not 8), and `08` and `09` now cap instead of failing with bash's error; check the cap for a leading zero (RISA-5140)
- **Invalid `RISA_LOAD_POLL` message:** an invalid value still ends the slot wait with exit 1, but now with the line `new: new-front.ts wait failed (…); nothing was made` instead of `sleep`'s own words; give `RISA_LOAD_POLL` a valid value (RISA-5140)
- **Relative `RISA_MACHINE_CONFIG` in the slot wait:** when `new.sh` looks for the queue's folder, a relative path is now resolved against the folder `new.sh` runs in; check `RISA_MACHINE_CONFIG` if it is relative (RISA-5140)
- **Hub connect wait is configurable:** the postgres connect now reads `RISA_HUB_CONNECT_SECS`, and the tool's tests use it to wait longer on a loaded machine; a project does nothing (RISA-4997)

### Other changes

- **`new.sh` only sequences:** its decisions and the slice slot wait moved into build's rules, reached through `new.sh`'s new front, and the documentation pages now describe this split (RISA-5140)
- **Faster front starts:** build's door now loads the hand-off and slice names on first call, so a front's start loads 7 modules instead of 36 (`new-front.ts`: 299 ms to 111 ms with no compile cache) (RISA-5140)

## v0.49.1

### Changes a project may need to act on

- **Dispatcher questions go to a live coordinator first:** while a coordinator is live, a dispatch-stuck or dispatch-context question is filed in its mailbox with no push, relay, notification or needs-you mark, and it (or the backlog session) settles it with `--settled`, even if already marked; after 15 minutes, or with the coordinator gone, it goes to the user as before, and questions about the coordinator's own session and other marked questions are unchanged. A project does nothing. (RISA-5231)
- **`research show` and early-closing readers:** `research show` now ends quietly when its reader closes early. A project does nothing. (RISA-4983)

### Other changes

- **Account choice and swap errors:** `account-choice` now reads `SWAP_ERROR` from `drain-state`. (RISA-5119)
- **Shared signal check for dispatcher marks:** the dispatcher's marks now share `lock-holder`'s signal check. (RISA-5096)

## v0.49.0

### Changes a project may need to act on

- **`rm` behavior and messages:** `rm` now asks build's rules and reads all of a side's slice folders before removing the first. A worktree it can't enter says `rm: <dir> can't be entered`, and folders it can't list or read end its checks with the reason. It ends with 1 if git won't delete a slice's branch, or if deciding the branch's fate fails after the worktree is gone. A project does nothing. (RISA-5140)
- **Redrafted cards:** the new `--replaces` flag puts a redrafted card in the waiting one's place, and the replaced card is dismissed under its lock, never once answered. To replace a waiting card, pass `--replaces`. (RISA-5113)
- **`wait any` and foreground jobs:** `wait any` no longer reports a job the session watched end in its foreground, including one that exits 75, and a running wait gets the job back if its watcher goes without recording the end. A project does nothing. (RISA-5185, RISA-5186, RISA-5195)
- **Unreadable owner files and marks:** an unreadable owner file or mark is judged by its age, except that an owner file is treated as unknown where the kernel keeps process starts. `wait any` names once, with the cause, a job held back by a mark it can't stat. A project does nothing. (RISA-5217)
- **Old drop notices:** an old message's drop notice no longer ends a wait by itself, including at the wait's first look. A project does nothing. (RISA-5136)
- **Lock holders:** a lock is never taken while the process holding it runs, and a later process reusing its pid doesn't count as the holder. The give-up line names the holder's pid, and the store's final refusal says how long its tries took. A project does nothing. (RISA-5185, RISA-5195)
- **Holders `ps` can't read:** such a holder is now checked by signal, and the waiter says why. A project does nothing. (RISA-5212)
- **Checks stop on a new trunk conflict:** `check-and-land` watches the trunk while its checks run. A move that causes a conflict a sync doesn't settle ends the checks with exit 1, naming the commit, the files and the way on. The watch also says when a moved trunk still merges. A project does nothing. (RISA-5185, RISA-5186, RISA-5195)
- **Changes made while landing:** `check-and-land` leaves out and names an uncommitted file change made while its checks ran, lands the checked commit, and refuses a moved branch tip. `landCheck` fails on a worktree changed before or by it, so keep the `landCheck` hook from changing the worktree. (RISA-5064)
- **Late Codex findings:** from a PR's third Codex pass, `check-and-land` files findings below P1, resolves their threads and lands. P0, P1, unprioritized findings, apparent duplicates of existing items, and findings it can't file or resolve still hold. A project does nothing. (RISA-4980, RISA-5125)
- **Late filing and the time limit:** late findings are filed only after every other check passes, and no filing command starts or keeps hanging past the time limit. Codex's answer and what it filed stand, and the report names earlier filings, limit-ended filings and findings the run log can't keep. Filed items say they were filed on the PR, not that it landed. A project does nothing. (RISA-5064, RISA-5125, RISA-5167, RISA-5169, RISA-5170)
- **Codex errors:** Codex's error comment is recognized by its real wording, asked once more, and then ends the wait. A project does nothing. (RISA-5012)
- **Conflict reports:** a conflict report names only the files that need resolving. A project does nothing. (RISA-5209)
- **Plans and doc budget in `check-and-land`:** it saves a plan edited while its checks ran, and reads the doc budget before the static check. A project does nothing. (RISA-4740, RISA-4948)
- **Suite timeouts:** a suite's `--timeout` no longer cuts a check below its own cap. A project does nothing. (RISA-4951)
- **`anchors`:** it looks for all of a plan's words in one grep and says when that grep fails. A project does nothing. (RISA-4817)
- **Dispatcher tidy:** tidy now runs beside the dispatcher's ticks, one at a time, and a tidy that can't start says why in its log. A project does nothing. (RISA-4746)

### Other changes

- **Lock and wait safety:** an unreadable `/proc` entry or a forward clock step no longer costs a live holder its lock. Writers are identified by process start and boot, foreground wait marks belong only to their writer, and a session's first heard file is written under its lock. (RISA-5210, RISA-5211, RISA-5212, RISA-5213, RISA-5214, RISA-5215)
- **Idle accounts and rate limits:** starts can pick an idle account, and machines share each window's last figure. An account isn't counted as unused while unread with lanes on it, and a rate limit outlasts a swap's mark until the account answers again. (RISA-4771)
- **Reopening dead sessions:** a dead session isn't reopened while other work fills the lane cap, counting lanes kept for returning sessions. A lander wave's closer keeps its lane. (RISA-5163)
- **Cleaning up before handoff:** sessions are told to stop the simulators, servers and browsers they started before they hand off, rotate or end, and to name any left up with its stop command. (RISA-4792, RISA-5171, RISA-5172)
- **Declared waits:** a topic's declared wait no longer counts as a stall after a notification, and builders and orchestrators declare waits they are told to keep. (RISA-5126)
- **Large waiting sessions:** past the urgent size, a session with only a wait left keeps waiting and hands off when the wait brings work. (RISA-5137)
- **Docs-only landings:** they no longer restart any service. (RISA-5117)
- **Slot checks:** checkout paths containing pattern characters no longer read as having no slot leased. (RISA-5140)
- **Format check:** it runs in shards with its own cache, and fails if Prettier can't start. (RISA-4807)
- **Card dismissal:** retiring a card now uses attention's single dismissal write. (RISA-5160)
- **Build internals:** the rules behind `rm`, tidy, recovery and `down` moved behind build's door and were split by subject. A failing `recover.sh` or `down.sh` rule now ends the script and is named. (RISA-5140)
- **Lander and fleet internals:** the lander now decides on landing's values, and the fleet command, ledger and rank checks moved out of the fleet folder. (RISA-5105, RISA-5134, RISA-5139)

## v0.48.1

### Changes a project may need to act on

- **Fable for a topic's own session:** to start and rotate a `prd-<topic>` session on Fable, a project runs `risa backlog prd set <topic> flags+=builder-fable`; the flag counts from the next fresh start or hand-over, while a stopped session reopened with its conversation keeps the model that conversation ran on, and running sessions are not ended or restarted. Without the flag, a start uses Opus and a reopen or rotation uses the recorded model as before; a lander row's setting still comes first, no other session reads the flag, and the line `risa start <topic>` prints reflects the row's flags. (RISA-5141)

## v0.48.0

### Changes a project may need to act on

- **A wave's go is logged once:** the dispatcher now logs a wave's go only once. A project does nothing. (RISA-5075)

### Other changes

- **Session request opener order:** a session request's opener is built before the request is stamped, as before. (RISA-5130)
- **Narrower loading in dispatch:** the asks command loads landing only for a tidy or a review, and a hand-over loads the notices' sender only for a standing topic. (RISA-5075)
- **Dispatch restructuring:** the front is split by subject (flags, settings, restart and the loop's run) and hands the dispatcher the commands' facts, the close rules move to scheduling, the tidy's facts move to landing, long decisions are cut into functions, and the tick's list is held by rules. (RISA-5075, RISA-5127, RISA-5129, RISA-5130, RISA-5131)

## v0.47.0

### Changes a project may need to act on

- **Resume with an unreadable checkout or config:** a landing resume that can't read the checkout or the config now asks the user and keeps the journal. A project does nothing. (RISA-5042)

### Other changes

- **Landing code reorganized:** landing's shell functions moved from `lib.sh` to `landing-lib.sh`, a resume's readings and decision are now one program (`land-resume-acts.ts`), and a hotfix's "PR or local" is a stage of the preconditions; `main_install`, the lists' shell twins and the programs only an older `land.sh` started are gone. (RISA-5124, RISA-5042)
- **check-and-land split into modules:** its groups, prepare steps and side-by-side checks are now modules of their own. (RISA-4733)

## v0.46.8

## v0.46.7

### Other changes

- **Dispatch internals reorganized:** the state reaches no step, run and base are cut by subject, and every outside reader, the pickup included, asks the door; a pickup judges whether the dispatcher is alive as before, a zombie too (RISA-5075, RISA-5103)

## v0.46.6

### Changes a project may need to act on

- **`--fresh` in later landing stages:** `--fresh` is now refused past the first two stages, so a project passes `--fresh` only in those two (RISA-5042)
- **Reviews that won't carry:** a review that won't carry now always says so; A project does nothing (RISA-5042)
- **Failed drift readings:** a drift reading that fails now says why; A project does nothing (RISA-5042)

### Other changes

- **Stopped landings and restores:** a stopped landing now ends once its typecheck's worktree is put back, and a second signal no longer cuts a restore short (RISA-5042)
- **Failed gate watch:** a gate whose watch fails is now stopped (RISA-5042)
- **Notice board lookup:** the brake reads the notice board by attention's own folder name (RISA-5042)
- **Landing stages in one program:** `land.sh`'s judge, sync, gate and queue are now stages of one program, `tip-acts.ts`, while `land.sh` keeps the loop between them and the state they hand on (RISA-5042)

## v0.46.5

### Other changes

- **The pick moves into scheduling:** the pick is now scheduling's, cut by subject into a view and a function for each rule; the choice between picks is scheduling's too, and the pick asks `drainHolds` (RISA-5075, RISA-5118)
- **Lanes, swap and pause move into scheduling:** the lanes' accounts, the swap's verdict and the pause are now scheduling's, and what acts on them is a step each (RISA-5075)
- **Usage reading folders stated once:** the folders of a machine's readings are now said once, on usage's door, and two unused names leave scheduling's (RISA-5075)

## v0.46.4

## v0.46.3

### Other changes

- **Landing's pull request phase:** `land.sh`'s pull request, its code review and its merge are now a phase; `gh` keeps its two minutes for an undefined limit, and the word for a PR is judged on the tip its merge is pinned to (RISA-5042)

## v0.46.2

## v0.46.1

### Changes a project may need to act on

- **Plan location:** `land.sh` reads the plan at `paths.plans`; a project keeps its plan at the path set by that key (RISA-5042, RISA-5085, RISA-5086, RISA-5088, RISA-5089)
- **`plan-finish.ts` is no longer a program:** a project that runs `plan-finish.ts` as a command stops doing so (RISA-5042, RISA-5085, RISA-5086, RISA-5088, RISA-5089)
- **Doc budget hook reading private names:** a hook that reads a name `land.sh` keeps to itself has now failed, and the refusal says so; a project with such a hook changes it not to read that name (RISA-5042)
- **Reports the store can't take:** they now go to the checkout's file. A project does nothing (RISA-5042, RISA-5085, RISA-5086, RISA-5088, RISA-5089)
- **Quarantine reader warns only:** between a local merge and its push, it warns and no longer stops the landing. A project does nothing (RISA-5042, RISA-5085, RISA-5086, RISA-5088, RISA-5089)
- **Unreadable check records:** a check record that can't be read is reported and treated as none, so the tests run. A project does nothing (RISA-5042)
- **Failed git reads:** refusals and tip checks now name a failed git read as one and include git's own error. A project does nothing (RISA-5042)

### Other changes

- **Phases end what they run:** a TERM also ends the step a phase is waiting on, and a phase's values don't outlive it (RISA-5042, RISA-5085, RISA-5086, RISA-5088, RISA-5089)
- **Phases with no answer:** a phase with no answer logs the step the journal names (RISA-5042, RISA-5085, RISA-5086, RISA-5088, RISA-5089)
- **Uncountable commits:** commits that can't be counted are never treated as none, and a landing's shared names have one home (RISA-5042)
- **Broken doc budget hooks:** the hook is evaluated as `run_hook` does, so a broken one exits as before (RISA-5042)
- **Refusals and tip checks are phases:** `land.sh`'s refusals and its checks of the tip now run as phases, with no change to any refusal, exit or line from this refactor (RISA-5042)

## v0.46.0

### Changes a project may need to act on

- **Dispatcher cap:** A project does nothing: the dispatcher here now reads its cap when asked, and reports one it can't read (RISA-5075).

### Other changes

- **Build warnings and watch:** a failed writer's warnings are now kept, and the watch asks sessions' facts for a session's pid and start (RISA-5043).
- **Build internals behind its door:** a slice's start, rerun, fronts and hooks, and a subagent slice's hand-off writing, were restructured around build's door and modules (RISA-2863, RISA-5043, RISA-5076).
- **Dispatch internals behind its door:** dispatch has its own page, door and seal, outside readers use the door, and the watchdog is split into rules, facts and acts (RISA-5075, RISA-5010).
- **Tender and dispatcher reading:** the tender is now a plan, its facts and its command, and outside readers of a dispatcher's lock and state share one reader (RISA-5075, RISA-3973).
- **Scheduling internals:** slice slot counting, the wave minimum, urgent routing and the slot files were reorganized within scheduling and behind its door (RISA-5063, RISA-4078).

## v0.45.3

### Changes a project may need to act on

- **The steps after a merge are now one program:** A project does nothing. `land.sh` starts one program for these steps and reads its go or refuse from a file, treating no answer as a refusal; what the steps need after dev-sync now loads before it, a piped install fails if any of its commands fails, a value ending in `=` comes back whole, a backlog warning is not read as the backlog's answer, the quarantine's list is looked for when asked about, and a quarantine failure says why; journals from v0.45.1 are resumed at each step (RISA-5042)

### Other changes

- **Scheduling code moved behind the door:** the budgets, lane caps and offers are refactored behind it, with the dispatcher's state handed in to the offers; the page now lists the dispatcher's reading (RISA-5063)

## v0.45.2

## v0.45.1

## v0.45.0

### Changes a project may need to act on

- **Scheduling behind its own door:** a copy of `loops/` must include `scheduling`, or the load now fails (before, the tick ran without the ranks); otherwise a project does nothing. In unpinning, an unreadable record is now reported on stderr instead of skipped silently, a `.json` file whose name is no session name is passed over, and under Vitest `writeRecord` now refuses to write to a live checkout's records folder (RISA-5063)

### Other changes

- **Sessions sealed from other areas:** end and rotate are now handed what the plan, CI, the backlog and the leases say, and the arms start from commands, leaving only `slice-handoff.ts` outside the seal; `rm.sh` now recognizes an unreadable session record by the exit code 3 of `get`, not by the error's words; the plan check of a sign-off is guarded by its test again (RISA-5020, RISA-3792, RISA-5040, RISA-5045)
- **Build watch split into modules:** the watch's decision is now made from plain values behind the door, and the dispatcher asks for a topic's last watch instead of reading its files; a hand-off is still printed before the slice's stack is taken down (RISA-5043, RISA-3084, RISA-5056, RISA-5057, RISA-5058, RISA-5059)
- **Landing works from facts handed in:** the test gates, the ship and the release proposal now take their evidence and the dispatcher's facts as inputs, the ship lock has one parser, and the ship is handed the front door's path (RISA-5042, RISA-3149)

## v0.44.1

### Changes a project may need to act on

- **Record listing order:** records list in their files' order again. A project does nothing. (RISA-5020)

### Other changes

- **Opener and asks on a broken config:** the opener keeps its name on a broken config, and an ask reads the tender alone. (RISA-5020)
- **Session internals:** the opener, the session requests and the release cycle are now handed their facts, with a program's words for a start coming from its adapter and the session requests split into a store, a decision and their text. The release cycle takes landing's door and builds no path of its records. (RISA-5020)
- **Landing internals:** the landed facts are now three modules, and a branch's last attempt is a value on the door. Sessions keeps taking two landed facts from `landed.ts` until its own round. (RISA-5042, RISA-4652, RISA-5052)
- **Build internals:** build is refactored into the page, the door and the seal, with the hand-off's read half, names and merges behind it. (RISA-5043)

## v0.44.0

### Changes a project may need to act on

- **Skeptic command outside a git checkout:** A project does nothing; the command now stops on one line when run outside a git checkout. (RISA-5054)

### Other changes

- **Review naming:** `loops/asks` is now `loops/review`, the context is `review`, and its routes are their owners'. (RISA-5024)
- **Skeptic command structure:** The skeptic command is now a front. (RISA-5024, RISA-4877)

## v0.43.4

## v0.43.3

## v0.43.2

## v0.43.1

### Changes a project may need to act on

- **Session records behind one door:** sessions now has a door that other areas use, with the record modules moved out of `sessions.ts`; the program gains `drop`, which `rm.sh` uses, `rm.sh` warns and goes on when a record can't be dropped, the inventory says so when records can't be read, and callers of the door no longer carry the dispatcher's state. A project does nothing. (RISA-5020)
- **Commands name themselves with a broken config:** the skeptic records' modules now load with a broken config, so each command names itself, and the records' module is cut into nine by what each holds. A project does nothing. (RISA-5024)

## v0.43.0

## v0.42.0

### Changes a project may need to act on

- **A broken config and the autostart job:** a config that doesn't load is now its own error, never read as a machine with no autostart job. A project does nothing. (RISA-4930)
- **A broken config and the watchdog job:** in tidy, a config that doesn't load is never read as no watchdog job. A project does nothing. (RISA-5009)
- **`tend --watch` with a broken config:** it catches the error when reading the asks channel's project and falls back to polling. A project does nothing. (RISA-4986)

### Other changes

- **Idle check and message waits:** the idle check now recognizes a message wait under `loops/commands/message-front.ts`, as well as the older `loops/asks/message.ts`. (RISA-4995)
- **Release versions:** there is now one release-version shape and one newest-release pick. (RISA-4930)
- **Attention restructured:** asks, their store, notices, reports, signals and the ways an ask reaches the user moved behind the attention door, with no intended change to behaviour. (RISA-4986, RISA-4995, RISA-5004, RISA-5005)
- **Fleet restructured:** installs, the pin, the upgrade, the workspace move and the autostart job moved into fleet, and the state tender, its front and the nightly dump's check now have their dependencies handed in. (RISA-4930, RISA-4988, RISA-4999, RISA-5000)

## v0.41.0

### Other changes

- **A slice's brief and backtick lines:** a line of backticks with more after them is now read as inline code, not an opened fence, so it can't hide the card or a heading after it. The brief finds the card through planning's door, and one fence reader serves all (RISA-4925)
- **Planning internals:** the card's text now comes in, and the skeptic records' folder is split off (RISA-4925)
- **Messaging's wait rebuilt and moved:** `messages --wait` and the `message` and `messages` commands are rebuilt, the wait's rules and telling move into messaging, and `message.ts` is gone. The stop of waits, the mailbox's move and the reader of process lines know a wait by the new path and by an older release's (RISA-4928)
- **Fleet internals:** the digest, the facts' hub operations and the state view are now behind the door (RISA-4930)
- **Testing internals:** ci's evidence now stands in layers, with the backlog's calls on filing's side, and `ci/`'s outside callers take testing's door (RISA-4931)

## v0.40.1

### Changes a project may need to act on

- **One line again on a broken config:** programs that send a message again print one line and exit 2 on a broken config, where nine had ended in a stack trace or run on. A project does nothing. (RISA-4928)
- **`--to orchestrator:` with no topic:** it is now refused with the forms an address takes, where it ended in a stack trace. A project does nothing. (RISA-4928, RISA-4972, RISA-4974)
- **Empty plans and unloadable config in planning:** an empty published plan now counts as no plan, and the trim and `risa rm` now say when a config doesn't load. A project does nothing. (RISA-4925)

### Other changes

- **Messaging rebuilt around handed-in facts:** address resolution, sending, replies and the inbox sweep now take what they need from their callers, and a hand-over sends in its own process. (RISA-4928, RISA-4972, RISA-4974)
- **Fleet code behind one door:** homes, peers, the machine record, readiness and `risa machine` moved behind fleet's door, and lanes are counted by sessions. (RISA-4930)
- **Topic building moved into planning:** the planner's model and the choice of one builder or slices now come under planning. (RISA-4925, RISA-4937)
- **Trunk brake notice:** the notice now stands in one file. (RISA-4931)

## v0.40.0

## v0.39.5

### Changes a project may need to act on

- **Plan paths follow `paths.plans`:** there is now one path to a plan and one read of it at a commit, using `paths.plans` everywhere; a trimmed CRLF plan comes out with LF alone, and the Status reader's two lost cases are back. A project does nothing. (RISA-4925, RISA-4932, RISA-4946, RISA-4947)
- **Unloadable config is reported for plan folders:** where a plan's folder falls back to `plans/`, a config that doesn't load is now said. A project does nothing. (RISA-4925)
- **Unreported check signals are visible:** a signal that couldn't be reported now shows on `check-run`'s stderr, and `check-signals` prints one line for the failure and still exits 0. A project does nothing. (RISA-4929)
- **Signal reporting is its own command:** reporting a check's signals becomes a separate command. A project does nothing. (RISA-4929, RISA-4938)

### Other changes

- **Check log reader moved:** it now lives in `loops/testing/`, a parsed run says whether its line records flakes, and the usual time of a check leaves metrics. (RISA-4929, RISA-4938)
- **Messaging transport moved:** as Part 3 of the messaging rewrite, the transport moved behind the messaging door with no behaviour change; against Part 1's base, median CPU went from 351 to 335 ms for hub calls, and rose 9% for the context hook and 6.5% for the inbox record hook. (RISA-4928)

## v0.39.4

## v0.39.3

## v0.39.2

## v0.39.1

## v0.39.0

### Other changes

- **New reports queue while the hub is down:** a report said to be new queues while the hub is down, as it did before (RISA-4799)

## v0.38.0

### Changes a project may need to act on

- **Refusal messages hold every entry:** A project does nothing; a refusal's message now always holds every entry put in it, whichever reader sends it. (RISA-4799)
- **Refused filings told once:** A project does nothing; a refused filing is now told once, even when two readers found it or a sender died after its send. (RISA-4799)

### Other changes

- **Answers from stdout programs kept:** A job on a program that answers on stdout now keeps its answer. (RISA-4804)
- **Socket events and older companions:** There is now one list of the events that note a post's socket, and last release's companions still start. (RISA-4804)
- **Per-program table types:** The per-program tables are now typed for any program's id. (RISA-4804)
- **Programs asked what they can do:** Code outside providers now asks a program's adapter or loops over the programs instead of testing its name, a check fails any new name test, and each program reads its own opening words and says whether it is new enough. (RISA-4804, RISA-4910, RISA-4911)
- **Backlog responsibilities rearranged:** `unblock` is given the states it judges, notices go back to the caller, and CI's filing now belongs to testing. (RISA-4799)

## v0.37.2

### Changes a project may need to act on

- **A session start's words and flags:** Flags that a start lifts out are now read as the program reads them, including no tools, several tools, a copy's id and a flag given twice. A start's words are read in any order, a resume or remote control works with no name, and a flag not known here stays beside what may be its value. A corrected record's turns are also read again. A project does nothing. (RISA-4804)
- **Push helper on older pinned releases:** The push helper now starts from an older pinned release too, and a person's own flags are kept as given. A project does nothing. (RISA-4804)
- **Records of an unknown program:** One such record no longer ends a reader's whole pass: its liveness reads unknown with the cause, its turns and size read none, and the pass goes on. `recover`'s wait for Claude now stops with the reason when no account can be told, instead of retrying in silence. A project does nothing. (RISA-4804)

### Other changes

- **Session launch settings made in one place:** An adapter now turns one launch into its own arguments, environment and settings, for both terminal and background. A resume records its folder as trusted in the account it runs on, a Codex start writes nothing of Claude Code's, and a driver whose companion keeps dying stays bound until the companion itself says to go on. (RISA-4804)
- **Context hook settings sources:** The context hook now names where its settings come from. (RISA-4804)

## v0.37.1

### Other changes

- **One backlog write path and one lock:** `backlog/storage/` now holds where a backlog is kept and how it is written, shell and Node share one lock through `loops/shared/lock.ts`, and a free backlog lock is made with no Node start (RISA-4799)

## v0.37.0

### Changes a project may need to act on

- **Prompt scripts removed:** the topic roles' prompts are now composed in agent roles from facts gathered in build, and the scripts under `loops/prompts/` are gone; a project runs `risa prompt <kind>` or `loops/prompt.sh` instead (RISA-4803)
- **Missing files and failed reads in prompts:** the guide now says when an additions file is missing, and a failed read names the error's own line; A project does nothing (RISA-4803)
- **Planner checklist faults:** a planner now opens without its checklist on any fault in reading it, including an unreachable store; A project does nothing (RISA-4803)
- **Bad `RISA_LOAD_POLL` values:** a bad value now reads as 15; A project does nothing (RISA-4803)

### Other changes

- **Questions asked of their owners:** the lander's marker, the slot queue and a fix topic are now asked of their owners, and agent roles tells whether a hand-written prompt names a topic's work (RISA-4803)
- **Slice agents identified by prompt:** agent roles now tells a slice's agent from its prompt (RISA-4803)
- **Skeptic modules:** a skeptic's modules now load for its own brief alone (RISA-4803)
- **One form for an area's claim:** the backlog and the context map now read the same form (RISA-4799)
- **Peer requests at startup:** the prompts and hooks that ask for peers no longer load the backlog as they start (RISA-4799)
- **Backlog modules rebuilt:** items, topics and ranks are now pure modules that are handed the config and the area map, rank records moved to `backlog/ranks.ts`, and the rank overlay moved unchanged to `loops/scheduling/rank-overlay.ts` (RISA-4799)

## v0.36.5

### Other changes

- **Hotfixes without a `fixes-urgent` row:** a hotfix now opens in a project with no `fixes-urgent` row, filing its item with no topic, and a rerun finds the item that a queued filing made with no topic (RISA-3127)
- **Context pair counts on sync:** a sync now adds up both sides' context pair counts, and a finished review carries over that merge (RISA-4819)
- **Repeated code review answers:** when a code review is answered twice with one verdict, the last answer is now recorded (RISA-4789)
- **Helpers skill:** a new skill covers how to hand reading to a helper agent (RISA-2126)

## v0.36.4

### Other changes

- **Launch agents run at normal priority:** the daemon and its sessions now do too; the `Background` process type had held them at priority 4, 9 to 13 times slower in wall time in a measured loop under load, while `Standard` gives priority 20 and full speed; systemd units set no priority, so Linux needs no change (RISA-4889, RISA-4891)
- **Backlog inbox and one-time moves reorganized:** they now have folders of their own, `plans-move.ts` moved to planning, and the backlog no longer imports fleet, landing, planning or agent roles modules for them (RISA-4799)

## v0.36.3

### Changes a project may need to act on

- **One rule for Claude's folder:** an older record's session is now seen to resume, and an unreadable record is now reported; A project does nothing. (RISA-4804, RISA-4876)

### Other changes

- **Accounts and logins moved behind providers:** the current account, session folders, links, logins and refusals now belong to providers, the choice of account to scheduling and the front of `risa account` to commands, with no behaviour change; config no longer imports cost, fleet, dispatch or sessions. (RISA-4804)

## v0.36.2

### Changes a project may need to act on

- **A failed read says why:** when a standing prompt's read fails, the reason now goes to stderr, including for the fleet's lines, the memory notice, a peer left out and an unreadable brief. A project does nothing. (RISA-4803)

### Other changes

- **Standing roles' prompts composed in one place:** `prompt(kind, facts)` in `loops/roles` now composes the standing roles' prompts from facts that sessions gathers, with their words moved unchanged to `loops/roles/words/`. `loops/prompt.sh` runs `loops/commands/prompt-front.ts` for them, and a closed stdout is a failure rather than a lost prompt. (RISA-4803)

## v0.36.1

### Changes a project may need to act on

- **Backlog runs behind one front:** `risa backlog` now runs a front that handles `plans`, `prefs` and `memory` and tells the backlog which topics have a plan. Plans, preferences, Claude's memory, landing reports and a slice start's read moved to their owners, and the topic check is now a single one. A project runs `risa backlog`, because the backlog's own command, run alone, refuses a topic's state where the plans are in the store. (RISA-4799, RISA-4838, RISA-4850)
- **A ship and the landing line:** a ship now holds the landing line until it ends, so no landing rewrites its checkout. It lets a merged landing finish and syncs the checkout before it begins, waits for no landing queued behind it, and knows an old hub under any wrapper. An orphaned hook keeps its place. A project does nothing. (RISA-4851)
- **Releases and other projects:** a release no longer asks any other project to take it. A project does nothing. (RISA-4221)
- **Unlistable log folders are reported:** a log folder that can't be listed is now said, and both readers share one finite. A project does nothing. (RISA-4804)

### Other changes

- **Program output is read by the providers:** each adapter gains `wrote`, covering what a program wrote, such as a session's turns, usage and logs, and a hook's input has one shape for every program. Cost keeps the prices, a topic's share and the ledgers, and the login signs' type is fixed. (RISA-4804)

## v0.36.0

### Changes a project may need to act on

- **Lease taking moved to a Node core:** A project does nothing: the files on disk, the commands, their words and exit 75 stay, and a worktree on an older release shares the leases. `status` says who waits for the load gate, and a durations table that can't be read says so. A waiting take uses less CPU than the shell's did, while an uncontended one costs one more Node start. (RISA-4798, RISA-4826, RISA-4834, RISA-4843, RISA-4845)
- **Broken and killed takes:** A project does nothing: `browser.sh` passes on the take's own exit, and a broken take is never a refused turn. An owner's usual command that breaks costs a wait only its estimate. A take killed before it answered, a label that can't be written and a quiet run whose shell is gone each leave the leases right. (RISA-4798)

### Other changes

- **Quiet runs with leases off:** A quiet run now sees the holders it runs beside. (RISA-4798)
- **Node fallback for an installed `lease.sh`:** It falls back to nvm's newer Node before its type hook loads. (RISA-4798, RISA-4834)

## v0.35.10

### Changes a project may need to act on

- **`rm` on background sessions:** `rm` now ends a background session by its job's own stop, never a signal. A project does nothing. (RISA-4804)
- **`end-own.sh` folder:** `end-own.sh` finds its own folder, so its callers set none. A project does nothing. (RISA-4804)
- **Unread config is reported:** a session start whose project config doesn't load now says so before going on without the roles' `session.keep`, and an unread planner row is also said aloud. A project does nothing. (RISA-4803)
- **Thread due notice:** a driver that runs again without a word yet is told when the thread is due. A project does nothing. (RISA-4804)

### Other changes

- **Session liveness behind the provider door:** each adapter now says which processes are its program's, whether a session runs and under which process, and which launch was left running. A session ends its own CLI by the door's command, and a record handed to an adapter names its session and its files' folder in place of a driver's spec file. (RISA-4804)
- **Carry-on turn limit:** a driver whose companion stays gone takes three carry-on turns at most. (RISA-4804)
- **One role table:** each role's limits, tools, settings, drops, agent definitions, hand-off and names now come from the role table, and the context watch reads a subagent's limits from it too. (RISA-4803)
- **Slice reminder limits:** a slice's reminder now reads the side agent's limits too. (RISA-4803)
- **Session records without a topic:** the record of a side job or a labelled backlog session names no topic again. (RISA-4803)
- **Model check:** the check now also reads a shell default and an upper-case variable. (RISA-4803)
- **Headless backlog resume:** a backlog session resumed headless no longer gets a second argument that `headless.ts` refuses. (RISA-4803)

## v0.35.9

## v0.35.8

### Other changes

- **Codex driver moved behind the door:** its mail and readings now go through a companion; a gone companion's failed report is logged and tried at a later turn, and it gives back its claims. The driver tries a given-up companion once more when its idle thread is due and keeps each usage window's last reading, a claim is looked at again until the mailbox can be read, and a watcher ends a test session's driver when its worker is killed. (RISA-4804)

## v0.35.7

## v0.35.6

### Changes a project may need to act on

- **A project's own backlog paths count in more places:** they now count in bye's unsaved files and in what a landing sets aside. A project does nothing. (RISA-4799)
- **Unparseable archive reported:** a backlog archive that can't be parsed is now said on stderr. A project does nothing. (RISA-4799)
- **`risa job` starts without `backlog/`:** it now starts where no `backlog/` is beside `loops/`. A project does nothing. (RISA-4799)

### Other changes

- **One door to the backlog:** all other code now imports `backlog/door.ts` and reads the backlog as parsed items and topics. (RISA-4799)

## v0.35.5

### Other changes

- **Provider code reorganized:** there is now a door with one adapter a program, process helpers moved to the base, one place names a Codex session's files, and the page's words come from the kinds and roles (RISA-4804)

## v0.35.4

### Changes a project may need to act on

- **Lease wait mark:** A project does nothing; lease wait now takes its mark before it looks for the run, and a failed mark fails the wait (RISA-4798)

### Other changes

- **Lease wait and waiter's estimate moved out of the shell:** both are rebuilt in `loops/queueing/`, queueing reads no result log, and the shell's `lease_wait`, `lease_results`, `lease_usual_to`, `lease_behind` and the lists they printed are deleted (RISA-4798, RISA-4828)

## v0.35.3

## v0.35.2

### Changes a project may need to act on

- **Safer lease handling:** a lease is now let go only under its group's mutex, and is kept, and reported, when the mutex can't be had; a hand-over whose holder was killed is finished with the lease's whole record; `bye` says which leases it kept or handed on; `status` reads the repo's own leases, and its lease lines no longer depend on where the sessions folder is; the workers' and status' reader, `bye`, the inventory, tidy, an install's busy check and `lease holders` now share one lease reader, though until the lease core moves, the liveness rule and slot counts are also still in `loops/lease.sh`, which takes still use. A project does nothing (RISA-4798)

## v0.35.1

## v0.35.0

### Changes a project may need to act on

- **Restart policy is a setting:** the restart policy for services is now set in settings; a project uses the config key `jobs.serviceRestart` (RISA-4773, RISA-4791, RISA-4810)
- **Job records are closed and versioned:** a record declares its fields and carries `format`, and nobody outside hands the reader a folder; a project puts a caller's facts under `data` alone (RISA-4773, RISA-4791, RISA-4810)
- **Unread back-off settings are reported:** the tool now says when back-off settings are unread; a project does nothing (RISA-4773)
- **Consistent wording for repeated losses:** a loss told twice is told in the same words, so its report is filed once; a project does nothing (RISA-4773, RISA-4791, RISA-4810)

### Other changes

- **Release requested at restart time:** a restart now asks for its release when it restarts (RISA-4773)
- **Services belong to jobs:** the service modules move from `loops/config/` to `loops/jobs/` and import only the base, others read services through jobs' door, a landing names the release to run from and the command that posts a notice, and the unit's PATH helpers are config's (RISA-4773, RISA-4791, RISA-4810)

## v0.34.6

## v0.34.5

### Changes a project may need to act on

- **The tick belongs to jobs:** the tick moved into `loops/jobs/` and takes the command that hears of a lost, failed or given-up job (`--on-lost`) and the ids to keep (`--keep`) from its caller; `asks/job-lost.ts` files the report, sends the signal and tells a wait's role from its own copy when the follow-up can't; the door's record reader finds the folder itself, so no temporary export is left; a project can set how many days an ended job is kept with `jobs.keepDays` (RISA-4773, RISA-4793, RISA-4800, RISA-4801, RISA-4802)

### Other changes

- **Kept jobs and lost-job reports fixed:** a lander's named jobs are kept, an unreadable marker still keeps its topic's jobs, a report whose tick died before its stamp isn't filed twice, and a report for a role that couldn't be told says why (RISA-4773)
- **Queueing documentation:** added queueing's page, and the testing and landing stub pages now include what queueing hands them (RISA-4798)

## v0.34.4

### Changes a project may need to act on

- **Tick drain options removed:** the tick's drain options are gone, so a project stops passing them to the tick (RISA-4773, RISA-4794)

### Other changes

- **Agent jobs start from sessions:** `risa job agent` now belongs to sessions, which hands jobs an ordinary command to run and a clean-up, and the tick runs that clean-up before it reports a lost job (RISA-4773, RISA-4794)
- **Wait checks met on exit:** a wait's check is met once it exits, whatever it left running (RISA-4773, RISA-4794)
- **Lost and killed job clean-up:** a job the tick took for lost stays lost whatever exit its clean-up makes the command write, and a command that died on a signal nobody stopped it with has its clean-up run by its runner (RISA-4773)

## v0.34.3

### Changes a project may need to act on

- **Waits take a time or a command:** CI, commit and review conditions are now check commands of testing's and landing's, telling a role is the wait's follow-up, and the tick runs a failed follow-up again (three tries) before reporting it. A project stops and declares again any wait declared before this release, because its role and note aren't kept where this release reads them. (RISA-4773, RISA-4777, RISA-4779, RISA-4788, RISA-4790)

### Other changes

- **Check errors are logged and hung follow-ups end whole:** what a check says on stderr now goes to the wait's log when it changes, so a broken check or an unreadable review count is no longer silent. A follow-up the tick runs again is ended with its process group, and the door gives `resultOf`, one reader for a wait's result, beside the poll that prints the line. (RISA-4773)

## v0.34.2

### Changes a project may need to act on

- **Job stop and clean-up fixes:** A project does nothing; a job killed past its grace now runs its caller's clean-up, a killed tooling run leaves no old pass, a stop sent while the tooling run reads its tree is heard before the command starts, the digest shows the command as typed, and the help check reads jobs' own usage again. (RISA-4773)
- **Job runner moved, with first settings for jobs:** A project does nothing; starting, running, waiting on and stopping a job move to `loops/jobs/`, jobs gets its first settings, `risa job` runs `commands/job-front.ts` (which sends agent jobs, waits and the tick to `dispatch/job.ts`), and a wrapper of checks', not the runner, records the project's own tooling tests. (RISA-4773, RISA-4778)

### Other changes

- **Seal moved into jobs' folder:** The seal now sits in jobs' own folder, with checks on the door's names and on what jobs must never know. (RISA-4780, RISA-4781, RISA-4782)

## v0.34.1

### Changes a project may need to act on

- **`list --json` and caller data:** `list --json` rows now carry `format: 1`, a caller's own data prints as fields, and that data can't stand in for a field of `watch` that jobs writes. A project does nothing. (RISA-4773)
- **Usage text for `list` and `show`:** the two commands now have one usage text. A project does nothing. (RISA-4773)

### Other changes

- **Job record behind one door:** a job's record, its reader, `list` and `show` moved to `loops/jobs/`, other contexts read them through `door.ts`, and `pnpm contexts` fails on an import past it or out of jobs, with the seal now reading `require()` too. (RISA-4773)
- **Jobs documentation:** added the six extension patterns and a page for jobs. (RISA-4773)

## v0.34.0

### Changes a project may need to act on

- **Builders are the default:** a new topic's planner writes a plan in parts and one builder session builds it, and a fix topic's next fresh run opens as a builder, with nobody marking the row: its start sets the `builder` flag. Topics already planned in slices, or running, finish in slices, and a fix topic with `lander` stays with the lander. To stay on slices, set `"builder": { "default": false }` in the project's config or in `~/.risa/machine.json` (the project's value wins), or keep one topic there with the new flag, `risa backlog prd set <topic> flags+=slices`. Turning the setting off takes no mark off: a marked topic goes back with `flags-=builder flags+=slices` while it isn't running, with `flags+=replan` when its plan is already in parts. Upgrade every machine that runs the project before its topics start, and only then set the key or `slices`: an older release refuses the key, and its `backlog doctor` fails on the flag. (RISA-4691)

## v0.33.0

### Changes a project may need to act on

- **Hotfix landing:** `check-and-land` takes a hotfix and lands it through its PR, and the code review reads the hotfix against its item or its commits. To land a hotfix, a project uses `check-and-land`. (RISA-4705)
- **Goals and small findings:** The code review answers each goal of the card and the report holds the answers, with unanswered goals always named. Small review findings left unfixed are filed once landed, even if the landing merged and ended non-zero, and findings of a landing that stopped short go to the inbox. A card field with a long annotation now ends the one before it. A project does nothing. (RISA-4706, RISA-4707)
- **`check-and-land` fixes:** It formats plan copies, skips a static check that passed, ends within the hour, names what is still out, and lands past round 3 on the user's word. A project does nothing. (RISA-4716, RISA-4718, RISA-4719, RISA-4720, RISA-4727)
- **Landings with no item:** The brief says when a builder's landing names no item. A project does nothing. (RISA-4722)

### Other changes

- **Codex receipts:** Codex's receipt is read from its PR review too, its newer receipt is its verdict, and a head already asked isn't asked twice. (RISA-4718)
- **Landed sections and trim:** A landed section is told from an old run's number by its own items, including a part's. The trim moves every landed section, and a fix topic's builder reads only the open ones. (RISA-4721)
- **Plans with slices and parts:** A plan with both is read by its status table. (RISA-4722)
- **Landing skill and prompts:** They use the one call for hotfixes, goals and small findings. (RISA-4705, RISA-4706, RISA-4707)

## v0.32.0

### Changes a project may need to act on

- **One wait for a session:** `risa wait any`, run in the background, ends on the first answer to the session's questions, message to it or end of a job of its own, says which, and tells what came while no wait ran (kept in `.loops/.waits/`). The coordinator's, backlog session's, hotfix's, planner's, orchestrator's, builder's and researcher's prompts name it in place of a wait per question or job; slices and tasks wait as before. A project whose own docs tell those sessions to keep `asks --watch`, `ask --wait` or `job wait` running names `wait any` there; the old commands still work. (RISA-4702)
- **A backlog session's hotfix and dispatcher restart go to the coordinator:** while one is live, `risa hotfix <name> --open` and `risa dispatch --restart` run by a backlog session (or a researcher) send it the request and say so; with none live, and for everyone else, they run as before. A script started from such a session that must open or restart itself sets `RISA_NO_HAND_OVER=1`. (RISA-4701)

### Other changes

- **One start command:** `risa session start` prints what the coordinator, a backlog session, a hotfix or a planner reads first, each part under its command. A project does nothing. (RISA-4703)

## v0.31.0

### Changes a project may need to act on

- **A fix topic can run as one builder:** `risa backlog prd set <topic> flags+=builder` (with `flags-=lander` when it has that one) is now allowed on a standing row: one session builds the waiting fixes as parts of one landing, and each such landing gets a code review beside Codex, judged against each fix's backlog text. Unmarked fix topics run as before. Mark one only while it isn't running, and only once every machine runs this release: an older one refuses to write the row. (RISA-4689)
- **`risa cost` has a `builder` line:** a builder session's tokens, with its subagents' and its reviewers', are on `builder`, no longer on `orchestration`; `--items --json` has `builder` beside `orchestration`. A script that adds up the parts adds this one. (RISA-4690)

### Other changes

- **New heading:** `builder.md` has the new section "A fix topic". A project does nothing. (RISA-4689)
- **`risa cost` reads each session's own branch:** a topic named `<x>-<n>` and slice n of topic `<x>` no longer share numbers, and rows already stored on the wrong topic are left out of the report while the session's log is on disk. (RISA-4712)

## v0.30.0

### Changes a project may need to act on

- **Four new skills:** every session Risa starts now also has `risa:asking`, `risa:filing`, `risa:sessions` and `risa:release`, which hold the steps the coordinator's, the backlog session's and the other prompts used to repeat; the prompts name each at its moment (`risa doc <name>` prints the same text). A project does nothing, or adds steps of its own with `roles.asking.additions` (also `filing`, `sessions`, `release`), set only once every project on the machine pins a release that has them. (RISA-4692)
- **Two backlog guides are gone:** `risa prompt backlog --guide handoff` and `--guide session` are refused, naming `risa doc handoff` and `risa doc sessions`. A project whose docs or scripts name either changes the name. (RISA-4692)
- **`tend`'s `file` line** is now `report file <id>` (it was `messages --done <id>`): filing the report marks its message done. A script that reads `tend`'s lines changes with it. (RISA-4693)
- **A builder's landing is one command:** `risa check-and-land <topic> -m "<subject>"` syncs, makes the static checks, opens the PR, runs the code review, the GitHub tests and Codex side by side, gives one report of every failure, and lands through `risa land` once all pass. A project does nothing. (RISA-4694)
- **Two optional hooks for it:** `hooks.landPrepare` (after the sync; what it changes is committed) and `hooks.landCheck` (beside the checks; it changes nothing), each called with the worktree and the trunk, each able to stop the landing. Set one only once every machine's installed release knows the key. (RISA-4694)
- **`risa check` in a builder's worktree:** the full suite is refused there, since it runs on GitHub at the landing; `--by-user "<their words>"` runs it. Other topics, `--quick` and a project with no CI workflow are as before. (RISA-4694)

### Other changes

- **`risa ask --evidence <file>`** runs the question's skeptic itself, at most 10 minutes (`RISA_ASK_SKEPTIC_MIN`), then files the question, records the skeptic's decision, or exits 3 with the wording it wants (`--reworded <id>` files that). `--skeptic <id>` works as before. (RISA-4693)
- **`risa report file`** ends a report in one place: a note on the item it is, a finished item reopened, or a new item; `--on`, `--new` and `--risa` settle the rest, and a rerun files nothing twice. (RISA-4693)
- **`risa backlog similar --json`** gives each match's score, commit and whether the match is sure. (RISA-4693)

## v0.29.0

### Changes a project may need to act on

- **A builder topic:** a topic whose row has the new flag `builder` (`risa backlog prd set <topic> flags+=builder`, on the user's word only) is built whole by one session, from a plan in parts with no slices. A project does nothing: an unmarked topic runs as before. Mark one only where every machine's installed release knows the flag. (RISA-4686)
- **`check-plan --plan` on an empty plan:** it exits 1, saying it checked nothing, on a plan with no slice and no part section; it passed before. A project script that runs it on a fix topic's plan skips one with no slices yet. (RISA-4686)
- **New role doc and headings:** `builder.md` ("The Status table", "Waves", "Recovery", "Bye") is new, read with `risa doc builder` and taking `roles.builder.additions`; `planner.md` has the new section "A builder topic's plan". A project does nothing. (RISA-4686)

## v0.28.0

### Changes a project may need to act on

- **Risa's skills:** every Claude session Risa starts now has `risa:landing`, `risa:check` and `risa:handoff`, loaded from the release the project pins; nothing goes into its repo. A Codex session reads the same text with `risa doc landing`, `check` or `handoff`. A project adds steps of its own with `roles.landing.additions` (also `check`, `handoff`), never a replacement. Set the key only once every project on the machine pins a release that has the skills. Each session is also allowed the one command `risa doc`, so a skill opens with no permission prompt. (RISA-4683)
- **Text moved into the skills:** `loop.md` no longer has "Hand-off", and `orchestrator.md` no longer has "The check gate" or "Docs at landing". A project whose additions continue one of those headings still prints them, at the end of the role's doc; move them to the matching skill's additions. The hotfix prompt no longer repeats the landing rule for a project with its own hotfix doc: the landing skill holds it. (RISA-4683)

## v0.27.10

### Changes a project may need to act on

- **`risa rm` finds the hub by the machine config's address:** A project does nothing. The cost check before a removal used `process.env` alone, so with `RISA_HUB_URL` unset it read a running hub as down and refused every `prd/` and `plan/` worktree (RISA-4662).

## v0.27.9

### Changes a project may need to act on

- **`status` during a hub failure:** `status` has one whole bound and skips its hub parts once the hub fails to answer. A project does nothing. (RISA-4361)
- **`tend --done` on a finished message:** `tend --done` now succeeds on a message already done, and the tender's box tells its own read failures. A project does nothing. (RISA-4539, RISA-4524)
- **Refused job starts:** a job start refused at its limit never runs its command later, a refused first start ends stopped and is never re-armed, and the lost job's rerun is returned as structured output. A project does nothing. (RISA-4649, RISA-4525)

### Other changes

- **Codex verdicts end the review wait:** a Codex verdict on the head that is newer than its eyes now ends the wait. (RISA-4209)
- **Slices reopen after an account swap:** a slice ended by a swap is restarted within the slot cap once its orchestrator is live on the new account, and the log says "reopened" only once it is live. A slice still down after 20 minutes is logged and reported to its orchestrator once. (RISA-4609)
- **Redirected CI finds:** a find whose redirect target takes no work goes to the inbox, and a loop of redirects is refused. (RISA-4535)
- **Parked or dismissed asks:** the ask's item now goes to the inbox instead of back into a running topic. (RISA-4570)
- **Mail held by stopped watchers:** a stopped watcher's zombie no longer holds a session's mail, and the watch log records each delivery. (RISA-4583)
- **Shipping and landing:** a ship task ships on the user's yes, a restarted topic's landing is read from the trunk, and the landed guard makes no git call for a branch whose topic no trunk merge names. (RISA-4560, RISA-3967, RISA-4519)
- **Hung background commands:** a hung command now reads `nudge`, and the format step does nothing when no file changed. (RISA-4641, RISA-2384)
- **Job results under load:** a job keeps its command's real end, and a slow runner start isn't refused under load. (RISA-4536, RISA-4395)
- **Heartbeat during hub outages:** a tick failed by the outage still writes its heartbeat, so the watchdog and tender no longer stop a dispatcher that is ticking. A gather failing while the hub is up still escalates. (RISA-4565, RISA-4341)
- **Dead sessions and topic names:** a request isn't served by a dead session, and a topic name is never an inherited property. (RISA-4537, RISA-4538)
- **Hotfix check results at landing:** a landing reads the full check a hotfix ran behind its datastore start, or before an amend. (RISA-4624)
- **Slice checks at the hard limit:** when the changed tests would pass the limit, the check runs those that fit and leaves the rest to CI. (RISA-4640)
- **Waiting planners free their slot:** a planner that has long been waiting on the user holds no planner slot. (RISA-4634)
- **Test case limits under load:** a test case's limit follows the load as the case starts. (RISA-4623)
- **Quiet check steps:** a quiet step still using the processor isn't stopped as a hang, and the estimate counts the seconds no step logs. (RISA-4471)
- **Faster rotation:** a rotation reads both configs and its facts in one Node start. (RISA-4615)
- **Faster `risa rm`:** the checks before removal run in one Node process. (RISA-4577)
- **Quiet lease runs:** a run ends its wait early when the load shows no way to its bound. (RISA-4614)
- **Faster slice checks:** a slice check starts `check-plan.mjs` once. (RISA-4617)

## v0.27.8

### Changes a project may need to act on

- **`rm` finishes interrupted removals:** `rm` gives back the slot, service copies and dev server of a worktree already gone, and restores files its own cut-off removal had deleted, then goes on without `--force`; an edit or a new file still makes it refuse. A project does nothing. (RISA-4610)
- **`rm` checks hidden files:** `rm`'s checks now see files that git's config hides. A project does nothing. (RISA-4610)

### Other changes

- **Timed-out launches keep live planners:** when a launch is killed at its limit, the dispatcher looks for a session in the worktree and adopts it, removing the worktree only when none is there; a late adoption clears the failed launch's count. (RISA-4610)
- **Cut-off removals are resumed:** a later tick resumes a removal cut off part way, which has a longer limit and counts as no planner meanwhile; the dispatcher runs `rm` for a worktree already gone before clearing the record. (RISA-4610)
- **Session and removal records:** a start no longer clears the earlier session's end, only a failed launch's record names no pid, and an undone start is marked as being removed only once `rm`'s checks pass. (RISA-4610)

## v0.27.7

### Changes a project may need to act on

- **Codex reviews every PR, as a setting per type:** `risa pr` now asks Codex on topic waves too, beside their own code review, and `land` waits for its clean verdict on them. `codexReview.topic`, `.fixTopic` and `.hotfix` (`true` or `false`, all on by default) turn a type off, in the project's config or in `~/.risa/machine.json`; the project's value wins. A type turned off lands on the code skeptic's go, with no `--no-review`. A topic wave with Codex out of credits or with no environment lands on its code review alone. A project whose repo Codex doesn't review sets `"codexReview": { "topic": false }`, or its topic waves wait for a verdict that never comes; any other does nothing. Set the key only once every project on the machine pins a release that reads it. (RISA-4567)

## v0.27.6

### Changes a project may need to act on

- **One report per outage, and an ask for what stays down:** the leader's watchdog keeps one incident for the machine (`~/.risa/incident.json`): a reboot, a tick gap, a down hub or a down dispatcher opens it; when everything is back one report names what went down and came back; past `RISA_STILL_DOWN_MIN` (15) minutes with something still down, one ask. While it is open, recover's own reports are quiet, and a recover whose only failure is its down dispatcher stays quiet too. Projects pick up the machine sweep's jobs and the incident only once their first working repo runs this release. A project does nothing, or sets `RISA_STILL_DOWN_MIN`. (RISA-4351)

## v0.27.5

### Changes a project may need to act on

- **Fast start runs one Node on nvm's Node 24:** `bin/risa` now execs `launch.ts --exec` when the PATH's node is nvm's 24+, read from its folder with no process started. The launch runs the plan itself and the front door (`cli.ts`) in its own process, so a `risa` line boots one Node before its command where it booted two, with no temp files. Any other node keeps the plan-on-stdout path and its old-Node retry. A process line of the fast start now reads as its `risa` command, and the fast start hands its plan SIGPIPE at its default. A project does nothing. (RISA-4449)
- **`unblock` lifts more waiting items:** `unblock` now lifts an item waiting on an answered ask or a done message, and the store-to-asks pair counts `unblock`'s ask and message readers. A project does nothing. (RISA-4348)
- **`rotate --self` finds resumed sessions:** `rotate --self` finds a session claude resumed under a new pid by its sessionId. A project does nothing. (RISA-4166, RISA-4220)
- **`session.sh` and `rotate-into` launch handling:** `session.sh` drops a brief only after its launch succeeds, and `rotate-into` makes no `.rotating` copy. A project does nothing. (RISA-4104, RISA-4103)
- **The leader's watchdog sweeps every working project's job:** the sweep reads `configIn` and `launcherGone`, says why a repo can't lead, checks every job file, and runs after the recover. The dispatch -> config pair is raised for the sweep's imports. A project does nothing. (RISA-4350)

### Other changes

- **Runner agents rows:** the runner's agents rows are keyed by filter too, and a zombie Codex driver is read as gone. (RISA-4090, RISA-4091)
- **Test Postgres start:** the test Postgres starts under an installed locale, and a failed start names the log's FATAL line. (RISA-4353)

## v0.27.4

### Changes a project may need to act on

- **rm keeps a parked topic's branch:** `rm` no longer deletes the `prd/` branch of a landed topic it parks with only triaged follow-ups or blocked items left. The dispatcher's landed guard reads the landing on that branch, so the row used to read as planned work and was started every tick. A project does nothing. (RISA-4141)
- **recover reopens the dispatcher whatever service failed:** `recover` now reopens the dispatcher regardless of which service failed. A project does nothing. (RISA-4349)
- **Recovery agent's hold reads one gate:** the recovery agent's hold reads a single gate, and its header names that gate. A project does nothing. (RISA-4349)
- **Hung or dropped hub queries are HubDown:** the postgres hub's query, exec and tx wrap a lost connection in HubDown "dropped the connection". A call running past `RISA_HUB_QUERY_SECS` (default 60, the driver's `query_timeout`) becomes HubDown "took over N s". `withRetry` retries both. A project sets `RISA_HUB_QUERY_SECS` to change the 60 s limit, or does nothing to keep the default. (RISA-4349)

### Other changes

- **Dispatcher rides out hub errors:** the dispatcher's loop now continues through a hub error. (RISA-4349)
- **Dispatcher restarts are capped:** the watchdog caps dispatcher restarts at three an hour, then asks. A capped tick keeps its ask while the dispatcher is live, so the ask is filed once and read. (RISA-4350)
- **Unseen sessions are found on disk:** a session that ended unseen is found on disk and set aside, and a file written after a set-aside is sent as unseen the same round. (RISA-4303)
- **Hub turn publisher drafts and folder reads:** drafts get their own attempt, a restart clear and a tolerant read. Folder reads skip new files and fail per project. (RISA-4387)
- **Hub turn publisher, settled projects:** settled projects finish their sources, and a live Codex session takes over the old draft's clear. (RISA-4370, RISA-4371)
- **Old hubs' draft clears and row times:** an old hub's refused draft clear counts as done, and the rows' time is the start of their second. The fleet to store pair counts the publisher's HubOld import. (RISA-4401, RISA-4402)

## v0.27.3

### Changes a project may need to act on

- **Codex sandbox writes more folders and reports a denial:** A project does nothing. A Codex sandbox now gets the worktree's gitdir as a root of its own, because Codex 0.177.4 keeps a writable root's resolved gitdir read-only even under a writable .git, so a slice in a worktree couldn't take `.git/worktrees/<wt>/index.lock`. A workspace-write run also gets the inbox-store clones and the test-worker registry beside the outbox (`homeFolders`), but never the releases or machine config. The driver files the first sandbox denial of a run with `risa report`, because such a session's turns end "completed" while carry-on wakes keep its log fresh. (RISA-4381)

## v0.27.2

### Other changes

- **Failed scan keeps its sessions:** A failed scan no longer loses any session, and a gone Codex session is set aside before any hub call. The hub doc's turn publisher section now describes this. (RISA-4304, RISA-4307)
- **Tender round drives the publisher:** The tender's round now drives the turn publisher and survives the publisher's failure. (RISA-4232)
- **Torn turns line is logged:** A torn turns line now leaves a trace in the Codex driver's log. (RISA-4291)
- **One run derivation for Claude sessions:** `claudeRunOf` is now the single run derivation for a Claude session, serving both presence and the turn log. (RISA-4235)

## v0.27.1

### Other changes

- **Codex sessions start again:** Every Codex session failed to start because codex 0.177.4 takes `--dangerously-bypass-hook-trust` only before the subcommand and exits 2 when it comes after `app-server`. The driver now spawns `codex --dangerously-bypass-hook-trust app-server <hookArgs>`, and `-c` stays app-server's own. The fake app-server used in tests now refuses a global option after the subcommand as codex does, its late-flag check is typed, and the driver test asserts the spawned argv in order (RISA-4354)

## v0.27.0

### Changes a project may need to act on

- **Mail comes only by the sweep's post:** the PostToolUse hook no longer delivers mail and the prompts no longer keep a `risa messages --wait` running; a session started under an older release takes no posted mail until it is reopened or rotated, so rotate the live ones after installing (RISA-4250, RISA-4251)
- **HubReader gained session_records and jobs:** the typed reader (types/hub-read.d.mts) has two new functions over the new views `fleet_read.session_records` (every session record on each machine, live, rotating or ended: role, model, ended, the record without its command and with its pending claim) and `fleet_read.jobs` (every job record: state, started, owner, label, the record without its log), `db/migrations/024-fleet-read-records.sql`, so a project's own fake HubReader adds both; real readers need nothing once the hub is migrated (`risa db migrate`) (RISA-1533)
- **Skeptic records move to the hub (breaking):** a hub-backed project keeps its skeptic records on the hub; after `risa db migrate`, run `risa skeptic move` once on each machine with work held (a clashing id is renumbered and printed; the folder becomes `.skeptic.moved`); until then skeptic reads there refuse, landings' checks included (RISA-1528)
- **Session requests and the fleet brief are on the hub:** a hub-backed project files session requests as hub rows and keeps the fleet brief as a `fleet-brief` record; once no request is open, `rm -r .loops/.requests` by hand (RISA-1532, RISA-1531)
- **hub.md:** a new `## Records` heading (the records on the hub and the skeptic move)
- **HubReader gained session_drafts:** the typed reader (types/hub-read.d.mts) has a new function over the new view `fleet_read.session_drafts` (a Codex session's reply so far, one row per session, gone once the finished turn is in `session_turns`; `db/migrations/027-session-drafts.sql`, written through `turns.draft`, which notifies channel `drafts` with the project), so a project's own fake HubReader adds session_drafts(); real readers need nothing once the hub is migrated (`risa db migrate`) (RISA-4208)

### Other changes

- Mail reaches a session directly: the pickup posts a live Claude session's message to its inbox socket (background sessions now accept posted messages), and a Codex driver steers or starts a turn with it; the PostToolUse hook and `--wait` stay the fallback, and a failed hand-over releases its claim (RISA-4086)
- The landing journal reads the store's marker strictly: no marker is the folder journal, a marker that can't be read or parsed stops the landing (JournalDown) instead of quietly writing `.landing/`; the drain and `finish` build the journal inside their JournalDown catch; the journal's record-file helpers leave the CLI module, `landingArgs` refuses through `textArg`, and the drain test is split (RISA-4200, RISA-4201, RISA-4202, RISA-4187, RISA-4181, RISA-4195)

## v0.26.3

### Changes a project may need to act on

- **HubReader gained session_turns:** the typed reader (types/hub-read.d.mts) has a new function over the new view `fleet_read.session_turns` (every session turn, kept 30 days, `db/migrations/021-session-turns.sql`), so a project's own fake HubReader adds session_turns(); real readers need nothing once the hub is migrated (`risa db migrate`) (RISA-4085)
- **HubReader gained console_delivery:** the typed reader (types/hub-read.d.mts) has a new function over the new view `fleet_read.console_delivery` (each console send's delivery state, queued, delivered, read or dropped, with its stamps; `db/migrations/022-console-delivery.sql`, which also notifies channel `console` with the project when a console send's stamp changes), so a project's own fake HubReader adds console_delivery(); real readers need nothing once the hub is migrated (`risa db migrate`) (RISA-4085)
- **HubReader gained session_list:** the typed reader (types/hub-read.d.mts) has a new function over the new view `fleet_read.session_list` (one row per live session on each machine: its stable id, run, tool, model, account, context use, store and presence; `db/migrations/023-session-list.sql`; the tender's facts publish notifies channel `sessions` with the machine when one of its sessions is added, changed or removed), so a project's own fake HubReader adds session_list(); real readers need nothing once the hub is migrated (`risa db migrate`) (RISA-4085)

## v0.26.2

### Changes a project may need to act on

- **Foreign `RISA_*_DIR` values give way to this project's:** any `RISA_*_DIR` of the form `<owner>/.loops/.<name>` whose owner is another configured project now takes this repo's `.loops/.<name>`, where before only `RISA_SESSIONS_DIR` was repointed. This fixes a caretook orchestrator started with tribble's `RISA_LANDING_DIR`, where `land` and `land --resume` read and wrote journals in tribble. A followed pin runs without each such variable, and the front door's notices folder reads the corrected env. A project does nothing. (RISA-4213)
- **Fleet-acting commands refuse a real checkout under a test run:** under a test run (`VITEST` or `RISA_TEST_HOME`), `down`, `recover`, `dispatch` and the watchdog refuse a main checkout outside the run's temp folder (`RISA_TEST_TEMP`), so a stray test fails loudly. The check applies to `down.sh` and `recover.sh` (not `--dry-run`) through `refuse_live_under_test`, and to `dispatch` and the watchdog (not `--dry-run`) through `liveMainRefusal`. For `dispatch` the refusal is then narrowed to `stop`, `restart` and `start`, and it is kept for `--dry-run` beside `--stop` or `--restart`. A project does nothing outside a test run. (RISA-4205)

### Other changes

- **Test guard for the checkout's own config:** under the tests, `configPath` throws when a call given an env with no `RISA_CONFIG` would fall back to the checkout's own `risa.json`. The guard covers the test process only, not its children, through a global the test setup sets (`TEST_TOOL_ROOT_KEY`), named by its registry name with no crossing import. `lander-state.test.mjs` now reads the fixture's config instead of the checkout's. (RISA-4206)
- **Tender wake no longer fires early:** the tender's wake re-reads its floor when the timer fires, never a ms early. (slice 211, RISA-4194)
- **Rotate stub writes `rotate.code` whole:** the stub writes it to a temp file and then `mv`s it, so no reader sees it empty. (slice 212, RISA-4211)

## v0.26.1

### Changes a project may need to act on

- **The landing journal moves onto the hub:** a project whose store serves claims from the hub keeps its landing journal there (per machine), no longer in `.landing/`; finish any cut-off landing (`risa land --resume <branch>`) before taking this release, since one left in `.landing/` is no longer read. A journal that can't be read stops a landing and makes every reader wait. (RISA-1589)

## v0.26.0

### Other changes

- **Codex resume through the runner:** A Codex session resumes through the runner. Input goes to a live driver, and a dead session gets a new driver that resumes the thread. The choice between input and a new driver is made by liveState, and an input leaves reopened and command as they are. (RISA-4084)
- **Reopened Codex session resumes its thread:** A reopened Codex session resumes its thread, live or dead. A fix also covers the reopen types and the child start. (RISA-4084)
- **Idle Codex thread wakes:** An idle Codex thread wakes on mail or a timer. The long-run preface drops the turn rule. The driver's mailbox import raises sessions -> asks to 16. (RISA-4084)
- **Codex on app-server documented:** The docs now describe Codex sessions running on app-server: resume, rotate and wake. (RISA-4084)

## v0.25.2

### Changes a project may need to act on

- **Codex runner launches and stops through the driver:** the headless Codex launch writes the driver's spec beside the session's log (`.headless/<name>.codex.spec.json`) and starts `codex-driver.ts` detached. The record's pid is now the driver's and its sessionId the thread's. Stop asks the driver on its socket and signals the process tree only past a grace or with no socket. `longRun` and `codexSessionId` go. A project does nothing. (RISA-4084)
- **Live context size and limits for Codex sessions:** the driver stores app-server's token usage as the session's size, which the context hooks now read for a Codex session in place of its log. It also writes rate-limit snapshots as the session's usage reading under `codex:<home>`. A project does nothing. (RISA-4084)
- **Reason shown when a Codex stop falls back to the signal:** a Codex stop that fell back to the signal now says why. A project does nothing. (RISA-4084)

### Other changes

- **Driver process holds one Codex thread:** `codex-driver.ts` owns a session's `codex app-server` and thread. It starts or resumes the thread, starts the first turn, writes a state file and the log, and takes input, stop and state on a local control socket. Every request has a deadline. (RISA-4084)
- **Driver fixes:** the driver's control and socket faults are logged, a bad state file is raised, and the hook-trust flag is shared. Its callbacks are typed and its state-read fallback is marked. `CODEX_HOME` is carried in the driver's spec env. (RISA-4084)
- **Runner reads driver files without loading the driver:** `SOCKET_PATH_MAX`, `readDriverState` and the spec and state types move to `codex-driver-files.ts` (node built-ins only), and `codex-driver.ts` re-exports them. The importers of `runner.ts` no longer load the driver's chain. (RISA-4084)
- **App-server JSON-RPC client:** adds a JSON-RPC client for app-server and a fake app-server. Approvals are declined per kind and other server requests get an error reply. The child is typed, and the client exits after stdout drains. A non-JSON stdout line and a stdin error are reported, rejecting what they can be tied to. (RISA-4084)
- **Check waits for the load at most its own expected seconds:** a quick or slice check now waits for the load at most its own expected seconds. (RISA-4087)
- **Stuck check reads the session's own activity:** the stuck check reads a session's own activity since its start, never the clock's reset. (RISA-4122)

## v0.25.1

### Changes a project may need to act on

- **`hotfix --open` refuses while a session is live or starting:** `hotfix --open` now refuses while the hotfix's session is live or starting, and it starts `--alone`. A project that runs `hotfix --open` should expect the refusal in that case. (RISA-4135)

## v0.25.0

### Changes a project may need to act on

- **Every session runs in the background (breaking):** Every Claude session now runs as a background session (`claude --bg`) with bgIsolation none, and the iTerm2/tmux tab path is gone. `risa open` starts or attaches in the background, and requests, starts, hotfix, side agents, recovery, rotation and the release restart launch only in the background. A project calls `open-session.sh` with `<name> [--carry-on]` only. A project pinned to an earlier release can't open background interactive sessions until it takes this release. The machine config's headless list is accepted and ignored, so a project can remove it. (RISA-4083)
- **`--tab` and `--tabs-hung` removed from `run.ts`:** The hung-tab probe and its marker are gone along with both flags, so a project stops passing them. (RISA-4083)
- **`risa coderabbit findings`:** New command that files CodeRabbit's inline comments as fix items, and `stats` counts them. It skips thread replies and takes the last PRs by merge time. It takes `gh` from its entry instead of adding a landing-to-config import. A project runs `risa coderabbit findings` to file them. (RISA-4059)

### Other changes

- **Dispatcher and keep-alive without tabs:** The dispatcher, its restart and the lander start need no terminal. `tick.ts` launches every kind in the background with no tab fallback. The keep-alive and reopen open through the opener, and the push helper goes through `launchHelper`. `helperLine` is removed. The keep-alive reads a kind's live state by its record, never by `--remote-control` in a process's args. A racing start's exit 3 counts as opened. (RISA-4083, RISA-4101)
- **Failed background starts:** A failed Claude background start counts toward MAX_REOPENS and asks past it. A failed background start keeps the rotation's brief, and the dead handoff-wait in `rotate.ts` is removed. (RISA-4112, RISA-4108, RISA-4083)
- **Parked topics aren't restarted:** The dispatcher's landed guard reads triaged items as `rm` does, so a parked topic isn't started again. (RISA-4080, RISA-4081)
- **One runner seam:** `runner.ts` holds every spawn of `claude --bg`, `--bg --resume`, stop and `agents --json`, the attach line, and today's Codex exec launch and process-tree stop, behind `runnerFor(record | cli)`. `headless.ts` keeps the policy and calls it, and reads `machine.ts`'s one kind list instead of a copy. `daemonPid` in `sessions.ts` reads state through the runner. The machinery docs name the seam. (RISA-4083)

## v0.24.1

### Other changes

- **Slot claim reads the budget once:** A slot claim now reads the budget once, under the lock, instead of before the claim and again under it. The reading probes only the slices' own records and the sessions whose heartbeat counts (a slice's own, or a subagent's in a slice), and skips the heartbeat folders of ended sessions (`readHeartbeats` has a new `sessions` option). Before, each reading probed every session record of every repo and parsed every heartbeat. (RISA-4066)
- **Quiet lease runs take turns:** Concurrent quiet lease runs now take turns, and a quiet hold stands with a queue ahead. (RISA-4067, RISA-4068)
- **Quiet lease run holds new checks later:** A quiet lease run now holds new check takes off only once the load nears its bound, and while it runs. (RISA-4073, RISA-2611)
- **check-plan registry cases run in sequence:** check-plan's two registry `--plan` cases now run one after the other, so the door's `node_modules` copy lives until its run ends. (RISA-3828)

## v0.24.0

### Changes a project may need to act on

- **New `risa coderabbit timing` command:** CodeRabbit reviews now finish after the merge, and `risa coderabbit timing` says when. A project can run `risa coderabbit timing` to see it. (RISA-4058)
- **`messages --stop` and `--orphans` scope:** `messages --stop` finds its own waits by CLAUDE_PID, and `--orphans` stops only a gone session's wait. A project that calls `messages --stop` or `--orphans` should expect only those waits to be stopped. (RISA-4069)
- **`risa lease run --quiet`:** The new flag holds new check takes off and waits for a quiet machine, with a ceiling. A project can pass `--quiet` to `risa lease run`. (RISA-4065)
- **Slice start no longer waits on a busy load:** A slice start names a busy load and waits for none. A project that wants a bounded wait sets `RISA_SLICE_LOAD_WAIT`. (RISA-4052)
- **`risa orchestrator start` output:** It now prints only the slices still to run. A project that reads this output should expect the shorter list. (RISA-4041)
- **`risa tidy` list:** The list returns in seconds. The walk stops at the first young entry, skips folders a live session holds, and reads at most `TMP_WALK_ENTRIES` entries a list, so folders past the bound stay unchecked. A folder past its own bound (`TMP_FOLDER_ENTRIES`) is aged by its top-level entries, and `--yes` reads it whole before removing it. Temp-folder liveness shares the list's daemon read. A project that runs `risa tidy` should expect these results. (RISA-4038)
- **Check-lease queue order and waiter line:** The queue goes shortest expected first up to a 600 s age bound, and the waiter's line names its place. An equal rank goes by the full queue keys, keeping arrival order within a second. A project that reads the waiter's line should expect the place. (RISA-4040)
- **`risa job` help names `--codex-drain`:** The help now names tick's `--codex-drain`. A project does nothing. (RISA-3989)
- **`new.sh` refuses an unknown CLI:** `new.sh` refuses a slice whose CLI can't be known instead of judging it by Claude's drain. `job tick` now takes the tick's Codex drain, and unknown CLIs are said or refused. A project whose slice has no knowable CLI must set one. (RISA-3989)
- **Inbox store modules:** The loops/ importers load the inbox store's read and write modules, the `inbox-store.mjs` door is deleted, and the store CLI runs from `inbox-store-write.ts`. A project that imports `inbox-store.mjs` or runs the store CLI from it should switch to the read and write modules or `inbox-store-write.ts`. (RISA-3918)

### Other changes

- **Codex orchestrators and planners:** Orchestrator and topic-planner roles are added, and the dispatcher starts them headless on Codex. They reopen and rotate afresh, and the prompts gain a Codex section. (RISA-3989)
- **Codex limits and usage readings:** Codex's 5-hour and weekly limits are read and written as a usage reading. Codex readings are judged apart from Claude's and written by the context hook. An account swap never counts a Codex run as on the old Claude account. (RISA-3991, RISA-3989)
- **Drain judged by each session's CLI:** Slice worktrees, agent jobs, starts and limit resumes are judged by their CLI's drain. A resume judges a stalled session by its record's cli. A lone urgent hotfix is judged by Claude's drain. (RISA-3989, RISA-3991)
- **Lander accepts Codex-slice machines:** The lander accepts a Codex-slice machine. (RISA-4015)
- **Failed Codex start handling:** A failed Codex start counts as a death, asks at the limit and tells its orderer once. (RISA-4035)
- **Codex planner brief and rotation model:** A Codex planner's brief survives a failed rotation start. A Codex rotation names a model only when the role or record does. (RISA-4043, RISA-4044)
- **Loud headless reopen failure:** A failed headless reopen with no tab fallback fails loudly, its record kept. (RISA-4042)
- **Long ask explanations:** A long ask explanation ends the reply and asks in words. (RISA-4049)
- **Review carry-over past test fixes:** A clean Codex review and a code skeptic's go carry past a fix to the reviewed diff's own test files, named in the line. The carry holds only over the branch's own commits, never past a merge that could drop the trunk's change, and its refusal joins the reason only when a test file changed. (RISA-4051, RISA-4056)
- **Digest fixes:** The digest keeps How to run's other subsections between slices, and a numbered Slice cell's landed row counts as merged. (RISA-4041)
- **Faster slice start:** A slice start reads its fields, rerun model, CLI, drain and headless switch in one node start, refreshing its slot claim only near its bound. (RISA-4060)

## v0.23.0

### Changes a project may need to act on

- **Orchestrator start digest:** `risa orchestrator start <topic>` now runs a start digest, and the orchestrator starts from it. The digest counts a job by `inCheckout` against `<main>/.loops/<topic>`, throws 'not in a git repo' outside a repo, and prints the miss and summary lines. The start bullet keeps the plan and PRD paths, and its preferences clause is gated. A project runs `risa orchestrator start <topic>` in place of its old start step. (RISA-2214, RISA-4021)
- **Tender tool list from machine.json:** the tender's tool list now comes from `sessions.tenderTools` in machine.json. A project sets `sessions.tenderTools` in machine.json. The docs give the spike's measured saving and a recommended value. (RISA-2215, RISA-2214)
- **Sonnet defaults for side agents and the fleet brief:** a side agent now defaults to Sonnet, while the planner, skeptic and review roles keep Opus. The fleet brief is written on Sonnet. The backlog prompt and recovery doc name the job agent's Sonnet default. A project passes `--model opus` to the job agent when it wants Opus. (RISA-2116, RISA-2115)
- **Cost report and context watch cover Codex:** the cost report counts Codex runs and prices OpenAI's GPT models, with prices matching exactly. Codex rows take topicFolders' name and branch rule. The context watch sizes Codex runs by their logs. A project does nothing. (RISA-3749, RISA-3750)
- **Load wait is named:** a check whose load read under the limit as it started runs its tests without a load wait, and a wait names what it waited on. A project does nothing. (RISA-2714)

### Other changes

- **Headless Codex sessions:** Codex sessions can launch headless, with stop and liveness handling. Every Codex one-shot run gets Risa's hooks (kill guard, heartbeat, context watch). Hooks go only through the run's `-c` table and leave no file in a job's jobs folder. A failed Codex launch stops its run's tree and group, and says when it can't. (RISA-3749, RISA-3750)
- **Slice builders on Codex:** slice builders can run on Codex through the slice role. (RISA-3749)
- **Codex log reader:** it reads the session id, folder, model, size and turns from a Codex log, and finds logs under `CODEX_HOME`. Finds fail loudly: only a missing folder or log falls back, a bad `since` throws, and a stray file is skipped. `readCodexLog` is dropped, and the catches say why they fall back. (RISA-3749)
- **Test-times verdict and refresh:** a run faster than the table is compared as run, so an all-round speedup no longer reads as growth. A refresh merges a faster run as run, so a real speedup lowers the table. (RISA-3999, RISA-4008, RISA-4004)
- **Shared compile cache in CI:** CI's test shards share one Node compile cache, which the tests' setup keeps. (RISA-3997)
- **Faster inbox add:** it reads each ref, fetch and blob once, and the pickup takes the pushed commit. (RISA-3996)
- **Check variables kept from test children:** a running check's file list, steps and gate variables no longer reach any test's children. (RISA-3969)
- **TypeScript conversion of the fleet, dispatch, job, message and ask modules:** the dispatch leaves, load gate, wave-min, dispatch-pick, job tick and watch rules, job, job-agent, fleet, fleet-digest, home, fleet-asks, fleet-claims and peers, plus asks, notices, messages, envelope, outbox, message-pickup, skeptics, signal and report, move to `.ts`. Importers' specifiers and named paths follow. A `.ts` route file's process line matches its `.mjs` twin. (RISA-3784, RISA-3783)
- **Strict TypeScript for the backlog store modules:** lock, origin, amend, unblock, the inbox modules, backlog-queue, backlog-to-hub, backlog-confirm, backlog-frozen, backlog-move, plans-move, plan-sync, backlog-rows, backlog-home, plan-home, prefs-home, landing-home, prefs and memory become strict `.ts`. (RISA-3945, RISA-3917)

## v0.22.2

### Changes a project may need to act on

- **`risa machine show` masks passwords:** it masks the hub password, including one holding spaces or URL punctuation, answers `show --help` and runs from the release asked; a session can't print `~/.risa/machine.json` whole, and the guard on that file is tightened. A project does nothing. (RISA-3937)
- **Lanes and budget follow the user's order:** the backlog prompt leaves an account's lanes and budget to the user's order, with sessions proposing, and the fleet budget line names the order's entry in `--why`. A project does nothing. (RISA-2587)
- **`rm` suggestion corrected:** run from a topic's own session, `rm` no longer suggests the `--force` it refuses. A project does nothing. (RISA-2655)
- **`risa card` reads more Later lines:** it reads a line's `(row, note):` prefix after the colon and a `;` inside parentheses, and a rerun after a part was filed by hand exits clean. A project does nothing. (RISA-2619, RISA-2692)
- **`message --sent` watcher blame:** it blames a stopped watcher only for a project whose home is this machine. A project does nothing. (RISA-2595)
- **Stuck tenders are reported:** the dispatcher reports a tender stuck on a permission prompt or dialog. A project does nothing. (RISA-2530)
- **Loaded slice checks keep changed tests:** a loaded slice check keeps every test file the slice changed, and says when those files alone pass the fit. A project does nothing. (RISA-3932)
- **`risa sync` names broken imports:** it names every import the merge left pointing at a file the trunk renamed or removed. A project does nothing. (RISA-3944)
- **Load gate logs more at a wait's end:** it logs the 1- and 5-minute loads and its rising polls, and `check-times` reads them. A project does nothing. (RISA-3935)

### Other changes

- **Sessions, landing and install tooling in TypeScript:** the session, coordinator, captain, heartbeat, context, headless, landing, review, release-cycle and install modules, among others, move to `.ts`, with their importers and shell starts; `bye` matches both `context.mjs` (a session on an older release) and `context.ts`. (RISA-3782)
- **Backlog in strict TypeScript:** the backlog's store, commands, filing and inbox store move to strict TypeScript modules, with `backlog.mjs` and `inbox-store.mjs` remaining as doors to them. (RISA-3903, RISA-3904, RISA-3933)
- **Relative paths in plans:** a relative path is tried against every earlier repo path's folder, newest first. (RISA-2641)
- **Code-go gate retries Codex:** the no-review gate asks Codex again once per tip before it refuses. (RISA-3943)

## v0.22.1

### Other changes

- **`risa upgrade` runs the project's install in its worktree:** after the pin, a new `setup` step runs the config's `commands.install` in the `hotfix/risa-pin-<version>` worktree (as a slice worktree's start does), so gitignored setup it makes (a `.risa-types` link) is there for `hooks.postUpgrade` and the landing's check; a failure there is `upgrade=failed step=setup` and rolls back. The `message` step never sends to the project's own mailbox. (RISA-3914, RISA-3905)

## v0.22.0

### Changes a project may need to act on

- **HubReader gained session_tails:** the typed reader (types/hub-read.d.mts) has a new function over the new view `fleet_read.session_tails` (a live session's last turns, `db/migrations/019-session-tails.sql`), so a project's own fake HubReader adds session_tails(); real readers need nothing once the hub is migrated (`risa db migrate`) (RISA-2935)

### Other changes

- **A generic coordinator doc:** the new role doc `coordinator.md` (`risa doc coordinator`, which failed before for want of it) has _What it is_, _Starting it_ and _Its limits_ (the last); a project's `roles.coordinator.additions` now merges into it (RISA-2111)
- **A handbook for outside-tool prototypes:** the new role doc `prototype.md` (`risa doc prototype`) has _The opening prompt_ and _The freeze prompt_, to paste into a tool such as Codex, and _The hand-off_, what the backlog session does with the frozen prototype (RISA-3775)
- **`risa prototype <name>`:** one command makes (or reuses) the review worktree `.loops/review-<name>` on `review/<name>` and prints the opening prompt filled in (RISA-3776)
- **A sample Codex permission profile:** `prototype.md` has a new section, _The Codex permission profile_: a sample for `~/.codex/prototype.config.toml` that lets a project's checks run, and what the sandbox can't do (RISA-3777)

## v0.21.1

### Changes a project may need to act on

- **HubReader gained console_sends in v0.20.8:** the typed reader (types/hub-read.d.mts) has a new function, so a project's own fake HubReader adds console_sends(); real readers need nothing (RISA-3768)

## v0.21.0

### Changes a project may need to act on

- **Auto memory can be retired:** `risa backlog memory retire` (`--undo` turns it back) turns Claude's auto memory off for the sessions Risa launches in that project, on every machine; a release alone turns nothing off. The backlog and coordinator sessions read the preferences at start, the backlog prompt says when entries remain to move, and `risa prompt backlog --guide memory` says where each goes. A project moves its entries, with the preferences in its private store first (RISA-1957)

### Other changes

- **A slice waits on a long check in the background:** the loop doc's _Loop rules_ and the slice prompt have a check still running after its first foreground step waited on once with a background `job wait` (RISA-3675)
- **The docs name the store's preferences command:** where the preferences live in the private store, the docs name `risa backlog prefs` (`show`, `pull`, `save`) (RISA-1909)

## v0.20.10

### Changes a project may need to act on

- **The flavor CLI moves:** a project that runs it starts `prompts/flavor-line.ts`. The persona line moves there too and the skeptics' brief builders move to `asks/skeptic-briefs.ts`, so `flavor.mjs` and `asks/skeptics.mjs`, which projects reach from `node_modules`, import no `.ts` again (RISA-3590)

### Other changes

- **More prompts and briefs in Markdown:** the words of the lander's wake, exception and review briefs, the helper's and job agent's prompts, the changelog draft's prompt, the ship, pin-bump and fleet briefs and the carry-on message move to Markdown. `backlog unblock` now reads `fleetOf` from `peers.mjs`, so no `node_modules` start reaches `prompt-text.ts` (RISA-3573)
- **Review briefs and shared lines in Markdown:** the code-review brief, the skeptics' briefs, the persona line, the commit-subject end and the no-tab lines move to Markdown (RISA-3545)
- **Asks code under `loops/asks/`:** report, the asks store, asks, the messages modules, the small asks modules, notices and skeptics move there, and the watcher starts the moved pickup from `loops/` (RISA-3486)
- **Narrower ask-format holder scan:** it reads only files in `loops/prompts` (RISA-3590)
- **Type hook for `.ts` starts:** the docs now say that a `.ts` start under `node_modules` preloads the type hook (RISA-3573)

## v0.20.9

### Changes a project may need to act on

- **Failed prompts stop cleanly:** A faulty shared rule no longer hangs the prompt command, a prompt missing a shared rule never reaches stdout, and a shared rule that fails inside a substitution makes the command exit 1. A project does nothing. (RISA-2659)
- **No partial prompts on a full disk:** A prompt cut short by a full disk now prints nothing and exits 1. A project does nothing. (RISA-3563, RISA-3555, RISA-3559)
- **Fragments mode removed:** The unused fragments mode is gone. A project does nothing. (RISA-3563)
- **Shorter backlog prompt:** The backlog prompt now writes each repeated line once. A project does nothing. (RISA-2659)
- **Signals during a wait:** The dispatcher never signals a reader's pickup pass, and a wait ended by a signal now says so and loses no mail. A project does nothing. (RISA-3506)
- **Unread hand-offs in `risa watch`:** `risa watch` keeps showing a merged slice's unread new hand-off. A project does nothing. (RISA-3537)
- **More forms read in slice briefs:** A slice brief now reads a User stories line with no colon and worded slice ranges. A project does nothing. (RISA-2835)

### Other changes

- **Prompts in Markdown:** The words of the prompts and the backlog guide move to Markdown, filled by a small tool. (RISA-2659)
- **Shared rules written once:** Rules copied between prompts, and those `shared.sh` still worded, are now fragments of `shared.md`. Other repeated prompt rules and choices are also made once, with one check for a topic's PRD. (RISA-2659)
- **Old shared prompt names removed:** The old shared prompt names are gone. (RISA-3563)
- **Prompt words count as code:** A change to a prompt's words runs its tests, unlike other Markdown, and the landing's readers also treat those words as code. (RISA-2659, RISA-3563)
- **Markdown code check moved:** The rule for which Markdown is code now stands in `package-diff.mjs`, which a project runs from `node_modules`. `landed.mjs` no longer loads the check plan, so a copy of it without `ci/` runs. (RISA-3563)
- **Faster shared rules:** `shared.sh` now gets its named rules from one node call instead of one call each. (RISA-2659)
- **Mailbox pickups after a checkout moves:** One mailbox file that Postgres refuses no longer stops a moved checkout's pickups. The job modules also stand alone again, with a wait's message cut in `job-watch.ts`. (RISA-3546)

## v0.20.8

### Changes a project may need to act on

- **A checkout's mail can live on the hub:** `risa messages --move` (`--dry-run` counts) moves a checkout's open messages to the hub, where its mailboxes are from then on. A project runs it once in each checkout, after `risa db migrate` and once its sessions and dispatcher run this release; until then mail stays in files. (RISA-1525)

## v0.20.7

### Changes a project may need to act on

- **`rm` and `end` record a dropped session:** `rm` and `end` now record `ended` on a slice whose session the daemon already dropped. A project does nothing. (RISA-3500)

### Other changes

- **Fewer daemon reads in a pass over the records:** one daemon read now serves a whole pass, where a dead headless record used to ask for its own fresh `claude agents --json`. `coordinator --notes` went from 248 calls in 4 min 9 s to 2 calls in 8 s. A row whose pid goes after the pass's read still asks again. (RISA-3500)
- **Hub holds a mailbox's state:** the hub now holds a mailbox's state, slice 1 of direct messaging. (RISA-1525)

## v0.20.6

### Changes a project may need to act on

- **Empty Check files now fail the slice check:** a Check file that holds no test fails the slice check, and the failure names the file. A project adds a test to any Check file that holds none. (RISA-3471)
- **Empty held follow-on can be closed:** an empty held follow-on can be closed with flags=done. A project uses flags=done to close one. (RISA-3485)
- **Swallowed failures are now reported or marked:** the dispatcher's tick says what it couldn't read. The hub drill, the setup, the nightly dump, the password rotation, the db commands and cutover report their swallowed failures. The outage notice, status trim and two small commands report or mark their catches. A project does nothing. (RISA-3432)

### Other changes

- **Full wait for defaulting questions:** a defaulting question gives its full wait from when the user is first told. (RISA-3479)

## v0.20.5

### Changes a project may need to act on

- **Every send goes through the hub:** `risa message` no longer files a same-machine send straight into a mailbox or queues one in the inbox store's git queue; each is a signed envelope through the outbox, its line now `sent to <project> over the hub (home: …)` (was `through the inbox store`). A console reply and `--sent` no longer refuse before a messages cutover. A project with no inbox store keeps sending, but its own pickup never reads the hub, so it receives nothing. A project does nothing. (RISA-2397)
- **New command `risa message --thread <id>`:** prints the whole conversation holding a mailbox id or a hub id, from the hub, oldest first (time, sender's project and session, recipient, reply-to, text), naming a first message no longer on the hub; the hub down exits non-zero. A project does nothing. (RISA-2398)

## v0.20.4

### Changes a project may need to act on

- **Hub mail kept 90 days:** the hub deletes a taken message 90 days after its taking, a dropped one 90 days after its drop and a console one 90 days after its sending (was 7); untaken mail stays of any age. Each client prunes at its own pickup, so the longer keep holds once every project on the hub pins this release. A project does nothing. (RISA-2398)
- **`risa db cutover messages` removed:** messages travel on the hub only, so `risa db cutover messages` and its `--back` exit 2 as an unknown kind, naming the kinds left (claims, digests, machines, answers); `risa db clear messages` still removes a store's leftover `*.messages.json` files. A project does nothing. (RISA-2397)

## v0.20.3

### Changes a project may need to act on

- **New keys `hooks.install`, `hooks.postUpgrade` and `pin.package` (opt-in):** `risa install` now runs each machine project's `hooks.install` last, on every run without `--no-link` (the link moved, left or busy alike), in the project's main checkout with `RISA_*` and `CLAUDE*` unset and `RISA_INSTALL_VERSION` set. Each step prints a `hook=<project>` line, and a failed or timed-out step (10 minutes, its whole process group stopped) only warns: install's exit code is unchanged. `hooks.postUpgrade` and `pin.package` are accepted but read by nothing yet. A project does nothing; set a key only once every project on the machine pins a release that reads it. (RISA-1801)
- **New machine key `install` (opt-in):** a list of commands in `~/.risa/machine.json` that `risa install` runs from the home folder after the projects' `hooks.install` steps, with the same env, lines and warn-only failures. A project does nothing; set it only once every project on the machine pins a release that reads it. (RISA-1801)
- **New command `risa pin <version>`:** moves `risaVersion` to the release's tag, and with `pin.package` set points that `package.json` dependency at the tag's commit (`github:<owner>/<repo>#<sha>`) and runs `pnpm install`. It refuses (exit 2), putting the files back, when the tag is missing, git can't read the tags, or the lockfile changes beyond Risa's own entries. A project may use it for its next pin bump instead of editing the files by hand. (RISA-1673)
- **New command `risa upgrade <version>`:** in a project, installs the release, pins it in a `hotfix/risa-pin-<version>` worktree (`risa pin`), runs the project's `hooks.postUpgrade` there (with no `RISA_*` or `CLAUDE*` in its env), commits `build(tooling): pin Risa to v<version>`, lands it with `risa land --local` and messages the peers. A failed step prints `upgrade=failed step=<name>` (exit 1); a dirty trunk, one behind origin, or an existing branch or folder refuses (exit 2). The pin-bump session's brief now runs it when the changelog names no change to make by hand. (RISA-1676, RISA-1675)
- **A missing pinned release installs itself:** a `risa` command in a project whose pinned release isn't installed now runs `risa install <x> --no-link` and goes on in that release, instead of refusing; a failed install exits 2 with the `risa install <x>` line as before. Installs clone into a temporary folder renamed into place, so two at once leave one intact release. A project does nothing. (RISA-1538)
- **A failed `risa upgrade` rolls back:** a step failing before `land` removes the worktree and branch the run made, moves the `risa` link back to the release it ran before (through install's busy check: a busy machine is retried every minute for up to 30 minutes, then left with a `rollback=left` line) and reinstalls autostart from it, then files a `risa report` naming the step and exits 1. The dispatcher follows the link back itself. A failure after `land` (the peer message) rolls nothing back and only reports. A project does nothing. (RISA-1677)

## v0.20.2

### Changes a project may need to act on

- **Hot-file exclusions:** add-only shared lists (tsconfig.json, ci/test-times.json, the lint and silent-catch lists and the context pairs) are never hot, and a project adds its own with the `hot.never` config key. `prd list --json` and `prd set hot=` apply the project's `hot.never` too. A project sets `hot.never` to list any further files that should never count as hot. (RISA-3325)
- **`risa land` without CI:** `risa land` needs no `--force` or skeptic when the project has no CI workflow. A project with no CI workflow stops passing `--force`. (RISA-3192)
- **`risa land` retries:** `risa land` retries a transient GitHub failure at the PR merge. A project does nothing. (RISA-2103, RISA-1821)
- **`rm` and `serve --stop`:** both stop a worktree's recorded dev server. A project does nothing. (RISA-3335)
- **Headless status after a daemon restart:** a headless session read after a daemon restart reads as live while the daemon's row names a running pid. A failed read is unknown, not dead. This applies to `status`, `message --to`, `messages --wait` and headless resume. A project does nothing. (RISA-3329)
- **`messages --wait` after a daemon restart:** a live headless slice's `messages --wait` asks the daemon for its pid once the record's pid is gone, instead of stopping as if the session had ended. A record marked ended still stops with `WAIT_ENDED_EXIT`. A project does nothing. (RISA-3321)
- **`messages --wait` stamps:** a wait begun before its session's record exists keys its shown stamps on that record once it is read, so it wakes on mail another reader stamped. A project does nothing. (RISA-3185)
- **Hand-off reads:** a hand-off a `--wait` raised reads as handoff until `--handoff` reads it, so a redo's hand-off isn't swallowed. A project does nothing. (RISA-3316)
- **Self-ended orchestrators:** `risa end` from a session's own record marks it selfEnded, and the dispatcher neither reopens nor counts a self-ended standing orchestrator until its waiting ids, hot-file holders or waited items change. The snapshot is the end's recorded waiting ids and is keyed to that end, so a reopened orchestrator's next self-end takes its own. A project does nothing. (RISA-3188, RISA-3174, RISA-3324)
- **Unreadable selfEndItems:** an unreadable selfEndItems now warns instead of being silently caught. A project does nothing. (RISA-3324)
- **Dispatch hold messages:** dispatch names the hot file and topic holding a planned topic back, behind any other block, through one hot-file check. A project does nothing. (RISA-3138)

### Other changes

- **Command scripts move into `loops/commands/`:** the arms checkout code, the inventory and workers views, tidy, recover, down, stack, gc, reclaim, ls, status-extra, new, browser and rm move into `loops/commands/`, with a script path guard. The dispatcher starts tidy in the project's pinned release through `releaseCommand`, using `commands/<name>` or else the flat one an older release holds. (RISA-2670)
- **Slice brief ids:** a slice brief reads its id from the heading, the User stories line or the Status Item column. (RISA-2090, RISA-2219, RISA-2313, RISA-2835, RISA-2892, RISA-3030, RISA-3202, RISA-3256)
- **Code skeptic round 2:** a fix tip past a go takes the code skeptic's round 2. (RISA-3145)
- **Card Later line:** a card's Later line naming a wrapped dashed row files into it, and the topic's own items are no look-alikes. (RISA-3154)

## v0.20.1

### Changes a project may need to act on

- **Service restart waits out launchd's bootout:** `launchctl bootout` returns before launchd lets the job go, and a bootstrap in that window failed with `5: Input/output error`, leaving the service down until someone reran the restart. launchd's unload now waits until `print` no longer finds the job (up to 10 s). Load retries a bootstrap that fails with error 5 (up to 10 s) before it fails loudly. Any other error fails at once, and a missing plist fails before `launchctl` runs. A project does nothing. (RISA-3299, RISA-2018)

## v0.20.0

### Changes a project may need to act on

- **Account lock:** the machine's `accountMode` setting is new. Locked starts open on the machine's default account, and locked lane moves go only to the default account. A project that wants account locking sets the `accountMode` setting. (RISA-3305)
- **`risa bye` ignores the harness's git wrapper:** `risa bye` no longer counts the `sh -c` wrapper Claude Code runs around its own git calls as an open job, so it stops refusing in every project. A wrapper around anything else still counts. A project does nothing. (RISA-3283, RISA-3245)
- **`testDb` value:** `test-db.mjs` and its test moved into `loops/test-support/`. The `testDb` value ran it from either path for a while and now names only `loops/test-support/test-db.mjs`. A project that sets `testDb` points it at `loops/test-support/test-db.mjs`. (RISA-3249, RISA-3265)
- **`prd.sh` removed:** `prd.sh` is gone, along with its test, its map entry and its doc mentions. A project that runs `prd.sh` directly stops doing so. (RISA-1940)
- **Route table's bash kind and `RISA_FRONT_PID` removed:** a project that reads `RISA_FRONT_PID` or relies on the route table's bash kind stops. (RISA-1940)

### Other changes

- **Slice and plan checks follow the front door:** the plan check picks command tests by the front door. The slice check follows the front door too, and its `prd.sh` diff narrowing is gone. A `prd.sh` case-arm change now names every test that runs it in the slice check. (RISA-1940)
- **Cost and prompt code reorganized:** the cost ledger and the standing ledger moved into `loops/cost/`. The slice brief moved into `loops/prompts/`, and the prompt renderer moved there as TypeScript. (RISA-2826, RISA-2647)
- **Test support moved:** `test-hub.ts` moved into `loops/test-support/`. (RISA-3234)
- **Strict type-checking:** the commands, sessions and test-support contexts, plus bye, activity, slice-session, tend and watch, now type-check strict. (RISA-3032, RISA-3237)

## v0.19.3

- **The dispatcher and the watchdog job start the front door:** the lander's check, review, land and job steps, the urgent hotfix open and the pickup sync run `loops/cli.ts` instead of `loops/prd.sh`; a newly installed watchdog login job runs `<release>/bin/risa --no-pin watchdog`, and one already installed naming prd.sh is still read (the next `risa install` rewrites it). `risa --no-pin install`, `--root` and `db migrate --db` now work as without the option. Names, flags, output and exit codes are unchanged; a project does nothing. (RISA-2998, RISA-2999, RISA-3189)

## v0.19.2

- **The launcher starts the front door itself:** `bin/risa` runs `loops/cli.ts` for an unknown word and on old Node (exit 1, so it retries under Node 24) instead of `loops/prd.sh`, and takes a leading `--no-pin` to skip the project's pin; land's drift sync, the inbox restart, recovery's dispatcher tab and the inbox start line run it. Names, flags, output and exit codes are unchanged; a project does nothing. (RISA-2997)

## v0.19.1

- **The console's needs-you view:** a new hub read view, `fleet_read.asks_needs_user` (open questions marked as needing the user), and `asks_needs_user()` in `types/hub-read`; it reaches the hub with the release that carries it. A project does nothing. (RISA-2610)

## v0.19.0

### Changes a project may need to act on

- **The time gate never fails a check:** a quick or slice check past its cutoff now only warns, armed or not; the time gate's verdict is `ok`, `warn` or `unjudged`, never `fail`, the check's exit comes from its steps alone, and exit 125 (a time breach) is gone. `measures.<measure>.armed` still loads but no longer turns a breach into a fail. A CI script or tool that acts on a `fail` verdict or on exit 125 reads the `warn` verdict and its `WARN, … past the cutoff` line instead. (RISA-2910)
- **The prompt golden check is gone:** `project-check.mjs` no longer checks a project's golden, and `--write-golden` and `--pin-golden` are unknown arguments (exit 2); the pin bump's brief loses its golden step. `paths.promptGolden` still loads but is ignored, with one stderr line saying so. A project that sets it removes the key (caretook) and may delete its golden file; removing the key from the config shape later will be a breaking change. (RISA-2879)

### Other changes

- **No bash command left in `prd.sh`:** `plan`, `inbox` and `hotfix` run as TypeScript (`loops/sessions/start-arms.ts`, `loops/sessions/hotfix-arm.ts`); names, flags, output and exit codes are unchanged, so a project does nothing. (RISA-2097)

## v0.18.1

### Changes a project may need to act on

- **Opus slices must justify their model:** every Opus slice now carries `Opus because: <test number>: <evidence>` under its fields line, and `check-plan --plan` refuses an unmarked slice or an Opus slice without that line. A project marks every slice in its draft plans and adds the line to each Opus one; running plans are left alone. The plan skeptic judges whether the evidence holds, and any doubt is still Opus, written down. The plan prompt is also kept under its ceiling. (RISA-2894)

### Other changes

- **Clearer slice tests:** test 4 now names a running topic's hot file instead of "hot shared code", and a no-go area fails test 2 only when a slice changes how it works, not when it moves, renames, calls or reads such code. Risa's no-go additions say what changing each one means, `plan.sh` and skeptic item 6 say the same, and the slice-rules budget rises to 2.25 KB.
- **Slice-rules budget format:** the budget is now written in the form the BUDGETS merge reads.

## v0.18.0

- **A new generic role doc, `slice-rules.md`:** its sections `Sonnet's four tests`, `No-go areas`, `Done referees` and `Code checks` (the last section) take a project's additions (`roles.slice-rules.additions`); a `replacement` for it is refused. (RISA-2117)

## v0.17.1

### Changes a project may need to act on

- **Code review findings are required:** `skeptic record --kind code` now takes `--findings <answer file>`, required for `go` and `blockers`. Every finding is kept on the record, checked against the verdict and counted in `skeptic list`; unreadable or near-miss finding lines fail, and a bad verdict is named before a missing `--findings`. A project passes `--findings <answer file>` when recording a code `go` or `blockers`. (RISA-2751)
- **Stricter, fuller code review brief:** a new breach of Global code rule 2 (duplicated logic) or rule 7 (swallowed failure) is now a blocker. The brief carries each plan slice's whole section, asks for a why line and goes to a fresh general-purpose agent. A project does nothing. (RISA-2751)
- **`land` checks the code review before CI:** `land` reads the code gate again on its synced tip and refuses a `go` that won't carry before requesting a CI run. `docs/context-map.json` now carries a review like docs do, and the carried lines name it. If `land` refuses, a project runs the review round it names. (RISA-2711, RISA-2707)
- **Clearer CI list messages:** a config load failure now says so, and `land`'s carried `go` names the CI lists, whose keys now have one source in `config.mjs`. A project does nothing. (RISA-2717, RISA-2708)
- **Session context in published state:** the state tender now publishes each session's context use, label and last-user time, with a missing reading as null. A repo config that won't load is logged, and its context limits are published as null instead of defaults. A project does nothing. (RISA-2599)
- **Doc budget warning:** `status-trim` now warns of a doc over its budget on the tip. A project does nothing. (RISA-2720, RISA-2706)

### Other changes

- **Account swaps spare the target account:** the swap no longer ends a session already on the account being swapped to. (RISA-2747)
- **Headless slice accounts:** a headless slice now opens on its orchestrator's account, stamped on its record, instead of Claude Code's default. (RISA-2733)
- **Slice commit ids:** a slice's commit id now comes from its Build label, or else the topic's one open item, never from an id its text mentions. (RISA-2644)
- **Durations refresh needs no second CI run:** a green verdict now carries past a commit changing only `ci/test-times.json`. (RISA-2709)
- **Short checks skip the load wait:** a check whose tests `ci/test-times.json` puts under 60 s now passes the load gate at once. (RISA-2714)
- **Check temp folder cleanup:** the check's file-list temp folder is removed however the check ends, and if it can't be made, the check runs without it. (RISA-2718)
- **Lander moving to TypeScript:** the lander's start and state seams moved into `loops/dispatch/` as TypeScript. (RISA-2164)
- **Linting for TypeScript:** ESLint now covers the `.ts` files in `loops/`, including `no-unused-vars`, and the findings this surfaced are fixed. (RISA-2750)

## v0.17.0

### Changes a project may need to act on

- **The `design` flag is retired; Fable per skeptic:** planners, plan passes and wave code reviews run on Opus by default. New row flags: `plan-skeptic-fable` (the plan pass on Fable), `code-skeptic-fable` (the code reviews on Fable) and `skeptic-fable` (both); `design-fable` stays all Fable (planner, plan pass, code reviews) and no longer adds `design`. A row still flagged `design` loses its Fable plan pass and is a `backlog doctor` finding: a project clears it with `risa backlog prd set <topic> flags-=design`, adding `flags+=plan-skeptic-fable` or `skeptic-fable` where it wants Fable. `cost --items` counts a row with any Fable flag as design. (RISA-2677)
- **Tidy removes old releases nothing uses:** `risa tidy --yes` removes a release folder in `~/.risa/releases` that no link, project pin (lane worktrees too), watchdog job, live session or process uses, that is clean and is not among the newest 8; if any of those can't be read it keeps them all and says why. A project does nothing. (RISA-2112)
- **Reports retire sooner; every session records its release; archived rows keep their After:** a report ask retires after 2 days (was 3; `RISA_ASK_REPORT_DAYS` still sets it); every session's record now carries `release`, the Risa version it started on (only tenders and coordinators did); `prd archive` keeps archived topics in the remaining rows' stored After, so a held follow-on still reaches its checkpoint, while `prd list` and the asks ranking still drop them. A project does nothing. (RISA-2112)
- **Tidy's newer report supersedes the older:** an open report the tidy command filed is retired once a later one from the same machine is filed, and `ask --report --unless-same` (which tidy now passes) files nothing when this machine's newest report with that topic and session has the same text, open or dismissed, so an unchanged ask list leaves one standing report. A project does nothing. (RISA-2112)
- **Tidy runs hourly and deletes landed slice branches:** the dispatcher runs `tidy` every hour (was six); `risa tidy --yes` deletes a local `slice/` branch with no checkout whose tip is in the trunk (`git branch -d`; one it refuses stays on the ask list, and the run still exits 0), while one merged only into its `prd/` branch stays an ask. A project does nothing. (RISA-2112)
- **Tidy archives done PRD rows:** `risa tidy --yes` runs `prd archive` when any registry row is flagged done and its topic has no `prd/` worktree (one commit for all of them); a row whose worktree still exists, or every row when the worktrees can't be listed, is kept. A project does nothing. (RISA-2112)
- **Tidy clears loose `.loops/` files:** `risa tidy --yes` deletes a file at the top of the main checkout's `.loops/` unchanged for 7 days or more; a folder there that isn't a registered worktree goes on the ask list and is never removed; dot-named entries and worktrees are left alone. A project does nothing. (RISA-2112)

## v0.16.0

- **status-trim moves a fixes plan's landed slices:** `risa status-trim` on a `fixes-<cat>` plan also moves each landed slice's `## Slice <n>` section (its row moved, in this trim or an earlier one; a slice with no row stays) to `plans/<topic>-history.md`, in slice order under the trim's section; `risa prompt slice` refuses a fixes slice the plan no longer has. Other plans keep their slices. A project does nothing. (RISA-2546)
- **serve, dev-sync, check and sync run in TypeScript:** their bash arms leave `loops/prd.sh`; each calls the bash library's own functions, and its output, flags and exit codes are unchanged (pinned by records written from the bash). A project does nothing. (RISA-2096)
- **Messages addressed to a session:** `risa message <project> "<text>" --to <name>` addresses the project's backlog session, its coordinator or a session by name (`console` and `risa` refused): on this machine `--to backlog` files in the backlog session's own folder, never the coordinator's mailbox; through the store the name rides in the message's `session`. A project's config name now reaches its store name's mailbox, and the help names the 2000-character limit. A project does nothing. (RISA-1564, RISA-1810, RISA-1977, RISA-1839, RISA-1815, RISA-1833)
- **Message keys on the hub:** `risa db keys --replace <machine> --key <public key>` replaces a machine's published message key; the hub gains the message protocol's columns, the `machine_keys` table and the read views `fleet_read.console_replies` and `fleet_read.console_activity` (`risa db migrate`). (RISA-1302)
- **Signed sends on the hub:** with messages on the hub, every `risa message` send (this machine's and its own project's too) and every console message queued for another machine is signed with the machine's ed25519 key (`~/.risa/machine.key`, made on first send, 0600; `RISA_MACHINE_KEY` names another path) and sent through the outbox, the key published to the hub once first; a send whose key differs from the one the hub holds is refused, naming `risa db keys --replace`. Nothing changes until the messages cutover. A project does nothing. (RISA-1302, RISA-2309)
- **Replies and the sender's view:** `risa message --reply <id> "<text>"` answers a message of the session's mailbox (a done one too) at its sender's address, linked by `inReplyTo`, and marks it done only once the reply is sent (a refused reply exits non-zero and leaves it undone; a notice from Risa takes none); with messages on the hub a console message's reply is a row for the console. `risa message --sent [--json]` lists the session's sent messages as queued, delivered, read or dropped (the hub down: the outbox's). Before the messages cutover `--sent` and a reply to a console message refuse, naming it. The mail notes now give the `--reply` line. A project does nothing. (RISA-1302, RISA-2309, RISA-2420)
- **Drop notices:** with messages on the hub, every message dropped unread tells its sender: a notice from Risa (session `risa`, linked by `inReplyTo`) naming the address and the reason, for a name no machine took within 24 hours, an unsigned, unknown-key or bad-signature row (one with no key dated more than 10 minutes ahead is now dropped, not left waiting), and an outbox entry the hub didn't take within 7 days (filed in the sender's mailbox when its project has a checkout on the machine, else a log line). A dropped notice only logs. A project does nothing. (RISA-1302, RISA-2454)
- **Shorter session prompts:** the slice, hotfix and plan prompts list their most used commands and point to `--help` for flag syntax, every when/who rule kept; the task, researcher, recover and tidy prompts stay as they were, as cutting their syntax couldn't pay for the list. A project does nothing; a project with its own prompt record regenerates it. (RISA-2162)

## v0.15.1

### Changes a project may need to act on

- **Tier time ceilings in the CI verdict:** the time table gains a per-tier seconds ceiling, ratcheted on refresh, and a passing run whose tier total exceeds its ceiling now gets a `time` verdict that names the files that grew. A project does nothing. (RISA-2236)
- **Stopped and finished checks:** a stopped check now keeps its whole output in `.loops/.check-last.log` and names only the running step's files as done. A tooling run whose files are done ends within `RISA_TOOLING_DONE_GRACE` with its report's result, but a run killed after that grace exits 1 if its output names an unhandled error. A project does nothing. (RISA-2396, RISA-1933)
- **Stale slice records are named:** `slice-budget.ts` now names the stale slice records it skips, with a fourth CLI field and `--say`, and `new.sh`'s budget wait line lists them. A project can remove the records listed there. (RISA-2378)
- **`slice-brief --commit` reads more Status forms:** it reads the slice's id from the plan's Status commit ids, including inline ids and range entries, skips a parenthetical on the Status label, and never reads a state table's ids. A project does nothing. (RISA-2394, RISA-2401)

### Other changes

- **Test selection for data files:** a diff to a JSON data file in a folder now runs the tests that name its path or import a module that names it, while JSON files under `loops/`, `ci/` or `bin/` keep their `runsScript` placement. A tooling run whose files are all done also waits up to four graces for its JSON report before stopping, and still fails without one. (RISA-2405, RISA-2407)
- **Help tests follow option changes:** the slice check now runs the relevant help-text tests when a diff changes a command's option parsing or usage lines. (RISA-2393)
- **Handed-off slices free their budget slot:** a handed-off, idle slice now counts as finished, including a stack slice whose only background work is its dev server. `new.sh` re-counts at each poll while waiting. (RISA-2380, RISA-2400, RISA-2403)
- **Dev server detection:** `isDevServer` now also splits a step on `&`, `|` and `||`, and reads a serve only right after a job's first `--`. (RISA-2406)
- **Twelve CI shards:** CI now uses twelve shards, from a refreshed table with tier ceilings. (RISA-2249)

## v0.15.0

### Changes a project may need to act on

- **Log tails in the job list:** `job list --json --tail <n>` gives each job its log's last lines, and the help for `risa job list` names the flags. To get the lines, run `risa job list --json --tail <n>`. (RISA-2369)
- **Unreadable filing-queue entries:** `risa card` now names an unreadable filing-queue entry it skipped. A project does nothing. (RISA-2387)
- **Later filing of queued parts:** `risa card`'s later filing now tells a queued add or move from a filed one and never queues a part twice. A project does nothing. (RISA-2347)
- **Later filing of items in progress:** `risa card`'s later filing now leaves an item that is in progress in another topic where it is. A project does nothing. (RISA-2346)
- **Stale service units:** `risa service status` now flags a stale unit and names the restart. When a unit is flagged, use the restart it names. (RISA-2321)
- **Service checkout comparison:** `service status` now compares the unit's checkout by real path. A project does nothing. (RISA-2386)
- **Database reader access line:** the `pg_hba.conf` line from `risa db reader` now names the hub URL's database. A project does nothing. (RISA-2368)
- **Waiting on asks and messages:** `backlog set waits=` now takes an ask or message id. To wait on either, pass its id to `backlog set waits=`. (RISA-2297)

### Other changes

- **Console mail routing:** a console message `to:backlog` now reaches the backlog session, and one `to:coordinator` reaches the coordinator's mailbox. (RISA-2383)
- **Finding the landed merge:** the landing's split step now finds the merge of the landed tip off trunk's first-parent chain. (RISA-2356)
- **Matching open splits:** the split step now matches an open split by its whole path. (RISA-2358)
- **Fixture-copy rule:** the rule now skips non-computed object keys and member properties. (RISA-2345)
- **Lander code moved:** the lander's model picker, store, exceptions, measure, wave plan and landing step moved into the dispatch folder. (RISA-2102)

## v0.14.0

### Other changes

- **New role doc `principles`:** `loops/docs/principles.md` holds the code and planning commandments, one reason per rule, under `## Global code` and `## Global planning` (its last section); `risa doc principles` prints it. A project may add its own rules through `roles.principles.additions`. A project does nothing. (RISA-2322)
- **New optional key `checks.lineLimit`:** the line limit for a code file (600 when unset), which the line check reads (`loops/docs/project-config.md`, _Line limit_). A project does nothing. (RISA-2325)

## v0.13.6

### Changes a project may need to act on

- **Node older than 24 stops a start:** session.sh now checks the node on PATH first and stops at once, naming it, if it is older than 24. Every stop before claude now writes its reason into the start log. A project sets the machine's default node to 24 or newer (`nvm alias default 24`). (RISA-2311)

### Other changes

- **Start with an unresponsive iTerm2 tab:** when a tab open in iTerm2 won't answer, the session starts headless, or stops loudly if it needs a person. The tender test and headless.mjs now name hotfix among the headless kinds. (RISA-2298)

## v0.13.5

### Other changes

- **Start log keeps failed step stderr:** when a start step fails, its stderr is now kept in the start log, and a start that stops before claude is reached now says so in the log (RISA-2308)

## v0.13.4

### Changes a project may need to act on

- **Install from `node_modules` works again:** `bin/risa`, when run from under a `node_modules` folder, now preloads `loops/ts-hook.mjs` (via `NODE_OPTIONS --import`) for every node it starts, and its load hook strips the package's own `.ts` files with `module.stripTypeScriptTypes`. Node 24 refuses to strip types under `node_modules`, so a project pinning Risa as a git dependency could run no risa command. A project does nothing. This is a stopgap until a build step ships JavaScript. (RISA-2303)
- **iTerm2 tab hangs fail fast:** The tab script now runs inside `with timeout of 20 seconds`, and each try passes a timed-out event (-1712) on rather than falling through to a second 120 s wait on `create window`. osascript is killed past 30 s. A hang exits TAB_HUNG (124) with a line naming the dialog, well inside the dispatcher's 120 s run limit. A project does nothing. (RISA-2298)
- **`risa slice` progress output:** `risa slice` prints a progress line on stderr as each slow step starts. A project that parses `risa slice` stderr output may need to account for the new lines. (RISA-2288)
- **Blocked-by-another-PRD wait declaration:** The orchestrator prompt's blocked-by-another-PRD wait is now declared with `job watch --for commit:`. A project with its own copy or override of that prompt wording uses `job watch --for commit:` for this wait. (RISA-2293)
- **`risa help` wording:** `risa help` and the planner doc now say a side agent opens in a tab. A project does nothing. (RISA-1927)

### Other changes

- **Orchestrator prompt size:** The blocked-by bullet now fits the orchestrator prompt's size ceiling. (RISA-2293)
- **Landing-queue refusal wording:** The orchestrator prompt's landing-queue refusal line now says a conflict keeps its place. (RISA-2280)

## v0.13.3

### Changes a project may need to act on

- **`--help` on every command and subcommand, and `risa --help` is a one-line-per-command list:** `--help` or `-h` anywhere on the line prints that command's (or subcommand's) lines and starts nothing, even with a config that doesn't load; the backlog, coordinator, orchestrator and tender prompts each carry a _Commands_ block and leave flag syntax to help. A project with its own prompt record regenerates it on this release; nothing else to do (RISA-1955).
- **Codex is asked only by fix topics and hotfixes:** `risa prd pr` comments `@codex review` on each push's PR for a `hotfix/` branch or a `standing` row's branch (a failed ask warns; the PR stays open); a topic's PR asks nothing and says its code review (`risa prompt skeptic code`) gates it. Turn off Codex's automatic PR review on GitHub once, on this release (RISA-2207).
- **Topic waves land on a code-review go for their tip, and Codex no longer gates them:** `risa land` refuses a `prd/` branch whose row isn't `standing` (no registry or no row counts as one), its diff not Markdown only, without a code record (`risa prompt skeptic code`, then `skeptic record --kind code`) whose `go` or `override` names its tip, or a go on an older tip with only trunk merges and docs commits since; `--by-user` passes it, noted in the report, and the refusal (cause `code-review`) names the review to run. A topic PR whose head isn't the local tip is pushed (never forced). Fix topics (`standing`) and hotfixes keep Codex's gate. A project records a code review on each wave's tip before it lands (RISA-2207).
- **The orchestrator reviews a topic wave's code before its tests:** its prompt writes out the code review on the merged tip (one fresh Explore agent, a blocker's fix rerunning only its slice's `Check:` file, round 2, the coordinator's override or replan), then the wave's CI once, and the replan bar's three grounds; `loops/docs/orchestrator.md` _The check gate_ (no heading changed) says so. A fix topic's prompt keeps Codex's PR review. A project does nothing (RISA-2207).
- **The planner runs one plan pass:** `loops/docs/planner.md` (no heading changed) says the skeptic answers **go**, **findings** (applied, then land) or **redesign** (a narrow pass 2 with `--earlier` and `--pass 2`, then land; no third pass, no hold), a `your call` finding goes to the user as a card question, a `design` row's pass runs on Fable with no separate review, and `land plan/<topic>` finishes on a pass-1 `go` or `findings`, any pass-2 record, or an older `send-back` on a held row. A project's planner additions naming the second send-back or the design review update their wording (RISA-2207).

## v0.13.2

### Changes a project may need to act on

- **`review --wait` asks again once per head:** a push during the wait never sits out the timeout, and it says Codex reviews a later push only when asked; a project does nothing (RISA-1766)
- **Land's tooling gate rejects capped check records:** a pass whose unit step was capped is recorded with `--capped`, and at tier none land runs the tooling tests instead of reusing it, saying it was capped; a project does nothing (RISA-2174)

### Other changes

- **Undone messages settled at coordinator start:** a coordinator's start settles its undone messages from `risa messages` before the mailbox watch (RISA-2198)
- **Lander retries push the topic branch:** on a review-finding or land-refused retry, a local head ahead of origin's runs `risa pr` again (never forced) before waiting, a level one pushes nothing, and a behind or diverged one raises unrecognised, naming both heads (RISA-2233)
- **Done run-through hotfixes check in:** a done run-through hotfix checks in with its starter and runs `bye` on its go (RISA-2167)

## v0.13.1

### Changes a project may need to act on

- **Job tick prunes ended job records:** A project does nothing; the job tick now removes ended jobs past their keep (done 1 day; failed, stopped, lost 3), through the same `oldJobFiles` that `risa tidy` uses, keeping any that a live job, an unsettled `--then` or a lander `<topic>.jobs` file still names, never pruning a done job whose runner still runs its unsettled `--then`, a job it acts on that tick (so a long-lost `--rearm` or waiting job is re-armed, not deleted) or the jobs a re-armed watch names (RISA-2159)
- **`risa job list --id`:** `risa job list` takes `--id` (repeatable) and reads only those records, and the lander lists only the ids its wave names (RISA-2159)
- **Land syncs over CHANGELOG-only conflicts:** A project does nothing; land syncs over a drift whose only conflict is CHANGELOG Unreleased lines, and a CHANGELOG sync resolves only a branch that added Unreleased lines (RISA-1765, RISA-2159)
- **`risa tier` on a config-only change:** `risa tier` now proposes none for a project config change alone (RISA-2223)

### Other changes

- **Stranded urgent claims:** A stranded urgent claim now counts as startable work for the urgent row (RISA-2175)
- **Coordinator context trial:** The coordinator context trial is at 150k soft, 175k urgent and 200k hard (RISA-2226)

## v0.13.0

### Changes a project may need to act on

- **Ended jobs are kept for less time:** `tidy` drops a done job's files after 1 day and a failed, stopped or lost one's after 3, not 7. Set `RISA_JOB_KEEP_DAYS=7` to keep the old keep (RISA-2181).

### Other changes

- **Back to normal:** a session start counts only once the session is seen starting, and the dispatcher's start watch confirms each opened request within 3 minutes, else retries it once and then fails it with a notice to the requester (`risa session wait <rN>` waits on it); topic starts and `prd.sh plan`/hotfix `--open` get the same start check. A named tab runs a launcher file, so a tab that ran nothing is told apart from a session that died early. Side jobs end with their agent, and the job tick stops a lost agent's side session. A tooling test fails `pnpm check` on a caller of a removed path or a refused command. The backlog session gets its own mailbox, which also takes its side jobs' and task sessions' messages, and the landing queue keeps a live head until its merge starts. A project does nothing (RISA-2168, RISA-2169, RISA-2177, RISA-2178, RISA-2179, RISA-2171, RISA-1761, RISA-2180, RISA-2211).
- **A ship's merge-back rebuilds the CHANGELOG:** a ship's merge-back, plain or through the landing queue, rebuilds `CHANGELOG.md` as `risa sync` does (the release's sections as released, main's newer lines under `## Unreleased`), so a changelog clash no longer stops it; a clash in any other file stops as before. A project does nothing (RISA-2182).
- **Back to normal, part 2:** a job wake reaches the backlog session once, whichever of its two folders it went to. A project does nothing (RISA-2210).

## v0.12.1

- **The autostart installer moves to `loops/dispatch/autostart.ts`** (`loops/autostart.mjs` stays as a stand-in): `risa install`'s autostart step now needs Node 22.18 or newer on PATH. On `autostart=failed`, run `risa autostart install` under Node 24 (RISA-2101).

## v0.12.0

- **Command router, part 3:** 16 small commands of `loops/prd.sh` (ask, asks, answer, skeptic, notice, watch, status-trim, anchors, metrics, wait, queue, slice, start, status-watch, tier, test-db) now run in TypeScript (`loops/arms.ts`). No command, flag or output changes. A project does nothing (RISA-1985).

## v0.11.2

### Changes a project may need to act on

- **`tier` and `test-db` are TypeScript:** their glue moves into `loops/arms.ts`, their `prd.sh` arms are removed and their routes become `ts`; `tier` proposes as `propose_tier` did, with the backlog run on `backlog_config`'s environment, and `test-db` runs the `testDb` hook in a fresh strict bash from the config's main checkout, so check that the `testDb` hook runs there (RISA-1985)
- **Failed job listings are reported:** a failed job listing in the lander now throws and the tick logs it, where an overflow of the buffer was read as no jobs and every job then read live; a project does nothing (RISA-2153)

### Other changes

- **Large job listings are read in full:** the lander's spawns now take a 256 MiB buffer instead of the 1 MiB default, and `spawnOut` keeps the spawn error when stderr is empty (RISA-2153)
- **Long `status-watch` intervals:** a wait of 2147484 s or more is now split into pieces `setTimeout` holds, so it waits as bash's `sleep` did instead of polling every millisecond (RISA-2152)

## v0.11.1

### Changes a project may need to act on

- **Prose Check fields no longer run as commands:** a slice's Check field that is neither files nor a command whose first word runs was eval'd, failing the unit step with exit 127; it now counts as no Check field, with a line saying so. A project does nothing.
- **Starting commands are now TypeScript:** `start`, `status-watch`, `ask`, `asks`, `answer`, `skeptic`, `notice`, `watch`, `status-trim`, `anchors`, `metrics`, `wait`, `queue` and `slice` are TypeScript; the 12 from `ask` through `slice` run their glue in `loops/arms.ts` from the front door, and their `prd.sh` arms are removed. A project does nothing. (RISA-1985)
- **`status-watch` stops when its reader goes:** it exits 141, as bash's loop did. A project does nothing. (RISA-1985)

### Other changes

- **Private poll file for `status-watch`:** its poll file is now made new in a private folder. (RISA-1985)
- **Tests for converted commands:** a change to the converted commands' module now runs the commands' tests. (RISA-1985)

## v0.11.0

- **Role prompts no longer send a role to another role's whole handbook** (the planner's reading, the report rule, the fix-topic pointers): no command or config change. A project's backlog additions no longer reach its planner, so a rule there meant for planners (a triage note, how the tracker is changed) moves into its planner additions; a project that keeps a prompt golden regenerates it (`node loops/project-check.mjs --write-golden`) at its next release (RISA-2088).
- **The card gate:** `risa ask --card [--no-wait]` marks a topic's card question; `risa card <topic> [--ask <id>] [--show]` attaches the user's answered card to the topic's PRD as a `## Card` section, which builders' briefs, the plan skeptic and the design reviewer read. A draft row's plan is now refused at its finish (`risa land` refuse cause `card`) unless its PRD carries a card the user answered with a go. A new row flag, `no-card-wait`, set on the user's word only and only once every machine runs this release, lets the plan go on with an unwaited card, which the finish stamps; a late answer other than "Build it as carded" then holds the row until `flags+=replan` or the ask is dismissed. A new optional `risa.json` key, `planning.card` (default on), turns the gate off: a project whose planners finish drafts without a card sets it to `false` or attaches cards (RISA-2087).

## v0.10.0

- **Session roles:** two new prompt kinds, `prompt.sh researcher <name> [--brief <file>]` (read-only, notes through `risa research`, a flavor persona) and `prompt.sh task <name> --brief <file>` (the brief's steps only, off-path questions to the coordinator); no session opens with them yet. A hotfix's run-through mode sends every question past its own code to its asker; the user's hotfix runs through on the user's word; both carry the override rule. Part 2: `risa session request researcher|task <name>` opens them (a task needs its brief and defaults to sonnet; the role is kept in the session's record), and the roles the user talks to (backlog, task, researcher, coordinator, the user's hotfix) share one ask format rule in `loops/prompts/shared.sh`. Part 3: a researcher wears its persona on the tab and in pushed questions, and rotates as a researcher; a task never rotates; a yes to a tag proposal goes to the live coordinator, which opens a ship task (with none, the dispatcher files it); a task whose prompt fails opens no session. Part 4: the backlog session's guide and the coordinator's prompt name who opens each kind (a researcher on the user's research ask; tasks and hotfixes the coordinator's while it is live), the coordinator opens the ship task on a tag yes after checking none is open, and a tag yes's coordinator message is keyed per proposal. A project does nothing (RISA-2081, RISA-2082, RISA-2095, RISA-2098, RISA-2105, RISA-2106).

## v0.9.3

- **The front door:** `loops/prd.sh`'s setup and `risa help` now run in TypeScript (`loops/cli.ts`, `loops/usage.ts`); a command converted from bash is a `ts` entry in `loops/routes.ts`. No command, flag or output changes; Node 24 is still required. A project does nothing (RISA-1984).
- **The lander:** a new registry flag, `lander` (refused on a row without `standing`), hands a fix topic's waves to code once its slices start: `risa lander start <topic> --wave <n> --slices <n>:<id>,… [-m <subject>]` (run by the orchestrator), then the dispatcher's `risa lander tick` checks, merges, reviews and lands it; `risa lander state`, `resolve`, `review` and `back` read and steer it. It needs a hub and the machine's `headless` listing `slice` and `side`; without them, or with no flag, `lander start` refuses and the topic runs as before. A new optional `risa.json` key, `paths.judgment` (path prefixes), sends a slice touching them to a model. No row gets the flag here, and a project does nothing until it sets one (RISA-1648, RISA-1653).
- **`lander.model` and `sessions.landerModel`:** two optional keys name the model of a lander topic's orchestrator: `lander.model` in `risa.json` (set it once the pin reads it) and `sessions.landerModel` in the machine config (the machine-wide setting; the project's wins; with neither, `opus`). Wakes stay on Opus, the diff review on Sonnet, and a wave handed back is finished on Opus. A project does nothing until it sets one (RISA-1884).
- **`loops/docs/orchestrator.md` gains a last section, `## A lander topic`** (was `## Starting and steering`): what an orchestrator does on a lander topic. A project's orchestrator additions that continue the old last section now follow `## A lander topic`; move a note meant for _Starting and steering_ under a heading of its own (RISA-1652).

## v0.9.2

### Changes a project may need to act on

- **prd.sh by path starts the front door:** a project running `prd.sh` by path now gets the front door, `loops/cli.ts`, which replaces the node on PATH (24 or newer, else nvm's Node 24). The lookup, front refusal, `--help`, gone refusal, flag check, notice board and pass start are gone from `prd.sh`. (RISA-1984)
- **Fleet drop commands:** a project can run `fleet machines drop` and `fleet digest drop` to delete one stale hub row. A drop deletes the row only if it is still stale, and says the row was rewritten since when it was kept. (RISA-2031)
- **`risa db clear <kind>`:** a project can run `risa db clear <kind>`. `risa db status` now shows a leftover files line. (RISA-1407)
- **Tidy and sent ask files:** `tidy` deletes a moved checkout's sent ask files and names the ones it kept. The asks mark now shows send times. (RISA-1407)
- **The opener refuses a live prd or plan session:** a project opening a session on a prd or plan worktree with a live session is now refused, so one worktree never runs two orchestrators. A live headless record is still attached to. (RISA-2022)

### Other changes

- **Help text in `loops/usage.ts`:** the help text is printed byte for byte from `loops/usage.ts`, and `prd.sh`'s `usage` and `cmd_usage` call it. (RISA-1984)
- **Cancelled run's verdict counts:** a cancelled run's whole verdict now counts in the wait, `findVerdict` and `findTrunkVerdict`. (RISA-2025)
- **Bounded start step timeout kills its whole tree:** on a timeout, `bounded()` lists the step's process tree and kills each pid, so `memory_run`'s `backlog_run` node no longer outlives the bound holding the memory lock. Everything stays in the session's own process group. This replaces the earlier process-group kill, reverted because a step's leftover child escaped group kills and hung CI's test shard 1 for 35 minutes. (RISA-2007)
- **Hotfix session-id timeout:** a fresh hotfix whose session-id step times out clears the record's old conversation id. (RISA-1974)
- **Workspace add holding folder:** each `workspace add` clones into a holding folder of its own. (RISA-2006)

## v0.9.1

### Changes a project may need to act on

- **Memory sync, on by default:** every project with a private store now syncs its Claude memory folder through the store (one `memory.json` beside its plans) before each session starts and after a tab session ends, so every machine reads the same memories; never the hub or the public repo. `RISA_MEMORY_SYNC=off` turns it off for a shell. A file two machines both changed keeps both, the other as `<name>.<machine>.md`; `risa backlog memory status` lists those copies. A project does nothing to get it; a machine on an older release syncs nothing (RISA-1384).
- **`risa workspace migrate`** moves a machine's projects into the fleet folder, `~/git/risa-fleet` (`RISA_WORKSPACE` overrides it), and rewrites every path that named the old place; `--dry-run` shows it all and changes nothing. Run it from the home folder, after `risa down --stay` in each project. **`risa workspace add <git url>`** clones a new project there after showing its Claude hooks and taking your yes. No config key changes: `machine.json` keeps its shape, only its paths change, and only where the migrate runs (RISA-1334).
- **`risa db clear <kind> [--dry-run]`** removes a kind's files from the store once it lives on the hub (one commit; they remain in the store's history), refused, nothing cleared, while the hub doesn't list or can't read the kind or a project pins below its first hub release. `risa db status` names a moved kind that still has files, `leftover files: <kind> <n> (risa db clear <kind>)`, and the cutover's done line ends `(risa db clear <kind> removes them)` (RISA-1407).
- **Tidy deletes a moved checkout's sent ask files:** a day after `risa asks --move`, `risa tidy --yes` (the dispatcher's idle tidy) deletes each sent ask file the hub holds; one written after its send is kept and named under `ask`; `archive/` stays. A project does nothing; its sent ask files go a day after its move, once its pin has this release (RISA-1407).
- **`risa fleet machines drop <machine>` and `risa fleet digest drop <project>`** delete a retired machine's record or project's digest from the hub, and nothing else; each refuses, `nothing dropped:`, while the kind is not on the hub, the hub can't serve it, no such row exists or the row was written inside its stale limit (45 minutes for a digest, 60 for a machine record) (RISA-1407).

## v0.9.0

- **`risa <command> --help` and an unknown command:** `--help` now prints help for every command the help text covers (`risa account --help` and `risa lease --help` ran the command); an unknown command prints one line naming the nearest, `risa: unknown command '<word>' (nearest: <command>); risa help lists them`, and exits 1, in place of the whole usage. A project does nothing (RISA-1902).
- **Docs:** machinery.md gains _The route table_, a new command's one entry in `loops/routes.ts`; README's _Develop_ gives the TypeScript rules (RISA-1902).

## v0.8.2

- **`risa coordinator`** prints the live line and a count of the open notes; `--notes` lists them, as the coordinator's start now runs it (RISA-1962).

## v0.8.1

### Changes a project may need to act on

- **The backlog on the hub, per project:** run `risa backlog to-hub` once in a project to move its backlog, archive and topic table to the hub, after `risa db migrate` and with the release on every machine that runs it. It checks the copy byte for byte before it writes the switch, and the git files stay, frozen. A project pinned to an older release stays on git until its pin is bumped. A moved project sees new lines: `risa backlog path` prints `the hub (<project>)` and `commit` has nothing to commit; with the hub down `add`, `note`, `set`, `done`, `claim` and `release` print `queued f<n>`, and every other command fails in one line with exit code 69. Nothing keeps a history. `loops/docs/hub.md` gains a `## The backlog` heading (RISA-1332).

## v0.8.0

### Changes a project may need to act on

- **The card is standard:** every project's planner now sends a one-screen card and waits for the user's answer before it writes a PRD. The card rules (its fields, its options, the skip list, the skeptic's card checks) moved from Risa's own `docs/planner.md` into the generic `loops/docs/planner.md`, which gains a `## The card` heading after _What to ask_. A project does nothing to get it. To change the card's fields, options or when it is skipped, or to turn it off, say so in the project's planner additions (`roles.planner.additions`).

## v0.7.1

- **Risa's ship relinks only in its notify step:** the smoke step's install of the new release passes `--no-link`, so it installs and checks the folder and leaves the `risa` link and the autostart job to notify. `loops/fleet-brief.mjs`'s `runClaude` takes a `model` option (opus by default), and `release/ship.mjs` gains the changelog draft's pure parts (`draftPrompt`, `placeDraft`), not yet called. A project does nothing (RISA-1800).
- **A hub outage notice:** each dispatcher tick and the watchdog's run probe the hub (at most once per 45 s per machine); two failures in a row write `~/.risa/hub-outage.json`, and `risa status`, `risa notices` and the session gate (once per session per outage) show `HUB DOWN since <time>: starts and landings wait; what is sent to the hub queues on this machine until it is back (risa db status)`. It is no notices-store entry, and nothing reads it to decide. A project does nothing (RISA-1460).
- **`risa ask` queues through a hub outage:** in a checkout whose asks are on the hub, a down hub makes `risa ask` print a local `q<n>` id and queue the ask on the machine; it is filed on the hub's return (by the dispatcher's tick, `risa ask --wait q<n>` or the next ask), its clock starting then. A question from one of the dispatcher's own sessions never queues and fails as before. A script reading `risa ask`'s first line there may see `q<n>`; a project does nothing else (RISA-1826).
- **The outage tick:** in a checkout whose asks are on the hub, a down or old hub no longer skips the dispatcher's tick: it tends running work (the heartbeat, the usage limits, the resume after a limit, the lanes' claims, the jobs, the pickup) and starts, plans and reopens nothing. Its reworded line, once per outage: `asks: the hub is down; running work is tended, nothing starts, plans or reopens` (an older schema: `asks: the hub's schema is older than this release (risa db migrate); running work is tended, nothing starts, plans or reopens`). A project does nothing (RISA-1406).
- **One outage rule:** `hub.md`'s `## Degraded mode` is replaced by `## When the hub is down`: the rule for any kind, a table of what queues, waits or carries on, what still starts, the notice, the outage tick and the asks queue; its reader views now point at their migration. A project's additions naming _Degraded mode_ name the new heading (RISA-1406).
- **Landing reports go to the inbox store:** with `inbox.planning` on, `land` writes its report to the store's `to-test-<folder>/<date>-<HHMM>-<topic>.md` (one root folder per project, unseen by the project and topic lists) instead of the main checkout's `to-test/`, and prints `landing report: <name> (inbox store) · open: risa landings show <name>`; a failed store write falls back to the checkout file and says why, and a resumed landing never writes it twice. New `risa landings list|show [--json] [--project <name>]` reads them from any folder (`write` and `append` are land's). Without a store, land is unchanged; existing `to-test/` files stay where they are. `loops/docs/inbox.md` (no heading changed) says so. A project does nothing (RISA-1234).
- **A safe mark on releases:** `risa release safe <version> [--project P] [--by WHO]` marks a shipped release safe on its hub release record (`safe: { at, by }`, kept when the ship's record phase is re-run), and `risa release list [--project P]` shows each release with its ship time and `safe … by …` or `not safe`; a down hub exits 2. Risa's own backlog session marks the newest release once R's lanes have landed on it clean (`docs/backlog.md`). Pin bumps don't read the mark yet. A project does nothing (RISA-1671).
- **A planner's topic is `draft` until its plan is finished:** a planner's start flags its row `draft` (a new state, under `hold`), which never starts and which tidy never calls finished; `land plan/<topic>` now needs the topic's newest plan skeptic record since that start to be a `go` (or a `send-back` on a held row), and clears `draft`. A store topic's planner works in a checkout detached at the trunk, saves with `plans save`, and gets a `plan/<topic>` branch only for area docs; tidy removes a stopped one's saved checkout. Rows already `planned` keep their state, and a legacy `plan/<topic>` branch still blocks its start. `loops/docs/machinery.md` and `loops/docs/planner.md` (no heading changed) say so. A project does nothing (RISA-1280).
- **Asks and reports on the hub, one step per checkout:** with a hub configured, run `risa asks --move` once in each checkout, after `risa db migrate` has brought the `asks` table and the checkout's sessions are on this release, at the project's home machine first. It moves the open asks and reports into the hub's one queue per project (another machine's clashing id gets the next free one, its old id refused by name for a day) and marks the folder; it refuses, moving nothing, with the hub down or without the table, or away from home before home has moved. It names each wait or watchdog an older release started, to restart. Until it runs, a checkout keeps its asks in files as before, and the dispatcher says so once (`asks: still in files; run risa asks --move in this checkout`) with a report; after it, the files stay unread, and an ask file an older release writes there is named by the dispatcher and moved by running the command again. On a moved checkout a down hub makes `risa ask` and `risa asks` fail in one line, the waits reconnect, and the dispatcher skips its asks tick, saying so once. `loops/docs/hub.md` (_Asks_, no heading changed) says all this (RISA-1330).
- **A hotfix landing lands the items it names:** after a `hotfix/` merge, `land` runs the new `backlog hotfix-landed <branch> <tip>`, so each in-progress item the hotfix's commit subjects name (either id prefix) gets the commit naming it and its owner cleared, whatever topic owns it; items in other states stay. A project does nothing (RISA-1744).
- **The asks relay waits on notifications:** `risa ask --wait`, `risa asks --watch` and `risa tend --watch` wake on the hub's `asks` notifications, with a 60-second check behind them; on files they poll as before. `loops/docs/machinery.md` (no heading changed) says so. A project does nothing (RISA-1330).
- **Pin bumps take only a safe release, at home, and retry a refusal:** the dispatcher files a `risaVersion` pin bump only for the newest release marked `safe`, only after the home gate (a non-home machine files nothing and writes no mark), and its hub mark now records the machine and request. That machine copies a `refused` settlement onto the mark as `refusedAt` on every tick, work switch or not, and the bump is filed again an hour after a refusal, or 7 days after a mark with no refusal. A project that pins this release gets no pin bump until R's backlog marks a newer release safe (RISA-1671, RISA-1607, RISA-1608).

## v0.7.0

### Changes a project may need to act on

- **Machine signals report faults the machinery sees itself:** a new reporter (`loops/signal.mjs`) sends a `risa report` to the project's own backlog session, tagged `[signal <key>]` and naming the running Risa release, once a day per release; it never fails or waits on its caller, and `RISA_SIGNAL=off` mutes it (tests set it). A lost job sends `job-lost:<label>` (unless it started before the last boot; a re-armed one lost after a reboot is judged by its `rearmedAt`), and a failed job whose command could not start (exit 127) or died on a signal sends `job-failed:<label>`. A check sends `check-limit:<mode>` when a limit stopped it, `check-slow:<mode>` when a quiet pass took over twice the median of its like runs, and `flake:<file>` per flaky test file, each judged by its own run's start and checkout. A landing retried twice or more sends `land-retry:<last step>` (its report names only that step, so it dedupes), and the third rescue of one command in 7 days sends `rescue:<command>`. A project's backlog session may see these reports; `loops/docs/recovery.md` (under `# Recovery`, no heading changed) names the signals and `RISA_SIGNAL=off`. A project does nothing (RISA-1296, RISA-1792, RISA-1793, RISA-1794, RISA-1795).
- **A signal's report reopens its item only once the fix has shipped:** `backlog similar` scores an item carrying a report's signal tag as an exact match, and the backlog, coordinator and tender filings keep the tag word for word, so a signal firing after its fix shipped in a release reopens the item (before, it adds a note). `loops/docs/backlog.md` (under `# The live backlog`, no heading changed) says so. A project does nothing (RISA-1296, RISA-1780).
- **The asks store has a hub form:** `loops/asks-store.mjs` is now the only code that reads or writes an ask's storage (`storeFor(dir)`: list, read, create, change, archive), on files as before. A folder holding `.on-hub` keeps its asks as hub rows, one queue per project across machines, keyed by the project's store name and the filing machine; another machine's ask is never judged by this machine's session records, and only the filing machine's dispatcher pushes it. New migration `011-asks` adds the hub's `asks` table: run `risa db migrate` on the hub before turning a folder on-hub. A project on files does nothing (RISA-1330).
- **`risa asks` is the report-review tool:** `asks --full` shows the open asks ranked, each report in full, grouped as NEEDS YOU, TO TRY BY HAND, RISKS and ROUTINE, leaves out the reports the state has moved past (saying how many) and records the ids shown; `asks --show <id>` prints one ask in full; `asks --done a1,a2,...` dismisses each id (a missing or dismissed one says so and the rest go on); `asks --done --shown` dismisses the batch `--full` last showed. A project does nothing (RISA-1703).
- **A clean Codex verdict carries further:** it carries over a main merge mixed with docs commits, and over a merge resolving only CHANGELOG's Unreleased lines (RISA-1759). `risa review --wait` on a stale verdict that does not carry comments `@codex review` once by itself and waits for that review, exit 75 if Codex never takes it up within `REVIEW_TAKE_UP` seconds (300), and `risa pr` says what a push needs. A project does nothing (RISA-1766).
- **Test rules for slices:** the planner, loop and orchestrator handbooks now set them (`loops/docs/planner.md`, `loop.md`, `orchestrator.md`, no heading changed): the plan's acceptance criteria name the behaviours that keep tests; a loop keeps only tests answering "what real bug makes this fail that no other test catches?", one regression test per fix, no wording, class-name or wall-clock assertions; an orchestrator sends tests beyond the plan's list back and trims a time-ceiling breach, never raises it; a topic that added test files refreshes the durations table its project's additions name. Scratch tests (`*.scratch.test.mjs`) run only in a `scratch` vitest project under `RISA_SCRATCH=1` and never land. A project's `roles.*.additions` that repeat the old rules may drop them (RISA-1760).

### Other changes

- **AGENTS.md names the scratch project and its command:** `RISA_SCRATCH=1 pnpm exec vitest run --project scratch <file>`, a scratch test never landed (RISA-1760).
- **The asks store's fixes:** `hub-db.mjs` loads `install.mjs` only when it opens postgres (a static import closed a cycle whose top-level await never settled, exit 13); `storeNameOf` moves to `config.mjs`, `peers.mjs` re-exporting it, so the asks store runs in a fixture that copies `loops/` alone; a repeated import skips an ask it already renumbered (RISA-1330).
- **`finish` loads `land-retry.mjs` only when it acts,** so fixtures without `backlog/` still load it; a retried landing's fixture copies by the shared helpers (RISA-1792, RISA-1795).

## v0.6.11

### Changes a project may need to act on

- **BREAKING: `land.batchWindow` is removed:** the batch code (`land-batch`, `land-candidate`, the journal's `batch` step) is gone and one landing path remains; a project setting `land.batchWindow` fails config as an unknown key until it drops the line (RISA-1537).
- **`risa ship`'s merge-back holds its place in the landing queue:** a hold child renews its entry until the push, and a merge-back passed or dropped before its push rejoins and merges again. A project does nothing (RISA-1579).
- **The hotfix path is one checklist in `loops/docs/hotfix.md`** (under `# Hotfix handbook`, no heading changed): open to `risa rm`, with the landing rule for each mode; the hotfix prompt keeps only its mode and points at the doc. A project's `roles.hotfix.additions` still follows the doc; one that repeats the old prompt's steps may drop them (RISA-1683).
- **`risa hotfix` refuses bad names and takes an item:** a reserved word (`list`, `help`, `rm`, `show`, `status`) or a name outside `^[a-z0-9][a-z0-9-]*$` refuses before any worktree; new `--item RISA-<n>` briefs from the item and claims it once the session opens, refusing an item done or held by a live hotfix. `loops/docs/hotfix.md` names the branch through a new `{{hotfix}}` placeholder (the project's `branches.prefixes.hotfix`), and with `roles.hotfix.replacement` the prompt carries the landing rule itself. A project does nothing (RISA-1654, RISA-1727, RISA-1728).
- **A denied command ends that line of work:** the loop and orchestrator handbooks now say a command the permissions deny is reported (what, and what for) in the hand-off or to the orchestrator, coordinator or user, never reached another way (another tool or command, an exact path after a denied wildcard); only a command refused for chaining steps is split. An orchestrator briefs its slice agents the same. A project does nothing (RISA-1702).
- **A backlog item can be blocked on another:** new status `blocked` and field `waits` (`backlog set <id> waits=<id>`, any project's id; `status=blocked` needs it, any other status clears it); `claim` and `add --status blocked` refuse it; `list` starts its title `waits on <id> · `, `list --json`, `show` and `prd list --json` (a `blocked` count) carry it; the doctor flags one in a topic with no row. `set` takes `note=<text>` as `--note`. An older release reads a `waits:` line as a note line. New `backlog unblock [--dry-run] [--json] [--tell]` flips a blocked item to `triaged` with a note once its wait lands, stages, goes live or is dropped (another project's read from its fleet digest, which gains `prefix`, `max` and a row's `waits`; an unreadable one stays blocked); `fleet` prints `<id> blocked, waits on <id>`; the dispatcher never starts, plans or offers done a topic whose only items are blocked (`only blocked items`), and runs `unblock --tell` every 10 minutes on the machine that writes the digest, whose `max` now counts archived items (RISA-1763). A topic with no slice left and only blocked items left frees its lane: the dispatcher keeps it landed, `finish` removes its worktree and `rm` goes on without `--force` (`Not marking <topic> done: <ids> blocked`), none marking it done; new `landed.mjs` mode `work-left`. A project does nothing (RISA-1268).
- **A lone urgent item goes to a hotfix:** with exactly one `fixes-urgent` item waiting and no urgent orchestrator, the dispatcher runs `risa hotfix urgent-<n> --item RISA-<n> --by agent --open` instead of a one-item wave; a running urgent orchestrator closes at the hand-over with one item left. Each live `hotfix-urgent-*` holds a fixes lane and respects the machine cap; `risa dispatch --wave-go fixes-urgent` forces a wave once. A project does nothing (RISA-1659).
- **Cost rows carry a kind and a subagent mark:** migration `010-cost-kinds` adds nullable `kind` and `subagent` to the hub's `cost_rows` (no backfill). Run `risa db migrate` on the hub: until then `risa cost` and the ledger read both as null and work as before (RISA-1546).

### Other changes

- **The card and the checkpoint are rules for Risa's own repo:** a new topic's planner sends a card before the plan, and the backlog session sends a checkpoint before a held follow-on starts (`docs/planner.md`, `docs/backlog.md`). A configured project does nothing.
- **Standing sessions tag their Claude ids:** a backlog, inbox, coordinator or tender session's first hook call under a new Claude id appends a `session-claude` run-log event (`sessionKind`, `name`, `id`, `transcript`), so a rotation or `/clear` is seen. `risa cost --items` counts a row with a `kind` as its own kind, `standing-session`, never as feature cost; `--json` adds it, renaming nothing. A project does nothing (RISA-1546).
- **`risa metrics escapes` sets common files aside:** a file changed by more than 10% of the landings read (and at least 3) no longer matches a bug by the files rule; reopen and named still match. The report adds a line counting them, and `--json` adds `common`. A project does nothing (RISA-1611).
- **Every `risa land` refusal after its exit trap names a cause** in the run log's land-end event (stale-head, codex, docs-budget, precondition, resume, skeptic, tier, tip-moved, ci, queue, gh, beside drift, brake, time-gate, fence, usage); `loops/land-causes.test.mjs` fails on a `die` with none. `risa metrics` reads an already logged `other` refusal's cause from its why (`loops/refusal-cause.mjs`) and counts events with no cause field as `before causes`, never `unknown`. A project does nothing (RISA-1663).
- **One token weighting:** `node loops/token-price.mjs --weights [--json]` prints each model's input, output, cache-write and cache-read weights as fractions of Opus 5.5 input; `risa cost` and the analyses take theirs from it (a cache read weighs 0.05 on Opus 5.5). A project does nothing (RISA-1666).
- **Standing spend enters the ledger:** a backlog, inbox, coordinator or tender session's start runs `node loops/cost.mjs ledger --standing` in the background (output to `<sessions>/<name>.log`): it reads the `session-claude` transcripts (and their subagents) changed since `.loops/.cost-sweep.json`'s stamp, under a `.cost-sweep.lock` beside the run log, and puts them with topic and `kind` the session kind, line `orchestration` or `subagent`. A down or unmigrated hub leaves the stamp, so `risa db migrate` catches it up. A project does nothing (RISA-1546).
- **Topic rows keep their subagent mark:** `risa cost`'s ledger stores `subagent` true for a row from a subagent transcript, false otherwise (dropped on a hub below `010-cost-kinds`); reports are unchanged (RISA-1546).

## v0.6.10

### Changes a project may need to act on

- **A fixes topic cuts a wave only at the wave minimum:** a non-urgent fixes topic now starts, and rotates into its next wave, only with the wave minimum of items waiting (default 3, was 1); under it the hand-over closes the topic and frees its lane. `fixes-urgent` is exempt. The minimum is the stored `risa dispatch --wave-min <n>` (read every tick, no restart), else `RISA_FIXES_MIN`, else 3. New `risa dispatch --wave-go <topic> --by user|coordinator --why <text>` lets one wave through below the minimum (the start or hand-over spends it and logs who and why; `none` takes it back). A project with fixes topics expects them to wait for three items, or sets the minimum (RISA-1658).
- **A tier-none landing runs its tooling tests at the queue's head:** with the landing queue live, `risa land` at tier none asks the check plan about the landing's changed files; a tooling change runs `commands.toolingTests` (else the check command) in the branch's worktree on its tip, and a red run refuses as a red CI verdict does (exit 5). A change to Markdown only, or no live queue, runs nothing; a tip moved under its tests is refused. A project may set `commands.toolingTests` (RISA-1585).
- **`risa pr` opens a PR on an unsynced branch:** where the landing queue is live it no longer demands a synced branch (RISA-1584).
- **A failed peers install refuses the link:** on a postgres-hub machine a failed peers install refuses `risa install`'s link, and a `HubDown` names `risa install <version>` as the repair (RISA-1678).
- **A fresh session clears the last one's handed-off list:** a continued session keeps it (RISA-1635).
- **A filing into a topic with no PRD row, or a done one, is refused,** so a retired topic is not refilled or restarted (RISA-1623).
- **`risa land` refuses an unsynced tip on a known dev brake before it asks CI** (RISA-1685).

### Other changes

- **Ship finds a finished CI run past GitHub's lagging `--commit` listing:** ship's CI check (on the base and on the release commit) and its CI wait merge the repo's newest runs, kept to the commit, with `gh run list --commit`, which can miss a green run for minutes to hours, so ship no longer says "no CI run" and waits on a run that passed. A project does nothing (RISA-1712).
- **CI finds a just-started run:** `risa ci run` merges the repo's newest runs, kept to the ref, with GitHub's `--branch` listing, which can miss a run for minutes, so it no longer says "no run started" and `risa land` no longer refuses its gate. A project does nothing (RISA-1700, RISA-1699).
- **Only sessions the user talks to get the flavor line and rank prefix:** backlog, inbox and user-started hotfix sessions keep them; orchestrator, plan, recover and agent-started hotfix sessions get neither. A project does nothing (RISA-1688).
- **The ship's merge-back keeps its queue entry:** a hold child renews the entry from enter to leave and a place check before the push waits for the head again or joins again, redoing the fetch and merge. A project does nothing (RISA-1431).
- **A PR landing's quarantine commit runs under the landing queue's lock:** a resume owing it takes the queue, and a re-entry is never hot. A project does nothing (RISA-1578, RISA-1583).
- **Hub calls read results past 1 MB:** a project's whole cost ledger no longer kills the hub child and reports a timeout; an overflow is reported as one naming the limit (the buffer is 512 MiB). A project does nothing.
- **A slice check's expected time comes from the checks nearest it in test files,** so a small one takes the short slot (RISA-1614).
- **A gated command prints each notice once per session, newest first** (RISA-1627).
- **A slice check lists only the slice's own changes after it merges the trunk,** and `changed-list.mjs` resolves its files against Vitest's root (RISA-1474).
- **A slice check runs the prompt tests when a sourced prompt script changes** (RISA-1404).
- **An account swap unpins the lanes of every repo on the machine** (RISA-1639).
- **`risa test-db use` and `create` with no name name the worktree they run in** (RISA-1582).
- **A landed slice's leftover watch action raises no stuck-orchestrator question** (RISA-1581).
- **The unsynced landing's report names the Markdown files both sides changed** (RISA-1482).
- **The ship smoke's failure line drops install's unknown-entry notes,** so the cause shows (RISA-1534).

## v0.6.9

### Changes a project may need to act on

- **A read-only way into the hub:** migration 007 adds the schema `fleet_read` and seven views over the hub's tables (`claims`, `messages`, `digests`, `machines`, `answers`, `sessions`, `accounts`), the contract a reader such as risa-console reads; run `risa db migrate` (`risa ship` does). New `risa db reader [--dry-run] [--rotate]`, run once on the hub's machine, makes the read-only role `fleet_read`, its grants and its `pg_hba.conf` line, and writes its URL to `~/.risa/hub-read-url` (0600), where it stays; a rerun changes nothing, `--rotate` sets a new password. Until it has run, `risa db status` and `risa db migrate` print `reader: missing (run risa db reader on the hub's machine)` (`db status` says `reader: ready` after). `hub.md` has a new section, _Reading the hub_, with the views' columns and the rules for changing them. Nothing changes for a project that doesn't read the views (RISA-1403).
- **The landing queue:** where the project's claims are on the hub, every `risa land` (any branch kind, `--force` too) and `risa ship`'s merge-back wait their turn for `main` in one queue on the hub (migration 008, `landing_queue`; `risa ship` migrates the hub itself before its merge-back): only the head syncs, runs CI and merges, so the tip CI tested is the one that lands. `land.batchWindow` is ignored there. `risa land --queue` prints the queue. A local landing (`plan/`, `hotfix/ --local`) now pushes `main` to origin itself, fast-forward only, before it leaves the queue. A down or too-old hub stops every landing, `plan/` and `hotfix/` too, and a ship's merge-back (the tag stays: run `risa ship <version>` again once it answers); a merge-back that conflicts is made by hand on `merge-back/v<version>`, never on the local `main`. `hub.md` has a new section, _The landing queue_. A project with no hub lands as before (RISA-1431).
- **The pin bump opens itself:** on a project that pins `risaVersion`, the dispatcher sees a newer Risa release on the hub and files a `backlog pin-v<x>-<y>-<z>` session request once per version (a `pin-bump` mark on the hub): install the release, read its changelog, set `risaVersion`, run the checks, land. Risa's own repo, a pin at or above the newest release and a machine with work off file nothing; a project with no hub is untouched (RISA-1500).
- **`risa rm` writes the cost ledger to the hub, and refuses while it is down:** removing a prd/ or plan/ worktree now puts the topic's cost rows (one per assistant message, dated) on the hub instead of writing `.loops/.cost/<topic>.json`. While the hub is down, `rm` of such a worktree stops on the hub-down line and removes nothing; on a machine with no hub configured it removes it and prints `cost ledger: no hub configured, not recorded`. `rm` of a slice worktree is unchanged. A project does nothing beyond keeping its hub up; `risa cost` now reads the hub too, below (RISA-1542).
- **`risa cost` reads the hub, by day and by range:** it reports the hub's cost rows for this project merged with the live transcripts of worktrees not yet removed, no longer `.loops/.cost`; new `--since <date>`, `--until <date>` (inclusive UTC days), `--day <date>` and `--by-day`. Undated rows count only in a report with no range. Its last line names any `.loops/.cost/<topic>.json` not in the hub yet (`risa cost import`); a down hub stops it with the hub-down line and no report, and a machine with no hub prints `risa cost needs a hub (hub.url)`. The no-topic `--json` is now an object (`topics`, `notImported`, and `since`/`until` when given), not an array. A project runs `risa cost import` once per machine with a `.loops/.cost` folder (RISA-1542).

### Other changes

- **`risa db rotate [--wait <seconds>] [--without <machine>]…`:** run on the hub's machine, it gives the hub's role a new password without locking a machine out, never showing it. It stages the new URL in `~/.risa/hub-url-next` (0600) and hands it to every machine through the hub (a `hub-next` row, emptied before the password changes); each machine's state tender stages it, and the command waits for every one (`staged: <machine>`; 120 s by default, then `waiting: …` and `not rotated: …`, exit 1, nothing changed) before it changes the password (`rotated: <user> on <n> machines`). Each tender then writes the new URL into its `hub.url` (`machine.json` rewritten as two-space JSON; `switched: <machine>`), and a hub call refused for its password tries the staged URL. It refuses until `machines` is cut over. `--without` leaves out a retired machine, whose `hub.url` is set by hand. Every machine's tender must run a release carrying this: `risa autostart install` from it on each machine; a project's pin doesn't matter. `hub.md` has a new section, _Rotating the password_. A project does nothing (RISA-1414).
- **The drill covers digests, machine records and answers:** `risa db drill` gains the steps `digests`, `machines` and `answers`, copying the live hub's rows into the scratch database and reading them back, so it passes with those kinds cut over. A project does nothing (RISA-1417).
- **`risa cost --items`:** weighted tokens per landed item per day, by topic kind (fix for a `standing` topic, design, feature), split into planning, orchestration and slices (`[--since] [--until] [--json]`). Weighted tokens are a row's price at `loops/token-price.mjs` over Opus 5.5's input price; landed items are the backlog ids in `feat`/`fix` subjects on the trunk's first-parent history, each on the day of its last such commit. A project does nothing (RISA-1543).
- **`risa metrics` counts permission refusals of landings more strictly:** a denied `risa land` copied into a continuation transcript counts once, `risa land` inside quotes, a heredoc or a comment is no landing, and a denied `risa land --queue` (or one naming no branch) is no refused landing. A project does nothing (RISA-1604, RISA-1605, RISA-1609).
- **The ship waits for CI on its commit:** a phase refused with "CI is still running on <sha>" or "no CI run on <sha>" now waits for that commit's run and runs again, once per sha, at most `--ci-wait <min>` (default 60; 0 fails at once as before); the report records each wait as `ci-wait=<sha> (<n> min)` (RISA-1499).
- **Release records and named projects:** `risa ship` gains a built-in last phase, `record` (after `notify`; `--from record` reruns it): it writes a `releases` record on the hub naming the items between the previous tag and this one, and messages the backlog session of each project an item names in its new optional field `notify` (`risa backlog set RISA-n notify=<project>`; an empty value removes it). A down hub fails the phase; a repo with no `v*` tag records `release=none`. A project does nothing; to be told, set `notify` on the item it waits on (RISA-1497).
- **A dispatcher pause that lifts when an item ships:** `risa dispatch --pause --until RISA-n` pauses the dispatcher until a release carries that item; each tick reads the release records, lifts the pause and files a report (topic `dispatch`). `--resume` still lifts it at any time; a down hub keeps the pause. A project does nothing (RISA-1501).
- **The usage notice:** a new machine key `usage.notice` (the shape of `usage.limit`, no default: off when unset) makes the watchdog tell the user once per window when an account passes that share of it. The notice is a report pushed to the phone, the one report that is, then dismissed. A project does nothing; set it in `~/.risa/machine.json` once the pinned release reads it (RISA-1503).
- **Release records on the hub:** the hub's records take three hub-only kinds, `releases`, `pin-bump` and `usage-notice`, read and written with no cut-over marker and no git copy (`loops/hub-kinds.mjs`, `loops/releases.mjs`); nothing writes them yet. A project does nothing (RISA-1497).
- **The watchdog retires reports the state has moved past:** each tick it runs the asks tidy with the trunk check, retiring a landing report whose commit is on `origin/main`, and a landing report naming no commit once a later one on its topic exists; retired reports are dismissed, never deleted. A project does nothing (RISA-1502).
- **`risa land --hot`:** with the landing queue live, `--hot` and `--by-user` or `--by-coordinator` (whose word it is; `--hot` alone is refused) sends a landing to the front, behind only a head that has begun its merge; the head it passes stops its gate, cancels its run and lands next, and the landing report says `hot lane: by the user` or `by a coordinator`. A landing that loses its place at the head (passed, or dropped at the cap) goes back to the queue rather than failing (RISA-1431).
- **One rerun for a flake:** when `risa land`'s CI gate would refuse on a flake in the branch's own files (the verdict's kind is `flake`), the landing requests one fresh run itself (`ci run <tier> --ref <branch> --wait`) and reads the gate once more, saying so; a second refusal stands, and the landing report says a rerun happened (`Landed after one rerun for a flake: …`). A red verdict refuses as before, and an infra verdict keeps the one rerun the CI wait already gives it. A project does nothing (RISA-1431).
- **Landing refusal causes:** `land-end` run-log events carry `cause` (drift, ci, brake, time-gate, fence, other) and `why` when a landing is refused; `risa metrics` prints a refusals line (rate and a count per cause, older events as `unknown`), with `risa land` calls denied by Claude Code's permission layer counted as `permission` from the project's transcripts. A project does nothing (RISA-1545).
- **A cost table on the hub:** migration 009 adds `cost_rows` (`loops/hub-cost.mjs`), one row per assistant message; nothing writes it yet. `risa db migrate` (`risa ship` does) (RISA-1542).
- **`risa cost import`:** copies each `.loops/.cost/<topic>.json` into the hub's cost rows, dating each row from the topic's transcripts still on disk (else undated), and prints `<topic>: <n> rows, <d> dated`; the files stay as they are and a rerun changes nothing; a down hub stops it with nothing written. Transcript rows now keep their message's time and 1-hour cache-write part. A project does nothing yet: once the release carries cost-measure's `risa cost` from the hub, run it once per machine (RISA-1542).
- **Bug escapes:** `risa metrics escapes [--since <date>] [--json]` lists each trunk landing's bugs filed within seven days of it (a reopen note on its items, a bug naming them, or a bug touching its files) and the share of landings with one. The files rule matches widely on hot files (RISA-1611). A project does nothing (RISA-1544).
- **`risa cost import`:** copies each `.loops/.cost/<topic>.json` into the hub's cost rows, dating each row from the topic's transcripts still on disk (else undated), and prints `<topic>: <n> rows, <d> dated`; the files stay as they are and a rerun changes nothing; a down hub stops it with nothing written. Transcript rows now keep their message's time and 1-hour cache-write part. Run it once per machine, as above (RISA-1542).

## v0.6.8

### Changes a project may need to act on

- **The tender hands up and files:** with a coordinator live, a stall the tender's nudge didn't move goes to the coordinator first (`risa asks --to-coordinator`, held 15 min, then the user's), and the tender files the reports other sessions send (held from the coordinator's mailbox 30 min) and runs `backlog ingest` when the inbox store holds new lines; `risa tend` prints `coordinator: live|none` and the steps `to-coordinator`, `file`, `ingest`. Without a coordinator nothing changes. A project does nothing (RISA-1429).
- **Digests, machine records and answers on the hub:** three new kinds for the marker, each with its own `risa db cutover digests|machines|answers [--dry-run]` (migration 006 adds `records`, `answers` and `answer_seq`, so run `risa db migrate` first). A cutover imports the store's files and lists its kind; the files stay in the store, unread. The three are one-way: `--back` refuses, `cutover claims --back` refuses while any of them is listed, and a hub with one of them is moved whole by dump and restore (`hub.md`, _Moving the hub_). Each needs `claims` listed and refuses until the code is in a release (`risa ship` stamps it). Pin first: a project pins the release holding them before anyone cuts one over; until then it does nothing. Nothing stands in for a down hub for these kinds: a write waits for the next due tick, `risa fleet` fails in one line, `risa fleet answer` refuses, the answers step applies nothing. Once the marker lists `claims`, `digests`, `machines` and `answers`, the message watcher's 30 s store fetch ends: a store write wakes it through the hub (`store.moved`, best effort, while `messages` is listed), and it fetches at its start and on each new listen (RISA-1344).
- **Landing checks the hub's claim, and the dispatcher claims again:** with `claims` on the hub, `risa land` of a `prd/` branch now refuses while another machine holds the topic's running claim (naming the holder, the fence and the two ways out: land there, or `risa fleet claims drop <project>/<topic>` once that machine has stopped), and refuses while the hub can't be asked (the landing waits for it). It checks before CI and again before the landing starts; `plan/` and `hotfix/` branches never ask, and only `--force --by-user` skips it. Each dispatcher tick claims again a topic this machine runs (a worktree here on its `prd/` branch, a row neither done nor to-write) that has no claim row, so a `risa fleet claims drop` on a lane that still runs comes back within a tick: stop the lane, then drop. Without `claims` on the hub nothing changes (RISA-1345).
- **Hub setup, dumps and the drill:** new `risa db setup [--dry-run]` readies a Mac's Homebrew Postgres as the hub, changing nothing already right and writing the URL to `~/.risa/hub-url` (0600), never the terminal; `risa db dump` copies the hub into `~/.risa/hub-dumps` (the newest 7 kept); `risa db drill`, on the hub's machine, rebuilds this machine's state in a scratch database and restores the newest dump into another. The state tender on the hub's machine runs the dump and then the drill nightly after 03:00, files a `risa report` on a failure, and `risa db status` there shows the last dump and drill. `hub.md` has a new section, _Dumps and the drill_, and _Standing it up_ is now `risa db setup`. A project does nothing (RISA-1345).

## v0.6.7

### Changes a project may need to act on

- **Services, part 3: worktree copies:** a machine's `services.json` entry takes `worktreePorts` (`[from, to]`; set it once the pinned release reads it: an older one skips the entry). Then `risa service restart <name>` in a worktree runs a copy `<name>@<wt>` on that worktree's code, on a port from the range, with `RISA_WORKTREE` set; main `risa service status` lists copies without failing on them; `risa rm` removes them. Tailscale is read whenever a service is listed: funnel to any service's port warns, and a machine with no tailscale and no serve lines gets no `serve: unknown` (RISA-1393).
- **Console messages to any session:** `risa message --console` takes a `to` naming any recorded session (`prd-<topic>`, `plan-<topic>`, `slice-<topic>-<n>`, `backlog`…), filed in that session's own mailbox (`.loops/.messages-to/<session>/`) and delivered by its hook at its next tool call. A session on another machine gets it through the inbox queue: every machine with the project's inbox now runs the message watcher, away mode on a machine that isn't the home, taking only its own live sessions' messages; the home drops one no machine takes within 24 hours. A subagent slice can't be addressed (refused, naming its orchestrator). A project does nothing (RISA-1301).

## v0.6.6

### Changes a project may need to act on

- **A standing coordinator per project (needs the hub):** with a hub configured, the dispatcher's keep-alive stands a `coordinator` session (a new kind) in each work repo's main checkout beside its backlog session. It takes the backlog session's non-user work and keeps its threads as notes on the hub (new `risa coordinator [--json]`, `coordinator note <text>`, `coordinator done <id>`; migration 005 adds `coordinator_notes`, so run `risa db migrate` first); its open is outside the session cap. While one is live it is the mailbox's one reader: waiting messages go to it, not the backlog session, and orchestrators check in with it first. A project with no hub sees no change; with one, migrate the hub and expect one more open session per project (RISA-1425).
- **Landing syncs a drift itself:** when the trunk moved and a sync clears it, `risa land` syncs the branch in its worktree, pushes it on the PR path and gates the synced tip in CI, instead of sending the agent to `risa sync --force` and a local `risa check`. While the gate waits, a watcher reads the trunk every `RISA_LAND_WATCH` seconds; a move a sync fixes cancels the run (new `risa ci cancel <sha>`), syncs and asks for a fresh one, at most `RISA_LAND_SYNC_MAX` (3) times. Conflicts, a dirty or missing worktree, a brake, `--force` and tier none still refuse. A project does nothing (RISA-1437).
- **The slice check runs fewer tests for a changed script:** it selects a test named for the script or one that spawns, joins, sources or copies it, and leaves a test that only mentions it to the wave's CI, counted on stderr. A project does nothing (RISA-1440).

### Fixes

- `risa ci blame` takes a failed check job's tier from the tier data (RISA-1432); check-plan's hot-file line says an After row clears it (RISA-1376); the planner prompt cites only handbook sections `risa doc` can print (RISA-1435); a store fetch that finds no branch fetches again once the branch exists (RISA-1441).

## v0.6.5

### Changes a project may need to act on

- **Services, part 2:** `risa.json` takes `services.<name>.env` (`NAME=template` lines: `{port}`, `{origin}`, `{main}`, `{name}`) and `preflight`; a machine's `services.json` entry takes `origins` and `restartOnLand` (default off; set them once the pinned release reads them). The unit, health and preflight share one env; a crash loop backs off (`backing off until HH:MM`); `risa service restart` clears it; status shows the first origin; with `restartOnLand`, a landing restarts the service on the new code once its preflight passes, debounced 60 s, with a notice on a skip or failure (RISA-1298).
- **The fixes share and `fixes-urgent`:** the dispatcher's fixes topics together hold at most the lane cap - 1 lanes (the one lane at a cap of 1); a fixes start past it waits, and a fixes hand-over past it closes, ending nothing running. A topic named `fixes-urgent` starts before all other work, needs no fixes minimum, is never held by the share, and takes the lane of the next fixes topic to hand over. A project files its urgent work to `fixes-urgent`; no config key.
- **Every project keeps its own backlog session:** the dispatcher's keep-alive now stands each work repo's backlog session on its home machine and reopens it when it dies, not only the machine config's first work repo's. The on-demand front door (open on a message, close after 30 idle minutes, RISA-1169) is gone, with `RISA_BACKLOG_ON_DEMAND` and `RISA_BACKLOG_IDLE_MIN`; a message to a closed one waits in its mailbox until the reopen, and while the dispatcher is paused or draining a dead one waits for it to resume, as the first repo's always did. A project does nothing; each one homed on a machine now holds one open backlog session there.

## v0.6.4

### Changes a project may need to act on

- **The state tender:** one process per machine scans what runs on it every 5 s and publishes it to the hub's `machine_facts` (kinds `tender`, `session` for every Claude process, `account` with its login fingerprint, usage and headroom), on a change and every 20 s, each fact expiring 60 s later. Each project's watchdog starts it for a main checkout the machine config names and replaces one from an older release; no config key, `RISA_STATE_TENDER=off` turns it off. It publishes once the hub has the facts table (`risa db migrate`); a project does nothing (RISA-1331).
- **`risa db state [--json]`:** the fleet's machines and their tender's age, sessions, accounts joined across machines by login fingerprint, and problems (`two-logins`, `shared-login`, `logged-out`), from the hub's facts (RISA-1331).
- **New section in `hub.md`:** _The state tender_, before _Releases and machines_ (RISA-1331).
- **Sessions start in an explicit permission mode:** every session Risa starts or reopens (`session.sh`, `risa open`, a rotation, `risa plan --open`) gives claude `--permission-mode`, the machine config's new `sessions.permissionMode` (`auto`, `acceptEdits`, `bypassPermissions`, `manual`, `dontAsk` or `plan`), else `auto`; a headless resume keeps its saved one. Before, a session took whatever mode its tab inherited. Set the key only once every project on the machine pins a release that reads it (RISA-1391).

## v0.6.3

### Changes a project may need to act on

- **`userAt` in `risa context --all --json`:** each live session's row gives the time of the user's last typed turn, from its own heartbeat record under its pid (null otherwise). The context hook now also runs on `Notification`, and the heartbeat record gains `busyAt` (the current turn's start) and `waitingAt` (waiting on a permission prompt or dialog); a project does nothing (RISA-1276, RISA-1271).
- **`risa activity --json [--session <name>]`:** one row per live session with its `state` (`working`, `idle`, `waiting-on-user` or `unknown`), `since`, `userAt`, its in-flight commands and its own waiting or running `risa job`s; the heartbeat record also gains `background` and `subagents` (background `Bash` calls and `Agent` calls, ended by their task notification); a project does nothing (RISA-1271).
- **Background commands and subagents in `risa activity --json`:** `commands` also lists background `Bash` calls (`background: true`, after the foreground ones) and `subagents` lists live `Agent` calls (`label`, `type`, `model`, `startedAt`, `background`); a project does nothing (RISA-1271).

## v0.6.2

### Changes a project may need to act on

- **Declared services (`risa service restart|stop|status`):** `risa.json` takes `services.<name>.command`, `health` and `needs`; a machine opts in to each in `~/.risa/services.json` (`RISA_SERVICES_CONFIG`) with `port`, `serve` and `atLogin`. Risa runs it under launchd or systemd, rerunning `needs` on every start; `risa status` shows each one, with tailscale serve warnings. Nothing runs until a machine opts in (RISA-1245).
- **New area doc `services.md`** (`risa doc services`): its sections _Declaring and opting in_, _Running_, _The command_ and _Tailscale and secrets_ (the last) (RISA-1245).

## v0.6.1

### Changes a project may need to act on

- **Pin this release before the messages move to the hub:** `risa db cutover messages` refuses while any project's digest names a release below this one (`FIRST_MESSAGES_RELEASE` in `loops/db-cutover.mjs`, set to the release that ships it), the first that reads messages on the hub. Every project pins it first, `risa db migrate` runs (Risa's ship does it), every dispatcher stops, then the cutover: it carries every queued message in `<project>.messages.json` to the hub, and `--back` writes the untaken ones back into the queue files. Nothing changes for a project until then (RISA-1329).
- **Messages on the hub:** with `messages` in the marker, a send goes through this machine's outbox (`~/.risa/outbox/`) and the hub; the watcher listens for new messages, picks them up on a notification, a new listen or every 60 s, and checks the store head every 30 s. `hub.md` (_The code_, _The cutover_, _Degraded mode_) says how (RISA-1329).
- **`risa message` exits 0 when queued:** with `messages` on the hub and the hub down, a send says the message is queued in this machine's outbox, sent when the hub answers; a refused message still exits non-zero (RISA-1329).
- **`risa messages --wait` wakes on the mailbox folder,** reading it on each change and every 15 s, or every second where the watch fails (`RISA_MESSAGES_POLL_MS` still sets the interval) (RISA-1329).
- **Risa's ship migrates the hub:** its smoke step runs the installed release's `risa db migrate` when the machine has a hub URL, then compares the hub's schema with the release's floor (RISA-1329).

## v0.6.0

### Changes a project may need to act on

- **Pin 0.6.0 before the claims move to the hub:** `risa db cutover claims` refuses while any project's digest names a release below 0.6.0, the first that reads the store's `fleet-live.json` marker (the orchestrator checks this against the release that actually ships). Every project pins 0.6.0 or later first; `--back` undoes the move. `hub` goes into a machine's config only once every project on it pins a release that reads the key; `RISA_HUB_URL` serves until then. Nothing changes for a project until the cutover (RISA-1325).
- **New role doc `hub.md`** (`risa doc hub`): its sections _The code_, _Standing it up_, _Releases and machines_, _The cutover_, _Degraded mode_ and _Moving the hub_ (the last): standing up the hub, `risa db migrate|status|cutover`, and moving it (RISA-1325).
- **`postgres` is no longer a dependency of Risa, and `risa install` fetches it:** Risa lists it as an optional peer (0.5.8 listed it under `dependencies`, so a project's lockfile took it and re-resolved packages for which it is an optional peer, such as drizzle-orm). A project's lockfile drops it once the project pins 0.6.0: run its install once after the pin. After the clone (and for a release already installed without it), `risa install` runs `npm install --prefix loops --no-save --no-package-lock --ignore-scripts --no-audit --no-fund postgres@<version>` in the release folder, so an install now needs npm and the network for the hub's database client; the release's `package.json` and lockfile stay as they were. A missing npm or a failed run is a warning naming the command and the folder; the install still succeeds, and the release runs on git as before. **Bootstrap:** a release that needs it is installed by an older release, which fetches nothing: after installing it, run its own `risa install <same version>` once.

## v0.5.8

### Changes a project may need to act on

- **`risa install` fetches a release's runtime dependencies:** after the clone (and for a release already installed without them), it runs `pnpm install --prod --frozen-lockfile` in the release folder when its `package.json` lists any, so an install now needs the network for them, and pnpm for the hub's database client. A missing pnpm or a failed run is a warning naming the command and the folder; the install still succeeds, and the release runs on git as before. **Bootstrap:** the first release with a dependency is installed by an older release, which runs no pnpm: after installing it, run its own `risa install <same version>` once. A pnpm other than the `packageManager` pin may fail there, which is that warning: run the command it names with the pinned pnpm.

## v0.5.7

### Changes a project may need to act on

- **The preferences doc moves to the store while topics run:** `backlog to-store` now moves `paths.preferences` into the inbox store even while topics are busy, when each busy topic's branch can take the move; before, it waited until no topic was busy. To move it, run `backlog to-store` once the project pins this release (RISA-1312).

### Other changes

- **Self-healing:** every role but the backlog carries the `risa report` rule, and the backlog session files each report as similar, a reopen or a new fix item; a Risa fault goes up with `--risa` (RISA-1289). Close-out lands a done topic's in-progress items (`prd sweep`, `rm`'s done check, finish), and the dispatcher no longer counts a finished topic's swept items as left (RISA-1293, RISA-1308).
- **Reopened sessions:** a reopened orchestrator or planner gets a first message after `--continue`, and the stuck follow-up counts one with no turn since as stalled (RISA-1303).
- **Triage:** a `set` to a topic with no PRD row warns, and the dispatcher's dry run names such items (RISA-1291).
- Fixes: the job tick rechecks a job's state before acting on it (RISA-1282); `risa context` finds a headless session by `RISA_SESSION_ID` (RISA-1191); scripts' `mktemp` calls make their dirs under `TMPDIR` (RISA-1307); a sharded CI run's verdict names the failing job, static or test (RISA-1266); `risa help` lists `report` and `research` (RISA-1311).

## v0.5.6

### Changes a project may need to act on

- Nothing to act on. A project's sessions gain `risa report` in their prompts with this release; no config key changes.

- **`risa report`:** a session sends a tooling fault or an inefficiency, with its evidence and any workaround, to its project's backlog session (`--risa` sends a fault in Risa itself to Risa's backlog; `--upstream` also files an ask report); the same report from the same machine is sent once in 24 hours (RISA-1289).
- **`risa backlog reopen`:** brings back a landed or archived item when its fault recurs (RISA-1289).
- **Ask reports retire with their topic:** the tidy expires a report once its topic is done or archived, not only by age (RISA-1294).
- **Inbox store writes hold up under fleet traffic:** a write backs off with jitter between tries, queues behind a per-machine lock, and names git's error when it fails (RISA-1295).
- **Test runs keep their temp files in one folder:** `risa-tests.noindex`, which Spotlight skips, so a run no longer sets off the scanners (RISA-1300, part 1).
- **Tests leave nothing behind:** they make temp dirs and run child scripts through `loops/test-temp.mjs`, which removes the dirs and ends the process groups even when a test fails or is killed (RISA-1274).
- Test flakes under load fixed: the re-arm job test, a stale backlog lock's guard, and long unit runs that tripped the silence stop now print progress (RISA-1277, RISA-1278, RISA-1286).

## v0.5.5

- CI: `ci/prior-verdict.mjs` finds a passing `ci/` verdict for a commit or a same-tree parent and records it, so a main-push or PR run can skip its suite. A project opts in from its workflow (project config doc, _CI's prior verdict_).

## v0.5.4

### Changes a project may need to act on

- **The preferences doc can live in the store:** with `inbox.planning` on, `backlog to-store` now moves `paths.preferences` into the inbox store too (once no topic is busy); the skeptic brief, the project check and the backlog, tender and plan prompts read it from there, and the new `backlog prefs pull|save|show` reads and writes it. To move it, run `backlog to-store` once the project pins this release; without `inbox.planning`, nothing changes (RISA-1240).
- Tier data: optional `toolingTier`, the CI tier a tooling-only change waits for (default none).

## v0.5.3

### Changes a project may need to act on

- **Affected-only slice checks:** a slice whose plan gives no `Check:` field now runs only the tests its diff affects, through the new config key `commands.affectedTests` (`loops/docs/project-config.md`), in place of the whole suite. To use it, set `commands.affectedTests` once the project pins this release; without it, the check runs as before (RISA-1254).
- **The dispatcher's finish and `risa rm`** now leave a topic alone while it has items not landed or slices left, even when its `prd/` branch is fully merged into main; before, a landing during an orchestrator handover could tear the lane down. A `## Slice <n>` heading past the _Status_ table's last row, and a Slice cell holding a title after its number, now count as slices left. Nothing to do (RISA-1248).

### Other changes

- Plan sync: an edit a sync couldn't save to the store is saved by the next sync (RISA-1242); a sync whose store pull fails still finishes its merge with the branch's plan copies kept (RISA-1239); a sync with the store down and no cached clone stops with one line, not a stack trace (RISA-1241); its merge keeps git's conflict noise to itself (RISA-1243).
- `risa backlog prd list` reads the cached plan store with no git call per file, and answers in about a second (RISA-1250).
- Risa's own CI runs its tests in four shards beside a static job and joins their verdicts; a `prd/` or `hotfix/` pull request runs nothing, since its `ci/` push runs the same code (RISA-1255, RISA-1256).
- The format check skips the excluded store plan copies (RISA-1246); `risa tidy` asks about branches whose tree still carries `plans/` (RISA-1236); `risa.json` sets the landing batch window to 15 minutes (RISA-1203).
- Slice rotation's start wait scales with the load (RISA-1251); the tidy-cli and project-check golden tests hold under full-suite load (RISA-1244, RISA-1247).
- `fixes-rules.md` says where it lives under `inbox.planning`, and `pr.sh`'s review line is reworded (RISA-1238); the self-recovery-4 spike moved into the store's research notes (RISA-1237).

## v0.5.2

### Other changes

- Risa's own ship hooks (`release/ship.mjs`) refuse a release whose `## Unreleased` holds no list line while `feat` or `fix` commits came since the last tag, in `check` and again before the release commit (RISA-1228).

## v0.5.1

### Other changes

- A release older than a project's pin now follows its `risaVersion` even when the project's config holds keys only a newer release knows: the pin is read without validating the config's other keys, where the older release used to refuse the config. Nothing to do (RISA-1225).
- v0.5.0's section lists the changes a project may need to act on, and `loops/docs/ship.md` says ship fills them from `git log <prev>..HEAD` before tagging (RISA-1226).

## v0.5.0

### Changes a project may need to act on

- **The tender:** the dispatcher's keep-alive now opens a `tender` session by default (main checkout, sonnet, `RISA_TENDER_MODEL` to change it): it nudges stalled orchestrators, closes out idle standing topics through the close-out answer, restarts a dispatcher that died, moves registry rows to the user's stated priorities, takes the dispatcher's stall questions first for `RISA_TENDER_MIN` (30) minutes and files a report (topic `tender`) for each act; the backlog session leaves the lanes to it. To turn it off, set `RISA_TENDER=off` in the dispatcher's environment (`RISA_KEEP_SESSIONS=off` stops every kept session) (RISA-1036).
- **Report expiry and ask archiving:** every dispatcher tick now tidies the asks: a report filed over 3 days ago is dismissed (`expired: true`), and an ask no longer listed (answered or dismissed) over 1 day ago moves to the asks folder's `archive/`, read-only but still found by id. Nothing runs it until the tick, so the first tick after the upgrade sweeps every old one at once (on one project, 130 reports dismissed and 185 asks archived). `RISA_ASK_REPORT_DAYS` and `RISA_ASK_ARCHIVE_DAYS` set the ages; `risa asks --tidy` runs it by hand (RISA-429).
- **`risa job`:** `start`, `run`, `wait`, `list`, `show`, `stop`, `agent` and `tick` run a long command under a runner of its own (records and logs in `.loops/.jobs/`, `RISA_JOBS_DIR`), so it outlives the session that started it; the prompts now run long work (checks among it) as jobs, the dispatcher runs `job tick` each tick and `risa tidy` removes old ended jobs. Nothing to do; `job agent` (a headless side agent) runs only where the machine config's `headless` lists `side` (RISA-913, RISA-1202).
- **Headless slices:** on a machine whose config's `headless` lists `slice`, `risa slice` starts each new slice as its own Claude Code background session (`slice-<topic>-<n>`, on the plan's `Model:`), with no tab or subagent, and `risa slice <topic> <n> --restart` restarts one; the usage kill and the swap end them. Off unless `headless` (`plan`, `prd`, `slice`, `side`) names the kind: add it to turn it on (RISA-438, RISA-912).
- **The question go-between:** while the main backlog session is live, a tab session's `risa ask` question is filed `push: "go-between"` and the backlog session relays it to the user and decides the push (`asks --relay`, `asks --relayed`), the asker sending no PushNotification; one not relayed within `RISA_ASK_RELAY_MIN` (10) minutes, or whose go-between has gone, is pushed by its asker or, for a headless, ended or dispatcher asker, by the dispatcher. Nothing to do; a report over a day old is marked stale for the go-between to re-check (RISA-467, RISA-429).

### Other changes

- `inbox.planning: true` keeps the backlog, its PRD table and the archive in the inbox store; `risa backlog to-store` moves an existing backlog there (private store, one trunk commit).
- `risa backlog plans pull|save|status|show <topic>` keeps a store topic's plan as a pulled copy in a worktree, saved back in one store commit (refused when the store's copy changed since the pull); with `inbox.planning`, `prd list` counts a plan only in the store as planned.
- `risa backlog plans pull <topic> --new` gives a topic neither the trunk nor the worktree's HEAD holds an empty store copy (`new store topic: <topic>`); with `inbox.planning`, `land`, `rm`, the landed checks and the fleet's offer read a store topic's plan from the store, and `land` and `rm` refuse unsaved store edits; `new prd` and `new plan` pull the topic's copy at start, and the planner's and orchestrator's prompts save it to the store in place of committing it.
- `risa backlog to-store` also moves the plans folder's PRDs, plans and histories into the store (on a project already on `inbox.planning`, only those), skipping and naming a topic that is running or being planned; a rerun moves the skipped ones (RISA-1214).
- `risa message --console` files a signed console message (one JSON object `{ id, to, text, sentAt, sig }` on stdin, `to` `backlog`; HMAC-SHA256 with `console.key` in `RISA_CONSOLE_DIR`, else `~/.risa/console/`) in the project's mailbox with `via: "console"`. `messages` and the tool-call note print it `from the user (console)` only when its signature verifies; otherwise as a peer's, marked `(unverified console claim)`. The backlog prompt takes a verified one as the user's word and relays questions in console mode. `context --all --json` gives each row a `label`: the session's flavor label, `null` under flavor `none` (RISA-1215).

## v0.4.0

- `inbox.md` gains a last section, _Research notes_: where notes live in the inbox store and the four `research` verbs.
- New `risa research <list|show|edit|append>` keeps research notes (`research/<topic>.md`) in the inbox store, shared by every project and machine; the backlog prompt's hand-off rule points to it.
- Risa runs on Linux, or a Mac without iTerm2: sessions open as windows of a tmux session, `risa` (`tmux attach -t risa`), notifications go through `notify-send`, and `risa autostart` writes a systemd user service and timer; a Mac with iTerm2 is unchanged. `RISA_HOST_TABS=iterm|tmux` and `RISA_HOST_AUTOSTART=launchd|systemd` force a host (RISA-1102).
- `orchestrator.md` gains _Docs at landing_, the section the orchestrator prompt already cited: where a wave's decisions go, trimming, the docs budget, then `status-trim` (RISA-1130).
- `planner.md` gains _What to ask_, the section the planner prompt cited (a project's additions under the same heading now end it instead of following the doc) (RISA-1174).
- `planner.md` gains _Landing a plan branch_, the section the planner prompt cited: the plain local landing of a plan branch (RISA-1174).

## v0.3.0

- **Breaking: the pin picks the release.** Run from a release, `risa` in a project whose config sets `risaVersion` runs `~/.risa/releases/v<pin>`, whatever `~/.local/bin/risa` links to; when that release isn't installed it refuses (exit 2) with `risa: this project pins v<pin> (risaVersion) but it isn't installed: risa install <pin>`. Before taking this release, a project pinning a release not installed on its machine runs `risa install <pin>` there or bumps its pin; `risa ask` and `risa asks` still run (RISA-1017).
- `risa install <version> [--from <url>]` clones a release tag into `~/.risa/releases/v<version>`, runs the machine check there and prints `install=` and `link=` lines; it never relinks `~/.local/bin/risa` (RISA-1017).
- `risa init --prefix <kind>=<prefix>` (repeatable; kinds `prd`, `slice`, `plan`, `hotfix`) sets `branches.prefixes`, and `risa config check` checks the current repo's config and prints `config ok: <file>`; run from a release, the loader reads the current repo's config, not Risa's own (RISA-1092).
- Risa is MIT licensed (`LICENSE`), and the README is rewritten for someone new to it (RISA-1017).

## v0.2.8

## v0.2.7

## v0.2.6

## v0.2.5

- A new generic doc, `ship.md` (`risa doc ship`), for `risa ship <version>`: the title _# Ship_ only, no `##` headings, so _Ship_ is its last section (RISA-1053).
- New `##` sections others already pointed at: `machinery.md` gains _The dispatcher_, _The load gate_ and _Recorded sessions_; `orchestrator.md` gains _Rules across PRDs_ and _The check gate_ (RISA-1051).
- Role additions can target a section: an additions `## <Heading>` that names one of the generic doc's `##` headings ends that section instead of following the doc; the rest still follow it (`project-config.md`, RISA-1049).
