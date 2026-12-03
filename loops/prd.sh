#!/usr/bin/env bash
# prd <command>: one front door for running PRDs in parallel worktrees.
# Run it from any worktree. Each command is a thin wrapper; the scripts beside
# this one document the details.
set -euo pipefail
# shellcheck source=lib.sh
source "$(dirname "$0")/lib.sh"
bin=$(dirname "$0")
# The model plan, backlog and hotfix sessions run on unless --model names another.
agent_model=opus
# Every command runs on .nvmrc's Node, whatever shell called it.
use_node || true

usage() {
  cat <<USAGE
${prd_cmd} <command>

  See what's going on
    status                    every worktree: branch, changes, dev server link; sessions (managed or by hand);
                              the dispatcher (running, paused and why, stopped; its last line) and its code (current or
                              stale); lease holders; the load;
                              the workers (each lease, ${prd_cmd} command and slice agent: age, usual time, state)
                              the waits (each live job watch: id, condition, role, age; restarting while re-armed)
    status --short            only the counts (PRD worktrees of the cap, slices in flight, sessions live), the
                              holds, the dispatcher's line and anything stuck or dead (a stuck session, a check
                              over its usual time, a RISA: flag)
    status-watch [seconds]    status, redrawn every few seconds (default 5) until Ctrl-C
    watch [topic] [--json] [--wait [--timeout <s>]]   each slice agent's state (ok, slow, quiet, no-progress,
                              stopped, unknown) and the next action (none, nudge, restart, skeptic); --wait
                              blocks until there is one and exits with it (75 at the timeout), run in the background
    watch [topic] --mark <slice> nudged|replied|restarted|left|asked [--until <ISO|+30m>] [--ask <id>]
                              record what was done (.loops/.watch/<topic>/; left: its recheck time)
    watch [topic] --handoff <n>   print slice n's hand-off (its at, head and text) and raise it; exit 1 with none
    tend [--json]             the tender's list: live or none, then each lane problem (a stall, a dead
                              dispatcher, a report, inbox lines) and its step (nudge, answer, to-user,
                              to-coordinator, restart, file, ingest) with the line to run
    tend --mark <key> nudged|answered|restarted|handed   record what the tender did (.loops/.tender.json)
    tend --watch              exit printing the keys of items new since it started (every \$RISA_TEND_POLL s, 30)
    coordinator [--json]      the coordinator: live or none, then each open note on the hub (its id, age, text)
    coordinator note <text>   file a thread in flight as a note on the hub (at most 500 characters); prints its id
    coordinator done <id>...  remove those notes (a thread closed)
    ready [topic]             the ready-to-land report: link, what it addresses, blockers
    backlog <command>         the backlog and the PRD registry: ${backlog_cmd} help lists its commands

  Start and stop work
    start <topic> [--by-user]   create (or resume) a PRD's worktree and stack; prints how to open its orchestrator;
                              a design topic needs a design review's go for its current plan (--by-user: the
                              user's word starts it anyway)
    anchors [topic] [--base <ref>]   the plan's anchors on <ref> (default $trunk), run at PRD start: every
                              backticked path in an unmerged slice exists there and every symbol named
                              beside a path is in that file; warns (exit 0) on misses and line numbers,
                              exits 1 on a slice's fields error (an unknown Model)
    dispatch [--every <s>]    the dispatcher, left in a tab of its own: every minute it plans, starts and
                              reopens PRDs by itself, one action a tick, in the registry's row order; new code
                              on the main checkout re-execs it between ticks. Every exit logs why and marks
                              .dispatch.json stopped; status reads a gone pid with no mark as dead (a crash)
    dispatch --once|--dry-run one tick; --dry-run only shows the next action and every reason
    dispatch --pause [<why>]|--resume|--stop   the brakes, from any shell (the hold flag is the row's:
                              ${backlog_cmd} prd set <topic> flags+=hold why="<reason>" holds it with its reason)
    dispatch --restart        stop it (as --stop) and start one on the release the tool's command points to now,
                              in a background tab, keeping its --every and keep-alive state; none running: starts one
    queue <topic>             put the topic first in the PRD registry and return: the dispatcher takes it next
                              (or, with none running, says to start one or ${prd_cmd} start <topic>)
    plan <topic> [--open] [${backlog_id_prefix}n …]   a docs-only worktree for writing a PRD and plan; --open starts its
                              planning session here (from a tool call, with no terminal: in a background tab)
                              (it decides, writes both, lands them; few questions)
    plan                      no topic: a backlog and inbox planning session in the main checkout, here
                              (on opus, a \`design\` row's planner on Fable; --model <m> runs that one session on model m)
                              (it reads the backlog and helps you decide what's next; its Remote Control
                              name and tab title are a captain's, a new one each session; its record stays backlog)
    inbox [--model <m>]       the inbox agent: you tell it ideas in plain words (here or from the phone) and it
                              adds, rewords, moves or removes inbox lines on origin/dev; Opus at low effort
                              (--model <m>: another model, this session only; a reopen or rotation is Opus),
                              Remote Control "inbox", opened in its own directory outside the repository (\$RISA_INBOX_DIR, default ~/.risa/inbox; created);
                              the dispatcher keeps it open once you have opened it by hand and trusted the folder
    home [take <project|inbox>]   which machine is each project's home (and the inbox session's), from the
                              inbox store's homes.json; take moves one here: another machine's dispatcher
                              then leaves it alone within about five minutes (a project with inbox only)
    slice <topic> <n>         a slice's worktree (orchestrators run this); a stack only for Stack: yes
    slice <topic> <n> --restart   a headless slice's session on its existing worktree: stop it, start it again
                              with the --continue prompt (a dead one after a limit too); nothing else
    hotfix <name> [--open] [--model <m>] [--by <who>] [--item <id>] ["<the fix>"]   a stackless worktree on ${hotfix_prefix}<name> from
                              the trunk (main), for a fix outside any PRD (reused if it exists); --open starts its session here
                              (with no terminal, as from a tool call, in a new background tab)
                              (on opus; --model <m> for another model)
                              (--by user|coordinator|tender|orchestrator|agent: who started it, in its record;
                              default user from a terminal, else agent, and a session acting on the user's ask passes --by user)
                              (prompt hotfix <name> ["<the fix>"] is that session's first prompt)
                              (user-started: lands on your word; any other: the session picks --pr or --local and lands)
                              (--item <id>: the item's title and notes are the brief when none is given; a done item, or one
                              a live hotfix claimed, refuses; once the session opens, the item is in progress with a note
                              naming this hotfix; a name of the command's own words or not a worktree name refuses)
    stack up|down [name]      add or remove a worktree's dev stack (slot, env files, Compose, seed)
    rm <name> [--force]       remove a worktree, its stack, its test database and, if merged, its branch
                              (from inside a ${prd_prefix} or ${plan_prefix} worktree, by its own session: then ends it)
    gc [--list|--yes]         merged slice worktrees and stacks stopped over a day: list, ask, remove
    reclaim [--list|--yes]    disk: merged worktrees, dangling Docker volumes and images, check builds and
                              Vite caches, with sizes; frees them after a yes
    tidy [--yes] [--json]     leftovers sorted into safe (merged slice and landed plan worktrees, dead tickets,
                              orphan test databases, stale remote refs, dangling stack volumes, old hang
                              logs, ended records, finished items whose topic has no ${prd_prefix} worktree) and ask
                              (finished-looking live sessions, branches without a worktree, registry rows
                              that look done); --yes removes the safe
                              ones and files the ask list as one report (prompt tidy: the haiku brief)
    ship <version> [--dry-run] [--from <phase>] [--at <sha>] [--by user|coordinator] [--for <id>]   ship a version through the project's hooks, one phase each:
                              check (hooks.shipCheck), ship (hooks.ship), smoke (shipSmoke), notify (shipNotify);
                              a failed ship resumes where it stopped (.loops/.ships/<version>.json), --from reruns
                              from a phase; --dry-run runs only the checks; --at sets RISA_SHIP_AT for every hook
                              (else check's tip= sets it for the later ones); one report when it ends. Only on your word;
                              --by coordinator --for <id> ships an urgent fix's next patch alone (ship-starter.mjs)
    release safe <version> [--project P] [--by WHO]   mark a shipped release safe on the hub (project risa,
                              by backlog by default): only a safe release is a project's pin-bump target
    release list [--project P]   each shipped release: its ship time and safe (when, by whom) or not safe
    finish <topic> [--dry-run] [--json]   a landed topic whose orchestrator stopped short: ends its idle
                              recorded sessions, then rm <topic> (never --force), and files one report;
                              a code tail, dirty or busy worktree is kept and reported instead
    cost [<topic>] [--json] [--ci] [--since <date>] [--until <date>] [--day <date>] [--by-day]   tokens by model
                              for a topic's planning, orchestration and each slice, from the hub's cost rows (kept by
                              rm) and live transcripts; no topic: a line each; --since/--until (UTC days, inclusive)
                              or --day: that range only; --by-day: a line per day; --ci: the CI turns' tokens, their
                              share, the runs and the tokens per run; no hub (hub.url) or a down hub: an error
    cost --items [--since <date>] [--until <date>] [--json]   weighted tokens (priced as Opus 5.5 input) per
                              landed item, a line per day and kind (fix, design, feature) split into planning,
                              orchestration and slices, and a total
    cost import               put each old .loops/.cost/<topic>.json on the hub (dated from transcripts still on
                              disk), the files left as they are; safe twice
    types link [--check]      in a project: link .risa-types to the pinned release's console types; --check: exit 1
                              unless it does
    test-db status|up|down|list|use   the shared test Postgres (a database per worktree), on the testDb hook's
                              port (Risa's :5438, Caretook's :5436)
    db migrate [--db <url>] [--dry-run]   bring the fleet hub's schema up to date (safe twice, and from two machines at
                              once; a contract file waits for every project's pin); --db <url>: that database, no pins,
                              no machine config; --dry-run lists what's pending
    db status                 the hub's URL (no password), reachable or not, its schema, the lowest this release
                              needs and the pending files; with no hub (machine.json hub.url, RISA_HUB_URL): exit 1
    db state [--json]         the fleet's machines from the hub's facts: each tender's release and age, its sessions
                              and accounts, logins shared across machines, and the problems; no facts table: exit 1
    db setup [--dry-run]      ready this Mac's Homebrew Postgres as the hub (start at login, the tailnet address,
                              the pg_hba.conf line, the fleet role and database), changing nothing already right;
                              the URL goes to ~/.risa/hub-url, never the terminal; --dry-run says what it would do
    db dump                   pg_dump the hub into ~/.risa/hub-dumps, the newest 7 kept (nightly on the hub's machine)
    db drill                  on the hub's machine: rebuild this machine's state in a scratch database and restore
                              the newest dump into another, both dropped; a line per step, exit 1 on any failure
    db reader [--dry-run] [--rotate]   on the hub's machine: the read-only role fleet_read (its grants and
                              pg_hba.conf line) for a reader such as risa-console, its URL in ~/.risa/hub-read-url
                              (0600), never the terminal; a rerun keeps the password, --rotate sets a new one
    db rotate [--wait <seconds>] [--without <machine>]...   on the hub's machine: a new password for the hub's
                              role, staged on every machine through the hub first, set only once all hold it (waits
                              --wait seconds, 120); --without leaves a retired machine out; never shown
    recover [--at HH:MM] [--wait] [--no-agent] [--unattended]   after a restart, crash or usage limit (one at a
                              time): Docker, stale locks, the test Postgres, stacks one at a time (a cut-off migrate
                              reruns), servers, then, only when all of those recovered, the dispatcher in a background
                              tab when it was running (its intent kept until it holds its lock); then the recovery agent here
                              (claude --remote-control recover) tells live orchestrators and planners to carry
                              on and reopens dead ones, leaving managed ones to a running dispatcher
                              (--no-agent: stop before it; --unattended: no terminal, the agent in a background tab, one
                              report on failure); --at waits until then,
                              --wait probes claude every 10 min; recover --dry-run [--json] only shows what it would do
    down                      before a planned restart: record what's up (the dispatcher too), stop the
                              dispatcher, servers, stacks, the test Postgres
    down --stay [<why>]       the same, and stay down: nothing brings it back by itself (the watchdog,
                              recover --unattended) until ${prd_cmd} recover by hand
    autostart install|remove|status   the LaunchAgent or systemd units (yours to install) that run the watchdog at
                              login and every 5 minutes from the main checkout; status: loaded, each tool on its PATH
    watchdog [--dry-run [--json]]   recover --unattended only on a reboot or crash (a down record older than
                              the boot, the dispatcher's dead lock, a hand-opened session gone); never while
                              stay-down, paused, limited or recovering; failures back off to 30 min, one report
    open <name> [--print]     reopen a recorded session in a terminal tab (iTerm2, else tmux): claude --continue
                              when a PRD, planner or hotfix worktree has a saved conversation, else a fresh one
                              with the resume prompt; backlog and recovery sessions (main checkout) always open fresh
                              (--background: the terminal stays where it is and the selected tab stays selected)
    end [<name>]              end a recorded session, or with no name the calling shell's own (a finished
                              session; ${prd_cmd} rm ends a finished orchestrator or planner itself); its tab closes
    bye [--dry-run] [--json] [--handed <path-or-branch>]...   a session's hand-over check, when the user says
                              just "bye": clean (no uncommitted or unpushed work, worktree, branch, stack, server,
                              running lease, background job or open question of its own left), it prints the hand-off
                              line, releases its leases and ends the session (a slice only reports); else it lists each
                              open thing and exits 3, closing nothing; --handed records a worktree or branch the user
                              handed off (kept in the session's record), left out of the open list from then on
    context [--keep "<why>" | --all [--json]]   this session's context size and the limit; --keep leaves it
                              alone for 30 minutes; --all lists every live session
    activity [--json] [--session <name>]   each live session's state (working, idle, waiting-on-user, unknown)
                              and since when, its running commands, its waiting or running jobs and userAt;
                              its subagents, oldest first: { label (the description), type, model (null:
                              inherits), startedAt, background (async: kept until its completion arrives) };
                              --session: that one alone ([] when it isn't live)
    usage [--json]            the plan's usage limits as the sessions' status lines last read them: the 5-hour
                              and weekly (a gateway's spend limit too) use and reset times, unknown when no
                              reading is newer than \$RISA_USAGE_STALE_MIN (15) min, and the sessions
                              stopped on a rate limit (.loops/.usage/<session>.json)
    account [status] [--json]   the machine config's Claude accounts: each one's folder, plan and usage, which is
                              current (sessions open on it unless their repo pins a folder; ~/.risa/account.json), the pins
    account setup <name>      link backup account NAME's Claude folder to the main one's shared entries (settings,
                              CLAUDE.md, skills, each project's memory, …); real files are skipped, never replaced
    account use <name>        make NAME current with no swap step: running sessions stay where they are;
                              prints how to verify one new session's login and folder
    account swap [<name>] [--why <text>]   make another account current (no name: the other one with the
                              lowest usage); sessions still on the old one are told how to hand off, none ended
    rotate [<topic>] [--mid-wave] [--reason <text>]   replace an orchestrator's session with a fresh one
    rotate --self [--brief <file>]    replace the calling backlog session (or orchestrator) with a fresh one
                              (resume prompt, same name) from a background tab; refuses an uncommitted plan or
                              slice worktrees (--mid-wave: on the user's word); prints the command
                              with no terminal tab (iTerm2, else tmux)
    session request backlog <name> [--brief <file>] [--model <m>]   ask the dispatcher for another backlog
                              session, backlog-<name> (Remote Control "backlog - <name>"); the outcome is a notice
    session requests [--json] the pending requests, and those settled in the last day

    doc <role> [section]      a role's doc as its sessions read it (the generic doc, then the project's
                              additions; or its replacement), or one section of it; no role: the roles
    project-check             the project's own data through the core's readers (the config's paths, tier
                              data, check plan rules, CI lists, role docs, never list, gates, boundary);
                              one line per problem, exit 1 on any; the tooling tests and the check run it first

  Jobs (a long command that outlives its session, in the main checkout's .loops/.jobs; from any folder)
    job start [--label L] [--then "<cmd>"] [--at <time>] [--rearm] -- <cmd…>   start it under a runner of
                              its own and print its id; --then: a follow-up the runner runs once it ends;
                              --at (HH:MM, an ISO time, +<n>m): waiting until then; --rearm: the tick starts
                              it again, once, after its runner was lost
    job run [--label L] [--then "<cmd>"] [--at <time>] [--rearm] -- <cmd…>   start, then wait
    job watch --for <condition> --tell <role> [--label L] [--note "<text>"] [-- <command…>]   a wait: checks
                              the condition (commit:<text>, ci:<sha>, review:<topic>, time:<when>, cmd -- <command>)
                              each minute until met, then tells the role (backlog, orchestrator:<topic>,
                              planner:<topic>) in its mailbox; restarted whenever its runner is gone; prints the id
                              and the job wait line to run in the background
    job wait <id> [--timeout S]   follow its log until it ends; exits with its code (1 lost, 75 at the timeout)
    job list [--mine] [--all] [--json]   running jobs and those ended in the last day (--all: every one); --mine: yours, in this checkout
    job show <id>             its record's fields and its log's last 30 lines
    job stop <id>             stop it (TERM, then KILL); a waiting one ends before it runs; an agent job's
                              session too
    job agent [--label L] [--model M] [--then "<cmd>"] -- "<prompt>"   side work as a headless side session
                              (side-<id>, default opus) under a runner; prints the id: its final message reaches
                              the log (job wait <id>). Only where the machine config's headless lists side
    job tick [--drain <state>] [--dry-run]   re-arm a waiting job whose runner is gone and a lost --rearm
                              one, report a lost one; a line an action (the dispatcher runs it each tick)

  Asks (questions and reports for the dev keeper, in the main checkout's .loops/.asks)
    ask --topic <t> --question <text> --skeptic <id> [--option <a>]… [--recommend <a|n> --defaults|--waits]
        [--blocks now|soon|no]
                              file a question past a skeptic (the dispatcher's own need none); --blocks: blocked
                              now (the default), soon, or not; prints its id and the PushNotification line to send,
                              or, while the main backlog session is live, the relay line (it relays it: send no
                              push; the dispatcher pushes a headless or ended asker's once overdue); a desktop
                              notification, and \$RISA_ASK_NOTIFY <id> <kind> <topic> <text> when set
                              (failures ignored). With a recommendation, --defaults takes it after
                              \$RISA_ASK_DEFAULT_MIN (30) min unanswered; --waits (money, data, a live
                              deploy, a destructive step, a new dependency, compliance) waits however long
    ask --decided --skeptic <id> --topic <t> --question <text> --option <a>… --chose <a|n>   file what a
                              skeptic decided: settled, never pushed, listed under decided for you
    ask --topic <t> --report <text>   file a report (a landed wave, what to try); never pushed (no
                              PushNotification line); the same desktop notification and hook
    ask --wait <id> [--timeout <s>]   print the answer once there is one (exit 0; 75 at the timeout);
                              applies a due default and says so; 76: no go-between relayed it in
                              \$RISA_ASK_RELAY_MIN (10) min: send the printed push line, then --wait again
    asks [--json]             the open asks: topic, age, options numbered, the recommended one marked,
                              a defaulting one's countdown; then the ones decided for you
    asks --done <id>          dismiss one (a read report, a question no longer needed)
    asks --tidy [--json]      tidy the queue (the dispatcher does it each tick): reports expire after
                              \$RISA_ASK_REPORT_DAYS (3) days; answered and dismissed asks archive after
                              \$RISA_ASK_ARCHIVE_DAYS (1), read-only and still found by id
    asks --go-between         live or none: whether the main backlog session relays questions
    asks --relay [--reports] [--json]   the go-between's list: unrelayed questions in full, ranked, push yes or no; a count of the reports (--reports: their digest)
    asks --relayed <id> [--pushed]   mark a question relayed (and pushed)
    asks --to-user <id>       the tender hands a stall question held for it to the user (drops its for)
    asks --to-coordinator <id>   the tender hands it to a live coordinator (held \$RISA_COORDINATOR_MIN, 15, min)
    asks --watch              exit printing the ids of questions filed (or overdue) since it started
    answer <id> <n|text>      answer a question by its option's number or in words (wakes its --wait;
                              refused once defaulted)

  Skeptic (a fresh subagent's verdict before an ask or a risky landing, in the main checkout's .loops/.skeptic)
    prompt skeptic ask|land|plan|stall|hard --evidence <file>   print its brief: the rules and the evidence
    prompt skeptic design --topic <t> --evidence <file>   a design topic's plan review (a fresh Opus, never its
                              planner; a conflict reruns on Fable, a second goes to the user); prints its
                              round; a third's findings are the user's, a fourth brief refused without an
                              answered ask since, or --by-user
                              plan, design: --earlier <file> on a later round (the last one's findings, fixes)
    skeptic record --kind ask|land|plan|design|stall|hard --verdict <v> --why "<one line>" [--option <a>]
                              [--question <text> [--offer <a>]… --defaults|--waits]
                              [--trigger charters|running|sent-back]   (hard: Fable's HARD call)
                              [--tip <full sha> --action force|no-review|"decline <thread>"]
                              [--slice <n> --defaults|--waits]   (stall; --waits: a never-list step)
                              record its answer (ask: decide, ask; land: go, no; plan: go, send-back;
                              design: go, findings, conflict; stall: restart, leave, ask; hard: decide, user);
                              design takes --hash <h> (its brief's) and refuses a go once the plan changed;
                              a design go also sets the topic's registry review (its plan's hash), the others clear it;
                              prints the id; counts for \$RISA_SKEPTIC_MAX_MIN (60) min
    skeptic [list] [--topic <t>] [--json]   the verdicts, oldest first

  Notices (one-way lines for other sessions, in the main checkout's .loops/.notices; nothing waits on them)
    notice "<text>" [--for <min>] [--topic <t>]   post one line (200 characters at most); prints its id;
                              it lives 60 minutes, --for up to 1440 (24 hours)
    notices [--json]          the live ones, oldest first: session, topic, age, time left
    notices --done <id>       withdraw one
                              check, sync, slice, browser, pr, ready and land print other sessions' live
                              notices first (stderr, newest first, five lines at most, each once per
                              session); status prints the count; a code
                              landing posts "landed …: sync at your next wave boundary" for six hours

  Report (a tooling fault or an inefficiency, to a backlog session; from any folder)
    report "<what>" [--kind fault|inefficiency] [--evidence "<text>"] [--workaround "<text>"] [--risa] [--upstream]
                              send one report to this project's backlog session (--risa: Risa's own; --upstream:
                              also an ask report for the user); the same report within 24 hours is sent once

  Messages (to another project's backlog session, by name, wherever its home is)
    message <project> "<text>"   send one: to its mailbox on this machine (its main checkout's .loops/.messages),
                              or through the inbox store for its home machine; prints where it went; a project
                              nothing knows (nor this one) is refused with the reason
    message --console         file one signed console message ({ id, to, text, sentAt, sig } on stdin) for the
                              session \`to\` names (backlog, prd-<topic>, a slice's record…): its mailbox when it is
                              live here, else queued for the machine running it; it reads as the user's only when
                              it verifies (console.key)
    messages [--json]         this project's undone messages, oldest first: id, from project and machine, age, text
    messages --done <id>      mark one done
    messages --wait           block until an undelivered message is here, print them, mark them delivered, exit 0
                              (the main backlog session keeps it running in the background)

  Research (notes in the inbox store's research folder, kept beyond the session; from any folder)
    research list [--no-fetch]   each note: topic, last-changed date, first heading
    research show <topic> [--no-fetch]   print a note
    research edit <topic> [--from <file>]   replace a note (text from the file, else stdin)
    research append <topic> [--from <file> | "<text>"]   add a dated section to the end of a note

  Fleet (every project's state, from the inbox store's digests)
    fleet [--json] [--no-fetch] [<project>]   each project's machine, release, lanes, usage, rows, next pick,
                              asks and items; the family's usage: fleet help
    fleet ready [<project>] [--json] [--no-fetch]   can each repo the machine config lists (or the one named)
                              run a start here: checkout, config, work switch, pinned release, a clean trunk
                              equal to origin's after a fetch; every reason when not; exit 1 when any can't
    fleet machines [--json] [--no-fetch]   each machine's record: load, lanes, accounts' percents, tags,
                              the projects it can't run and why; one not written for 60 minutes marked stale
    fleet claims [--json] [--no-fetch] | claims drop <project>/<topic>   which machine runs each topic,
                              a running one unrenewed for 20 minutes marked stale; drop one, whoever holds it
    fleet queue [--json]   the offered starts across projects, least running for their share first, each
                              with whether this machine could run it and why not (the store's last fetched copy)

  Inside a worktree (name or topic defaults to the one you're in)
    serve [name] [--restart|--stop|--built|--dev]   its server in the background (--built: a check build)
    check [--quick "<why>"]   pnpm check (two at once machine-wide, RISA_CHECK_SLOTS; more while the load allows), timed in
                              .loops/.check-times.log, and record that
                              this commit passed; --quick: typecheck, lint, format, every unit test, and the
                              integration and component test files the diff adds or edits, recorded with its
                              reason. On a ${slice_prefix} branch that is all (the slice check, against its ${prd_prefix}
                              branch). On a ${prd_prefix} or ${hotfix_prefix} branch it adds the integration tests related to
                              the diff since the last full pass. It stays quick: what the diff needs beyond it
                              is the landing's CI tier (\`tier\`); the tooling tests join when the diff touches the tooling
                              (docs and tooling-only changes need neither: prd doc orchestrator "The check gate")
    status-trim [topic] [--dry-run] [--next]   keep the plan's _Status_ short (after each landing): move the
                              hand-offs but the latest, and a fixes plan's landed waves (their paragraphs and
                              table rows), to plans/<topic>-history.md, newest first; --next: the next slice number
    lease run [--expect <s>] [--wait <s>] [--label <l>] -- <cmd>…   run a stress or load script under a
                              check lease, with RISA_FREE_CORES (the cores the load leaves free) to cap
                              its workers at; its process group is killed when it ends or is stopped
    wait [check|browser|<kind>] [--timeout <s>]   block until this worktree's check (or that lease kind's
                              holder or queued taker here) is gone; exit 75 at the timeout (default 160 s,
                              under the harness's ~170 s foreground limit), naming it. Wait on a background check
                              with this, never \`pgrep -f\` (it matches itself); on 75, run it again
                              Then it prints the results since the lease was taken; exit 1 on a failure,
                              or with no result recorded (rerun the check)
    check --times [--since <date>]   the check log's summary (runs, median and total minutes, failures,
                              by mode, PRD and step, the ten most-failed test files); runs no check,
                              works from any checkout
    metrics [--since <date>] [--json]   how runs are going: slice and landing durations (count, median,
                              slowest), check times by mode, the flake rate by check and overall, and
                              how many reviewed heads Codex had findings on (out of credits apart),
                              from .loops/.run-log.jsonl, the check log and the flake log; works anywhere.
                              metrics escapes [--since <date>] [--json]: the bugs filed within seven days of
                              each landing (reopening, naming or touching its items' files), and the rate
    sync [--force]            merge dev into this PRD branch when its changes need it (shared or risky
                              files; Markdown isn't shared); --force merges anyway, when you need code
                              another PRD landed. Dev's CI lists always come in (a commit when no merge);
                              a test dev took out of quarantine and changed makes a merge
    browser <check>           one browser check; at most four run at once machine-wide
    browser --changed         the checks this worktree's changes need (--base REF, --list)
    browser --smoke …         any of these in smoke mode: each check's core path only (after a merge)
    browser --suite           the lean end-to-end set, with a table (--timeout S; one retry on contention)

  CI (runs only on request; nothing starts it on a push to dev, staging or main, or on a PR)
    ci run <tier> [--ref <branch>] [--files <file>…] [--wait [min]]   push the commit to ci/<tier>/<branch>, which runs that tier (--files: only those test files, a verdict that is never a gate)
                              (static, unit, integration, components, full; each includes the ones before);
                              --wait blocks for the verdict, exiting by its kind: 0 green, 1 brake, 2 file,
                              3 flake, 4 infra, 5 unknown, 6 time; 75 at the timeout
    ci [<branch>]             the latest whole-tier verdict for the branch's tip (exits by kind, as above)
    tier [--base <ref>]       the CI tier this worktree's commits propose against <ref> (default $trunk), and why

  Land
    land <topic> [-m subject] [--tier <t> [--why "<reason>"]] [--fixes ${backlog_id_prefix}n,…] [--no-review] [--local]
                              [--force] [--skeptic <id>… | --by-user]
                              merge ${prd_prefix}<topic> into dev (only when the dev keeper says so) through its
                              PR: merged on GitHub once its head is the local tip and Codex's verdict is
                              clean and the CI gate passes, then dev-sync (--tier: the tier to wait for, by
                              default the diff's proposal; below it needs --why; --fixes: the dev brake
                              this landing fixes; --force (skip the gate) and --no-review (skip the verdict)
                              need a land skeptic's go for this tip or --by-user; out of credits needs neither;
                              --local: a local merge, the fallback, on their word)
    land ${hotfix_prefix}<name> --pr|--local [-m subject]   a hotfix: the user chooses only for one they started
                              (ask "PR or local?"); any other's session chooses itself
    land ${plan_prefix}<topic>         a plan branch: always a local merge
    land --resume <branch>    a landing cut off midway: finish it if it merged, else undo it (land again);
                              exit 3 asks (an unknown state, or a merge that isn't its own)
    review <topic|branch> [--json] [--wait [min]] [--again] [--reply <threadId> <text>] [--resolve <threadId>]
                              Codex's verdict on the branch's open PR into dev (clean, findings, waiting,
                              stale) and its findings; --again asks Codex again, --reply answers a thread
                              (before --resolve), --resolve closes a fixed or declined thread, --wait polls until Codex answers on the head (exit 0/1/2, 4 out of credits, 75 timed out);
                              a clean verdict carries over a plain dev merge
    pr <topic|${hotfix_prefix}name> [-m subject] [--tier <t> [--why "<reason>"]]   push dev (fast-forward only) and the branch, then open its PR into
                              dev, or update the open one (title: the landing subject; body: backlog items,
                              the tier and its CI verdict on the tip); ${plan_prefix} branches are refused
    dev-sync [branch]         bring the main checkout's dev up to origin/dev after a GitHub merge (land runs
                              it): fast-forward, replay unshared backlog commits, or merge; never stops on the inbox

  prompt orchestrator|plan|slice <topic> [n|--auto]   the first prompt for a session (prompt backlog: no topic)
                     recover: the recovery agent (${prd_cmd} recover opens it)
                     tidy: the cleanup brief for a cheap session (haiku), repeated with /loop
                     skeptic ask|land|plan|stall|hard --evidence <file>: the brief for a fresh skeptic (hard: Fable)
                     skeptic design --topic <t> --evidence <file>: a design topic's plan review
                     orchestrator <topic> --resume [--auto]: take over after an interruption
                     slice <topic> <n> --continue: pick up an interrupted slice
USAGE
}

# bin/risa hands over the route it looked up as a leading `--route <record>`; called
# directly (the service job, the dispatcher, land.sh, the rotation scripts), prd.sh
# looks it up itself below.
route= route_given=0
if [[ ${1:-} == --route && $# -ge 2 ]]; then
  route=$2 route_given=1
  shift 2
fi
cmd=${1:-help}; (($#)) && shift

# The command's route (route.ts over the table in routes.ts, RISA-1902): one line, its
# fields split on the unit separator, read and never evaluated. An unknown word (exit 3)
# leaves it empty and falls to the case's default arm, which prints the usage as before;
# any other failure is the command's: there is no second route.
route_rc=0 route_err=
if ((!route_given)); then
  route_errf=$(mktemp "${TMPDIR:-/tmp}/risa-route.XXXXXX")
  route=$(node "$bin/route.ts" "$cmd" 2>"$route_errf") || route_rc=$?
  route_err=$(cat "$route_errf"); rm -f "$route_errf"
fi
if ((route_rc == 3)); then
  route=
elif ((route_rc != 0)); then
  [[ -z $route_err ]] || printf '%s\n' "$route_err" >&2
  route_node=$(node -v 2>/dev/null || true); route_major=${route_node#v}; route_major=${route_major%%.*}
  if [[ $route_major =~ ^[0-9]+$ ]] && ((route_major < 24)); then
    echo "risa: the route lookup needs Node 24 or newer (this is $route_node)" >&2
  fi
  exit 1
fi
IFS=$'\x1f' read -r route_name route_spellings route_kind route_context route_file route_runner \
  route_defaults route_pass_word route_words route_main route_help route_gone route_notices \
  route_config <<<"$route" || true
# A front command runs through bin/risa, before this script and its setup.
if [[ $route_kind == front ]]; then
  echo "risa: $cmd runs through bin/risa (risa $cmd)" >&2
  exit 1
fi

# <command> --help (or -h) as the first argument prints that command's lines
# from usage(), or the whole text when it has none, and exits 0 before the
# command runs: nothing made or changed (RISA-1086). The commands whose scripts
# answer --help themselves keep doing so.
known_cmds=" status ls status-watch ready watch metrics land serve browser rm stack gc reclaim tidy finish cost ci
  wait test-db testdb prompt doc project-check queue status-trim anchors dispatch recover down autostart watchdog
  open end bye rotate context session review pr tier dev-sync plan inbox slice home hotfix start check sync ask asks
  answer skeptic notice notices usage ship help tend "
known_cmds+=" message messages fleet job db activity "
known_cmds+=" coordinator release "
self_help=" browser down end open reclaim recover rotate bye dispatch finish queue tidy watchdog doc "
# cmd_usage <command> → its lines from usage(): each entry that starts with the
# command's name, and the indented lines that carry it on. None: the whole text.
cmd_usage() {
  local name=$1 out
  case $name in ls) name=status ;; testdb) name=test-db ;; esac
  out=$(usage | awk -v c="$name" '
    { match($0, /^ */); ind = RLENGTH }
    ind >= 2 && ind <= 4 && length($0) > ind { split(substr($0, ind + 1), w, " "); on = (w[1] == c) }
    /^$/ { on = 0 }
    on { print }')
  if [[ -n $out ]]; then printf '%s\n' "$out"; else usage; fi
}
if [[ $known_cmds == *" $cmd "* && $self_help != *" $cmd "* && (${1:-} == --help || ${1:-} == -h) ]]; then
  cmd_usage "$cmd"; exit 0
fi
# From a shell whose folder is gone (lib.sh's RISA_GONE_CWD: a worktree `rm` removed,
# RISA-1200), only the commands that never act on the current worktree run; any
# other would act on the folder lib.sh moved to instead, so it refuses in one line.
gone_ok=" bye land rm status ls doc help end start plan hotfix ask asks answer tend notice notices message messages usage fleet open "
if [[ -n ${RISA_GONE_CWD:-} && $gone_ok != *" $cmd "* ]]; then
  die "$cmd: this shell's folder $RISA_GONE_CWD is gone (its worktree was removed): run it from the main checkout (cd $main)"
fi
# The commands that wrap new.sh and take a topic or name first refuse an
# argument that starts with a dash and isn't one of their own flags, before any
# worktree, branch or session (new.sh's topic rule stays the backstop).
case $cmd in
  plan | start | slice | hotfix)
    skip=0
    for a in "$@"; do
      if ((skip)); then skip=0; continue; fi
      case $cmd:$a in
        plan:--open | plan:--model=* | hotfix:--open | hotfix:--model=* | hotfix:--by=* | hotfix:--item=*) ;;
        slice:--restart | slice:--continue | start:--by-user) ;;
        plan:--model | hotfix:--model | hotfix:--by | hotfix:--item) skip=1 ;;
        *:-*) { echo "$cmd: unknown flag $a"; cmd_usage "$cmd"; } >&2; exit 1 ;;
      esac
    done
    ;;
esac
# The notice board (notice.mjs): other sessions' live notices on stderr, newest
# first, five lines at most and each once per session, before the commands that
# touch shared work. It never fails the command (an unreadable board prints
# nothing).
notices_dir=${RISA_NOTICES_DIR:-$loops/.notices}
here_session() {
  local h; h=$(here_name)
  if [[ -n ${RISA_SESSION:-} ]]; then echo "$RISA_SESSION"
  elif [[ $h == plan-* ]]; then echo "$h"
  elif [[ -n $h ]]; then echo "prd-$(topic_of "$h")"; fi
}
case $cmd in
  check | sync | slice | browser | pr | ready | land)
    [[ $cmd == check && " $* " == *" --times "* ]] ||
      RISA_NOTICES_DIR=$notices_dir node "$bin/notice.mjs" gate --self "$(here_session 2>/dev/null)" 1>&2 2>/dev/null || true
    ;;
esac
# A pass command (its route's kind) starts its file here, with its route's variable
# defaults (each set to a folder under .loops when unset), the words its route puts
# first, the user's, and --main where its route says.
if [[ $route_kind == pass ]]; then
  route_list=()
  [[ -z $route_defaults ]] || IFS=, read -ra route_list <<<"$route_defaults"
  for route_def in ${route_list[@]+"${route_list[@]}"}; do
    route_var=${route_def%%=*}
    route_dir=$loops/${route_def#*=}
    export "$route_var=${!route_var:-$route_dir}"
  done
  route_args=()
  [[ -z $route_pass_word ]] || route_args+=("$cmd")
  if [[ -n $route_words ]]; then
    IFS=, read -ra route_list <<<"$route_words"
    route_args+=("${route_list[@]}")
  fi
  [[ $route_main != before ]] || route_args+=(--main "$main")
  route_args+=("$@")
  [[ $route_main != after ]] || route_args+=(--main "$main")
  case $route_file in
    loops/*) route_path=$bin/${route_file#loops/} ;;
    *) route_path=$bin/../$route_file ;;
  esac
  if [[ $route_runner == node ]]; then
    exec node "$route_path" ${route_args[@]+"${route_args[@]}"}
  fi
  exec "$route_path" ${route_args[@]+"${route_args[@]}"}
fi
case $cmd in
  status-watch)
    every=${1:-5}
    [[ $every =~ ^[0-9]+$ ]] && ((every > 0)) || die "status-watch takes a whole number of seconds (default 5)"
    trap 'echo; exit 0' INT TERM
    while :; do
      # Collect first, then redraw, so the screen never sits empty while ls.sh
      # runs. A failed poll shows its error and the watch carries on.
      out=$("$bin/ls.sh" 2>&1) || out+=$'\n'"(${prd_cmd} status failed; retrying)"
      [[ -t 1 ]] && printf '\033[H\033[2J\033[3J'
      printf '%s\n\n%s  ·  every %ss  ·  Ctrl-C to stop\n' "$out" "$(date '+%H:%M:%S')" "$every"
      sleep "$every"
    done
    ;;
  watch)
    t=""
    [[ ${1:-} == "" || ${1:-} == -* ]] || { t=$1; shift; }
    if [[ -z $t ]]; then h=$(here_name); [[ -n $h ]] || die "watch: name a topic, or run it inside its worktree"; t=$(topic_of "$h"); fi
    RISA_SESSIONS_DIR=${RISA_SESSIONS_DIR:-$loops/.sessions} RISA_ASKS_DIR=${RISA_ASKS_DIR:-$loops/.asks} \
      exec node "$bin/watch.mjs" "$t" "$@" ;;
  metrics)
    exec node "$bin/metrics.mjs" --main "$main" --run-log "${RISA_RUN_LOG:-$loops/.run-log.jsonl}" \
      --check-log "${RISA_CHECK_LOG:-$loops/.check-times.log}" \
      --flake-log "${RISA_BROWSER_FLAKES:-$loops/.browser-flakes.log}" "$@" ;;
  # The project's dev server and test database, through the config's hooks.
  serve) serve_stack "$@"; exit $? ;;
  wait)
    kind=check
    [[ ${1:-} == "" || ${1:-} == -* ]] || { kind=$1; shift; }
    exec "$bin/lease.sh" wait "$kind" "$@"
    ;;
  test-db | testdb)
    # The hook runs from the main checkout, so `use`/`create` with no name name the
    # .loops worktree the shell is in (RISA-1582).
    if [[ $# -eq 1 && ($1 == use || $1 == create) ]]; then
      here=$(here_name)
      [[ -z $here ]] || set -- "$1" "$here"
    fi
    stack_hook testDb "$@"; exit $?
    ;;
  queue) work_switch queue; exec node "$bin/queue.mjs" "$@" ;;
  status-trim)
    t=""
    [[ ${1:-} == "" || ${1:-} == -* ]] || { t=$1; shift; }
    if [[ -z $t ]]; then h=$(here_name); [[ -n $h ]] || die "status-trim: name a topic, or run it inside its worktree"; t=$(topic_of "$h"); fi
    exec node "$bin/status-trim.mjs" "$t" "$@"
    ;;
  anchors)
    t=""
    [[ ${1:-} == "" || ${1:-} == -* ]] || { t=$1; shift; }
    if [[ -z $t ]]; then h=$(here_name); [[ -n $h ]] || die "anchors: name a topic, or run it inside its worktree"; t=$(topic_of "$h"); fi
    exec node "$bin/anchors.mjs" "$t" --base "$trunk" --plans "$(config_get paths.plans)" "$@"
    ;;
  tier)
    tbase=$trunk
    while (($#)); do
      case $1 in
        --base) tbase=${2:?"usage: ${prd_cmd} tier [--base <ref>]"}; shift 2 ;;
        *) die "usage: ${prd_cmd} tier [--base <ref>]" ;;
      esac
    done
    tip=$(git rev-parse HEAD) || die "not in a git worktree"
    proposed=$(propose_tier "$tbase" "$tip" "" "$(git branch --show-current)") || die "can't propose a tier for $tbase...HEAD"
    { read -r ptier; read -r pwhy; } <<< "$proposed"
    echo "$ptier ($pwhy)"
    [[ -z $(git status --porcelain) ]] || echo "(uncommitted changes don't count: commit them first)" >&2
    ;;
  dev-sync) (($# <= 1)) || die "dev-sync: at most one branch name"; dev_sync "${1:-}" ;;
  plan)
    # --model <m> (or --model=<m>), anywhere: this one session's model, passed to claude --model
    # (default: $agent_model, opus; a topic's planner on Fable when its row is flagged design).
    model="" rest=()
    while (($#)); do
      case $1 in
        --model) [[ -n ${2:-} && ${2:-} != -* ]] || die "plan: --model needs a model name (e.g. opus)"; model=$2; shift ;;
        --model=*) model=${1#--model=}; [[ -n $model ]] || die "plan: --model needs a model name (e.g. opus)" ;;
        *) rest+=("$1") ;;
      esac
      shift
    done
    set -- ${rest[@]+"${rest[@]}"}
    if [[ -z $model && -n ${1:-} && $1 != --open ]]; then
      model=$(node "$bin/planner-model.mjs" "$1" "$main" 2>/dev/null) || model=""
    fi
    model=${model:-$agent_model}
    model_args=(--model "$model")
    if [[ ${1:-} == "" || ${1:-} == --open ]]; then
      (($# <= 1)) || die "plan: give a topic before other arguments"
      wrapper=$(cd "$bin" && pwd)/session.sh
      # Its display name is a captain's (captain.mjs), unlike the last; the record stays backlog.
      captain=$(RISA_SESSIONS_DIR=${RISA_SESSIONS_DIR:-$loops/.sessions} node "$bin/captain.mjs" next) ||
        die "plan: couldn't pick the backlog session's captain"
      cd "$main" && exec "$wrapper" backlog --kind backlog -- \
        ${model_args[@]+"${model_args[@]}"} --remote-control "$captain" "$(RISA_CAPTAIN=$captain "$bin/prompt.sh" backlog)"
    fi
    work_switch plan
    topic=$1; shift; open=0 items=()
    for a in "$@"; do
      case $a in
        --open) open=1 ;;
        "$backlog_id_prefix"[0-9]* | "${backlog_former_prefix:-$backlog_id_prefix}"[0-9]*) items+=("$(backlog_id_normalize "$a")") ;;
        *) die "plan: unknown argument $a" ;;
      esac
    done
    dir=$loops/plan-$topic
    [[ -d $dir ]] || "$bin/new.sh" plan "$topic"
    cmd_line="cd $dir && $bin/session.sh plan-$topic -- --model $(printf %q "$model") --remote-control plan-$topic \"\$($bin/prompt.sh plan $topic ${items[*]:-})\""
    if ((open)); then
      if [[ ${RISA_OPEN_HERE:-} != 1 && (! -t 0 || ! -t 1) ]]; then
        # No terminal (a tool call, RISA-1421): as hotfix --open (RISA-1418), claude
        # here would run one turn inline and exit, so open a background tab instead.
        # RISA_OPEN_HERE=1 keeps the session here anyway (the tests' in-place path).
        line="cd $(printf %q "$dir") && $(printf %q "$(cd "$bin" && pwd)/session.sh") plan-$topic --kind plan --topic $(printf %q "$topic") --"
        line+=" --model $(printf %q "$model") --remote-control plan-$topic"
        line+=" \"\$($(printf %q "$(cd "$bin" && pwd)/prompt.sh") plan $(printf %q "$topic")"
        for a in ${items[@]+"${items[@]}"}; do line+=" $(printf %q "$a")"; done
        line+=")\""
        exec "$bin/open-session.sh" --command "$line" --title "plan-$topic" --background
      fi
      cd "$dir" && exec "$bin/session.sh" "plan-$topic" --kind plan --topic "$topic" -- \
        ${model_args[@]+"${model_args[@]}"} --remote-control "plan-$topic" "$("$bin/prompt.sh" plan "$topic" ${items[@]+"${items[@]}"})"
    fi
    echo
    echo "Start its planning session in a new terminal (or rerun with --open):"
    echo "  $cmd_line"
    ;;
  inbox)
    # The inbox session (prompt.sh inbox): Opus at low effort, fast mode off
    # (session.sh gives the inbox kind inbox-settings.json: the context hook,
    # effortLevel and fastMode in one file), opened bare: in its own directory
    # outside the repository, so neither AGENTS.md nor the project's memory loads.
    # --dir and --managed are the reopen's and rotation's (open-session.mjs,
    # rotate-into.sh): the recorded directory, and the dispatcher's record. They
    # pass no --model, so a reopen or rotation is always on the machine config's
    # sessions.inboxModel (machine.mjs inbox-model: opus without it; low effort,
    # for fast, accurate replies); a hand start's --model wins.
    # With an inbox store (the config's inbox group) it is one session for every
    # project on this machine: opened from the main checkout of the inbox keeper
    # (home.mjs inbox-repo: the machine config's first repo with inbox whose work
    # switch is on, the one whose dispatcher keeps it alive; none on: the first
    # with inbox), so its record, name and prompt are the same whichever project
    # runs this. RISA_INBOX_FROM marks the hop, so it is made once; an inherited
    # RISA_SESSIONS_DIR (a session's, under the project it hops from) moves to the
    # keeper's, so the record lands there (RISA-1072).
    if [[ -z ${RISA_INBOX_FROM:-} ]] && config_get inbox.repo > /dev/null 2>&1; then
      home=$(node "$loops_lib_dir/home.mjs" inbox-repo) ||
        die "inbox: no repo in the machine config has an inbox group"
      if [[ -n $home && $(cd "$home" 2> /dev/null && pwd -P) != "$(cd "$main" && pwd -P)" ]]; then
        [[ -z ${RISA_SESSIONS_DIR:-} ]] || export RISA_SESSIONS_DIR=$home/.loops/.sessions
        cd "$home" && RISA_INBOX_FROM=$main exec "$loops_lib_dir/prd.sh" inbox "$@"
      fi
    fi
    unset RISA_INBOX_FROM
    model=$(node "$loops_lib_dir/machine.mjs" inbox-model) || die "inbox: the machine config didn't load"
    dir=${RISA_INBOX_DIR:-$HOME/.risa/inbox} managed=()
    while (($#)); do
      case $1 in
        --model) [[ -n ${2:-} && ${2:-} != -* ]] || die "inbox: --model needs a model name (e.g. opus)"; model=$2; shift ;;
        --model=*) model=${1#--model=}; [[ -n $model ]] || die "inbox: --model needs a model name (e.g. opus)" ;;
        --dir) [[ -n ${2:-} ]] || die "inbox: --dir needs a directory"; dir=$2; shift ;;
        --managed) managed=(--managed) ;;
        *) die "inbox: unknown argument $1 (--model <m>, --dir <d>, --managed)" ;;
      esac
      shift
    done
    fresh=0
    [[ -d $dir ]] || { mkdir -p "$dir" || die "inbox: can't create $dir"; fresh=1; }
    dir=$(cd "$dir" && pwd -P)
    if top=$(git -C "$dir" rev-parse --show-toplevel 2>/dev/null); then
      die "inbox: $dir is inside the git repository $top, where AGENTS.md would load; set RISA_INBOX_DIR to a directory outside any repository"
    fi
    d=$dir
    while :; do
      for f in CLAUDE.md CLAUDE.local.md AGENTS.md; do
        [[ ! -e $d/$f ]] || die "inbox: $d/$f would load into the inbox session; set RISA_INBOX_DIR to a directory with none above it"
      done
      [[ $d != / ]] || break
      d=$(dirname "$d")
    done
    ((fresh)) && echo "Made $dir for the inbox session. Its first open asks whether you trust this folder: choose Yes, once." >&2
    wrapper=$(cd "$bin" && pwd)/session.sh
    prompt_text=$("$bin/prompt.sh" inbox)
    cd "$dir" && RISA_MAIN=$main exec "$wrapper" inbox --kind inbox ${managed[@]+"${managed[@]}"} -- --model "$model" --remote-control inbox "$prompt_text"
    ;;
  slice) work_switch slice; exec "$bin/new.sh" slice "$@" ;;
  hotfix)
    name=${1:?"usage: ${prd_cmd} hotfix <name> [--open] [--model <m>] [--by <who>] [--item <id>] [\"<the fix>\"]"}; shift
    open=0 fix="" model=$agent_model by="" item=""
    while (($#)); do
      case $1 in
        --open) open=1 ;;
        --by) by=${2:-}; shift ;;
        --by=*) by=${1#--by=} ;;
        --item) [[ -n ${2:-} && ${2:-} != -* ]] || die "hotfix: --item needs an item id"; item=$2; shift ;;
        --item=*) item=${1#--item=} ;;
        --model) [[ -n ${2:-} && ${2:-} != -* ]] || die "hotfix: --model needs a model name (e.g. opus)"; model=$2; shift ;;
        --model=*) model=${1#--model=}; [[ -n $model ]] || die "hotfix: --model needs a model name (e.g. opus)" ;;
        -*) die "hotfix: unknown option $1 (--open, --model <m>, --by <who>, --item <id>)" ;;
        *) [[ -z $fix ]] || die "hotfix: give the fix as one quoted argument"; fix=$1 ;;
      esac
      shift
    done
    # The name, before any worktree, branch or install (RISA-1654): one of the
    # command's own words (`hotfix list` once made .loops/hotfix-list) or a name
    # new.sh's worktree rule refuses.
    name_rule="a hotfix name is lowercase letters, digits and dashes, starting with a letter or digit, and none of list, help, rm, show, status"
    case $name in
      list | help | rm | show | status) die "hotfix: refused \"$name\": $name_rule" ;;
    esac
    [[ $name =~ ^[a-z0-9][a-z0-9-]*$ ]] || die "hotfix: refused \"$name\": $name_rule"
    case $by in
      user | coordinator | tender | orchestrator | agent | "") ;;
      *) die "hotfix: --by user, coordinator, tender, orchestrator or agent, not '$by'" ;;
    esac
    dir=$loops/hotfix-$name
    # --item (RISA-1683): the item read before the worktree; a done one, or one a
    # hotfix with a live worktree claimed, refuses. Its title and notes are the brief
    # when none is given, and a given brief starts with its id (RISA-1736); the claim
    # waits for the session (claim_item, below).
    # The reservation (RISA-1735): from before the check to the claim, the item is this
    # start's, a symlink in $loops/.hotfix-items naming its pid and hotfix (made in one
    # step, so two starts can't both take it); a second start refuses while that pid
    # lives, and takes over one whose start died. Any exit lets it go: a failed open
    # claims nothing and leaves the item free.
    claimed="" reserved=""
    release_item() { [[ -z $reserved ]] || rm -f "$reserved"; reserved=""; }
    reserve_item() {
      local res=$loops/.hotfix-items/$1 holder
      mkdir -p "$loops/.hotfix-items" || die "hotfix: couldn't make $loops/.hotfix-items"
      if ! ln -s "$$ $name" "$res" 2>/dev/null; then
        holder=$(readlink "$res" 2>/dev/null) || holder=""
        if [[ -n $holder ]] && kill -0 "${holder%% *}" 2>/dev/null; then
          die "hotfix: $1 is being taken by another start (hotfix-${holder#* }, pid ${holder%% *}): nothing made"
        fi
        # Its start died before the claim: stale, taken over under a lock (RISA-1742), so
        # two starts meeting one dead holder can't both remove it and link their own: the
        # second finds the first's link and refuses. A lock its maker left past 10 s goes.
        local lock=$res.takeover
        if ! _mkdir_excl "$lock"; then
          _lock_older "$lock" 10 && rmdir "$lock" 2>/dev/null && _mkdir_excl "$lock" ||
            die "hotfix: $1 is being taken by another start: nothing made"
        fi
        [[ $(readlink "$res" 2>/dev/null) != "$holder" ]] || rm -f "$res"
        if ! ln -s "$$ $name" "$res" 2>/dev/null; then
          rmdir "$lock" 2>/dev/null || true
          die "hotfix: $1 is being taken by another start: nothing made"
        fi
        rmdir "$lock" 2>/dev/null || true
      fi
      reserved=$res
      trap release_item EXIT
    }
    if [[ -n $item ]]; then
      item_text=$(cd "$main" && backlog_run show "$item") || die "hotfix: couldn't read $item ($backlog_cmd show $item)"
      item_id=$(sed -n '1s/ · .*//p' <<<"$item_text")
      reserve_item "$item_id"
      # Read again under the reservation: a start that claimed it meanwhile shows.
      item_text=$(cd "$main" && backlog_run show "$item_id") || die "hotfix: couldn't read $item_id ($backlog_cmd show $item_id)"
      item_title=$(sed -n '1{s/^[^·]* · [^·]* · //;s/ (archived in [^)]*)$//;p;}' <<<"$item_text")
      item_status=$(sed -n 's/^  status: \([a-z-]*\).*/\1/p' <<<"$item_text")
      item_notes=$(awk 'f; /^$/ { f = 1 }' <<<"$item_text")
      case $item_status in
        ready | landed | staging | live | dropped) die "hotfix: $item_id is done ($item_status): nothing to fix" ;;
      esac
      if [[ $item_status == in-progress ]]; then
        while IFS= read -r other; do
          [[ -n $other ]] || continue
          if [[ $other == "$name" ]]; then claimed=1; continue; fi
          [[ -d $loops/hotfix-$other ]] &&
            die "hotfix: $item_id is claimed by hotfix-$other, whose worktree ($loops/hotfix-$other) still lives"
        done < <(sed -n 's/.*Hotfix hotfix-\([a-z0-9-]*\) opened by .*/\1/p' <<<"$item_notes")
      fi
      if [[ -n $fix ]]; then
        fix="$item_id: $fix"
      else
        fix="$item_id: $item_title${item_notes:+

Its notes:
$item_notes}"
      fi
    fi
    if [[ -d $dir ]]; then
      echo "Worktree hotfix-$name already exists at $dir."
      # A rerun with no fix text starts a fresh session that has no fix in its prompt (RISA-1633).
      [[ -n $fix ]] || ((!open)) ||
        echo "hotfix: no fix given, so hotfix-$name's new session starts with none in its prompt: give the fix as the last argument to brief it." >&2
    else "$bin/new.sh" hotfix "$name"; fi
    # Who started it (RISA-1562), in its session record (sessions.mjs), which its
    # prompt and land.sh read: a user-started hotfix asks "PR or local?", any other
    # runs through. --by sets it; else a first start records user from a terminal
    # the user drives, agent otherwise, and a rerun keeps it.
    if [[ -z $by ]] && [[ -z $(node "$bin/sessions.mjs" get "hotfix-$name" by 2>/dev/null) ]]; then
      if [[ -t 0 && -t 1 ]]; then by=user; else by=agent; fi
    fi
    if [[ -n $by ]]; then
      node "$bin/sessions.mjs" set "hotfix-$name" kind=hotfix topic="$name" by="$by" ||
        die "hotfix: couldn't record who started hotfix-$name"
    fi
    # claim_item: the item in progress, with a note naming this hotfix and its
    # starter, once its session opens (a failed open claims nothing); a rerun of the
    # hotfix that claimed it already adds nothing.
    claim_item() {
      [[ -n $item && -z $claimed ]] || { release_item; return 0; }
      local who=${by:-$(node "$bin/sessions.mjs" get "hotfix-$name" by 2>/dev/null)}
      (cd "$main" && backlog_run set "$item_id" status=in-progress --note "Hotfix hotfix-$name opened by ${who:-agent}") ||
        die "hotfix: hotfix-$name is open, but $item_id wasn't claimed: $backlog_cmd set $item_id status=in-progress"
      release_item
    }
    # The mode every other session gets (RISA-1422): open-session.mjs's, from one source.
    pmode=$(permission_mode) || die "hotfix: the machine config didn't load"
    if ((open)); then
      wrapper=$(cd "$bin" && pwd)/session.sh
      if [[ ${RISA_OPEN_HERE:-} != 1 && (! -t 0 || ! -t 1) ]]; then
        # No terminal (a tool call, RISA-1418): claude here would run one turn inline
        # and exit. Open a background tab instead, as `open --background` does.
        # RISA_OPEN_HERE=1 keeps the session here anyway (the tests' in-place path).
        line="cd $(printf %q "$dir") && $(printf %q "$wrapper") hotfix-$name --kind hotfix --topic $(printf %q "$name") --"
        line+=" --model $(printf %q "$model") --permission-mode $(printf %q "$pmode") --remote-control hotfix-$name"
        line+=" \"\$($(printf %q "$(cd "$bin" && pwd)/prompt.sh") hotfix $(printf %q "$name")${fix:+ $(printf %q "$fix")})\""
        "$bin/open-session.sh" --command "$line" --title "hotfix-$name" --background --session "hotfix-$name" ||
          die "hotfix: hotfix-$name's session didn't open${item:+; $item_id is left as it was}"
        claim_item
        exit 0
      fi
      # In place, the session runs in this shell from here: it is opening.
      claim_item
      cd "$dir" && exec "$wrapper" "hotfix-$name" --kind hotfix --topic "$name" -- \
        --model "$model" --permission-mode "$pmode" --remote-control "hotfix-$name" "$("$bin/prompt.sh" hotfix "$name" ${fix:+"$fix"})"
    fi
    # No --open: the session that asked carries on in it, so the item is its now.
    claim_item
    echo
    echo "Start its session in a new terminal (or rerun with --open; or carry on in the one that asked for it):"
    echo "  cd $dir && $bin/session.sh hotfix-$name -- --model $(printf %q "$model") --permission-mode $(printf %q "$pmode") --remote-control hotfix-$name \"\$($bin/prompt.sh hotfix $name $(printf %q "${fix:-<the fix>}"))\""
    ;;
  start)
    topic=${1:?topic}
    # --by-user: the user starts a design topic its review hasn't cleared (RISA-1412).
    by_user=0 args=()
    for a in "$@"; do if [[ $a == --by-user ]]; then by_user=1; else args+=("$a"); fi; done
    set -- "${args[@]}"
    work_switch start
    if [[ -d $loops/$topic ]]; then
      echo "Worktree $topic already exists at $loops/$topic."
      echo
      echo "Open its orchestrator in a new terminal:"
      echo "  cd $loops/$topic && $bin/session.sh prd-$topic -- --model $agent_model --remote-control prd-$topic \"\$($bin/prompt.sh orchestrator $topic)\""
    else
      # A design topic starts only on a design review's go for its current plan.
      if ! why=$(RISA_SKEPTIC_DIR=${RISA_SKEPTIC_DIR:-$loops/.skeptic} node "$bin/skeptic.mjs" gate "$topic"); then
        [[ -n $why ]] || die "start: the design review gate failed for $topic (above), so it didn't start"
        ((by_user)) || die "start: $topic: $why (--by-user starts it anyway, on the user's word)"
        echo "$topic: $why: starting it anyway, on the user's word (--by-user)."
      fi
      exec "$bin/new.sh" prd "$@"
    fi
    ;;
  check)
    if [[ " $* " == *" --times "* ]]; then  # the summary runs no check, from any checkout
      since=""
      while (($#)); do
        case $1 in
          --times) ;;
          --since) since=${2:-}; [[ -n $since ]] || die "check --since needs a date"; shift ;;
          *) die "check --times takes only --since <date>" ;;
        esac
        shift
      done
      exec node "$bin/check-times.mjs" --log "${RISA_CHECK_LOG:-$loops/.check-times.log}" ${since:+--since "$since"}
    fi
    name=$(here_name); [[ -n $name ]] || die "run ${prd_cmd} check inside a .loops worktree"
    dir=$loops/$name; quick=0 why=""
    while (($#)); do
      case $1 in
        --quick) quick=1; why=${2:-}; [[ -n $why && $why != -* ]] || die "check --quick needs a reason: --quick \"<why>\""; shift ;;
        *) die "check: unknown argument $1 (--quick \"<why>\"; --times [--since <date>])" ;;
      esac
      shift
    done
    # shellcheck source=unsynced.sh
    source "$bin/unsynced.sh"
    unsynced_clear "$dir"
    [[ -z $(git -C "$dir" status --porcelain) ]] || die "commit your changes first: the check is recorded against a commit"
    record=$(checked_file "$dir")
    # The plan (check-plan.mjs) names the diff's own tests, and the tooling tests
    # join when it touches the tooling. A quick check stays quick: what a diff needs
    # beyond it is the landing's tier. A slice's --quick is the slice check.
    asked=full
    if ((quick)); then
      asked=quick
      [[ $(git -C "$dir" branch --show-current) == "$slice_prefix"* ]] && asked=slice
    fi
    base=$(check_base "$dir" "$asked")
    # A plan that fails (its line is above) or gives no mode runs no check.
    changed=$(git -C "$dir" diff --name-only "$base" HEAD) ||
      die "check: git couldn't list the changes since $base, so no check ran"
    # A slice's own changes, not the trunk's it merged (lib.sh: slice_own_changes,
    # RISA-1474); check-hook.sh lists them the same way.
    if [[ $asked == slice ]]; then
      changed=$(slice_own_changes "$dir" "$base" <<< "$changed") ||
        die "check: git couldn't list the slice's own changes since $base, so no check ran"
    fi
    plan=$(node "$bin/check-plan.mjs" --mode "$asked" --repo "$dir" --base "$base" --head HEAD <<< "$changed") ||
      die "check: the check plan (check-plan.mjs) failed, so no check ran"
    pmode="" ptooling="" pown=""
    { read -r pmode || true; read -r ptooling || true; read -r pown || true; } <<< "$plan"
    [[ -n $pmode ]] || die "check: the check plan (check-plan.mjs) gave no mode, so no check ran"
    rm -f "$record"
    # A check lease (lease.sh; RISA_CHECK_SLOTS, default 2) around it, so a
    # wave of loops finishing together doesn't run every pnpm check at once.
    # The project's check (the config's check hook) prints its own steps;
    # check-hook.sh runs it, then the tooling tests when the plan says so.
    echo "The $pmode check of the diff since ${base:0:7}${why:+ ($why)}."
    [[ $ptooling != 0 ]] && echo "The diff touches the tooling: the tooling tests join after the project's check."
    # The steps it will run (check-hook.sh --steps) set the budget's samples
    # (check-run.sh, RISA_CHECK_STEPS); none read, the budget takes any steps'.
    # The count of test files it will run (check-hook.sh --files) grows the
    # budget with them (RISA_CHECK_FILES, RISA-1462); none read, no count.
    # A prd/ or hotfix/ tip's check is a wave gate's or a landing's: it takes a
    # freed check lease ahead of slice checks (lease.sh, RISA_LEASE_PRIORITY).
    # Its usual time (check-budget.mjs --expect) places it in the lease queue:
    # a short check goes ahead of a long one queued not long before (RISA-1516).
    priority=""
    case $(git -C "$dir" branch --show-current) in "$prd_prefix"* | "$hotfix_prefix"*) priority=1 ;; esac
    # Its status tested here, not left to set -e (RISA-1601): a failed check exits
    # with its code, and no passing line or record follows it.
    check_rc=0
    # shellcheck disable=SC2086
    (cd "$dir" && use_node &&
      steps=$("$bin/check-hook.sh" --steps "$pmode" "$base" "$ptooling" $pown 2> /dev/null || true) &&
      files=$("$bin/check-hook.sh" --files "$pmode" "$base" "$ptooling" $pown 2> /dev/null || true) &&
      expect=$(node "$bin/check-budget.mjs" --expect 1 --mode "$pmode" --branch "$(git branch --show-current)" \
        --worktree "$(basename "$dir")" --log "${RISA_CHECK_LOG:-$loops/.check-times.log}" --steps "$steps" \
        --files "$files" 2> /dev/null || true) &&
      RISA_CHECK_STEPS=$steps RISA_CHECK_FILES=$files RISA_LEASE_EXPECT=$expect \
        RISA_LEASE_PRIORITY=$priority "$bin/lease.sh" run check --label "pnpm check${pmode:+ ($pmode)}" -- \
        "$bin/check-run.sh" "$pmode" "$why" -- "$bin/check-hook.sh" "$pmode" "$base" "$ptooling" $pown) || check_rc=$?
    if ((check_rc)); then
      echo "$pmode check failed (exit $check_rc) on $(git -C "$dir" rev-parse --short HEAD): no passing record written" >&2
      exit "$check_rc"
    fi
    if [[ $pmode == quick || $pmode == slice ]]; then
      echo "$(git -C "$dir" rev-parse HEAD) quick $base $why" > "$record"
      echo "quick check passed on $(git -C "$dir" rev-parse --short HEAD) ($(git -C "$dir" branch --show-current)): $why"
    else
      echo "$(git -C "$dir" rev-parse HEAD) full" > "$record"
      echo "pnpm check passed on $(git -C "$dir" rev-parse --short HEAD) ($(git -C "$dir" branch --show-current))"
    fi
    ;;
  sync)
    name=$(here_name); [[ -n $name ]] || die "run ${prd_cmd} sync inside a PRD's worktree"
    dir=$loops/$name; branch=$(git -C "$dir" branch --show-current)
    [[ $branch == "$prd_prefix"* || $branch == "$plan_prefix"* || $branch == "$hotfix_prefix"* ]] ||
      die "$branch isn't a $prd_prefix, $plan_prefix or $hotfix_prefix branch"
    # shellcheck source=unsynced.sh
    source "$bin/unsynced.sh"
    unsynced_clear "$dir"
    sync_force=""
    case ${1:-} in
      "") ;;
      --force) sync_force=1 ;;
      *) die "sync: unknown option $1 (--force merges even when dev's changes don't need it)" ;;
    esac
    # A pulled plan's edit an earlier sync couldn't save goes to the store first
    # (backlog/plan-sync.mjs retry, RISA-1242); one that fails again keeps its copies.
    # Only a worktree holding a pulled copy (a recorded base) starts node for it.
    if [[ -f $(git -C "$dir" rev-parse --path-format=absolute --git-path "risa-plans/${branch#*/}.base") ]]; then
      node "$bin/../backlog/plan-sync.mjs" retry "${branch#*/}" "$dir" || true
    fi
    # CI reads the branch's own copy of its two lists, so a sync always brings
    # dev's in. A list-only change keeps a CI verdict (check-plan.mjs, keepsVerdict).
    lists=$(trunk_lists "$branch")
    # Test files dev took out of quarantine and this branch lacks dev's copy of:
    # taking only the list would run the old, unfixed file unquarantined, so these
    # make a merge, as --force does (RISA-1287).
    unquarantined=$(trunk_unquarantined "$branch")
    # sync_merge MESSAGE [MOVED PLAN FILES] → merge dev into the branch. A CI list
    # the branch only took from dev in an earlier skip-merge sync takes dev's side
    # (trunk_list_taken, RISA-1299); any other conflict stops it. Git's output stays
    # in a variable, so only a failure prints it.
    sync_merge() {
      local out f
      out=$(git -C "$dir" merge --no-ff --no-commit -m "$1" "$trunk" 2>&1) || true
      if ! git -C "$dir" rev-parse -q --verify MERGE_HEAD >/dev/null; then
        printf '%s\n' "$out"
        [[ -z ${2:-} ]] || node "$bin/../backlog/plan-sync.mjs" drop "$sync_topic" "$dir"
        die "the merge of $trunk into $branch didn't start"
      fi
      if [[ -n ${2:-} ]]; then
        # The plan files' CONFLICT lines are resolved here: the merge takes the
        # deletion, and the branch's copies go back as the worktree's pulled copy.
        # shellcheck disable=SC2086
        git -C "$dir" rm -q --cached --ignore-unmatch -- $2
        node "$bin/../backlog/plan-sync.mjs" restore "$sync_topic" "$dir"
      fi
      for f in ${ci_lists[@]+"${ci_lists[@]}"}; do
        if trunk_list_taken "$branch" "$f"; then git -C "$dir" checkout "$trunk" -- "$f"; fi
      done
      # A CHANGELOG.md the trunk changed is rebuilt, conflicted or not: the trunk's
      # released sections as it has them, the branch's own lines under Unreleased
      # (sync-changelog.mjs, RISA-1339).
      if [[ -f $dir/CHANGELOG.md ]]; then node "$bin/sync-changelog.mjs" apply "$dir"; fi
      if [[ -n $(git -C "$dir" diff --name-only --diff-filter=U) ]]; then
        printf '%s\n' "$out"
        die "the merge of $trunk into $branch stopped on conflicts: resolve them and commit"
      fi
      git -C "$dir" commit -q --no-edit
    }
    # sync_aside → plans_moved: plan files the trunk moved to the store and this
    # branch still tracks (backlog/plan-sync.mjs aside), the branch's changed copies
    # set aside. The merge or fast-forward takes the deletion; restore brings the
    # copies back as the worktree's pulled copy, saved to the store.
    sync_aside() {
      sync_topic=${branch#*/} plans_moved=""
      local plans
      plans=$(config_get paths.plans)
      if [[ -n $(git -C "$dir" diff --name-only --diff-filter=D "HEAD...$trunk" -- \
        "$plans/$sync_topic-prd.md" "$plans/$sync_topic-plan.md" "$plans/$sync_topic-history.md") ]]; then
        plans_moved=$(node "$bin/../backlog/plan-sync.mjs" aside "$sync_topic" "$dir" "$trunk")
      fi
    }
    if [[ -z $(trunk_drift "$branch") && -z $lists ]]; then
      echo "$branch is up to date with $trunk (only backlog commits are newer, if any)"
    elif [[ -z $(trunk_drift "$branch") ]]; then
      sync_merge "chore(${branch#*/}): merge $trunk into $branch (CI lists)"
      echo "Merged $trunk's CI lists into $branch (nothing else but backlog commits). No recheck needed"
    elif [[ -z $sync_force && -z $unquarantined ]] && unsynced_safe "$branch" "$trunk"; then
      # A branch whose own commits have all landed has no file of its own, so the
      # skip would leave it at its stale tip and the next slice would branch from
      # there: land merges with --no-ff, so its tip is in the trunk's history and a
      # fast-forward brings it level (RISA-1592).
      if git -C "$dir" merge-base --is-ancestor "$branch" "$trunk"; then
        sync_aside
        if ! git -C "$dir" merge -q --ff-only "$trunk"; then
          [[ -z $plans_moved ]] || node "$bin/../backlog/plan-sync.mjs" drop "$sync_topic" "$dir"
          die "the fast-forward of $branch to $trunk failed"
        fi
        # The fast-forward took the trunk's deletion of the moved plan files: the
        # store's copy comes back as the worktree's pulled copy (RISA-1846).
        [[ -z $plans_moved ]] || node "$bin/../backlog/plan-sync.mjs" restore "$sync_topic" "$dir"
        echo "$branch had nothing unlanded: fast-forwarded it to $trunk. No recheck needed"
        exit 0
      fi
      if [[ -n $lists ]]; then
        # shellcheck disable=SC2086
        git -C "$dir" checkout "$trunk" -- $lists
        # shellcheck disable=SC2086
        git -C "$dir" commit -q -m "chore(${branch#*/}): take $trunk's CI lists" -- $lists
        echo "Took $trunk's CI lists ($(echo $lists | tr ' ' ',')) into $branch"
      fi
      echo "$branch needs no merge: $trunk's changes share no file with it and bring nothing risky. No recheck needed (${prd_cmd} sync --force merges anyway, when you need that code)"
    else
      if [[ -z $sync_force && -n $unquarantined ]]; then
        # shellcheck disable=SC2086
        echo "$trunk took $(echo $unquarantined | tr ' ' ',') out of quarantine and changed it since $branch last merged: merging"
      fi
      sync_aside
      sync_merge "chore(${branch#*/}): merge $trunk into $branch" "$plans_moved"
      echo "Merged $trunk into $branch. If seeds or migrations changed: $(project_command datastoreReset). Then: ${prd_cmd} check"
    fi
    ;;
  ask | asks | answer)
    # The asking session and topic default to the worktree's: plan-<t> → plan-<t>, else prd-<topic>.
    export RISA_ASKS_DIR=${RISA_ASKS_DIR:-$loops/.asks}
    export RISA_SKEPTIC_DIR=${RISA_SKEPTIC_DIR:-$loops/.skeptic}
    here=$(here_name) here_args=()
    if [[ $cmd == ask && -n $here ]]; then
      if [[ $here == plan-* ]]; then here_args=(--here-topic "${here#plan-}" --here-session "$here")
      else here_topic=$(topic_of "$here"); here_args=(--here-topic "$here_topic" --here-session "prd-$here_topic"); fi
    fi
    exec node "$bin/ask.mjs" "$cmd" "$@" ${here_args[@]+"${here_args[@]}"}
    ;;
  skeptic)
    # The recording session and topic default to the worktree's, as for ask.
    export RISA_SKEPTIC_DIR=${RISA_SKEPTIC_DIR:-$loops/.skeptic}
    here=$(here_name) here_args=()
    if [[ ${1:-} == record && -n $here ]]; then
      if [[ $here == plan-* ]]; then here_args=(--here-topic "${here#plan-}" --here-session "$here")
      else here_topic=$(topic_of "$here"); here_args=(--here-topic "$here_topic" --here-session "prd-$here_topic"); fi
    fi
    exec node "$bin/skeptic.mjs" "$@" ${here_args[@]+"${here_args[@]}"}
    ;;
  notice | notices)
    # The posting session and topic default to the worktree's, as for ask.
    here=$(here_name) here_args=()
    if [[ $cmd == notice && -n $here ]]; then
      if [[ $here == plan-* ]]; then here_args=(--here-topic "${here#plan-}" --here-session "$here")
      else here_topic=$(topic_of "$here"); here_args=(--here-topic "$here_topic" --here-session "prd-$here_topic"); fi
    fi
    RISA_NOTICES_DIR=$notices_dir exec node "$bin/notice.mjs" "$cmd" "$@" ${here_args[@]+"${here_args[@]}"}
    ;;
  help | -h | --help) usage ;;
  *) usage >&2; exit 1 ;;
esac
