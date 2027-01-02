// usage.ts: the help text (ddd-command-router-1-2), moved word for word from prd.sh's
// heredoc, a command's lines of it for `<command> --help`, and the short list `risa help`
// prints (RISA-1955): the text's headings and a line per command (summaries), in the
// text's order. The text prints eight configured names (Names); nothing else in it varies.
// Help that changes changes here; loops/commands/prd-help.test.mjs holds the short list to the
// route table (a summary per route) and every line of the text to the list or some
// command's lines, and
// prd-commands.mjs reads the text's lines to narrow the tests a change to them runs:
// keep it one template literal, opened on its first line and closed on a line of its own.
//
// `risa help` is a ts command (commands/routes.ts): the front door calls `help` here, through
// loops/commands/commands.ts, and `<command> --help` reads commandUsage.
//
// Run as a file:
//   node loops/commands/usage.ts <prd> <backlog> <idPrefix> <prdPrefix> <slicePrefix> <planPrefix> \
//     <hotfixPrefix> <trunk> [<command>]
//   the whole text, or with a command its lines (commandUsage).
import { writeSync } from "node:fs";
import type { Command } from "./commands.ts";
import { ANSWER_FORM, DISMISS_FORM } from "./fleet-answer-forms.ts";
import { getValue } from "../config/config.ts";
import type { Here } from "./here.ts";
import { isMain } from "../shared/is-main.mjs";
import { type Route, routes } from "./routes.ts";

/** The names the text prints: lib.sh's prd_cmd, backlog_cmd, backlog_id_prefix (with its dash), the branch prefixes, and the trunk (TRUNK over the config's). */
export interface Names {
  prd: string;
  backlog: string;
  idPrefix: string;
  prdPrefix: string;
  slicePrefix: string;
  planPrefix: string;
  hotfixPrefix: string;
  trunk: string;
}

/** The order the names come in as arguments. */
export const NAME_ORDER = [
  "prd",
  "backlog",
  "idPrefix",
  "prdPrefix",
  "slicePrefix",
  "planPrefix",
  "hotfixPrefix",
  "trunk",
] as const;

/** The whole help text for N, ending in a newline. */
export function usage(n: Names): string {
  return `${n.prd} <command>

  See what's going on
    status                    every worktree: branch, changes, dev server link; sessions (managed or by hand);
                              the dispatcher (running, paused and why, stopped; its last line) and its code (current or
                              stale); lease holders; the load;
                              the workers (each lease, ${n.prd} command and slice agent: age, usual time, state)
                              the waits (each live job watch: id, condition, role, age; restarting while re-armed)
    status --ended            the same, with a row for each session that ended in the last day, not their count
    status --short            only the counts (PRD worktrees of the cap, slices in flight, sessions live), the
                              holds, the dispatcher's line and anything stuck or dead (a stuck session, a check
                              over its usual time, a RISA: flag)
    status --json             one JSON object: the live recorded sessions (kind, topic, slice number, context size
                              and limits) and the workers (age, usual time, state)
    status-watch [seconds]    status, redrawn every few seconds (default 5) until Ctrl-C
    watch [topic] [--json] [--wait [--timeout <s>]]   each slice agent's state (ok, slow, quiet, no-progress,
                              stopped, unknown) and the next action (none, nudge, restart, skeptic); --wait
                              blocks until there is one and exits with it (75 at the timeout), run in the background
    watch [topic] --mark <slice> nudged|replied|restarted|left|asked [--until <ISO|+30m>] [--ask <id>]
                              record what was done (.loops/.watch/<topic>/; left: its recheck time)
    watch [topic] --handoff <n>   print slice n's hand-off (its at, head and text) and raise it; exit 1 with none
    tend [--json]             the tender's list: live or none, then each lane problem (a stall, a dispatcher
                              that died or stopped ticking, never one stopped on purpose, a report, inbox
                              lines, a message sent to the tender) and its step (nudge, answer, to-user,
                              to-coordinator, restart, file, read, ingest) with the line to run
    tend --mark <key> nudged|answered|restarted|handed   record what the tender did (.loops/.tender.json)
    tend --done <id>          mark a message sent to the tender done (read)
    tend --stop-stuck <pid>   stop a stuck dispatcher (TERM, then KILL), only while its lock names it and its tick is stale
    tend --watch              exit printing the keys of items new since it started (every $RISA_TEND_POLL s, 30)
    coordinator [--notes|--json]   the coordinator: live or none, then its open notes' count on the hub
                              (--notes: each open note, its id, age and text)
    coordinator note <text>   file a thread in flight as a note on the hub (at most 500 characters); prints its id
    coordinator done <id>...  remove those notes (a thread closed)
    ready [topic]             the ready-to-land report: link, what it addresses, blockers
    backlog <command>         the backlog and the PRD registry: ${n.backlog} help lists its commands

  Start and stop work
    start <topic> [--by-user] [--on <machine>]   create (or resume) a PRD's worktree and stack; prints how to open its
                              orchestrator; refused where this machine doesn't offer what the topic needs, or
                              another has claimed it (--on: kept for that machine, which starts it in its turn)
                              (a design topic starts on its landed plan: its plan pass is its only review)
    anchors [topic] [--base <ref>]   the plan's anchors on <ref> (default ${n.trunk}), run at PRD start: every
                              backticked path in an unmerged slice exists there and every symbol named
                              beside a path is in that file; warns (exit 0) on misses and line numbers,
                              exits 1 on a slice's fields error (an unknown Model)
    orchestrator start <topic>   the wave's start digest: the plan's Status, how it runs, the unmerged slices whole,
                              the open wave's slices, the topic's live jobs, its anchor flags, the preferences
                              one line each
    dispatch [--every <s>]    the dispatcher, left in a tab of its own: every minute it plans, starts and
                              reopens PRDs by itself, one action a tick, in the registry's row order; new code
                              on the main checkout re-execs it between ticks. Every exit logs why and marks
                              .dispatch.json stopped; status reads a gone pid with no mark as dead (a crash)
    dispatch --once|--dry-run one tick; --dry-run only shows the next action and every reason
    dispatch --pause [<why>]|--resume|--stop   the brakes, from any shell; a pause holds on every machine that runs
                              the project; from a session it needs the user's word: quoted in the why with
                              its date, or --order <p-id>, a standing order of theirs; --pause and --resume take --project <name> for another project
                              (the hold flag is the row's:
                              ${n.backlog} prd set <topic> flags+=hold why="<reason>" holds it with its reason)
    dispatch --restart        stop it (as --stop) and start one on the release the tool's command points to now,
                              in a background tab, keeping its --every and keep-alive state; none running: starts one;
                              one still in its tick after 180 s starts again by itself once that ends (exit 1)
                              (a backlog session's goes to the live coordinator instead, and nothing is restarted here)
    lander state <topic> [--json]   a lander wave (code steps a fix topic's wave): its state, each slice, each open
                              exception with its evidence, the landing, the plan's From the user lines and the
                              endings a wake runs; on another machine's wave its record alone; no wave: exit 1
    queue <topic>             put the topic first in the PRD registry and return: the dispatcher takes it next
                              (or, with none running, says to start one or ${n.prd} start <topic>); no options
    plan <topic> [--open] [${n.idPrefix}n …]   a docs-only worktree for writing a PRD and plan; --open starts its
                              planning session here (from a tool call, with no terminal: in a background tab)
                              (it decides, writes both, lands them; few questions)
    plan                      no topic: a backlog and inbox planning session in the main checkout, here
                              (on opus, a \`design-fable\` row's planner on Fable; --model <m> runs that one session on model m)
                              (it reads the backlog and helps you decide what's next; its Remote Control
                              name and tab title are a captain's, a new one each session; its record stays backlog)
    inbox [--model <m>]       the inbox agent: you tell it ideas in plain words (here or from the phone) and it
                              adds, rewords, moves or removes inbox lines on origin/dev; Sonnet at low effort
                              (--model <m>: another model, this session only; a reopen or rotation is Sonnet),
                              Remote Control "inbox", opened in its own directory outside the repository ($RISA_INBOX_DIR, default ~/.risa/inbox; created);
                              the dispatcher keeps it open once you have opened it by hand and trusted the folder
    lead [take inbox]         which machine does each project's once-per-project chores (its dispatcher's seat,
                              see seats) and which keeps the inbox session, by a lease on the hub; take inbox moves
                              that one here. A lease unrenewed for ten minutes is taken by another machine with work on
    seats [--json]            who sits in each project's seats (coordinator, tender, dispatcher, backlog): machine,
                              number, since when, its last beat, and why it gives way. Any machine that can work takes
                              an empty one, or one with no beat for ten minutes; what sat there is refused and closed
    seats retire <role> [--project <name>]   empty a seat by hand (default: this project's), for any able machine
    slice <topic> <n>         a slice's worktree (orchestrators run this); a stack only for Stack: yes
    slice <topic> <n> --restart   a headless slice's session on its existing worktree: stop it, start it again
                              with the --continue prompt (a dead one after a limit too); nothing else
    slice <topic> <n> --redo <why>   a Sonnet slice's rerun on Opus: the Sonnet attempt tagged, its worktree and
                              branch kept, the slice continued on opus; why: check-failed-twice, code-blocker or
                              stepped-up
    step-up "<why>"   a Sonnet slice asks to rerun on Opus: writes the reason as the rerun's brief and prints
                              the hand-off lines
    hotfix <name> [--open] [--interactive] [--now] [--model <m>] [--by <who>] [--item <id>] [--follows <topic>] ["<the fix>"]   a stackless worktree on ${n.hotfixPrefix}<name> from
                              the trunk (main), for a fix outside any PRD (reused if it exists); --open starts its session here
                              (with no terminal, as from a tool call, in a new background tab)
                              (on opus; --model <m> for another model; --follows <topic>, a small follow-up of a topic: on its builder's)
                              (--by user|coordinator|tender|orchestrator|agent: who started it, in its record;
                              default user from a terminal, else agent)
                              (--interactive: the user asked for it as interactive, so it is theirs and talks to them; for a
                              session, which can't pass --by user; a rerun never changes a standing hotfix's)
                              (prompt hotfix <name> ["<the fix>"] is that session's first prompt)
                              (user-started: lands on your word; any other: the session picks --pr or --local and lands)
                              (--item <id>: the item's title and notes are the brief when none is given; a done item, or one
                              a live hotfix claimed, refuses; once the session opens, the item is in progress with a note
                              naming this hotfix; a name of the command's own words or not a worktree name refuses)
                              (a backlog session's --open goes to the coordinator instead, and nothing is made here; with none
                              live it waits for the next one, and --now, on the user's "now", opens it here)
    prototype <name>          a stackless worktree on review/<name> from the trunk, for a design steered in an outside
                              tool (reused if it exists); prints the opening prompt (risa doc prototype for the rest)
    stack up|down [name]      add or remove a worktree's dev stack (slot, env files, Compose, seed)
    rm <name>… [--force]      remove each worktree, its stack, its test database and, if merged, its branch
                              (from inside a ${n.prdPrefix} or ${n.planPrefix} worktree, by its own session: then ends it)
    gc [--list|--yes]         merged slice worktrees and stacks stopped over a day: list, ask, remove
    reclaim [--list|--yes]    disk: merged worktrees, dangling Docker volumes and images, check builds and
                              Vite caches, with sizes; frees them after a yes
    tidy [--yes] [--json]     leftovers sorted into safe (merged slice and landed plan worktrees, dead tickets,
                              orphan test databases, stale remote refs, dangling stack volumes, old hang
                              logs, ended records, finished items whose topic has no ${n.prdPrefix} worktree) and ask
                              (finished-looking live sessions, branches without a worktree, registry rows
                              that look done); --yes removes the safe
                              ones and files the ask list as one report (prompt tidy: the haiku brief)
    ship <version> [--dry-run] [--from <phase>] [--at <sha>] [--by user|coordinator] [--for <id>]   ship a version through the project's hooks, one phase each:
                              check (hooks.shipCheck), ship (hooks.ship), smoke (shipSmoke), notify (shipNotify);
                              a failed ship resumes where it stopped (.loops/.ships/<version>.json), --from reruns
                              from a phase; --dry-run runs only the checks; --at sets RISA_SHIP_AT for every hook
                              (else check's tip= sets it for the later ones); one report when it ends. Only on your word;
                              --by coordinator --for <id> ships an urgent fix's next patch alone (ship-starter.ts)
    release list [--project P]   each shipped release (of risa by default) and its ship time, oldest first
    pin <version>             in a project: risaVersion to <version>, and, where pin.package names a dependency,
                              its github: spec to the tag's commit, then pnpm install; a lockfile changed beyond
                              that package's own entries refuses and puts the three files back (exit 2)
    upgrade <version>         in a project: install the release, pin it in a hotfix worktree, run hooks.postUpgrade,
                              commit and land it (risa land --local), then message the peers; a failed step
                              prints upgrade=failed step=<name> (exit 1); a dirty or behind trunk refuses (exit 2)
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
    cost --lanes [--hours <n>] [--json]   what each lane built (items landed, commits not landed yet) and its
                              working and idle time over the last n hours (12), the longest idle first: the opening
                              of a night or morning report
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
    db keys --replace <machine> --key <public key>   replace a machine's published message key on the hub
                              (only on the user's word); exit 1 when the hub refuses or can't serve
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
                              recover --unattended) until ${n.prd} recover by hand
    autostart install|remove|status   the LaunchAgent or systemd units (yours to install) that run the watchdog at
                              login and every 5 minutes and the dispatcher as a service, from the main checkout;
                              status: loaded, each tool on its PATH
    watchdog [--dry-run [--json]]   recover --unattended only on a reboot or crash (a down record older than
                              the boot, the dispatcher's dead lock, a hand-opened session gone); never while
                              stay-down, paused, limited or recovering; failures back off to 30 min, one report
    open <name>               reopen a recorded session as a background session: its saved conversation resumes
                              when it has one, else a fresh one with the resume prompt (backlog and recovery
                              sessions always fresh); a live one prints its attach line and opens nothing
    open <name> --model <m>   always a fresh one on that model, which the session keeps from then on, at every
                              start and hand-over, until another is named or its topic closes; a live one is
                              refused (rotate changes it)
    end [<name>]              end a recorded session, or with no name the calling shell's own (a finished
                              session; ${n.prd} rm ends a finished orchestrator or planner itself); its tab closes
                              (a name: prd-<topic>, plan-<topic>, hotfix-<name>, backlog, recover; TERM, then KILL
                              after RISA_END_WAIT seconds, 10; a headless session is stopped through claude stop)
    end [<name>] --after-turn   end the calling shell's own session once this turn is over, when the turn holds a
                              phone message (3 minutes at most); with none, at once
    end <name> --twins        end the unrecorded duplicates of a recorded session (more than one live claude under
                              session.sh <name>), keeping the recorded one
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
                              reading is newer than $RISA_USAGE_STALE_MIN (15) min, and the sessions
                              stopped on a rate limit (.loops/.usage/<session>.json)
    account [status] [--json]   the machine config's Claude accounts: each one's folder, plan and usage, which is
                              current (sessions open on it unless their repo pins a folder; ~/.risa/account.json), the pins
    account setup <name>      link backup account NAME's Claude folder to the main one's shared entries (settings,
                              CLAUDE.md, skills, each project's memory, …); real files are skipped, never replaced
    account use <name>        make NAME current with no swap step: running sessions stay where they are;
                              prints how to verify one new session's login and folder
    account swap [<name>] [--why <text>]   make another account current (no name: the other one with the
                              lowest usage); sessions still on the old one are told how to hand off, none ended
    away [--json]             whether away mode is on, for the whole fleet: since when, who set it, and what
                              happens to cards. While it is on cards wait, and the coordinator
                              keeps the lanes going
    away on [--why "<words>"] [--cards [<project>/]<session>]   turn it on (the coordinator, a backlog session,
                              the inbox or your own terminal); cards wait for you, or go to the session --cards names, which may
                              only accept them; lists the sessions already stopped on an open question dialog
    away off                  turn it off again
    away --console            risa-console's own: your tap there, a signed request on stdin; prints JSON, and
                              messages the live backlog sessions and coordinators
    ping "<text>" --said "<words>"   ring the user's phone, for a session the user asked to be pinged by: at most
                              200 characters, their words quoted; a tap opens that session's chat
    alarm "<text>" [--another]   ring the user's phone: the fleet or a project can't go on, no session can put it
                              right soon, and the usual ways to reach them don't work or are too slow; also tells the
                              project's coordinator. One is open at a time for the whole fleet, and a second rings only
                              with --another
    alarm --over ["<text>"] [--id <id>]   your alarm is over, or ID: one line on the phone if the alarm rang there
    rotate [<topic>] [--mid-wave] [--reason <text>] [--model <m>]   replace an orchestrator's session with a
                              fresh one; --model: on that model, which it keeps as open's does (a planner's too, then:
                              plan-<topic>)
    rotate --self [--brief <file>] [--model <m>]    replace the calling backlog session (or orchestrator) with a fresh one
                              (resume prompt, same name) in the background; refuses an uncommitted plan or
                              slice worktrees (--mid-wave: on the user's word)
    session start             what your session reads first, in one command (the coordinator, a backlog session, a
                              hotfix, a planner): its messages or questions, its jobs, its role's doc and the
                              preferences, each under its command; what is too long to print, in a file it names;
                              a backlog session's jobs and notes it only names, for a helper
    session request backlog|researcher|lead|task <name> [--interactive] [--for triage|items|card|prd] [--brief <file>]
                              [--model <m>] [--effort <e>] [--here] [--now]   ask for
                              another backlog-kind session, <role>-<name> (Remote Control "<role> - <name>"),
                              plain (backlog) or in a role (a task needs its --brief, runs on sonnet; a lead, which owns the
                              area <name> until it is closed, needs one too); the outcome is a notice
                              --effort, --here: a lead's: its reasoning effort, on a model whose program takes one; kept
                              on this machine, the only one that opens it, whichever leads the project
                              --interactive: the user asked for it so, and it talks to them itself; --for: what an extra
                              backlog session is for, which it must say; a backlog session's request goes to the
                              coordinator, which opens it, and a message brings the outcome (--now: with none live,
                              on the user's "now", the dispatcher opens it at once)
    session open <rN>         open a request asked of the coordinator (its own command, or the user's in a terminal)
    session mark <session> --interactive | --unmark   an open researcher or extra backlog session talks to the
                              user itself from now on, or no longer: on the user's word alone, from the main
                              backlog session, the coordinator or their own terminal; kept over its hand-overs
    session leads             the open leads: area, up here or not, and when its charter was last okayed
    session charter --from <file> --okayed "<the user's words>"   a lead's own: saves its charter (the headings
                              Owns, Decides alone, Brings to the user, Done when) and tells the coordinator and backlog
    session close lead-<area> --by "<the user's words>"   end a lead for good, on the user's word alone: the main
                              backlog session's or the coordinator's, or yours in a terminal, where --by isn't needed
    session requests [--json] the pending requests, and those settled in the last day
    session wait <rN> [--timeout s]   wait for a request's session: confirmed (exit 0) once it started,
                              refused or failed with why (1), waiting at the timeout (2)
    session cancel <rN> [--why <text>]   withdraw a request the dispatcher hasn't started opening

    doc <role> [section]      a role's doc as its sessions read it (the generic doc, then the project's
                              additions; or its replacement), or one section of it; no role: the roles; planner --start: what a
                              planner reads as it starts
    project-check             the project's own data through the core's readers (the config's paths, tier
                              data, check plan rules, CI lists, role docs, never list, gates, boundary);
                              one line per problem, exit 1 on any; the tooling tests and the check run it first
    rules                     Risa's checks on this project: line limit, runtime dependencies, tests beside
                              their modules, and silent catches through the project's own ESLint (tests left
                              out); each named in checks.off is skipped; one line per failure, exit 1 on any
    init --name <slug> [--trunk <branch>] [--check <command>] [--prefix prd|slice|plan|hotfix=<prefix>]...
                              start a project's config in this repo: .risa/config.json (defaults for the rest),
                              its tier data, backlog, inbox and the skeptic brief's docs when missing, the
                              .gitignore lines; prints what it can't guess and the commit; writes nothing over a file
    config migrate [--dry-run]   in the main checkout: move risa.json and its data files into .risa/ (git mv,
                              staged); one line per move, then the commit; --dry-run: the lines, nothing changed
    config check              load this repo's config: config ok: <file>, else each problem and exit 2
    service restart|stop|status [<name>] [--json] [--user]   a service the config declares and this machine
                              opts into; in a worktree its copy on its own port; stop <name> --user in the main
                              checkout (only the user stops one); service --help: the details
    machine show              the machine config (~/.risa/machine.json) with every URL's password masked: the
                              safe way for a session to see it, never cat or a Read of the file
    machine check [--try]     is this machine ready for work: its programs, logins, hub and projects, and whether they
                              start again after a restart; each gap with its fix, nothing changed; --try also opens
                              one small Claude session and closes it; exit 0 only when ready
    courier status|off|on     this machine's courier, which brings phone chat to its sessions: its unit, release and
                              last beat; off removes the unit until on; run is what the unit runs
    courier project <name> on|off|status   whether one project's phone chat goes by the couriers, on every
                              machine: its messages come into the session's own conversation and its replies
                              are read there; off ends the messages nobody picked up as not delivered
    preview <file or folder>  a link that shows the user a picture, a video or a folder of mock pages on their phone
                              (Tailscale): a temporary copy, deleted after 14 days, so keep anything lasting
                              elsewhere; hidden files and symlinks are left out; a file named off, on, status or
                              serve is given as ./off
    preview status|off|on     this machine's preview server: whether it runs and where; off removes it until on,
                              with the one Tailscale serve line it set; serve is what its unit runs

  Jobs (a long command that outlives its session, in the main checkout's .loops/.jobs; from any folder)
    job start [--label L] [--then "<cmd>"] [--at <time>] [--rearm] -- <cmd…>   start it under a runner of
                              its own and print its id; --then: a follow-up the runner runs once it ends;
                              --at (HH:MM, an ISO time, +<n>m): waiting until then; --rearm: the tick starts
                              it again, once, after its runner was lost
    job run [--label L] [--then "<cmd>"] [--at <time>] [--rearm] [--timeout S] -- <cmd…>   start, then wait
                              (on a running twin, waits on it); --timeout as wait's: past S seconds exit 75,
                              the job runs on
    job watch --for <condition> --tell <role> [--label L] [--note "<text>"] [--blocked "<step>" --meanwhile "<work>"]
                              [-- <command…>]   a wait: checks
                              the condition (commit:<text>, ci:<sha>, review:<topic>, job:<id>, time:<when>,
                              cmd -- <command>)
                              each minute until met, then tells the role (backlog, coordinator,
                              orchestrator:<topic>, planner:<topic>) in its mailbox; restarted whenever its runner is gone; prints the id
                              and the job wait line to run in the background. --blocked and --meanwhile, together,
                              name the step that waits and the other work under way: only such a wait quiets the
                              dispatcher's stuck alarm, and a session that ends itself on it leaves its topic
                              at rest until the wait ends (past a day the coordinator is told; a standing topic's
                              reopen it holds a day at most, or to its time: condition's time)
    job watch --stop-for <session> | --stop-from <worktree>   stop each live wait that tells the session
                              (prd-<topic>, plan-<topic>, backlog), or declared in the worktree; a line per wait
    job wait <id> [--timeout S]   follow its log until it ends; exits with its code (1 lost, 75 at the timeout)
    job list [--mine] [--all] [--json] [--id <id>…]   running, waiting and lost jobs (--all: ended ones too);
                              --mine: yours, in this checkout; --id (repeatable): only those, ended ones too;
                              --json --tail <n>: each job's last n log lines too
    job show <id>             its record's fields and its log's last 30 lines
    job stop <id>             stop it (TERM, then KILL); a waiting one ends before it runs; an agent job's
                              session too
    job agent [--label L] [--model M] [--role <role>] [--then "<cmd>"] -- "<prompt>"   side work as a side
                              session (side-<id>, default sonnet; planner, skeptic and review roles opus; --model wins
                              over both; --role skeptic, review or planner: the CLI and model the machine's agents
                              key gives it, winning over --model) in a tab with Remote Control, under a runner; prints the
                              id: its final message reaches the log (job wait <id>). The machine config's
                              headless ignores side
    job tick [--on-lost "<command>"] [--keep <id>]… [--dry-run]   re-arm a waiting job whose runner is gone
                              and a lost --rearm one, report a lost one; a line an action (the dispatcher runs it
                              each tick). --on-lost: what hears of one, instead of the report; --keep: an old
                              ended job not to remove

  Asks (questions and reports for the dev keeper, in the main checkout's .loops/.asks)
    ask --topic <t> --question <text> --evidence <file> [--option <a>]… [--recommend <a|n> --defaults|--waits]
        [--own-words <a|n>]… [--blocks now|soon|no] [--card [--no-wait] [--replaces <id>]]
                              run a fresh skeptic on a question (10 min at most: use the background), then file it,
                              or file what it decided; 1: no verdict, nothing filed; 3: nothing filed, it wants other
                              wording: file the corrected question with --reworded <id> in place of --evidence.
                              --skeptic <id> in place of either: a verdict already recorded.
                              --unanswered in place of them all: you put it to the user in text yourself and they
                              didn't answer, so it is filed at once, with no skeptic
                              (the dispatcher's own need none); --blocks: blocked
                              now (the default), soon, or not; prints its id and what comes of it: the main backlog
                              session judges and relays it, and the user's phone rings only for one it judges
                              now; a desktop
                              notification, and $RISA_ASK_NOTIFY <id> <kind> <topic> <text> when set
                              (failures ignored). With a recommendation, --defaults takes it after
                              $RISA_ASK_DEFAULT_MIN (30) min unanswered; --waits (money, data, a live
                              deploy, a destructive step, a new dependency, compliance) waits however long
                              --own-words: an option that needs the user to write something with it
                              ("Other", say), so the console asks for it; a card's Steer is one by itself
                              --card (with --waits): the topic's card; --no-wait: one no plan waits on
                              (a no-card-wait row)
    ask --decided --skeptic <id> --topic <t> --question <text> --option <a>… --chose <a|n>   file what a
                              skeptic decided: settled, listed under decided for you
    ask --topic <t> --report <text>   file a report (a landed wave, what to try); it never rings
                              the phone; the same desktop notification and hook
    ask --wait <id> [--timeout <s>]   print the answer once there is one (exit 0; 75 at the timeout);
                              applies a due default and says so
    asks [--json]             the open asks: topic, age, options numbered, the recommended one marked,
                              a defaulting one's countdown; then the ones decided for you
    asks --short              one line on what waits on the user: open questions oldest first, then counts
    asks --done <id>          dismiss one (a read report, a question no longer needed)
    asks --tidy [--json]      tidy the queue (the dispatcher does it each tick): reports expire after
                              $RISA_ASK_REPORT_DAYS (2) days; answered and dismissed asks archive after
                              $RISA_ASK_ARCHIVE_DAYS (1), read-only and still found by id
    asks --go-between         live or none: whether the main backlog session relays questions; away: the project
                              shares another's (backlog.shared), which isn't live
    asks --show|--relayed|--done <project>/<id>   in the main project's backlog session, an ask of a project that
                              shares it (answer takes the name too); --relay, --short and --watch list them
    asks --relay [--reports] [--json]   the go-between's list: unrelayed questions in full, ranked, and which ring their phone; a count of the reports (--reports: their digest)
    asks --relayed <id> [--pushed]   mark a question relayed (--pushed: an older prompt's word for one it pushed too)
    asks --now <ids> | --later <ids>   the main backlog session's verdict on questions: only one judged now rings
                              their phone; the console also shows one unjudged after 10 minutes, 2 when it blocks now
    asks --to-user <id>       the tender hands a stall question held for it to the user (drops its for)
    asks --to-coordinator <id>   the tender hands it to a live coordinator (held $RISA_COORDINATOR_MIN, 60, min)
    asks --move               this checkout's questions to the hub, once (again: the strays); refused with the reasons
    asks --watch              exit printing the ids of questions filed (or overdue) since it started
    answer <id> <n|text> [--said "<words>" | --order <p-id> | --settled]   answer a question by its option's
                              number or in words (wakes its --wait; refused once defaulted); from a session,
                              one that is the user's needs what they said, or a standing order of theirs
                              (never on a card); --settled: a triager settles it, refused
                              on a question marked as needing the user (but the dispatcher's stuck and
                              context ones, from the coordinator)
    card <topic> [--ask <id> | --show]   attach the topic's card (its newest ask --card, answered with a go,
                              or unanswered and filed --no-wait on a no-card-wait row) to its PRD in this worktree
                              as a ## Card section; --ask: a question the user answered with a go, archived or not
                              (<project>/<id>: one asked in another project, copied here);
                              --show: print the section (exit 1 with none); a refusal names what to run next
    card <topic> --answered "<words>" --text-file <file>   a card the user answered in a tab: file FILE's
                              text as the topic's card answered WORDS (a go), then attach it as above
    card … --go "<words>"     the answer is in the user's own words, given whole, and approves the card: attach it,
                              saying it was read so; without it such an answer is no go
    card … --row <topic>      its later parts filed in that held row (added when missing), not the one it names

  Skeptic (a fresh subagent's verdict before an ask or a risky landing, in the main checkout's .loops/.skeptic)
    prompt skeptic ask|land|plan|stall|hard --evidence <file>   print its brief: the rules and the evidence
    prompt skeptic plan --topic <t> --evidence <file> [--earlier <file>]   the one plan pass (Fable for a design
                              row, else Opus); --earlier on pass 2, only after a pass-1 redesign (pass 1's
                              redesign and its answer); prompt skeptic design refuses, naming the plan pass
    prompt skeptic plan --topic <t> --checklist   what that pass judges a plan by, alone: read before writing one
    prompt skeptic code --topic <t> --tip <sha> --round 1|2 --evidence <file> [--earlier <file>]   a topic
                              wave's code review: the card, the plan's slice sections whole, git diff --stat
                              <trunk>...<tip>, at most 10 path hints (evidence lines "hint: file:line why");
                              a --round that isn't the tip's is refused, and a round 2 after two round-2 blockers
    skeptic record --kind ask|land|plan|stall|hard|code --verdict <v> --why "<one line>" [--option <a>]
                              [--question <text> [--offer <a>]… --defaults|--waits]
                              [--trigger charters|running|sent-back]   (hard: Fable's HARD call)
                              [--tip <full sha> --action force|no-review|"decline <thread>"]
                              [--tip <full sha> --action past-rounds --as coordinator]   (land: a yes, go, or a no
                              to landing that tip past its review rounds, from the coordinator's own session; the
                              Fable skeptic's own run records its: skeptic run --past-rounds)
                              [--slice <n> --defaults|--waits]   (stall; --waits: a never-list step)
                              [--pass 1|2]   (plan; 1 by default, 2 only after a pass-1 redesign, no third)
                              [--topic <t> --tip <full sha> --round 1|2 --findings <file>]   (code; the round
                              must be the tip's; a go or blockers keeps every finding line of the answer file)
                              record its answer (ask: decide, ask; land: go, no; plan: go, findings,
                              redesign (send-back: records from before); stall: restart, leave, ask; hard: decide, user;
                              code: go, blockers, override: only after a round-2 blockers for the tip, its why
                              naming the urgent item's backlog id);
                              --kind design refuses, naming the plan pass (the design review is retired);
                              --model <m>: the model its run says gave it, kept on the record;
                              prints the id; counts for $RISA_SKEPTIC_MAX_MIN (60) min
    skeptic [list] [--topic <t>] [--json]   the verdicts, oldest first
    skeptic move              once on each machine, when the project's records are on the hub: bring this machine's
                              old .loops/.skeptic over (an id another machine took gets a new one, printed), then
                              rename it .skeptic.moved; until then a read of the records refuses, naming this
    skeptic run --kind <ask|land|plan|stall|hard|code> --brief <file> [--topic <t>] [--model <m>] [--out <file>]
        [--minutes <n>] [--past-rounds <tip>]
                              run a saved brief as a skeptic of its own and print its answer: every skeptic is
                              this run, never a session's agent. Its model is another program's than the
                              author's, unless --model, the machine's agents entry or the row's flag (--topic)
                              sets one; where that program is logged out, has used up its allowance or isn't
                              installed, the next reviewer's (the user is told once an outage). The choice, and
                              the model that answered, are said on stderr. It ends with no answer after --minutes
                              ($RISA_SKEPTIC_MIN, else 30), exit 1. --past-rounds (land, Fable): it records the
                              yes or no to landing that tip past its review rounds itself

  Notices (one-way lines for other sessions, in the main checkout's .loops/.notices; nothing waits on them)
    notice "<text>" [--for <min>] [--topic <t>]   post one line (400 characters at most); prints its id;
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
    report file <message id> | "<what>" [--evidence "<text>"] [--workaround "<text>"] --prd <fix topic>
                              [--on <item id> | --new] [--risa]
                              file a report (or your own fault) in the backlog and mark its message done: a note on
                              the open item it surely matches (same title or signal tag), a finished one reopened in --prd,
                              else a new triaged bug in --prd; 3: only look-alikes, nothing filed: name one with
                              --on, or --new; --risa: forward it to Risa's own backlog instead

  Messages (to another project's backlog session, by name, wherever its home is)
    message <project> "<text>" [--to <name>]   send one (text at most 2000 characters): signed over the hub
                              to whichever machine picks it up (queued in this machine's outbox while the hub
                              is down); prints where it went and its id, which an
                              item may wait on (backlog set waits=<id>) until it is read or replied to; a project nothing knows (nor this one) is
                              refused with the reason; <project> is its store name (this one's config name too);
                              --to addresses backlog, coordinator or a session by name (console and risa refused);
                              orchestrator:<topic> or a bare registry topic reaches prd-<topic>; a name nothing
                              live or registered here answers is refused
    message --reply <id> [--box project|own] "<text>"   answer a message of this session's mailbox (done ones
                              too): to its sender's address, linked to it; marked done once the reply is sent or
                              queued (a failed drain is said, and the same reply again sends the queued one, never
                              a second); an id in both the project mailbox and this session's own folder needs
                              --box (a console message's reply goes to the console)
    message --sent [--json]   this session's sent messages: queued, delivered, read or dropped (the hub down: the
                              outbox's, queued)
    message --thread <id>     the whole conversation holding a mailbox id or a hub id, from the hub: oldest first,
                              each message's time, sender, recipient, reply-to and text (a first message gone
                              from the hub is named first; the hub down exits non-zero)
    message --console         file one signed console message ({ id, to, text, sentAt, sig } on stdin) for the
                              session \`to\` names (backlog, prd-<topic>, a slice's record…): its mailbox when it is
                              live here, else queued for the machine running it (backlog and coordinator: the
                              project's home; refused when the home can't be read); it reads as the user's only when
                              it verifies (console.key); in a project whose phone chat is on, only what
                              phone chat can't carry comes this way; answered by --reply
    messages [--json]         this project's undone messages, oldest first: id, from project and machine, age, text
    messages --done <id>      mark one done
    messages --held [--json]  the reports the tender holds, marking nothing; --json: each one's id, from, sentAt,
                              ageSec, holder (tender) and handOverAt (when it becomes the coordinator's), [] for none
    messages --move [--dry-run]   this checkout's mailboxes to the hub, once (again: the files written since);
                              refused with the reasons; --dry-run only counts the open messages
    messages --wait           block until an undelivered message is here, print them, mark them delivered, exit 0
                              (the main backlog session keeps it running in the background)
    messages --stop [--orphans]   SIGTERM your session's own waits (--orphans: those whose session is gone), matched
                              by their command line: never stop one by a pid from pgrep or ps

  Research (notes in the inbox store's research folder, kept beyond the session; from any folder)
    research list [--no-fetch]   each note: topic, last-changed date, first heading
    research show <topic> [--no-fetch]   print a note
    research edit <topic> [--from <file>] [--over <file>]   replace a note (text from the file, else stdin);
                              --over: only while the note is still what that file holds, as show printed it
    research append <topic> [--from <file> | "<text>"]   add a dated section to the end of a note

  Workspace (the fleet folder, ~/git/risa-fleet or RISA_WORKSPACE; run from the home folder, where no pin applies)
    workspace migrate --dry-run   each project's move into the fleet folder, each rewrite, what would refuse a
                              real run now and the other files naming an old path; changes nothing
    workspace migrate         move every project into the fleet folder (refused while anything runs)
    workspace add <git url> [--name <name>] [--yes]   clone a project, show its Claude hooks, and on your yes
                              put it in the fleet folder and register it in the machine config

  Fleet (every project's state, from the inbox store's digests)
    fleet [--json] [--no-fetch] [<project>]   each project's machine, release, lanes, usage, rows, next pick,
                              asks and items; the family's usage: fleet help
    ${ANSWER_FORM}
                              answer another project's question: from a session, one that is the user's needs
                              what they said or a standing order of theirs that covers it (fleet prefs), never
                              an order on a card
    ${DISMISS_FORM}   dismiss it, with no answer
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
                              reason. On a ${n.slicePrefix} branch that is all (the slice check, against its ${n.prdPrefix}
                              branch). On a ${n.prdPrefix} or ${n.hotfixPrefix} branch it adds the integration tests related to
                              the diff since the last full pass. It stays quick: what the diff needs beyond it
                              is the landing's CI tier (\`tier\`); the tooling tests join when the diff touches the tooling
                              (docs and tooling-only changes need neither: prd doc landing "The check gate")
    check --by-user "<their words>"   the full suite in a builder topic's worktree, where a plain check refuses:
                              its full suite runs on GitHub at the landing (a project with no CI workflow: as ever)
    status-trim [topic] [--dry-run] [--next]   keep the plan's _Status_ short (after each landing): move the
                              hand-offs but the latest, and a fixes plan's landed waves (their paragraphs and
                              table rows), to plans/<topic>-history.md, newest first; --next: the next slice number
    lease run [--quiet] [--expect <s>] [--wait <s>] [--label <l>] -- <cmd>…   run a stress or load script under a
                              check lease, with RISA_FREE_CORES (the cores the load leaves free) to cap
                              its workers at; its process group is killed when it ends or is stopped
                              --quiet: a timing run; it waits for a 1-minute load of a quarter of the cores
                              (RISA_LEASE_QUIET_LOAD), new check takes waiting behind it once the load is within
                              twice that (RISA_LEASE_QUIET_NEAR) and while it runs, up to 20 minutes
                              (RISA_LEASE_QUIET_MAX) or until the load shows no way there (looked at each
                              RISA_LEASE_QUIET_LOOK, 180 s), then it runs with RISA_QUIET_LOAD and RISA_QUIET set
    wait any [--timeout <s>]  your session's one wait, kept running in the background: it ends on the first answer
                              to a question of yours, message to you or end of a job of yours (the main backlog
                              session's on a question to relay too), prints it, and tells what came while no wait
                              ran (exit 0; 75 at the timeout; 3 your session has ended; 1 a wait failed)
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
    ci candidate cut [<commit>] [--wait] | fix <commit> | status
                              a release candidate: an rc/ branch of a fixed dev commit, its PR into staging
                              and its candidate run; exit 6 is a refusal
    ci promote                merge the open candidate into staging when the newest candidate verdict on its
                              exact tip passes; exit 6 is a refusal, 5 means the merge couldn't be confirmed
    tier [--base <ref>]       the CI tier this worktree's commits propose against <ref> (default ${n.trunk}), and why

  Land
    land <topic> [-m subject] [--tier <t> [--why "<reason>"]] [--fixes ${n.idPrefix}n,…] [--no-review] [--local]
                              [--force] [--skeptic <id>… | --by-user | --order <p-id>] [--local-check <p-id>]
                              merge ${n.prdPrefix}<topic> into dev (only when the dev keeper says so) through its
                              PR: merged on GitHub once its head is the local tip and Codex's verdict is
                              clean and the CI gate passes, then dev-sync (--tier: the tier to wait for, by
                              default the diff's proposal; below it needs --why; --fixes: the dev brake
                              this landing fixes; --force (skip the gate) and --no-review (skip the verdict)
                              need a land skeptic's go for this tip or --by-user; Codex out of credits,
                              --no-review needs no land skeptic and no --by-user, only the code skeptic's go
                              for the tip (prompt skeptic code, skeptic run, then skeptic record --kind code);
                              --order: past the last round's blockers, on a standing order, as check-and-land's
                              below; --local-check: as check-and-land's, below, GitHub refusing the jobs for billing;
                              --local: a local merge, the fallback, on their word)
    land ${n.hotfixPrefix}<name> --pr|--local [-m subject]   a hotfix: the user chooses only for one they started
                              (ask "PR or local?"); any other's session chooses itself
    land ${n.planPrefix}<topic>         a plan branch: always a local merge
    check-and-land <topic> -m "<subject>" [--wait <min>] [--stop-at-ready]   a builder topic's whole landing, from
                              its own worktree: sync, the migration and static checks (a failure returns at once),
                              the code review, and only on its go the PR, then the GitHub tests and Codex side by
                              side, all for up to --wait minutes (45); one report of every failure, the logs in a folder, or land;
                              after a fix, the same command again (the review reads only the fix);
                              --stop-at-ready: everything but land; exit 1 a failure, 75 a check still out
    check-and-land ${n.hotfixPrefix}<name> -m "<subject>" [--wait <min>] [--stop-at-ready] [--pr]   a hotfix's, through its
                              PR; one the user started stops at ready until --pr, given on their word
    check-and-land <topic>|${n.hotfixPrefix}<name> --review-only [--wait <min>]   the code review alone, while your own
                              checks end: nothing is pushed or landed, and it is no landing try; its go holds for
                              the landing's call, past a sync or ordinary docs; exit 0 a go
    check-and-land … --fixed <id>[,<id>…]   the small review findings you fixed, by the report's ids: once landed,
                              every other one is filed as a backlog item
    check-and-land … --by-user   past the last round's blockers, where no review is left to run: the code review passes on
                              the user's word, the other checks still run
    check-and-land … --order <p-id>   the same on a standing order of the user's (fleet prefs) in place of their
                              word: refused unless it holds, is marked as such an order (fleet prefer past-rounds)
                              and the coordinator (skeptic record … --action past-rounds) and a Fable skeptic
                              (skeptic run … --past-rounds) each recorded a yes to the tip, asked again before the
                              merge; a hotfix's too; it files the user's report itself
    check-and-land … --local-check <p-id>   while GitHub starts no job, for billing: a full check recorded as passed on
                              the tip, which holds the trunk, stands in for its tests, on an order of the user's
                              (fleet prefs) that covers the project; GitHub is asked first; land takes it too
    land --queue              the project's landing queue: one line an entry, in order; or that it is empty
                              (this project lands through it); or no queue (no hub)
    land --resume <branch>    a landing cut off midway: finish it if it merged, else undo it (land again);
                              exit 3 asks (an unknown state, or a merge that isn't its own)
    landings list [--json] [--project <name>] [--limit <n>] [--no-fetch]   landing reports (what a landing
                              leaves to try, in the inbox store), newest first; no store home: exit 1
    landings show <name> [--json] [--project <name>] [--no-fetch]   one report's text
    landings write --name <stem> --from <file> [--project <name>]   land's write: prints the name written
                              (a free one; the same text already there: its name); no store home: exit 3
    landings append <name> --text <line> [--project <name>]   land's append of one line
    coderabbit timing [--pr <n>] [--last <n>]   per PR (or the last n merged, 10 by default): merged at,
                              CodeRabbit's last review or comment (none), before or after the merge, minutes
    coderabbit findings [--pr <n>] [--last <n>] [--file]   CodeRabbit's inline comments on merged PRs (the last
                              5 by default) not yet filed; --file files each as a bug in the config's
                              codeRabbit.topic (fixes-bug-later without it)
    coderabbit stats [--since <date>]   since the date (14 days ago): PRs merged, with a CodeRabbit review,
                              findings filed, fixed and dismissed
    review <topic|branch> [--json] [--wait [min]] [--again] [--reply <threadId> <text>] [--resolve <threadId>]
                              Codex's verdict on the branch's open PR into dev (clean, findings, waiting,
                              stale) and its findings; --again asks Codex again, --reply answers a thread
                              (before --resolve), --resolve closes a fixed or declined thread, --wait polls until Codex answers on the head (exit 0/1/2, 4 out of credits, 75 timed out);
                              a clean verdict carries over a plain dev merge
    pr <topic|${n.hotfixPrefix}name> [-m subject] [--tier <t> [--why "<reason>"]]   push dev (fast-forward only) and the branch, then open its PR into
                              dev, or update the open one (title: the landing subject; body: backlog items,
                              the tier and its CI verdict on the tip); ${n.planPrefix} branches are refused
    dev-sync [branch]         bring the main checkout's dev up to origin/dev after a GitHub merge (land runs
                              it): fast-forward, replay unshared backlog commits, or merge; never stops on the inbox

  prompt orchestrator|plan|slice <topic> [n|--auto]   the first prompt for a session (prompt backlog: no topic)
                     backlog [--brief <file> | --no-brief | --guide]: the backlog session's (--guide: its guide)
                     recover: the recovery agent (${n.prd} recover opens it)
                     tidy: the cleanup brief for a cheap session (haiku), repeated with /loop
                     skeptic ask|land|plan|stall|hard --evidence <file>: the brief for a fresh skeptic (hard: Fable)
                     skeptic plan --topic <t> --evidence <file>: the one plan pass (--earlier: pass 2)
                     skeptic code --topic <t> --tip <sha> --round 1|2 --evidence <file>: a topic wave's code review
                     orchestrator <topic> --resume [--auto]: take over after an interruption
                     slice <topic> <n> --continue: pick up an interrupted slice
`;
}

/** The names `help` prints when no config loads: Risa's defaults, the id prefix a placeholder. */
export const DEFAULT_NAMES: Names = {
  prd: "risa",
  backlog: "risa backlog",
  idPrefix: "<ID>-",
  prdPrefix: "prd/",
  slicePrefix: "slice/",
  planPrefix: "plan/",
  hotfixPrefix: "hotfix/",
  trunk: "main",
};

/** One line per route word (commands/routes.ts's names), written from its entry in the text: the short list's. */
export function summaries(n: Names): Record<string, string> {
  return {
    backlog: `the backlog and the PRD registry (${n.backlog} help lists its commands)`,
    init: "start a project's config, backlog and docs in this repo",
    config: "move the config into .risa/ (migrate), or load and check it (check)",
    research: "notes in the inbox store's research folder: list, show, edit, append",
    types: "link .risa-types to the pinned release's console types (--check)",
    landings: "landing reports in the inbox store: list, show, write, append",
    coderabbit: "CodeRabbit on merged PRs: its timing, its findings filed as fix items, their counts",
    job: "a long command that outlives its session: start, run, wait, watch, list, stop",
    service: "a service the config declares: restart, stop, status",
    machine: "the machine config, every URL's password masked (show); is this machine ready for work (check)",
    courier:
      "this machine's courier for phone chat: status, off, on; a project's phone chat: on, off, status",
    preview: "a picture or a mock shown to the user by a link, for 14 days; status, off, on",
    report: "send a tooling fault or an inefficiency to this project's backlog session",
    workspace: "the fleet folder: migrate the projects into it, add one",
    status: "every worktree, session, the dispatcher, leases, the load and the waits",
    "status-watch": "status, redrawn every few seconds until Ctrl-C",
    ready: "the ready-to-land report: link, what it addresses, blockers",
    watch: "each slice agent's state and the next action; --mark, --handoff, --wait",
    metrics: "slice, landing and check durations, the flake rate, review findings",
    "check-and-land":
      "a builder topic's or a hotfix's landing in one call: the code review, then every other check side by side, one report, then land",
    land: `merge a ${n.prdPrefix}, ${n.hotfixPrefix} or ${n.planPrefix} branch through its PR; the landing queue`,
    serve: "a worktree's server in the background",
    browser: "one browser check, the changed ones, smoke mode or the suite",
    rm: "remove a worktree, its stack, its test database and, if merged, its branch",
    stack: "add or remove a worktree's dev stack",
    gc: "merged slice worktrees and stacks stopped over a day: list, ask, remove",
    reclaim: "free disk: merged worktrees, Docker volumes and images, build caches",
    tidy: "leftovers sorted into safe (removed on --yes) and ask (one report)",
    finish: "end a landed topic's idle sessions, then rm its worktree",
    ship: "ship a version through the project's hooks, one phase each",
    cost: "tokens by model per topic, per day, per landed item; import old files",
    ci: "run a CI tier, read a branch's verdict, cut and promote a release candidate",
    lease: "run a stress or load script under a check lease",
    wait: "block until this worktree's check (or a lease kind's holder) is gone",
    "test-db": "the shared test Postgres: status, up, down, list, use",
    prompt: "the first prompt for a session, or a skeptic's brief",
    doc: "a role's doc as its sessions read it, or one section; no role: the roles",
    "project-check": "the project's own data through the core's readers; a line per problem",
    rules: "Risa's file checks and silent-catch rule on this project; checks.off skips one",
    queue: "put a topic first in the PRD registry: the dispatcher takes it next",
    "status-trim": "keep the plan's _Status_ short: move old hand-offs to the history",
    anchors: "check the plan's anchors (paths and symbols) exist on a ref",
    orchestrator: "the wave's start digest: plan rows, live jobs, anchor flags, preferences",
    dispatch: "the dispatcher: plans, starts and reopens PRDs each minute; the brakes",
    lander: "a lander wave's state: its slices, exceptions and landing",
    recover: "after a restart, crash or usage limit: bring everything back, then the agent",
    down: "before a planned restart: record what's up and stop it all (--stay)",
    autostart: "the units that run the watchdog (login, every 5 minutes) and the dispatcher service",
    watchdog: "recover --unattended, only on a reboot or crash",
    open: "reopen a recorded session in a terminal tab",
    end: "end a recorded session, or the calling shell's own",
    bye: "a session's hand-over check when the user says just bye",
    rotate: "replace an orchestrator's (or your own) session with a fresh one",
    context: "this session's context size and the limit; --all: every live session",
    session: "ask the dispatcher for another backlog-kind session; the requests",
    review: "Codex's verdict on a branch's open PR; ask again, reply, resolve",
    pr: "push a branch and open (or update) its PR",
    tier: `the CI tier this worktree's commits propose against a ref (default ${n.trunk})`,
    "dev-sync": "bring the main checkout's dev up to origin/dev after a GitHub merge",
    plan: "a docs-only worktree for a PRD and plan; no topic: a planning session here",
    inbox: "the inbox agent: ideas in plain words become inbox lines",
    slice: "a slice's worktree (orchestrators run this); --restart its session",
    "step-up": "a Sonnet slice asks to rerun on Opus (run in its worktree)",
    lead: "which machine does each project's chores and keeps the inbox",
    seats: "who sits in each project's seats, on which machine; free one",
    hotfix: `a stackless worktree on ${n.hotfixPrefix}<name> for a fix outside any PRD`,
    prototype: "a worktree for a design steered in an outside tool; prints its opening prompt",
    start: "create (or resume) a PRD's worktree and stack",
    check: "pnpm check, timed and recorded; --quick: the slice check; --times",
    sync: "merge dev into this PRD branch when its changes need it",
    tend: "the tender's list: lane problems and the step for each; --mark, --watch",
    coordinator: "the coordinator: live or none, and its notes on the hub",
    ask: "file a question past a skeptic, a decision, or a report; --wait for it",
    asks: "the open asks; dismiss, tidy, relay, hand on, watch",
    answer: "answer a question by its option's number or in words",
    skeptic: "record a skeptic's verdict; list them",
    notice: "post a one-way line for other sessions; list or withdraw them",
    card: "attach the topic's card to its PRD; --show it",
    activity: "each live session's state, running commands, jobs and subagents",
    usage: "the plan's usage limits as the sessions last read them",
    account: "the machine's Claude accounts: status, setup, use, swap",
    away: "away mode: the user is away, so cards wait and the lanes go on; on, off, who accepts cards",
    ping: "ring the user's phone, as they asked you to",
    alarm: "ring the user's phone: something is badly broken; --over ends it",
    message: "send a line to another project's backlog session; read and mark this one's",
    fleet: "every project's state, readiness, machines, claims and queue",
    db: "the fleet hub's database: migrate, status, state, setup, dumps, roles",
    release: "list the shipped releases",
    pin: "move risaVersion (and pin.package's commit) to a release; pnpm install",
    upgrade: "install a release, pin it, check, land the pin and tell the peers",
    help: `this list; every command has --help (${n.prd} <command> --help)`,
  };
}

/** Each route word and spelling, to its route. */
const ROUTE_OF = new Map(routes.flatMap((r) => [r.name, ...r.spellings].map((w) => [w, r] as const)));

/** One short-list line: the command, its spellings, its summary. */
const listLine = (r: Route, summary: string): string => {
  const label = r.spellings.length ? `${r.name} (${r.spellings.join(", ")})` : r.name;
  return `    ${label.padEnd(25)} ${summary}`;
};

/**
 * The short list `help` prints for N (ending in a newline): the text's first line, then each
 * section heading and, in the text's order, a line per command at its first entry, an alias
 * on its command's line; the commands with no entry (help) after a blank line, last.
 */
export function shortList(n: Names): string {
  const sum = summaries(n);
  const lines = usage(n).split("\n");
  lines.pop();
  const out = [lines[0] ?? "", ""];
  const listed = new Set<string>();
  for (const line of lines.slice(1)) {
    const ind = /^ */.exec(line)?.[0].length ?? 0;
    if (ind < 2 || ind > 4 || line.length === ind) continue;
    const r = ROUTE_OF.get(line.slice(ind).split(/[ \t]+/)[0] ?? "");
    if (!r) out.push(line);
    else if (!listed.has(r.name)) {
      listed.add(r.name);
      out.push(listLine(r, sum[r.name] ?? ""));
    }
  }
  const rest = routes.filter((r) => !listed.has(r.name));
  if (rest.length) out.push("", ...rest.map((r) => listLine(r, sum[r.name] ?? "")));
  return `${out.join("\n")}\n`;
}

/** The spellings whose lines are another command's. */
const SAME_LINES: Record<string, string> = { ls: "status", testdb: "test-db" };

/** The bare word a subcommand is: letters, digits and dashes, a letter first. */
export const BARE_WORD = /^[a-z][a-z0-9-]*$/i;

/** Whether LINE opens an entry (an indent of 2 to 4, then a word); its words when it does. */
const entryWords = (line: string): string[] | null => {
  const ind = /^ */.exec(line)?.[0].length ?? 0;
  return ind >= 2 && ind <= 4 && line.length > ind ? line.slice(ind).split(/[ \t]+/) : null;
};

/**
 * COMMAND's lines of the text for N (ending in a newline): each entry at an indent of 2 to 4
 * whose first word is the command, with the lines below it up to the next such entry or a
 * blank line; none: the whole text. With SUB (a bare word, RISA-1955), only the entries
 * whose second word is SUB or names it among `|`-joined words (`stack up|down`) when the
 * text has any, else the command's lines.
 */
export function commandUsage(n: Names, command: string, sub?: string): string {
  const name = SAME_LINES[command] ?? command;
  const lines = usage(n).split("\n");
  lines.pop();
  const pick = (opens: (words: string[]) => boolean): string[] => {
    const out: string[] = [];
    let on = false;
    for (const line of lines) {
      const words = entryWords(line);
      if (words) on = opens(words);
      if (line === "") on = false;
      if (on) out.push(line);
    }
    return out;
  };
  const own = (words: string[]) => words[0] === name;
  const subLines =
    sub !== undefined && BARE_WORD.test(sub)
      ? pick((w) => own(w) && (w[1] ?? "").split("|").includes(sub))
      : [];
  const out = subLines.length ? subLines : pick(own);
  return out.length ? `${out.join("\n")}\n` : usage(n);
}

/** The eight names for H's config (TRUNK over the config's trunk). */
export function namesOf(h: Here): Names {
  const value = (key: string): string => {
    const v = getValue(h.config, key).value;
    return Array.isArray(v) ? v.join("\n") : (v ?? "");
  };
  return {
    prd: value("tool.prd"),
    backlog: value("tool.backlog"),
    idPrefix: `${value("backlog.idPrefix")}-`,
    prdPrefix: value("branches.prefixes.prd"),
    slicePrefix: value("branches.prefixes.slice"),
    planPrefix: value("branches.prefixes.plan"),
    hotfixPrefix: value("branches.prefixes.hotfix"),
    trunk: h.env.TRUNK || value("branches.trunk"),
  };
}

/** Writes TEXT whole to standard output by descriptor; false when the reader has gone (a closed pipe). */
function print(text: string): boolean {
  const buf = Buffer.from(text);
  try {
    for (let at = 0; at < buf.length;) at += writeSync(1, buf, at);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "EPIPE") return false;
    throw e;
  }
  return true;
}

/** `risa help`, `-h`, `--help` (any arguments): the short list; 141 when the reader has gone, as cat's would. */
export const help: Command = (_word, _args, facts) => (print(shortList(namesOf(facts))) ? 0 : 141);

if (isMain(import.meta.url)) {
  const args = process.argv.slice(2);
  if (args.length < 8 || args.length > 9) {
    process.stderr.write(
      `usage: node loops/commands/usage.ts ${NAME_ORDER.map((k) => `<${k}>`).join(" ")} [<command>]\n`,
    );
    process.exit(2);
  }
  const n = Object.fromEntries(NAME_ORDER.map((k, i) => [k, args[i] ?? ""])) as unknown as Names;
  const command = args[8];
  if (!print(command === undefined ? usage(n) : commandUsage(n, command))) process.exit(141);
}
