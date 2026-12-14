#!/usr/bin/env node
// The live backlog, on dev in the main checkout (the paths, the trunk, the ids'
// prefix and the PRD table's heading are the project config's; this repo's below):
//   plans/inbox.md    the user's plain list: bullets under headings, no fields
//   plans/backlog.md  the tracker: ids, status, PRD, owner, commit, notes
//
//   plans/backlog-archive.md  finished items, moved out by `archive`
//
// Anyone (the user, orchestrators, PRD-writing and slice agents) runs this from
// any worktree. Every write takes a lock, edits the main checkout's copies, and
// commits onto dev (as "chore(backlog): …") only what it changed: backlog.md
// always; the inbox only for `ingest` (and `archive`, which commits just its
// own removals, never the user's uncommitted lines); the archive for `archive`.
// Every write also recomputes the derived statuses from local refs (no fetch).
// So the list is live for everyone without merges. Reads show the main
// checkout's copy too.
//
// One command is one locked write and one commit, however many ids it takes
// (set, note, claim, release and done take several; the subject names them,
// shortened past three: "B-1, B-2, B-3 +2: note"). `claim` is all-or-nothing:
// if any id is another branch's (without --force), nothing is claimed.
//
// Every backlog commit ends with the trailer `Backlog-Tool: <command>` (and
// `Backlog-Ids: …`). A write amends dev's HEAD instead of adding a commit only
// when HEAD carries that trailer, changes only the backlog's files, has one
// parent, wasn't rewritten by hand (author and committer times match), is
// under 10 minutes old, isn't contained by any other ref (a prd/ branch that
// merged dev, origin/dev, a tag, a stash) or detached worktree, isn't an item's
// commit, and is still the HEAD read at the start of the write. Otherwise it
// makes a new commit. The amended commit's parent is HEAD's parent, its
// subject lists every id, its body keeps each write's lines, and the ref
// update still compares against the HEAD it read (backlog/amend.mjs).
//
//   backlog ingest                      file new inbox bullets (status inbox), tag them (B-n);
//                                            runs the pickup (`dev-sync`) first, outside the lock
//   backlog inbox                       show inbox bullets not filed yet (origin/dev's copy
//                                            merged with the working copy)
//   backlog inbox add <type> <text…> [--details TEXT] [--anyway]
//                                            a bullet at the end of the type's section, on origin/dev;
//                                            a look-alike (items, unfiled lines) stops it (exit 3)
//   backlog inbox move <words…> <type>  an unfiled bullet (its words must find one) to another
//                                            heading, on origin/dev; a filed one names its `set` line
//   backlog inbox edit <words…> --to TEXT [--details TEXT]
//                                            reword an unfiled bullet in place (--details replaces its
//                                            detail lines, "" drops them); a filed one is refused
//   backlog inbox remove <words…>       an unfiled bullet and its details out, on origin/dev;
//                                            a filed one is refused
//   backlog inbox to-repo <git url>     move the trunk inbox to a private inbox store (gh must say
//                                            private): its unfiled lines into <name>.md there, then
//                                            one commit on origin/dev sets `inbox` and removes the
//                                            trunk inbox (backlog/inbox-move.mjs); refused once set
//
// The inbox commands write through the origin writer (backlog/origin.mjs):
// a commit built on origin/dev's tip, changing only the inbox, pushed without
// force (retried on a new tip, five tries), touching no working tree, index or
// HEAD; unpushed backlog commits of local dev go first. Then the pickup, best
// effort: a busy main checkout only prints why it skipped. BACKLOG_PICKUP=off
// skips the pickup (tests).
//
// With the config's `inbox` group (an inbox store, backlog/inbox-store.mjs), the inbox
// commands and the list act on the project's store file instead (backlog/inbox-commands.mjs):
// same arguments, refusals and look-alike stop, one store commit each ("on <repo> <file>
// as <sha>"), no trunk commit and no pickup. `ingest` files the store file's new lines
// (each item's inbox note ends with the line's key, `(inbox key <hex>)`; a key already
// filed is skipped, so a rerun after a crash files nothing twice), then pushes trunk's
// backlog-only commits and removes, in one store write, every line whose key origin's
// trunk holds. The doctor names a filed line still in the store (--fix: that last step).
//
// With `inbox.planning` too (config.mjs's planningStore), the backlog and archive live in
// the inbox store, `<store>/backlog.md` and `<store>/backlog-archive.md`, not on the
// trunk: reads go through the backlog's home (backlog/backlog-home.mjs), and a write is
// one store commit (its writeBacklog), CHANGE run on the store tip's copies, again on a
// new tip when another machine pushed first; it prints once, after the push. The
// message is a trunk commit's (subject, `By:`, `Statuses from git:`, the trailers). No
// trunk commit, amend or pickup, and the main checkout's branch and merge don't matter.
// `ingest` files the store inbox's lines and drops the filed ones in that same commit;
// `doctor --fix` drops filed lines left there the same way. `ci-file` writes its items
// to the store and a changed quarantine list alone as a trunk commit. `commit` has
// nothing to commit. Derived statuses still come from the main checkout's local refs.
//
// On the hub (fleet-backlog: the switch file `<folder>/backlog-on-hub.json` in the store),
// the same commands read and write the hub's rows through the same home: a write takes no
// lock (but ci-file's trunk commit) and fetches nothing; only ingest and doctor --fix read
// the store inbox. `path` names the hub, `commit` has nothing to commit. A hub down, too
// old, or not configured here ends the command in one line, exit 69, nothing read or written.
// The six queueing commands (add, note, set, done, claim, release) there always go through
// the filing queue (backlog/backlog-queue.mjs, `<main>/.loops/.backlog-queue`): the entry
// is written first, then the queue filed in number order, this entry last (drainQueue).
// Filed: the usual output. Not filed: `queued f<n>: <the command> (…)`, exit 0. Every other
// command there files the queue first when it holds an entry, waiting for no one.
//   backlog to-store                   move the trunk's backlog, archive and plans to the inbox store
//                                            (gh must say private; the store holds neither yet):
//                                            one store commit, then one commit on origin/dev sets
//                                            inbox.planning and removes both (backlog/backlog-move.mjs);
//                                            then the plans of every topic not running or being
//                                            planned (backlog/plans-move.mjs), one store and one trunk
//                                            commit. With inbox.planning already set, the plans only.
//   backlog to-hub [--refreeze]        move the store's backlog and archive to the hub, once per project:
//                                            copied, read back and compared byte for byte, then the switch
//                                            file beside them (backlog/backlog-to-hub.mjs); the git files
//                                            stay, frozen. Refused (exit 1) without a hub, the hub down or
//                                            old, from a checkout, or while the project's dispatcher runs an
//                                            older release; --refreeze records the frozen files' new hashes
//
// The switch-over guard: with an `inbox` group and the setting off, a write first checks
// the store (best effort: unreachable, the last fetched copy, else it goes ahead); when the
// project's backlog is there (a move this checkout hasn't pulled), it refuses, naming the
// pickup. The doctor names local backlog commits not on origin/dev once origin/dev's
// config sets the key: stranded, to redo after the pickup.
//   backlog list [--all] [--prd P] [--status S] [--type T] [--owner O] [--json [--notes]]
//                                            --notes: the JSON rows keep each item's notes
//                                            (a slice brief reads its slice's item, RISA-3256)
//   backlog show B-n                    finds archived items too (list --all lists them)
//   backlog similar <text…>             open and archived items that look like it (read only)
//   backlog add <type> <title…> [--prd P] [--status S] [--note TEXT] [--anyway]
//                                            a look-alike prints it and files nothing (exit 3)
//                                            unless --anyway; ingest always files, and notes them;
//                                            --details TEXT is --note's other name (inbox add's);
//                                            a waiting item into a topic with no PRD row, or a done
//                                            (retired) one, is refused (RISA-1623; set prd= the same)
//   backlog set B-n… key=value… [--note TEXT] [--archived]   keys: status type title prd owner commit notify waits
//                                            --note (or a note=TEXT pair, alone too): each item gets the note, in the same commit;
//                                            waits=<id> blocks the item (status blocked) on an item, an ask (a<n>) or a message (m<n>); waits= or another status unblocks it
//                                            notify+=<project> adds one to the notify list once, keeping the others;
//                                            notify-=<project> removes it (the last one gone, the field is dropped)
//   backlog note B-n [B-n…] <text…> [--archived]   ids after the first need the B- prefix
//                                            --archived: change archived items in place (they stay archived)
//   backlog reopen B-n --why <text>     a finished item (archived too: moved back) to triaged, commit
//                                            and owner cleared, topic kept, a "Reopened" note; an open
//                                            (inbox, triaged, in-progress) one is refused
//   backlog claim B-n… [--as OWNER] [--force]   owner defaults to your branch
//   backlog release B-n…
//   backlog done B-n… [--commit SHA] [--archived]   work merged into its PRD branch (default:
//                                            your HEAD); an item whose commit is already on the
//                                            trunk keeps it unless --commit is given;
//                                            --archived as for set and note
//   backlog hotfix-landed <branch> <tip>   after land merged a hotfix: each in-progress item its commit
//                                            subjects name, whatever topic owns it, gets that commit (landed
//                                            from git), owner cleared, one commit; prints "landed: <ids>|none"
//   backlog refresh [--no-fetch]        write the derived statuses (landed, staging, live)
//   backlog commit [message]            commit hand edits of the files (backlog.md normalised)
//   backlog doctor [--fix]              check the backlog; exit 1 on findings; --fix the safe ones
//   backlog unblock [--dry-run] [--json] [--tell]   each blocked item whose wait landed (staging,
//                                            live; another project's: finished there) or was dropped
//                                            to triaged, waits cleared, with a note, in one commit
//                                            (backlog/unblock.mjs); other projects' items from the fleet's
//                                            digests; one it can't read stays blocked; --tell: one message
//                                            to the project's backlog session naming the flipped items
//   backlog archive [B-n…]              move landed, staging, live and dropped items to the archive
//                                            (with ids only those; one that isn't finished refuses all)
//   backlog path
//   backlog ci-file [--push]            `ci`'s filing: JSON findings on stdin, one
//                                            commit with scripts/ci/quarantine.txt (ci/filing.mjs)
//
// A topic's plan in the inbox store (with `inbox.planning`; backlog/plan-copy.mjs): the
// pulled copy is the files under <dir>/<paths.plans>, excluded from git, their store
// blobs recorded in the worktree's git dir as the base. A repo topic reads as today.
//   backlog plans pull <topic> [--dir D]   the store's copies into D (default: this worktree);
//                                            refuses over a copy that differs from its base; --new:
//                                            a topic in neither the store nor the repo gets an empty base
//                                            (a fixes-* one an unsaved plan skeleton);
//                                            --keep: a copy that differs stays, an unsaved edit over the store's
//   backlog plans save <topic> [-m M|--message M] [--dir D]   the changed files, one store commit; refuses
//                                            when the store's copy changed since the pull
//   backlog plans status <topic> [--dir D]   saved, unsaved: <kinds> (exit 1) or in the repo
//   backlog plans show <topic> <prd|plan|history> [--ref R]   the text (exit 1: missing)
//
// The preferences (paths.preferences; their home is backlog/prefs-home.mjs, the pulled
// copy backlog/prefs-copy.mjs): with the store home, the doc's copy in a worktree.
//   backlog prefs pull [--dir D]   the store's copy into D's paths.preferences, excluded from git;
//                                            refuses over an unsaved copy; the repo home: nothing
//   backlog prefs save [-m M|--message M] [--dir D]   the changed copy, one store commit; refuses when
//                                            the store's copy changed since the pull; the repo home:
//                                            commit it on the branch
//   backlog prefs show [--dir D]   the doc by its home: the store's, else D's file (exit 1: none)
//
// The project's Claude memory through its store (backlog/memory-copy.mjs): the memory
// folder of the main checkout, as one file in the store; RISA_MEMORY_SYNC=off: nothing.
//   backlog memory sync [--config-dir D] [--when start|end] [--quiet]   both ways under a lock: the
//                                            store's file in one commit, then the local files, then
//                                            the base; --when (session.sh): no store read when the
//                                            files match the base (start: and it was read under ten
//                                            minutes ago); --quiet prints only a failure
//   backlog memory status [--config-dir D]   what a sync would do, and the conflict copies open
//   backlog memory retire [--config-dir D] [--undo]   retires the project's auto memory for every
//                                            machine (backlog/memory-retire.mjs): a full sync, then
//                                            the marker in the store; --undo turns it back; exit 2:
//                                            refused, nothing written
//   backlog memory notice   the backlog prompt's line (entries to move, or late ones) or nothing; exit 0
//
// The PRD registry (the "## PRDs" table; row order is the priority; backlog/registry.mjs):
//   backlog prd list [--json] [--fetch] [--pending|--all]   each topic with its worked-out state (not
//                                            the archived ones), from the store's last fetched copy (--fetch:
//                                            fetch it first); the done rows left out, then their count
//                                            (--all: listed; --json: always), and a hot-file list past
//                                            HOT_SHOWN + 1 cut to its first HOT_SHOWN and a count (prd show
//                                            has it whole; RISA-1999); --pending: only rows neither done nor
//                                            held, no hot files, then a count of the rest (RISA-1969);
//                                            --json --items: { rows, items, blocked }, the open items'
//                                            id, status and prd (an in-progress one's notes too) and
//                                            the blocked count unblock reads (the tick's one read, RISA-3725);
//                                            with --digest too: each item's every field, and `closed`,
//                                            the ids left out (archived, live, dropped; RISA-3734)
//   backlog prd show <topic> [--json]   one topic's row, archived or not
//   backlog prd add <topic> [--first|--last|--before T|--after T] [flags=… after=… hot=… notes=…]
//                                            an archived standing topic is brought back: its row, not
//                                            done, its other cells kept, then the pairs applied; any
//                                            other archived topic is refused (RISA-3593)
//   backlog prd set <topic> flags=… after=… hot=… notes=…   comma-separated; — clears
//                                            hot=context:<name> claims a whole context of the repo's
//                                            context map, its folder and listed modules (RISA-1908);
//                                            an unknown name is refused; --json rows add hotPaths, the
//                                            claims as paths, worked out when listed, never stored
//   backlog prd set <topic> flags+=hold | flags-=hold   adds or removes flags, keeping the others
//   backlog prd set <topic> flags+=hold why="<reason>"   a hold with its reason and today's date
//                                            (list prints it under the row); clearing the hold clears it
//   backlog prd set <topic> flags-=hold why="<word>"   a lift with its word (the user's, dated): the
//                                            commit reads "hold lifted: <word>"; the row keeps none
//   backlog prd set <topic> review="<hash> <skeptic id> <date>" | review=—   a design review's go (skeptic record sets it)
//   backlog prd move <topic> --first|--last|--before T|--after T
//   backlog prd archive                 move done rows (but one with a prd/ worktree) to the archive's
//                                            PRD table; the rows left drop them from After
//   backlog prd sweep <topic>           its in-progress items to landed with a close-out note, one
//                                            commit; prints "swept: <ids>" or "swept: none" (no write)
//
// Env: BACKLOG_BY (who's writing; default your branch, or git user.name on dev),
// BACKLOG_BRANCH (default the config's trunk), BACKLOG_REMOTE (default origin).
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import * as amend from "./amend.mjs";
import * as fmt from "./format.mjs";
import * as edits from "./inbox-edit.mjs";
import { LookAlikeStop, lookAlikeLine } from "./inbox-edit.mjs";
import { withLock as withLockAt } from "./lock.mjs";
import { mergeInbox } from "./inbox-merge.mjs";
import { isBacklogOnly, pushBacklogAhead, pushInboxEdit } from "./origin.mjs";
import * as reg from "./registry.mjs";
import {
  branchKinds,
  inboxStore,
  liveHot,
  loadConfigOrExit,
  neverHot,
  planningStore,
  storeNameOf,
  toolCmd,
} from "../loops/config/config.mjs";
import { quarantineCheckHook } from "../loops/config/hooks.mjs";

// Started from a project's node_modules with no ts hook (CI's filing, check-plan), Node strips
// no types: the hook first, then the .ts (a static import would be linked before it).
if (import.meta.url.includes("/node_modules/")) await import("../loops/commands/ts-hook.mjs");
const { MAP_PATH, hasContextClaim, hotPrefixes, loadMapOrNull, unknownAreas } =
  await import("../loops/context-map.ts");

const { config, path: CONFIG_FILE } = loadConfigOrExit("backlog");
const TRUNK = process.env.BACKLOG_BRANCH ?? config.branches.trunk;
const REMOTE = process.env.BACKLOG_REMOTE ?? "origin";
/** A hotfix's claim in an item's notes (prd.sh hotfix --item's note; urgent-hotfix.mjs claimedBy). */
const HOTFIX_CLAIM = /Hotfix hotfix-[a-z0-9-]+ opened by /;
const REL = config.paths.backlog;
const INBOX_REL = config.paths.inbox;
/** The project's inbox store and its file there, or null: the trunk inbox. */
const STORE = inboxStore(config);
// Loaded only with a store: a trunk-only project loads nothing more than before.
const store = STORE
  ? { ...(await import("./inbox-commands.mjs")), ...(await import("./inbox-store.mjs")) }
  : null;
const ARCHIVE_REL = config.paths.archive;
/** With `inbox.planning`: the store files the backlog and archive are, or null: the trunk's. */
const PLANNING = planningStore(config);
/** The backlog's home (backlog-home.mjs), loaded only with the setting. */
const home = PLANNING ? await import("./backlog-home.mjs") : null;
/** The plan's home (plan-home.mjs), loaded only with the setting. */
const planHome = PLANNING ? await import("./plan-home.mjs") : null;
/** The backlog's and archive's names in what the commands print: the store's files with the setting. */
const BACKLOG_NAME = PLANNING ? `${PLANNING.repo} ${PLANNING.backlog}` : REL;
const ARCHIVE_NAME = PLANNING ? `${PLANNING.repo} ${PLANNING.archive}` : ARCHIVE_REL;
/** CI's quarantine list, which `ci-file` commits with the backlog (null: the project has none). */
const QUARANTINE_REL = config.paths.quarantine ?? null;
const PREFIX = config.branches.prefixes;
/** The lock and temporary files in the git dir carry the project's name. */
const NAME = config.name;
// Loaded only for the move: no other command needs it.
const mover =
  process.argv[2] === "inbox" && process.argv[3] === "to-repo" ? await import("./inbox-move.mjs") : null;
// Loaded only for the backlog's move.
const backlogMover = process.argv[2] === "to-store" ? await import("./backlog-move.mjs") : null;
// Only a claim reads main's log for commits naming its items (RISA-1734): no other command loads it.
const landedNames = process.argv[2] === "claim" ? (await import("./landed-names.ts")).landedNames : null;
// Loaded only for the plans' move, which to-store runs too.
const plansMover = process.argv[2] === "to-store" ? await import("./plans-move.mjs") : null;
const fleetClaims = process.argv[2] === "to-store" ? await import("../loops/fleet/fleet-claims.mjs") : null;
/** This machine's name (home.mjs), for to-store's busy branches. */
const machineOf =
  process.argv[2] === "to-store" ? (await import("../loops/fleet/home.mjs")).machineName : null;
// Loaded only for the move to the hub.
const hubMover = process.argv[2] === "to-hub" ? await import("./backlog-to-hub.mjs") : null;
// Loaded only for the plans commands.
const planCopy = process.argv[2] === "plans" ? await import("./plan-copy.mjs") : null;
// Loaded only for the prefs commands.
const prefsCopy = process.argv[2] === "prefs" ? await import("./prefs-copy.mjs") : null;
// Loaded only for the memory commands.
const memoryCopy = process.argv[2] === "memory" ? await import("./memory-copy.mjs") : null;
const memoryRetire = process.argv[2] === "memory" ? await import("./memory-retire.mjs") : null;
// Loaded only for unblock: the pass, the fleet's digest reader and the message sender.
const unblocking =
  process.argv[2] === "unblock"
    ? {
        ...(await import("./unblock.mjs")),
        fleetOf: (await import("../loops/fleet/peers.mjs")).fleetOf,
        send: (await import("../loops/asks/message.mjs")).send,
        storeNameOf: (await import("../loops/fleet/peers.mjs")).storeNameOf,
      }
    : null;
// Loaded only for the commands that fetch the store for a reason of their own (prd list
// --fetch, ingest, doctor): on a moved project they check the frozen files.
const frozen =
  PLANNING && ["prd", "ingest", "doctor"].includes(process.argv[2])
    ? { ...(await import("./backlog-frozen.mjs")), send: (await import("../loops/asks/message.mjs")).send }
    : null;
// Loaded only for ci-file: every other command works without ci/.
const filing = process.argv[2] === "ci-file" ? await import("../ci/filing.mjs") : null;

// A git child that stalls (seen once: hash-object waiting on stdin under heavy
// load) fails the write after this long instead of hanging it; the ref update
// is atomic, so a killed write leaves dev as it was.
const GIT_TIMEOUT_MS = 120_000;
const git = (cwd, ...args) =>
  execFileSync("git", ["-C", cwd, ...args], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    timeout: GIT_TIMEOUT_MS,
  }).trim();
const tryGit = (cwd, ...args) => {
  try {
    return git(cwd, ...args);
  } catch {
    return null;
  }
};

const here = process.cwd();
// Read once: the registry's facts read it again (RISA-1250).
const worktreeList = git(here, "worktree", "list", "--porcelain");
const mainCheckout = worktreeList.split("\n")[0].replace(/^worktree /, "");
const file = join(mainCheckout, REL);
const inboxFile = join(mainCheckout, INBOX_REL);
const archiveFile = join(mainCheckout, ARCHIVE_REL);
// Both folders from one git call (RISA-3645).
const [gitDirRel, commonDirRel] = git(mainCheckout, "rev-parse", "--git-dir", "--git-common-dir").split("\n");
const gitDir = resolve(mainCheckout, gitDirRel);
const lockDir = join(resolve(mainCheckout, commonDirRel), `${NAME}-backlog.lock`);

/** The filing queue (backlog-queue.mjs) and its folder, with the setting. */
const queueing = PLANNING ? await import("./backlog-queue.mjs") : null;
const QUEUE_DIR = queueing ? queueing.queueDir(mainCheckout) : "";
/** The message sender, to tell refused entries: loaded only when the queue holds an entry. */
const sender =
  queueing && queueing.hasEntries(QUEUE_DIR) ? (await import("../loops/asks/message.mjs")).send : null;

/**
 * The queued entry being run (drainQueue), or null: its name, date, branch and commit stand
 * in for this session's, so a note filed later carries the ones it was queued with.
 * @type {{ n: number, by: string, date: string, branch: string, head: string,
 *   commit: string | null, own: boolean, queue: { key: string, n: number, already?: boolean } } | null}
 */
let replaying = null;
/** A queueing command's first run, which only checks its arguments: write() throws Checked. */
let checking = false;
class Checked extends Error {}

/** Now, ms: RISA_CLOCK_FILE's epoch seconds when set (tests), else the clock. */
const nowMs = () => {
  const f = process.env.RISA_CLOCK_FILE;
  if (f) {
    const n = Number(readText(f)?.trim());
    if (Number.isFinite(n)) return n * 1000;
  }
  return Date.now();
};
const today = () => {
  if (replaying) return replaying.date;
  const d = new Date(nowMs());
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};
// This checkout's branch and git user, each read once per command (RISA-3645).
/** @type {{ branch?: string, user?: string }} */
const own = {};
/**
 * The remote copies of staging and main containment found, kept for the command: nothing
 * but containment's own fetch makes or drops one.
 * @type {Set<string> | null}
 */
let remoteSeen = null;
const myBranch = () =>
  replaying ? replaying.branch : (own.branch ??= tryGit(here, "branch", "--show-current") || "");
const who = () => {
  if (replaying) return replaying.by;
  if (process.env.BACKLOG_BY) return process.env.BACKLOG_BY;
  const b = myBranch();
  return b && b !== TRUNK ? b : (own.user ??= tryGit(here, "config", "user.name") || "unknown");
};

// ---- arguments ------------------------------------------------------------

// `prd list`'s hot files: a list past HOT_SHOWN + 1 shows its first HOT_SHOWN and a count of
// the rest (RISA-1999); `prd show` prints it whole.
const HOT_SHOWN = 3;
/** @param {string[]} hot */
const hotText = (hot) =>
  !hot.length
    ? "—"
    : hot.length <= HOT_SHOWN + 1
      ? hot.join(", ")
      : `${hot.slice(0, HOT_SHOWN).join(", ")} +${hot.length - HOT_SHOWN} more (prd show)`;

function parseArgs(argv) {
  const pos = [];
  const opts = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith("--")) {
      const key = a.slice(2);
      const flag = [
        "all",
        "anyway",
        "archived",
        "force",
        "no-fetch",
        "fetch",
        "json",
        "fix",
        "first",
        "last",
        "keep",
        "new",
        "push",
        "dry-run",
        "tell",
        "refreeze",
        "pending",
        "quiet",
        "notes",
        "undo",
        "items",
        "digest",
      ].includes(key);
      opts[key] = flag ? true : argv[++i];
      if (!flag && opts[key] === undefined) throw new fmt.BacklogError(`${a} needs a value`);
    } else pos.push(a);
  }
  return { pos, opts };
}

// ---- reading and writing --------------------------------------------------

/** git with the output untouched (file contents), optional stdin and env. */
const gitRaw = (cwd, args, { input, env } = {}) =>
  execFileSync("git", ["-C", cwd, ...args], {
    encoding: "utf8",
    input,
    env: env ? { ...process.env, ...env } : process.env,
    maxBuffer: 64 * 1024 * 1024,
    stdio: ["pipe", "pipe", "pipe"],
    timeout: GIT_TIMEOUT_MS,
  });
const headText = (rel) => {
  try {
    return gitRaw(mainCheckout, ["show", `HEAD:${rel}`]);
  } catch {
    return null;
  }
};
const readText = (path) => (existsSync(path) ? readFileSync(path, "utf8") : null);

// With the setting, a command's first store read fetches; later ones (and those inside a
// store write, which has just fetched its tip) read that copy with no network.
let storeFetched = false;
// A read-only command (prd list, RISA-1250) sets this: its first read takes the last
// fetched copy, and fetches only when there is none (no clone yet).
let storeCached = false;
/**
 * On the hub: the backlog's and archive's texts from one hub read (one state for a paired
 * read, list --all and the like), kept for the command; a write's edit sets it to the state
 * it edits, and the write's end clears it.
 * @type {{ backlog: string | null, archive: string | null } | null}
 */
let hubTexts = null;
/** @param {"backlog" | "archive"} which */
const storeText = (which) => {
  const h = /** @type {NonNullable<typeof home>} */ (home);
  if (onHubNow()) {
    hubTexts ??= h.backlogTexts(config, mainCheckout, { fetch: false });
    return hubTexts[which];
  }
  const textAt = (/** @type {boolean} */ fetch) =>
    (which === "backlog" ? h.backlogText : h.archiveText)(config, mainCheckout, { fetch });
  let text = textAt(!storeFetched && !storeCached);
  if (text === null && !storeFetched && storeCached) text = textAt(true);
  storeFetched = true;
  return text;
};
const noStoreBacklog = () => {
  const p = /** @type {NonNullable<typeof PLANNING>} */ (PLANNING);
  return new fmt.BacklogError(
    `the inbox store (${p.repo}) has no ${p.backlog}: with inbox.planning the backlog lives there`,
  );
};
/** The backlog's text: the store's copy with the setting, else the main checkout's file. */
const backlogNow = () => {
  if (PLANNING) {
    const text = storeText("backlog");
    if (text === null) throw noStoreBacklog();
    return text;
  }
  if (!existsSync(file)) throw new fmt.BacklogError(`${file} doesn't exist (is dev checked out there?)`);
  return readFileSync(file, "utf8");
};
/** The archive's text, from where backlogNow reads; null when there's none yet. */
const archiveNow = () => (PLANNING ? storeText("archive") : readText(archiveFile));

/** @param {{ lenient?: boolean }} [opts] */
const read = (opts) => fmt.parse(backlogNow(), opts);
/** The archive, or null when there's none yet. @param {{ lenient?: boolean }} [opts] */
const readArchive = (opts) => {
  const text = archiveNow();
  return text === null ? null : fmt.parse(text, opts);
};

/**
 * Whether the backlog is on the hub: the switch file in the store's clone (backlog-home.mjs
 * onHub). With FETCH a clone without it fetches once to look; one holding it never does.
 * @param {{ fetch?: boolean }} [opts]
 */
const onHubNow = ({ fetch = false } = {}) => (movedSeen ||= !!home && home.onHub(config, { fetch }) !== null);
/** Once seen, a moved project stays moved for the command (it never moves back). */
let movedSeen = false;
/** The exit code for a moved project whose hub is down, too old, or not configured here. */
const HUB_EXIT = 69;

/** frozenDrift's answer, once a command: undefined until asked. @type {import("./backlog-frozen.mjs").Drift | null | undefined} */
let drift;
/** The frozen files' drift on a moved project (backlog-frozen.mjs), from the clone as fetched. */
const driftNow = () =>
  drift === undefined ? (drift = frozen && onHubNow() ? frozen.frozenDrift(config) : null) : drift;

/**
 * After a moved project's command fetched the store for a reason of its own: with the
 * frozen files changed since the move, one line on stderr, and the project's backlog
 * session told once per changed hash (the mark in the main checkout's .loops), naming the
 * commits. Never fails the command.
 */
function checkFrozen() {
  const d = driftNow();
  if (!d) return;
  const f = /** @type {NonNullable<typeof frozen>} */ (frozen);
  console.error(
    `backlog: the frozen git copy changed after the move (an older release wrote it); see ${toolCmd.backlog} doctor`,
  );
  const told = f.toldMark(mainCheckout);
  const p = /** @type {NonNullable<typeof PLANNING>} */ (PLANNING);
  for (const which of d.changed) {
    const mark = `${which}:${d[which] ?? "none"}`;
    if (told.has(mark)) continue;
    const text = f.driftMessage({
      repo: p.repo,
      file: p[which],
      commits: d.commits.filter((c) => c.files.includes(which)),
      cmd: toolCmd.backlog,
    });
    try {
      console.error(f.send({ main: mainCheckout, project: storeNameOf(config), text, session: "backlog" }));
      f.markTold(mainCheckout, mark);
    } catch (e) {
      console.error(`backlog: the frozen copy's change not told: ${e instanceof Error ? e.message : e}`);
    }
  }
}

/** Run `fn` under the backlog lock (lock.mjs: a stale one is taken over under its guard, as lib.sh does). */
const withLock = (fn) => withLockAt(lockDir, fn, { Error: fmt.BacklogError });

/** Every file a backlog write commits. */
const BACKLOG_FILES = amend.backlogFiles(config);

/**
 * What shouldAmend needs to know about `head`. `readHead` is the HEAD read at
 * the start of the write; `commits` are the items' commit fields.
 * @returns {Partial<import("./amend.mjs").AmendFacts>}
 */
function amendFacts(head, readHead, headRaw, commits) {
  const trailer = amend.parseMessage(headRaw).backlog;
  // Most HEADs fail the cheap guards; ask git nothing more then (missing facts mean a new commit).
  if (!trailer || head !== readHead) return { trailer, moved: head !== readHead };
  const [commitTime, authorTime, ...parents] = git(mainCheckout, "log", "-1", "--format=%ct %at %P", head)
    .split(" ")
    .filter(Boolean);
  const singleParent = parents.length === 1;
  const files = singleParent
    ? git(mainCheckout, "diff-tree", "--no-commit-id", "--name-only", "-r", parents[0], head)
        .split("\n")
        .filter(Boolean)
    : [];
  const otherRefs = git(mainCheckout, "for-each-ref", "--contains", head, "--format=%(refname)")
    .split("\n")
    .filter((r) => r && r !== `refs/heads/${TRUNK}`);
  const detachedHeads = git(mainCheckout, "worktree", "list", "--porcelain")
    .split(/\n\n+/)
    .filter((w) => /^detached$/m.test(w))
    .map((w) => /^HEAD ([0-9a-f]+)$/m.exec(w)?.[1])
    .filter(Boolean);
  const inDetached = detachedHeads.some(
    (sha) => tryGit(mainCheckout, "merge-base", "--is-ancestor", head, sha) !== null,
  );
  return {
    trailer,
    singleParent,
    onlyBacklogFiles: files.length > 0 && files.every((f) => BACKLOG_FILES.includes(f)),
    rewritten: commitTime !== authorTime,
    commitTime: Number(commitTime) * 1000,
    now: Date.now(),
    containedElsewhere: otherRefs.length > 0 || inDetached,
    moved: head !== readHead,
    referenced: commits.some((c) => /^[0-9a-f]{4,64}$/i.test(c) && head.startsWith(c.toLowerCase())),
  };
}

// How long the index refresh after a landed commit waits out another git
// process's index.lock, like git's own lock retries (RISA-1206).
const INDEX_LOCK_WAIT_MS = 2_000;
const nap = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/**
 * Point the real index's entries for these files at the committed blobs, and
 * only those: the dev keeper's own unstaged edits stay unstaged. The commit has
 * already landed, so this never fails the command: a held index.lock is waited
 * out a short while, and past that (or on any other failure) one line names the
 * stale entries and the command that repairs them.
 * @param {[string, string][]} blobs [rel, blob] pairs
 */
function refreshIndex(blobs) {
  const args = [
    "update-index",
    "--add",
    ...blobs.flatMap(([rel, blob]) => ["--cacheinfo", `100644,${blob},${rel}`]),
  ];
  const deadline = Date.now() + INDEX_LOCK_WAIT_MS;
  for (let pause = 25; ; pause = Math.min(pause * 2, 200)) {
    try {
      gitRaw(mainCheckout, args);
      return;
    } catch (e) {
      const locked = /index\.lock/.test(String(/** @type {any} */ (e).stderr ?? e));
      if (locked && Date.now() < deadline) nap(Math.min(pause, Math.max(0, deadline - Date.now())));
      else break;
    }
  }
  const quote = (a) => (/^[\w@%+=:,./-]+$/.test(a) ? a : `'${a.replace(/'/g, "'\\''")}'`);
  console.error(
    `backlog: committed, but the index could not be updated (index.lock held?), so it still has the old ${blobs
      .map(([rel]) => rel)
      .join(", ")}; to repair: git -C ${[mainCheckout, ...args].map(quote).join(" ")}`,
  );
}

/**
 * Commit `contents` ({ path: text }) onto the main checkout's branch, and
 * nothing else: built in a temporary index from HEAD, so neither the dev
 * keeper's staged work nor their unstaged edits of these files go in. The
 * real index then gets the committed copies, so their own edits show as
 * unstaged changes on top. The commit amends HEAD when shouldAmend says so
 * (its parent is HEAD's parent), and is a new commit on HEAD otherwise;
 * either way the ref only moves if HEAD is still the commit built on.
 * Returns false when nothing changed.
 * @param {Record<string, string>} contents @param {import("./amend.mjs").Write} w
 * @param {string} readHead @param {string[]} commits
 */
function commitContents(contents, w, readHead, commits) {
  const head = git(mainCheckout, "rev-parse", "HEAD");
  const tmpIndex = join(gitDir, `${NAME}-backlog-index-${process.pid}`);
  const env = { GIT_INDEX_FILE: tmpIndex };
  try {
    gitRaw(mainCheckout, ["read-tree", "HEAD"], { env });
    const blobs = Object.entries(contents).map(([rel, text]) => {
      const blob = gitRaw(mainCheckout, ["hash-object", "-w", "--stdin"], { input: text }).trim();
      gitRaw(mainCheckout, ["update-index", "--add", "--cacheinfo", `100644,${blob},${rel}`], { env });
      return [rel, blob];
    });
    const tree = gitRaw(mainCheckout, ["write-tree"], { env }).trim();
    if (tree === git(mainCheckout, "rev-parse", "HEAD^{tree}")) return false;
    const headRaw = gitRaw(mainCheckout, ["log", "-1", "--format=%B", head]);
    // A commit carrying more than the backlog's files never folds into an earlier one.
    const onlyBacklog = Object.keys(contents).every((rel) => BACKLOG_FILES.includes(rel));
    const amending =
      onlyBacklog && amend.shouldAmend(amendFacts(head, readHead, headRaw, commits)) === "amend";
    const parent = amending ? git(mainCheckout, "rev-parse", `${head}^`) : head;
    const message = amending ? amend.amendedMessage(headRaw, w) : amend.writeMessage(w);
    const commit = gitRaw(mainCheckout, ["commit-tree", tree, "-p", parent, "-F", "-"], {
      input: message,
    }).trim();
    const subject = message.split("\n")[0];
    git(
      mainCheckout,
      "update-ref",
      "-m",
      `backlog: ${amending ? "amend " : ""}${subject}`,
      "HEAD",
      commit,
      head,
    );
    refreshIndex(blobs);
    return true;
  } finally {
    rmSync(tmpIndex, { force: true });
  }
}

/**
 * @typedef {{
 *   inbox: { text: string | null, edit?: (text: string) => string, commitAsIs?: boolean },
 *   archive: () => import("./format.mjs").Backlog,
 *   commitHandEdits?: boolean,
 *   quarantine?: string | null,
 *   storeInbox?: { text: string | null },
 * }} WriteContext
 */

/**
 * Read, change, write and commit the backlog on dev in the main checkout.
 * `change(backlog, ctx)` edits the parsed backlog. Only what the command
 * changed is committed (plans/backlog.md always, normalised, with any hand
 * edits of it):
 *   - `ctx.inbox.text = …` (ingest): the new inbox is written and committed;
 *   - `ctx.inbox.edit = fn` (archive): fn is applied to the committed inbox
 *     and, separately, to the working copy, so the user's uncommitted lines
 *     stay uncommitted;
 *   - `ctx.archive()` returns the archive (created if missing) to change;
 *   - `ctx.commitHandEdits` (the `commit` command): every file as it is.
 * Every write then recomputes derived statuses from local refs (no fetch).
 * `tool` is the command (the trailer); `describe` gives the ids it covered
 * and the subject's text, or is a function of `change`'s result that does.
 * @typedef {{ ids: string[], text: string }} Describe
 * @param {string} tool
 * @param {Describe | ((result: any) => Describe)} describe
 * @param {(b: import("./format.mjs").Backlog, ctx: WriteContext) => any} change
 * With `inbox.planning` it is storeWrite's.
 * @param {{ lenient?: boolean, afterCommit?: (committed: boolean) => void, trunk?: boolean,
 *   requarantine?: (b: import("./format.mjs").Backlog) => string | null, input?: string }} [opts]
 */
function write(tool, describe, change, opts = {}) {
  // A queueing command's first run only checks its arguments (queueCommand).
  if (checking) throw new Checked();
  if (PLANNING) return storeWrite(tool, describe, change, opts);
  guardMoved();
  return withLock(() => {
    const readHead = checkTrunk();

    const b = read(opts);
    const workingInbox = readText(inboxFile);
    const archiveBefore = readText(archiveFile);
    /** @type {import("./format.mjs").Backlog | null} */
    let archive = null;
    const loadArchive = () =>
      (archive ??=
        archiveBefore === null
          ? { preamble: fmt.ARCHIVE_PREAMBLE, items: [] }
          : fmt.parse(archiveBefore, opts));
    // Ids that are taken without being items here: archived ones, and inbox tags.
    b.archived =
      archiveBefore === null ? [] : fmt.parse(archiveBefore, { lenient: true }).items.map((i) => i.id);
    b.reserved = [
      ...b.archived,
      ...(workingInbox === null ? [] : fmt.parseInbox(workingInbox).flatMap((e) => (e.id ? [e.id] : []))),
    ];

    /** @type {WriteContext} */
    const ctx = { inbox: { text: workingInbox }, archive: loadArchive };
    const result = change(b, ctx);
    const refreshed = refreshStatuses(b);

    /** What to write to disk, and what to commit (they differ only for an inbox edit). */
    const disk = { [REL]: fmt.render(b) };
    const commit = { [REL]: disk[REL] };
    if (ctx.inbox.edit) {
      const committed = headText(INBOX_REL);
      if (workingInbox !== null) disk[INBOX_REL] = ctx.inbox.edit(workingInbox);
      if (committed !== null) commit[INBOX_REL] = ctx.inbox.edit(committed);
    } else if (ctx.inbox.text !== workingInbox && ctx.inbox.text !== null) {
      disk[INBOX_REL] = commit[INBOX_REL] = ctx.inbox.text;
    } else if (ctx.commitHandEdits && workingInbox !== null) {
      commit[INBOX_REL] = workingInbox;
    }
    if (archive) disk[ARCHIVE_REL] = commit[ARCHIVE_REL] = fmt.render(archive);
    else if (ctx.commitHandEdits && archiveBefore !== null) commit[ARCHIVE_REL] = archiveBefore;

    // Hand edits that go in with this commit: the working copy differed from HEAD.
    const before = {
      [REL]: readFileSync(file, "utf8"),
      [INBOX_REL]: workingInbox,
      [ARCHIVE_REL]: archiveBefore,
    };
    const handEdited = Object.keys(commit).filter(
      (rel) =>
        !(rel === INBOX_REL && ctx.inbox.edit) && before[rel] !== null && before[rel] !== headText(rel),
    );

    // The quarantine: committed from HEAD's copy; the working copy follows unless it has hand edits.
    if (QUARANTINE_REL && typeof ctx.quarantine === "string" && ctx.quarantine !== headText(QUARANTINE_REL)) {
      commit[QUARANTINE_REL] = ctx.quarantine;
      if (readText(join(mainCheckout, QUARANTINE_REL)) === headText(QUARANTINE_REL))
        disk[QUARANTINE_REL] = ctx.quarantine;
    }

    for (const [rel, text] of Object.entries(disk)) writeFileSync(join(mainCheckout, rel), text);
    const { ids: covered, text } = typeof describe === "function" ? describe(result) : describe;
    const lines = [
      `By: ${who()}`,
      ...(handEdited.length ? [`Includes uncommitted hand edits of ${handEdited.join(" and ")}.`] : []),
      ...(refreshed.length ? [`Statuses from git: ${refreshed.join(", ")}.`] : []),
    ];
    const commits = [...b.items, ...(archive?.items ?? [])].map((i) => i.commit).filter(Boolean);
    const committed = commitContents(commit, { tool, ids: covered, text, lines }, readHead, commits);
    opts.afterCommit?.(committed);
    return result;
  });
}

/**
 * The switch-over guard: with an `inbox` group and no `inbox.planning`, refuse a trunk
 * write when the store holds the project's backlog (a move not pulled here). Best
 * effort: one fetch (none when the command has fetched the store already), else the
 * last fetched copy, else it goes ahead.
 */
function guardMoved() {
  if (!STORE || PLANNING) return;
  const to = planningStore({ inbox: { repo: STORE.repo, file: STORE.file, planning: true } });
  let text = null;
  try {
    text = projectStore().read(/** @type {{ backlog: string }} */ (to).backlog, { fetch: !storeFetched });
  } catch {
    // no clone to make: go ahead
  }
  storeFetched = true;
  if (text !== null)
    throw new fmt.BacklogError(
      `the backlog moved to the inbox store (${STORE.repo}); run the pickup (dev-sync) and try again`,
    );
}

/**
 * Local backlog commits not on origin's trunk once origin's trunk config sets
 * `inbox.planning` (a move pulled nowhere here yet): stranded, the doctor's. Fetches
 * origin's trunk first, best effort.
 */
function strandedFindings() {
  const configRel = relative(mainCheckout, CONFIG_FILE);
  if (configRel.startsWith("..") || isAbsolute(configRel)) return [];
  const tracking = `refs/remotes/${REMOTE}/${TRUNK}`;
  tryGit(mainCheckout, "fetch", "--quiet", REMOTE, TRUNK);
  const text = showAt(tracking, configRel);
  if (text === null) return [];
  try {
    if (JSON.parse(text).inbox?.planning !== true) return [];
  } catch {
    return [];
  }
  const ahead = (tryGit(mainCheckout, "rev-list", `${tracking}..refs/heads/${TRUNK}`) ?? "")
    .split("\n")
    .filter(Boolean);
  return ahead
    .filter((sha) => isBacklogOnly(mainCheckout, sha, BACKLOG_FILES))
    .map((sha) => ({
      id: sha.slice(0, 7),
      problem: `is a backlog commit ("${git(mainCheckout, "log", "-1", "--format=%s", sha)}") not on ${REMOTE}/${TRUNK}, whose backlog moved to the inbox store (${/** @type {{ repo: string }} */ (STORE).repo}): it is stranded; redo it after the pickup (dev-sync)`,
      fixable: false,
    }));
}

/** The main checkout is on the trunk and not mid-merge (a trunk commit's needs); returns its HEAD. */
function checkTrunk() {
  const readHead = git(mainCheckout, "rev-parse", "HEAD");
  const branch = git(mainCheckout, "branch", "--show-current");
  if (branch !== TRUNK)
    throw new fmt.BacklogError(
      `the main checkout is on "${branch}", not ${TRUNK}; the backlog lives on ${TRUNK}`,
    );
  if (existsSync(join(gitDir, "MERGE_HEAD")))
    throw new fmt.BacklogError("the main checkout is in the middle of a merge; try again when it's done");
  return readHead;
}

/**
 * `write` with `inbox.planning`: one store commit of the backlog, the archive and the
 * project's store inbox (backlog-home.mjs's writeBacklog), under the same lock. CHANGE
 * runs on the store tip's parse, inside the store's edit, so a refused push re-runs it
 * on the new tip; `ctx.storeInbox.text` is the store inbox's text to change (ingest,
 * doctor --fix), and the trunk inbox (`ctx.inbox`) is neither read nor written. The
 * message is a trunk commit's; describe's result names it. A changed `ctx.quarantine`
 * (ci-file, whose `opts.trunk` checks the main checkout first) is then the one file of
 * a trunk commit (commitContents), and `afterCommit` gets whether it was made.
 * On the hub (fleet-backlog) the hub's write takes no lock (its rev orders writers), and
 * only that trunk commit takes it. Only ingest and doctor read the store inbox.
 * @param {string} tool
 * @param {Describe | ((result: any) => Describe)} describe
 * @param {(b: import("./format.mjs").Backlog, ctx: WriteContext) => any} change
 * `requarantine` (ci-file) works the list out again from the edited backlog, inside the lock.
 * A queued entry's replay (`replaying`) passes its queue number to the hub's write.
 * `input` (a note's text) is printed whole when the store write fails with no edit to keep.
 * @param {{ lenient?: boolean, afterCommit?: (committed: boolean) => void, trunk?: boolean,
 *   requarantine?: (b: import("./format.mjs").Backlog) => string | null, input?: string }} opts
 */
function storeWrite(tool, describe, change, opts) {
  const h = /** @type {NonNullable<typeof home>} */ (home);
  const moved = onHubNow();
  // One of the six run straight (not a queue's replay) on a backlog found moved since the
  // command began: no hub call here; main sends it through the queue, so its entry and key
  // exist before the first hub write (RISA-1918).
  const direct = SIX.has(tool) && !replaying;
  if (moved && direct) throw new h.SwitchFound();
  return (moved ? (/** @type {() => any} */ fn) => fn() : withLock)(() => {
    const readHead = opts.trunk ? checkTrunk() : "";
    /** @type {{ result: any, refreshed: string[], quarantine?: string | null, b: import("./format.mjs").Backlog } | null} */
    let last = null;
    const described = () => {
      const r = /** @type {NonNullable<typeof last>} */ (last);
      return typeof describe === "function" ? describe(r.result) : describe;
    };
    const message = () => {
      const r = /** @type {NonNullable<typeof last>} */ (last);
      const lines = [
        `By: ${who()}`,
        ...(r.refreshed.length ? [`Statuses from git: ${r.refreshed.join(", ")}.`] : []),
      ];
      return amend.writeMessage({ tool, ...described(), lines });
    };
    try {
      h.writeBacklog(
        config,
        (texts) => {
          storeFetched = true; // reads inside CHANGE see this tip: writeFiles has just fetched it
          // On the hub, reads inside CHANGE see the state it edits.
          if (moved) hubTexts = { backlog: texts.backlog, archive: texts.archive };
          if (texts.backlog === null) throw noStoreBacklog();
          const b = fmt.parse(texts.backlog, opts);
          /** @type {import("./format.mjs").Backlog | null} */
          let archive = null;
          const loadArchive = () =>
            (archive ??=
              texts.archive === null
                ? { preamble: fmt.ARCHIVE_PREAMBLE, items: [] }
                : fmt.parse(texts.archive, opts));
          b.archived =
            texts.archive === null ? [] : fmt.parse(texts.archive, { lenient: true }).items.map((i) => i.id);
          b.reserved = [...b.archived];
          /** @type {WriteContext} */
          const ctx = {
            inbox: { text: null },
            archive: loadArchive,
            storeInbox: { text: texts.inbox ?? null },
          };
          const result = change(b, ctx);
          last = { result, refreshed: refreshStatuses(b), quarantine: ctx.quarantine, b };
          return {
            backlog: fmt.render(b),
            archive: archive ? fmt.render(archive) : null,
            inbox: /** @type {{ text: string | null }} */ (ctx.storeInbox).text,
          };
        },
        message,
        {
          inbox: tool === "ingest" || tool === "doctor",
          queue: replaying?.queue,
          stopOnSwitch: direct,
          input: opts.input,
        },
      );
    } finally {
      hubTexts = null;
    }
    // A replay the hub had applied before: the edit never ran, nothing after it does.
    if (last === null && replaying?.queue?.already) throw new FiledEarlier();
    const r = /** @type {NonNullable<typeof last>} */ (last);
    /** The quarantine list's trunk commit, at the main checkout's HEAD AT. */
    const quarantine = (/** @type {string} */ at) => {
      if (!QUARANTINE_REL || typeof r.quarantine !== "string") return false;
      const head = headText(QUARANTINE_REL);
      if (r.quarantine === head) return false;
      const lines = [`By: ${who()}`];
      if (readText(join(mainCheckout, QUARANTINE_REL)) === head)
        writeFileSync(join(mainCheckout, QUARANTINE_REL), r.quarantine);
      return commitContents({ [QUARANTINE_REL]: r.quarantine }, { tool, ...described(), lines }, at, []);
    };
    // On the hub the edit ran outside the lock: the list is worked out again inside it, on
    // the HEAD it commits onto (RISA-1887).
    const committed = moved
      ? typeof r.quarantine === "string"
        ? withLock(() => {
            const at = checkTrunk();
            if (opts.requarantine) r.quarantine = opts.requarantine(r.b);
            return quarantine(at);
          })
        : false
      : quarantine(readHead);
    opts.afterCommit?.(committed);
    return r.result;
  });
}

/**
 * Open and archived items to compare a new line with, each with its status
 * from git.
 * @param {import("./format.mjs").Item[]} items
 */
function similarPool(items) {
  const archived = readArchive({ lenient: true })?.items ?? [];
  const status = containment(false);
  status.prime([...items, ...archived]);
  return [
    ...items.map((i) => ({ ...i, status: status(i) })),
    ...archived.map((i) => ({ ...i, status: status(i), archived: true })),
  ];
}

/** The note naming a filed line's look-alikes. @param {ReturnType<typeof fmt.similarItems>} similar */
const looksLikeNote = (similar) =>
  `Looks like: ${similar.map((m) => `${m.id} (${m.status}${m.archived ? ", archived" : ""}) ${m.title}`).join("; ")}`;

/**
 * File every new inbox bullet as a tracker item (status inbox) and tag it with
 * its id. A line is always filed; one with look-alikes gets a note naming them.
 * With `storeText` (the project's inbox store file) its lines are filed instead,
 * untagged: each item's inbox note ends with the line's key, and a line whose key
 * an item (or an archived one) already holds is not filed again.
 * @param {import("./format.mjs").Backlog} b
 * @param {WriteContext["inbox"]} inbox
 * @param {string | null} [storeText]
 */
function ingest(b, inbox, storeText) {
  /** @type {{ item: import("./format.mjs").Item, similar: ReturnType<typeof fmt.similarItems> }[]} */
  const filed = [];
  const fromStore = storeText !== undefined;
  const text = fromStore ? storeText : inbox.text;
  if (text === null) return filed;
  const ctx = { by: who(), date: today() };
  const pool = similarPool(b.items);
  const known = fromStore
    ? fmt.inboxKeys([...b.items, ...(readArchive({ lenient: true })?.items ?? [])])
    : null;
  // In file order. Tagging only appends to a line, so line numbers never shift.
  for (const e of fmt.newInboxEntries(text)) {
    const key = known ? fmt.lineKey(e) : null;
    if (key && known?.has(key)) continue;
    const title = fmt.titleFromBullet(e.text);
    const asked = [title !== e.text.replace(/\s+/g, " ").trim() ? e.text : "", e.details]
      .filter(Boolean)
      .join("\n");
    const similar = fmt.similarItems(e.text, pool);
    const it = fmt.add(b, { type: e.type, title, status: "inbox", ...ctx });
    const from = asked ? `From the inbox: ${asked.replace(/\n/g, " / ")}` : key ? "From the inbox" : "";
    if (from) fmt.addNote(it, { text: key ? `${from} ${fmt.keyNote(key)}` : from, ...ctx });
    if (similar.length) fmt.addNote(it, { text: looksLikeNote(similar), ...ctx });
    if (key) known?.set(key, it.id);
    else inbox.text = fmt.tagInboxLine(/** @type {string} */ (inbox.text), e.line, it.id);
    pool.push({ ...it });
    filed.push({ item: it, similar });
  }
  return filed;
}

// ---- the inbox store's filed lines ---------------------------------------

/** The project's inbox store (only with a config `inbox` group). */
const projectStore = () =>
  /** @type {NonNullable<typeof store>} */ (store).storeFor(/** @type {{ repo: string }} */ (STORE).repo);

/**
 * After a store ingest's backlog commit: push trunk's backlog-only commits (the trunk
 * writer's rule), then remove from the store file, in one store write, every line
 * whose key origin's trunk's backlog (or archive) holds. A line whose item isn't on
 * origin stays for the next ingest; an origin or store it can't reach leaves them all.
 * Returns the lines to print.
 */
function settleStore() {
  const st = /** @type {{ repo: string, file: string }} */ (STORE);
  const tracking = `refs/remotes/${REMOTE}/${TRUNK}`;
  const leave = (why) => [`${why}: the filed lines stay in the inbox store for the next ingest`];
  if (tryGit(mainCheckout, "remote", "get-url", REMOTE) === null) return leave(`no ${REMOTE} remote`);
  if (tryGit(mainCheckout, "fetch", "--quiet", REMOTE, TRUNK) === null)
    return leave(`couldn't fetch ${REMOTE}/${TRUNK}`);
  if (!tryGit(mainCheckout, "rev-parse", "--verify", "--quiet", tracking))
    return leave(`${REMOTE} has no ${TRUNK}`);
  const pushed = pushBacklogAhead({
    main: mainCheckout,
    remote: REMOTE,
    trunk: TRUNK,
    backlogFiles: BACKLOG_FILES,
    withLock,
  });
  if (pushed === "refused") console.error(`${REMOTE}/${TRUNK} refused the push of the backlog commits`);
  const onOrigin = [REL, ARCHIVE_REL].flatMap((rel) => {
    const t = showAt(tracking, rel);
    return t === null ? [] : fmt.parse(t, { lenient: true }).items;
  });
  let gone = 0;
  let sha;
  try {
    sha = projectStore().write(
      st.file,
      (t) => {
        const dropped = dropFiled(t, onOrigin);
        gone = dropped.gone;
        return dropped.text;
      },
      `inbox: remove the lines filed on ${REMOTE}/${TRUNK}\n\nBy: ${who()}\n`,
    );
  } catch (e) {
    if (e instanceof Error && e.name === "StoreError") return leave(e.message);
    throw e;
  }
  if (!sha) return [];
  return [
    `removed ${gone} filed line${gone === 1 ? "" : "s"} from ${st.repo} ${st.file} as ${sha.slice(0, 7)}`,
  ];
}

/**
 * TEXT (a store inbox file) without its lines whose key one of ITEMS holds, and how many
 * went; null stays null.
 * @param {string | null} text @param {import("./format.mjs").Item[]} items
 */
function dropFiled(text, items) {
  if (text === null) return { text, gone: 0 };
  const keys = fmt.inboxKeys(items);
  const drop = fmt.newInboxEntries(text).filter((e) => keys.has(fmt.lineKey(e)));
  // Bottom up: a removal never moves the lines above it.
  return { text: drop.reduceRight((acc, e) => edits.removeEntry(acc, e.line), text), gone: drop.length };
}

/** Store lines filed (their key in an item's note here) but still in the store: the doctor's. */
function storeFindings() {
  const st = /** @type {{ repo: string, file: string }} */ (STORE);
  const text = projectStore().read(st.file);
  if (text === null) return [];
  const archived = readArchive({ lenient: true })?.items ?? [];
  const keys = fmt.inboxKeys([...read({ lenient: true }).items, ...archived]);
  return fmt.newInboxEntries(text).flatMap((e) => {
    const id = keys.get(fmt.lineKey(e));
    return id
      ? [
          {
            id,
            problem: `is filed, but its line ("${fmt.titleFromBullet(e.text).slice(0, 60)}") is still in the inbox store (${st.repo} ${st.file}); ingest removes it${PLANNING ? "" : ` once ${id} is on ${REMOTE}/${TRUNK}`}`,
            fixable: true,
            store: true,
          },
        ]
      : [];
  });
}

// ---- the inbox on origin/dev ----------------------------------------------

/** The main checkout of the repo DIR is in (its first worktree), or null outside one. */
const mainOf = (dir) =>
  tryGit(dir, "worktree", "list", "--porcelain")
    ?.split("\n")[0]
    .replace(/^worktree /, "") || null;
/** Whether two paths name one folder (both real paths), false when either is missing. */
const sameDir = (a, b) => {
  try {
    return realpathSync(a) === realpathSync(b);
  } catch {
    return false;
  }
};

/**
 * The pickup: `dev-sync` (loops/shared/lib.sh), best effort. Its
 * output goes to stderr; a refusal (the checkout off dev, mid-merge, other
 * edits in the way) prints why it skipped, and the command carries on. lib.sh
 * may live anywhere (a release install, `~/.risa/releases/<tag>/`, is a worktree
 * of Risa's own repo): it runs on this command's project, the main checkout the
 * current directory is in, and only when the project's config (the file this
 * command loaded, RISA_CONFIG's) is in that checkout and RISA_MAIN, when set,
 * names it, so a run against another repository never moves this one's dev.
 * lib.sh finds its repo from that checkout (find_repo, as `risa` does) and reads
 * that config.
 * @param {string} why
 */
function pickup(why) {
  if (process.env.BACKLOG_PICKUP === "off") return;
  const lib = fileURLToPath(new URL("../loops/shared/lib.sh", import.meta.url));
  const skip = (reason) => console.error(`pickup skipped: ${reason}`);
  if (!existsSync(lib)) return skip(`no ${lib}`);
  const configMain = mainOf(dirname(CONFIG_FILE));
  if (!configMain || !sameDir(configMain, mainCheckout))
    return skip(`the config ${CONFIG_FILE} belongs to another checkout than ${mainCheckout}`);
  const pinned = process.env.RISA_MAIN;
  if (pinned && !sameDir(mainOf(pinned) ?? pinned, mainCheckout))
    return skip(`RISA_MAIN (${pinned}) names another checkout than ${mainCheckout}`);
  if (REMOTE !== "origin") return skip(`dev-sync works with origin, not ${REMOTE}`);
  if (tryGit(mainCheckout, "remote", "get-url", REMOTE) === null) return skip(`no ${REMOTE} remote`);
  const script = [
    'source "$0" || exit 1',
    'find_repo "$1" && [[ $main -ef $1 ]] || die "dev-sync: lib.sh found $main, not $1"',
    'dev_sync "$2"',
  ].join("\n");
  const env = { ...process.env, TRUNK, RISA_CONFIG: CONFIG_FILE, RISA_MAIN: mainCheckout };
  delete env.RISA_CONFIG_FOUND; // a pin: lib.sh's find_repo keeps it
  const r = spawnSync("bash", ["-c", script, lib, mainCheckout, why], {
    cwd: mainCheckout,
    encoding: "utf8",
    env,
    timeout: GIT_TIMEOUT_MS,
  });
  const out = `${r.stdout ?? ""}${r.stderr ?? ""}`.trim();
  if (r.status === 0) {
    if (out) console.error(out);
    return;
  }
  skip(out.split("\n").at(-1) || `dev-sync exited ${r.status ?? r.signal}`);
}

/** A file at a revision of the main checkout, or null. */
const showAt = (rev, rel) => {
  try {
    return gitRaw(mainCheckout, ["show", `${rev}:${rel}`]);
  } catch {
    return null;
  }
};

/**
 * The inbox as it stands: origin/dev's copy merged with the working copy (on
 * their merge base), or the working copy alone with no origin/dev.
 * `fetch`: fetch first, best effort.
 */
function mergedInbox(fetch) {
  const working = readText(inboxFile);
  const tracking = `refs/remotes/${REMOTE}/${TRUNK}`;
  if (fetch && tryGit(mainCheckout, "remote", "get-url", REMOTE) !== null)
    if (tryGit(mainCheckout, "fetch", "--quiet", REMOTE, TRUNK) === null)
      console.error(`couldn't fetch ${REMOTE}/${TRUNK}: its last fetched copy is used`);
  const theirs = showAt(tracking, INBOX_REL);
  if (theirs === null) return working;
  if (working === null) return theirs;
  const base = tryGit(mainCheckout, "merge-base", `refs/heads/${TRUNK}`, tracking);
  return mergeInbox((base && showAt(base, INBOX_REL)) ?? "", working, theirs).text;
}

/** The writer's fixed parts, for one inbox command. */
const originWrite = () => ({
  main: mainCheckout,
  gitDir,
  remote: REMOTE,
  trunk: TRUNK,
  rel: INBOX_REL,
  name: NAME,
  backlogFiles: BACKLOG_FILES,
  withLock,
});

const sayPushed = (commit) => `on ${REMOTE}/${TRUNK} as ${commit.slice(0, 7)}`;

/** `inbox add <type> <text…> [--details TEXT] [--anyway]`. */
function inboxAdd(args, opts) {
  const [type, ...words] = args;
  const text = words.join(" ");
  if (!type || !text.trim()) throw new fmt.BacklogError("usage: inbox add <type> <text…> [--details TEXT]");
  fmt.checkType(type);
  const details = typeof opts.details === "string" ? opts.details : "";
  edits.addEntry("", type, text, details); // a bad line fails here, before any network
  const { commit } = pushInboxEdit({
    ...originWrite(),
    message: {
      tool: "inbox add",
      ids: [],
      text: `inbox: add (${type}) ${fmt.titleFromBullet(text)}`,
      lines: [`By: ${who()}`],
    },
    precheck: () => {
      if (opts.anyway) return;
      const merged = mergedInbox(false);
      const lines = merged === null ? [] : fmt.newInboxEntries(merged);
      const pool = [
        ...similarPool(read({ lenient: true }).items),
        ...lines.map((e) => ({ id: "inbox", status: "unfiled", prd: "", title: e.text })),
      ];
      const matches = fmt.similarItems(text, pool);
      if (matches.length) throw new LookAlikeStop(matches);
    },
    edit: (t) => edits.addEntry(t, type, text, details),
  });
  if (!commit) return console.log("nothing changed");
  const heading = edits.headingFor(showAt(commit, INBOX_REL) ?? "", type);
  console.log(`added under ${heading} ${sayPushed(commit)}: ${fmt.titleFromBullet(text)}`);
  pickup("an inbox push");
}

/**
 * The one unfiled bullet `words` find in `t` (origin/dev's inbox), for move,
 * edit and remove. A filed one (tagged on origin/dev, or only on local dev's
 * copy, `localText`) throws `filed(entry, id)`; none, or several, throw why.
 * @param {string} t @param {string | null} localText @param {string} words
 * @param {(e: import("./format.mjs").InboxEntry, id: string) => Error} filed
 */
function findUnfiled(t, localText, words, filed) {
  const key = (s) => s.replace(/\s+/g, " ").trim().toLowerCase();
  const local = localText === null ? [] : fmt.parseInbox(localText);
  const hits = edits.findEntries(t, words);
  if (!hits.length) {
    const there = localText === null ? [] : edits.findEntries(localText, words).filter((e) => e.id);
    if (there.length === 1) throw filed(there[0], /** @type {string} */ (there[0].id));
    const work = readText(inboxFile);
    if (work !== null && edits.findEntries(work, words).length)
      throw new fmt.BacklogError(
        `"${words}" is only in your uncommitted ${INBOX_REL}, not on ${REMOTE}/${TRUNK}: change it there by hand`,
      );
    throw new fmt.BacklogError(`no inbox line on ${REMOTE}/${TRUNK} has "${words}"`);
  }
  if (hits.length > 1)
    throw new fmt.BacklogError(
      `"${words}" is in ${hits.length} inbox lines (${hits.map((e) => `"${fmt.titleFromBullet(e.text)}"`).join(", ")}): give more of its words`,
    );
  const e = hits[0];
  if (e.id) throw filed(e, e.id);
  const tagged = local.find((l) => l.id && key(l.text) === key(e.text));
  if (tagged) throw filed(e, /** @type {string} */ (tagged.id));
  return e;
}

/** `inbox to-repo <git url>`: the trunk inbox into a private store (backlog/inbox-move.mjs). */
function inboxToRepo(args) {
  if (args.length !== 1) throw new fmt.BacklogError("usage: inbox to-repo <git url>");
  const configRel = relative(mainCheckout, CONFIG_FILE);
  if (configRel.startsWith("..") || isAbsolute(configRel))
    throw new fmt.BacklogError(`the config ${CONFIG_FILE} isn't in ${mainCheckout}: move it from there`);
  const lines = /** @type {NonNullable<typeof mover>} */ (mover).moveToRepo(args[0], {
    main: mainCheckout,
    gitDir,
    name: NAME,
    remote: REMOTE,
    trunk: TRUNK,
    configRel,
    inboxRel: INBOX_REL,
    hasInbox: STORE !== null,
    by: who(),
    backlogFiles: BACKLOG_FILES,
    withLock,
  });
  for (const line of lines) console.log(line);
  pickup("the inbox move");
}

/**
 * `to-store`: the trunk's backlog and archive into the inbox store (backlog/backlog-move.mjs),
 * then its plans (backlog/plans-move.mjs); with inbox.planning already set, the plans only.
 */
function toStore(args) {
  if (args.length) throw new fmt.BacklogError("usage: to-store");
  const configRel = relative(mainCheckout, CONFIG_FILE);
  if (configRel.startsWith("..") || isAbsolute(configRel))
    throw new fmt.BacklogError(`the config ${CONFIG_FILE} isn't in ${mainCheckout}: move it from there`);
  const backlogMove = /** @type {NonNullable<typeof backlogMover>} */ (backlogMover);
  const plansMove = /** @type {NonNullable<typeof plansMover>} */ (plansMover);
  const busyIn = busyNow();
  const mover = /** @type {NonNullable<typeof plansMover>} */ (plansMover);
  /** @param {{ repo: string, folder: string } | null} to */
  const plansOf = (to) => ({
    main: mainCheckout,
    gitDir,
    store: to,
    plansRel: config.paths.plans,
    prefsRel: config.paths.preferences ?? null,
    configRel,
    remote: REMOTE,
    trunk: TRUNK,
    busy: mover.busyTopics(busyIn),
    busyBranches: mover.busyBranches({
      ...busyIn,
      machine: /** @type {NonNullable<typeof machineOf>} */ (machineOf)(),
    }),
    name: NAME,
    by: who(),
  });
  if (PLANNING) {
    for (const line of plansMove.movePlans(plansOf(PLANNING))) console.log(line);
    return pickup("the plans move");
  }
  const to = STORE ? backlogMove.movedTo(STORE) : null;
  const plans = plansOf(to);
  // The refusals the plans move can see up front stop the backlog's move too.
  plansMove.checkPlans(plans);
  const lines = backlogMove.moveBacklog({
    main: mainCheckout,
    gitDir,
    store: STORE,
    planning: false,
    name: NAME,
    remote: REMOTE,
    trunk: TRUNK,
    configRel,
    backlogRel: REL,
    archiveRel: ARCHIVE_REL,
    by: who(),
    backlogFiles: BACKLOG_FILES,
    withLock,
  });
  for (const line of lines) console.log(line);
  let failed = null;
  try {
    for (const line of plansMove.movePlans(plans)) console.log(line);
  } catch (e) {
    if (!(e instanceof fmt.BacklogError)) throw e;
    failed = e;
  }
  pickup("the backlog move");
  if (failed)
    throw new fmt.BacklogError(
      `the backlog moved, the plans didn't: ${failed.message}; a rerun of to-store moves the plans`,
    );
}

/**
 * What tells the topics running or being planned (plans-move.mjs's busyTopics and
 * busyBranches): the main checkout's worktrees' branches, this project's fleet claims
 * in the store (after one fetch of it; a failed fetch reads the last fetched copy) and
 * the PRD rows.
 * @returns {Parameters<NonNullable<typeof plansMover>["busyTopics"]>[0]}
 */
function busyNow() {
  const worktreeBranches = [
    ...git(mainCheckout, "worktree", "list", "--porcelain").matchAll(/^branch (.+)$/gm),
  ].map((m) => m[1]);
  /** @type {import("../loops/fleet/fleet-claims.mjs").Claims | null} */
  let claims = null;
  if (STORE) {
    const s = projectStore();
    try {
      s.read(/** @type {NonNullable<typeof fleetClaims>} */ (fleetClaims).CLAIMS_FILE);
    } catch (e) {
      if (!(store && e instanceof store.StoreError)) throw e;
      // unreachable: the last fetched copy, below
    }
    try {
      claims = /** @type {NonNullable<typeof fleetClaims>} */ (fleetClaims).claimsNow({ store: s });
    } catch (e) {
      throw new fmt.BacklogError(
        `couldn't read the store's fleet claims (${e instanceof Error ? e.message : e}); nothing was written`,
      );
    }
  }
  const registry = reg.parseRegistry(read({ lenient: true }).preamble);
  return {
    worktreeBranches,
    prefixes: PREFIX,
    claims,
    project: NAME,
    rows: registry.format === "new" ? registry.rows : [],
  };
}

/** A filed line's refusal: `then` says what to do instead. */
const filedAs = (/** @type {{ text: string }} */ e, /** @type {string} */ id, /** @type {string} */ then) =>
  new fmt.BacklogError(`"${fmt.titleFromBullet(e.text)}" is filed as ${id}: ${then}`);

/** `inbox move <words…> <type>`. */
function inboxMove(args) {
  const type = args.at(-1);
  const words = args.slice(0, -1).join(" ");
  if (!type || !words.trim()) throw new fmt.BacklogError("usage: inbox move <words…> <type>");
  fmt.checkType(type);
  /** @type {{ text: string, from: string } | null} */
  let moved = null;
  const { commit } = pushInboxEdit({
    ...originWrite(),
    message: {
      tool: "inbox move",
      ids: [],
      text: `inbox: move "${fmt.titleFromBullet(words)}" to ${type}`,
      lines: [`By: ${who()}`],
    },
    edit: (t, localText) => {
      moved = null;
      const e = findUnfiled(t, localText, words, (x, id) =>
        filedAs(x, id, `change the item instead: ${toolCmd.backlog} set ${id} type=${type}`),
      );
      if (e.type === type) return t;
      moved = { text: e.text, from: e.type };
      return edits.moveEntry(t, e.line, type);
    },
  });
  if (!commit || !moved) return console.log(`already under ${type}: nothing to move`);
  const heading = edits.headingFor(showAt(commit, INBOX_REL) ?? "", type);
  console.log(`moved to ${heading} ${sayPushed(commit)}: ${fmt.titleFromBullet(moved.text)}`);
  pickup("an inbox push");
}

/** `inbox edit <words…> --to TEXT [--details TEXT]`: reword an unfiled bullet in place. */
function inboxEdit(args, opts) {
  const words = args.join(" ");
  const to = typeof opts.to === "string" ? opts.to : undefined;
  const details = typeof opts.details === "string" ? opts.details : undefined;
  if (!words.trim() || (to === undefined && details === undefined))
    throw new fmt.BacklogError("usage: inbox edit <words…> --to TEXT [--details TEXT]");
  if (to !== undefined) edits.addEntry("", "bug", to); // a bad line fails here, before any network
  /** @type {{ was: string, now: string } | null} */
  let changed = null;
  const { commit } = pushInboxEdit({
    ...originWrite(),
    message: {
      tool: "inbox edit",
      ids: [],
      text: `inbox: edit "${fmt.titleFromBullet(words)}"`,
      lines: [`By: ${who()}`],
    },
    edit: (t, localText) => {
      changed = null;
      const e = findUnfiled(t, localText, words, (x, id) =>
        filedAs(x, id, "change the item instead, in the backlog session"),
      );
      const out = edits.rewordEntry(t, e.line, to ?? e.text, details);
      if (out !== t)
        changed = { was: e.text, now: to === undefined ? e.text : to.replace(/\s+/g, " ").trim() };
      return out;
    },
  });
  if (!commit || !changed) return console.log("the line already says that: nothing to change");
  const { was, now } = changed;
  console.log(
    `edited ${sayPushed(commit)}: ${was === now ? fmt.titleFromBullet(now) : `"${fmt.titleFromBullet(was)}" is now "${fmt.titleFromBullet(now)}"`}`,
  );
  pickup("an inbox push");
}

/** `inbox remove <words…>`: an unfiled bullet and its details. */
function inboxRemove(args) {
  const words = args.join(" ");
  if (!words.trim()) throw new fmt.BacklogError("usage: inbox remove <words…>");
  /** @type {string | null} */
  let removed = null;
  const { commit } = pushInboxEdit({
    ...originWrite(),
    message: {
      tool: "inbox remove",
      ids: [],
      text: `inbox: remove "${fmt.titleFromBullet(words)}"`,
      lines: [`By: ${who()}`],
    },
    edit: (t, localText) => {
      const e = findUnfiled(t, localText, words, (x, id) =>
        filedAs(x, id, "drop the item instead, in the backlog session"),
      );
      removed = e.text;
      return edits.removeEntry(t, e.line);
    },
  });
  if (!commit || removed === null) return console.log("nothing changed");
  console.log(`removed ${sayPushed(commit)}: ${fmt.titleFromBullet(removed)}`);
  pickup("an inbox push");
}

// ---- deriving statuses from git -------------------------------------------

/**
 * A function from an item to its status, worked out from which branches
 * contain its commit (`fetch` updates the remote copies first). Batched: one
 * `rev-list` per branch and one lookup for every commit, so a write stays fast.
 */
function containment(fetch) {
  if (fetch) {
    tryGit(mainCheckout, "fetch", "--quiet", REMOTE, TRUNK, "staging", "main");
    remoteSeen = null;
  }
  // The remote copies there are, in one read per command, made only when an item's commit is
  // looked up (RISA-3645); a fetch reads them again.
  const ref = (b) => {
    remoteSeen ??= new Set(
      (
        tryGit(
          mainCheckout,
          "for-each-ref",
          "--format=%(refname)",
          `refs/remotes/${REMOTE}/staging`,
          `refs/remotes/${REMOTE}/main`,
        ) ?? ""
      ).split("\n"),
    );
    return remoteSeen.has(`refs/remotes/${REMOTE}/${b}`) ? `${REMOTE}/${b}` : b;
  };
  /** @type {Record<string, string>} */
  const refs = {};
  const refOf = (/** @type {"dev" | "staging" | "main"} */ b) => (refs[b] ??= b === "dev" ? TRUNK : ref(b));
  /** @type {Record<string, Set<string>>} */
  const reach = {};
  const reachable = (r) => {
    if (!reach[r]) {
      let out = "";
      try {
        out = gitRaw(mainCheckout, ["rev-list", r, "--"]);
      } catch {
        // no such branch here: it contains nothing
      }
      reach[r] = new Set(out.split("\n").filter(Boolean));
    }
    return reach[r];
  };
  /** @type {Map<string, string | null>} short sha → full sha (null: not a commit here) */
  const full = new Map();
  const resolve = (shas) => {
    const todo = [...new Set(shas)].filter((s) => !full.has(s));
    if (!todo.length) return;
    const out = gitRaw(mainCheckout, ["cat-file", "--batch-check"], {
      input: todo.map((s) => `${s}^{commit}`).join("\n") + "\n",
    }).split("\n");
    todo.forEach((s, i) => {
      const m = /^([0-9a-f]{40,64}) commit /.exec(out[i] ?? "");
      full.set(s, m ? m[1] : null);
    });
  };
  const status = (it) => {
    if (!it.commit || !fmt.DERIVED.includes(it.status) || !/^[0-9a-f]{4,64}$/i.test(it.commit))
      return it.status;
    resolve([it.commit]);
    const sha = full.get(it.commit);
    if (!sha) return it.status;
    return fmt.derive(it, {
      dev: reachable(refOf("dev")).has(sha),
      staging: reachable(refOf("staging")).has(sha),
      main: reachable(refOf("main")).has(sha),
    });
  };
  /** Resolve every item's commit in one call before asking item by item. */
  status.prime = (items) =>
    resolve(
      items
        .filter((i) => i.commit && fmt.DERIVED.includes(i.status) && /^[0-9a-f]{4,64}$/i.test(i.commit))
        .map((i) => i.commit),
    );
  return status;
}

/**
 * The ids a landed branch's commit subjects name (RISA-1744), each with the short sha of the
 * newest commit naming it: the merge on the trunk's first-parent line whose other parent is
 * TIP, and the commits it brought (TIP's, not its first parent's). TIP not merged: none.
 * @param {string} tip @returns {Map<string, string>}
 */
function hotfixNamed(tip) {
  const named = new Map();
  const full = tryGit(mainCheckout, "rev-parse", "--verify", "--quiet", `${tip}^{commit}`);
  if (!full) return named;
  // The first-parent line first; then the whole history, for a merge that sits behind a
  // dev-sync reconciliation merge's second parent (RISA-1828).
  const mergeOf = (...first) =>
    gitRaw(mainCheckout, ["rev-list", ...first, "--parents", "-n", "2000", TRUNK, "--"])
      .split("\n")
      .map((l) => l.split(" "))
      .find((p) => p.length > 2 && p.slice(2).includes(full));
  const line = mergeOf("--first-parent") ?? mergeOf();
  if (!line) return named;
  const log = gitRaw(mainCheckout, ["log", "--format=%h%x09%s", line[0], `^${line[1]}`, "--"]);
  for (const row of log.split("\n").filter(Boolean)) {
    const [sha, ...subject] = row.split("\t");
    for (const id of fmt.subjectIds(subject.join("\t"))) if (!named.has(id)) named.set(id, sha);
  }
  return named;
}

/** Set every item's derived status from local refs; returns "B-n a → b" for each change. */
function refreshStatuses(b, fetch = false) {
  const status = containment(fetch);
  status.prime(b.items);
  const moved = [];
  for (const it of b.items) {
    const s = status(it);
    if (s === it.status) continue;
    moved.push(`${it.id} ${it.status} → ${s}`);
    it.status = s;
  }
  return moved;
}

// ---- commands -------------------------------------------------------------

function list(opts) {
  const items = [
    ...read().items,
    ...(opts.all ? (readArchive()?.items ?? []).map((i) => ({ ...i, archived: true })) : []),
  ];
  const status = containment(false);
  status.prime(items);
  const rows = items
    .map((i) => ({ ...i, status: status(i) }))
    .filter((i) => opts.all || !["live", "dropped"].includes(i.status))
    .filter((i) => !opts.prd || i.prd === opts.prd)
    .filter((i) => !opts.status || i.status === opts.status)
    .filter((i) => !opts.type || i.type === opts.type)
    .filter((i) => !opts.owner || i.owner === opts.owner);
  if (opts.json)
    return console.log(JSON.stringify(opts.notes ? rows : rows.map(({ notes: _notes, ...r }) => r)));
  const w = (k, min) => Math.max(min, ...rows.map((r) => r[k].length));
  const ws = {
    id: w("id", 4),
    type: w("type", 4),
    status: w("status", 6),
    prd: w("prd", 3),
    owner: w("owner", 5),
  };
  const line = (r) =>
    [
      r.id.padEnd(ws.id),
      r.type.padEnd(ws.type),
      r.status.padEnd(ws.status),
      r.prd.padEnd(ws.prd),
      r.owner.padEnd(ws.owner),
      r.waits ? `waits on ${r.waits} · ${r.title}` : r.title,
    ].join("  ");
  console.log(line({ id: "ID", type: "TYPE", status: "STATUS", prd: "PRD", owner: "OWNER", title: "TITLE" }));
  for (const r of rows) console.log(line(r));
  if (!rows.length) console.log("(no items)");
}

function show(id) {
  let it;
  let archived = false;
  try {
    it = fmt.find(read(), id);
  } catch (e) {
    const archive = readArchive();
    if (!archive || !archive.items.some((i) => i.id === fmt.normId(id))) throw e;
    it = fmt.find(archive, id);
    archived = true;
  }
  const status = containment(false)(it);
  console.log(`${it.id} · ${it.type} · ${it.title}${archived ? ` (archived in ${ARCHIVE_NAME})` : ""}`);
  for (const f of fmt.FIELDS.filter((f) => f !== "waits" || it.waits))
    console.log(
      `  ${f}: ${f === "status" && status !== it.status ? `${status} (file says ${it.status})` : it[f]}`,
    );
  for (const f of fmt.OPTIONAL_FIELDS) if (it[f]) console.log(`  ${f}: ${it[f]}`);
  if (it.notes) console.log(`\n${it.notes}`);
}

/**
 * Move finished items (landed, staging, live, dropped, by their status from
 * git) to the archive with their notes, and their bullets out of the inbox.
 * With `wanted` ids, only those; one that isn't finished refuses them all.
 * @param {import("./format.mjs").Backlog} b @param {WriteContext} ctx @param {string[]} [wanted]
 */
function archiveFinished(b, ctx, wanted = []) {
  refreshStatuses(b);
  const named = wanted.map((id) => fmt.find(b, id));
  const open = named.filter((i) => !fmt.FINISHED.includes(i.status));
  if (open.length)
    throw new fmt.BacklogError(
      `${open.map((i) => `${i.id} is ${i.status}`).join(", ")}, not finished; nothing archived`,
    );
  const done = wanted.length ? named : b.items.filter((i) => fmt.FINISHED.includes(i.status));
  if (!done.length) return [];
  const archive = ctx.archive();
  for (const it of done) {
    if (archive.items.some((a) => a.id === it.id))
      throw new fmt.BacklogError(`${it.id} is already in ${ARCHIVE_NAME} (run ${toolCmd.backlog} doctor)`);
    archive.items.push(it);
  }
  b.items = b.items.filter((i) => !done.includes(i));
  const gone = done.map((i) => i.id);
  ctx.inbox.edit = (text) => fmt.removeInboxEntries(text, gone);
  return done;
}

/**
 * Everything wrong with the backlog. Each finding is { id, problem, fixable }.
 * Fixable ones (stale statuses, the summary) are what any write repairs.
 */
function findings() {
  /** @type {{ id: string, problem: string, fixable: boolean, store?: boolean }[]} */
  const out = [];
  const text = backlogNow();
  const b = fmt.parse(text, { lenient: true });
  const archiveText = archiveNow();
  const archive = archiveText === null ? null : fmt.parse(archiveText, { lenient: true });
  const archived = archive?.items ?? [];

  for (const id of fmt.duplicateIds(b.items))
    out.push({ id, problem: `appears more than once in ${BACKLOG_NAME}`, fixable: false });
  for (const id of fmt.duplicateIds(archived))
    out.push({ id, problem: `appears more than once in ${ARCHIVE_NAME}`, fixable: false });
  const archivedIds = new Set(archived.map((i) => i.id));
  for (const it of b.items)
    if (archivedIds.has(it.id))
      out.push({ id: it.id, problem: `is in both ${BACKLOG_NAME} and ${ARCHIVE_NAME}`, fixable: false });

  // Inbox tags: each must name an item that came from that bullet, once (a trunk check:
  // with inbox.planning the inbox is the store's).
  const inboxText = PLANNING ? null : readText(inboxFile);
  if (inboxText !== null) {
    const all = [...b.items, ...archived];
    const tagged = new Map();
    for (const e of fmt.parseInbox(inboxText)) {
      if (!e.id) continue;
      const where = `inbox line ${e.line + 1} ("${fmt.titleFromBullet(e.text).slice(0, 60)}")`;
      if (tagged.has(e.id))
        out.push({
          id: e.id,
          problem: `tags both inbox lines ${tagged.get(e.id)} and ${e.line + 1}`,
          fixable: false,
        });
      else tagged.set(e.id, e.line + 1);
      const it = all.find((i) => i.id === e.id);
      if (!it)
        out.push({
          id: e.id,
          problem: `${where} is tagged with it, but there's no such item`,
          fixable: false,
        });
      else if (!fmt.titleFromEntry(e, it))
        out.push({
          id: e.id,
          problem: `${where} is tagged with it, but its title ("${it.title.slice(0, 60)}") didn't come from that line`,
          fixable: false,
        });
    }
  }

  // Statuses worked out from git.
  const status = containment(false);
  status.prime(b.items);
  const branches = new Set(
    git(mainCheckout, "for-each-ref", "--format=%(refname:short)", "refs/heads").split("\n").filter(Boolean),
  );
  for (const it of b.items) {
    const s = status(it);
    if (s !== it.status)
      out.push({ id: it.id, problem: `status says ${it.status}, but git says ${s}`, fixable: true });
    if (it.owner && !fmt.FINISHED.includes(s) && !branches.has(it.owner))
      out.push({
        id: it.id,
        problem: `is ${s}, owned by ${it.owner}, which isn't a branch any more`,
        fixable: false,
      });
  }

  // The summary against the items (as written: stale statuses are reported above).
  const rows = fmt.summaryRows(text);
  const rowIds = new Set(rows.map((r) => r.id));
  const itemIds = new Set(b.items.map((i) => i.id));
  for (const r of rows)
    if (!itemIds.has(r.id))
      out.push({ id: r.id, problem: "is in the summary but has no item", fixable: true });
  for (const it of b.items)
    if (!rowIds.has(it.id)) out.push({ id: it.id, problem: "has no row in the summary", fixable: true });
  const expected = new Map(fmt.expectedSummaryRows(b).map((r) => [r.id, r.row]));
  const differ = rows.filter((r) => expected.has(r.id) && expected.get(r.id) !== r.row).map((r) => r.id);
  if (differ.length)
    out.push({
      id: differ.length === 1 ? differ[0] : `${differ.length} items`,
      problem: `summary row${differ.length === 1 ? "" : "s"} out of date${differ.length > 1 ? ` (${differ.slice(0, 8).join(", ")}${differ.length > 8 ? ", …" : ""})` : ""}`,
      fixable: true,
    });

  // The PRD registry (an old prose table is no one's to check).
  const registry = reg.parseRegistry(b.preamble);
  if (registry.format === "new") out.push(...reg.findings(registry.rows, b.items, archivedRows()));
  if (STORE) out.push(...storeFindings());
  if (STORE && !PLANNING) out.push(...strandedFindings());
  // After storeFindings' fetch: the store commits that wrote the frozen files after the move.
  for (const c of driftNow()?.commits ?? [])
    out.push({
      id: c.sha.slice(0, 7),
      problem: `is a store commit ("${c.subject}") that changed the frozen ${c.files.map((w) => /** @type {NonNullable<typeof PLANNING>} */ (PLANNING)[w]).join(" and ")} after the move (an older release wrote it); apply it to the hub by hand, then risa backlog to-hub --refreeze`,
      fixable: false,
    });
  for (const e of queueing?.refused(QUEUE_DIR) ?? [])
    out.push({
      id: `f${e.n}`,
      problem: `was queued while the hub was down, then refused on ${String(e.refusedAt).slice(0, 10)}: ${e.argv.join(" ")} (${e.refused}); it goes 7 days after`,
      fixable: false,
    });
  return out;
}

// ---- the PRD registry ---------------------------------------------------

/** What stateOf needs, from dev and the worktrees. @param {import("./format.mjs").Item[]} items @returns {reg.Facts} */
function registryFacts(items) {
  const PLANS = `${config.paths.plans}/`;
  const plans = new Set(
    (tryGit(mainCheckout, "ls-tree", "--name-only", TRUNK, PLANS) ?? "")
      .split("\n")
      .map((f) => (f.startsWith(PLANS) ? /^(.+)-plan\.md$/.exec(f.slice(PLANS.length))?.[1] : undefined))
      .filter(Boolean),
  );
  const worktrees = new Set(
    [...worktreeList.matchAll(/^branch refs\/heads\/(.+)$/gm)]
      .map((m) => m[1])
      .filter((b) => b.startsWith(PREFIX.prd))
      .map((b) => b.slice(PREFIX.prd.length)),
  );
  const waiting = new Map();
  const blocked = new Map();
  for (const i of items) {
    if (i.prd && i.status === "triaged") waiting.set(i.prd, (waiting.get(i.prd) ?? 0) + 1);
    if (i.prd && i.status === "blocked") blocked.set(i.prd, (blocked.get(i.prd) ?? 0) + 1);
  }
  // With the setting, a topic whose plan is only in the store is planned too.
  if (PLANNING) for (const t of planHome.storeTopics(config, { fetch: !storeFetched })) plans.add(t);
  return { plans, worktrees, waiting, blocked };
}

/** Unfinished items (triaged or in-progress) per topic: the pick's spent-row rule reads them (RISA-1166). */
const openItems = (/** @type {import("./format.mjs").Item[]} */ items) => {
  const open = new Map();
  for (const i of items)
    if (i.prd && (i.status === "triaged" || i.status === "in-progress"))
      open.set(i.prd, (open.get(i.prd) ?? 0) + 1);
  return open;
};

/** The archive's PRD rows (none without an archive or its table). */
const archivedRows = () => {
  const a = readArchive({ lenient: true });
  return a ? reg.archivedRowsOf(a.preamble) : [];
};

/** "--first", "--last", "--before T", "--after T" → a position (or `fallback`). */
function position(opts, fallback) {
  const given = [
    opts.first && { first: true },
    opts.last && { last: true },
    opts.before !== undefined && { before: opts.before },
    opts.after !== undefined && { after: opts.after },
  ].filter(Boolean);
  if (given.length > 1) throw new fmt.BacklogError("give one of --first, --last, --before, --after");
  if (!given.length && !fallback)
    throw new fmt.BacklogError("where to? --first, --last, --before T or --after T");
  return given[0] ?? fallback;
}

/**
 * Refuse filing waiting ITEMS into a topic that can't take them (reg.filingRefusal, RISA-1623):
 * checked only against a registry in the new form (a backlog with none has nothing to check).
 * @param {string} preamble @param {import("./format.mjs").Item[]} items
 */
function refuseFiling(preamble, items) {
  if (reg.parseRegistry(preamble).format !== "new") return;
  const rows = reg.rowsOf(preamble);
  const archived = archivedRows();
  for (const it of items) {
    if (!it.prd || !reg.WAITING.includes(it.status)) continue;
    const why = reg.filingRefusal(rows, archived, it.prd);
    if (why) throw new fmt.BacklogError(why);
  }
}

/** The repo's context map (context-map.ts), read once when first asked; null with none (RISA-1908). */
let contextMap;
const repoMap = () => (contextMap === undefined ? (contextMap = loadMapOrNull(mainCheckout)) : contextMap);

/**
 * Refuses PAIRS' hot= claims naming a context the repo's map doesn't define (RISA-1908),
 * before anything is written.
 * @param {string[]} pairs
 */
function refuseUnknownAreas(pairs) {
  const hot = pairs.filter((p) => p.startsWith("hot=")).flatMap((p) => reg.parseList(p.slice(4)));
  if (!hasContextClaim(hot)) return;
  const map = repoMap();
  const bad = unknownAreas(hot, map);
  if (!bad.length) return;
  const names = map ? `its contexts: ${map.contexts.map((c) => c.name).join(", ")}` : "this repo has none";
  throw new fmt.BacklogError(
    `hot=${bad.join(",")}: ${bad.length === 1 ? "names a context" : "name contexts"} ${MAP_PATH} doesn't define (${names})`,
  );
}

/** One locked write of the registry: `edit` gets the rows and returns the new ones. */
function writeRegistry(tool, text, edit) {
  write(tool, { ids: [], text }, (b) => {
    b.preamble = reg.withRows(b.preamble, edit(reg.rowsOf(b.preamble)));
  });
}

function prd(pos, opts) {
  const [sub, topic, ...pairs] = pos;
  switch (sub) {
    case "list":
    case undefined: {
      // No fetch of the store unless asked (RISA-1250): writers fetch, and the dispatcher's tick passes --fetch.
      if (!opts.fetch) storeCached = true;
      // A moved backlog is read from the hub, never fetched; --fetch still fetches the store.
      else if (onHubNow()) {
        projectStore().read(/** @type {string} */ (home?.switchPath(config)));
        checkFrozen();
      }
      const b = read();
      // An After naming an archived (done) topic is met: the dispatcher reads this list.
      const rows = reg.withoutAfter(reg.rowsOf(b.preamble), new Set(archivedRows().map((r) => r.topic)));
      const facts = registryFacts(b.items);
      const open = openItems(b.items);
      // The waiting items' ids: the dispatcher's memory of a parked standing topic reads them (RISA-1569).
      const all = rows.map((r) => ({
        ...r,
        // A row written before RISA-2806 may still hold a path no topic holds: left out (the
        // project's own `hot.never` too, RISA-3325).
        hot: liveHot(r.hot, neverHot(config)),
        // The claims as paths (RISA-1908): a context:<name> as its folder and listed modules.
        hotPaths: liveHot(hotPrefixes(r.hot, hasContextClaim(r.hot) ? repoMap() : null), neverHot(config)),
        state: reg.stateOf(r, facts),
        waiting: facts.waiting.get(r.topic) ?? 0,
        waitingIds: b.items.filter((i) => i.prd === r.topic && i.status === "triaged").map((i) => i.id),
        // The waiting features: no fix a slice cuts, so the wave minimum leaves them out (RISA-2285).
        featureIds: b.items
          .filter((i) => i.prd === r.topic && i.status === "triaged" && i.type === "feature")
          .map((i) => i.id),
        open: open.get(r.topic) ?? 0,
        blocked: facts.blocked?.get(r.topic) ?? 0,
      }));
      // --pending: the rows still to run, for a reader that acts only on those (RISA-1969).
      // The text leaves the done rows out unless --all (RISA-1999: a fresh session's read
      // grew with every topic finished); --json keeps them, for its readers' state checks.
      const left = opts.pending ? ["done", "hold"] : opts.all || opts.json ? [] : ["done"];
      const out = all.filter((r) => !left.includes(r.state));
      // --items: the dispatcher's tick reads its rows and items in this one child (RISA-3725):
      // the open items as `list --json` has them (id, status, prd), an in-progress one with its
      // notes (a hotfix's claim), a done one with them only when they hold a claim (its hotfix's
      // worktree keeps its lane until `risa rm`, RISA-1746), and the count `unblock` would look at
      // (its blocked items).
      if (opts.json && opts.items) {
        const status = containment(false);
        status.prime(b.items);
        const items = b.items
          .map((i) => ({
            ...(opts.digest ? i : { id: i.id, prd: i.prd, notes: i.notes }),
            status: status(i),
          }))
          .filter((i) => !["live", "dropped"].includes(i.status))
          .map(({ notes, ...i }) =>
            notes && (i.status === "in-progress" || (i.status === "done" && HOTFIX_CLAIM.test(notes)))
              ? { ...i, notes }
              : i,
          );
        const blocked = b.items.filter((i) => i.status === "blocked" && i.waits).length;
        // --digest (RISA-3734): the fleet digest's items in the same read, and the ids it only
        // takes the highest of (RISA-1763): the archive's items stay out, over half the list.
        const open = new Set(items.map((i) => i.id));
        const closed = opts.digest
          ? [...b.items, ...(readArchive({ lenient: true })?.items ?? [])]
              .map((i) => i.id)
              .filter((id) => !open.has(id))
          : undefined;
        return console.log(JSON.stringify({ rows: out, items, blocked, closed }));
      }
      if (opts.json) return console.log(JSON.stringify(out));
      // A held row's reason goes on its own line under it: the columns stay narrow.
      const show = out.map((r) => ({
        prd: r.topic,
        state: r.state,
        flags: r.flags.join(",") || "—",
        after: r.after.join(",") || "—",
        waiting: String(r.waiting),
        hot: hotText(r.hot),
      }));
      const head = {
        prd: "PRD",
        state: "STATE",
        flags: "FLAGS",
        after: "AFTER",
        waiting: "WAITING",
        hot: "HOT FILES",
      };
      // --pending leaves out the hot files too: the widest column, read by the planners, not its reader.
      const keys = /** @type {(keyof typeof head)[]} */ (Object.keys(head)).filter(
        (k) => !opts.pending || k !== "hot",
      );
      const w = Object.fromEntries(
        keys.map((k) => [k, Math.max(head[k].length, ...show.map((r) => r[k].length))]),
      );
      const line = (r) => keys.map((k, i) => (i === keys.length - 1 ? r[k] : r[k].padEnd(w[k]))).join("  ");
      console.log(line(head));
      show.forEach((r, i) => {
        console.log(line(r));
        if (out[i].held) console.log(`  on hold since ${reg.heldText(out[i])}`);
      });
      if (!show.length) console.log("(no PRDs)");
      if (all.length > out.length)
        console.log(
          opts.pending
            ? `${all.length - out.length} done or held: ${toolCmd.backlog} prd list --all lists them`
            : `${all.length - out.length} done: ${toolCmd.backlog} prd list --all lists them`,
        );
      return;
    }
    case "add": {
      const p = position(opts, { last: true });
      refuseUnknownAreas(pairs);
      const reopened = write(
        "prd add",
        (back) => ({ ids: [], text: `prd add ${topic}${back ? " (reopened from the archive)" : ""}` }),
        (b, c) => {
          const rows = reg.rowsOf(b.preamble);
          const archived = archivedRows();
          const back = reg.reopenRow(rows, archived, topic, pairs, p, { today: today() });
          const taken = archived.map((r) => r.topic);
          b.preamble = reg.withRows(
            b.preamble,
            back?.rows ?? reg.addRow(rows, topic, pairs, p, { today: today(), archived: taken }),
          );
          if (back) {
            const a = c.archive();
            a.preamble = reg.withArchivedRows(a.preamble, back.archived);
          }
          return back !== null;
        },
      );
      return console.log(`${reopened ? "reopened" : "added"} ${topic}`);
    }
    case "show": {
      if (!topic) throw new fmt.BacklogError(`usage: ${toolCmd.backlog} prd show <topic> [--json]`);
      const b = read();
      const live = reg.rowsOf(b.preamble).find((r) => r.topic === topic);
      const r = live ?? archivedRows().find((a) => a.topic === topic);
      if (!r) throw new fmt.BacklogError(`no PRD row "${topic}" (${toolCmd.backlog} prd list --all)`);
      const facts = registryFacts(b.items);
      const out = {
        ...r,
        state: reg.stateOf(r, facts),
        waiting: facts.waiting.get(r.topic) ?? 0,
        archived: !live,
      };
      if (opts.json) return console.log(JSON.stringify(out));
      console.log(`${r.topic} · ${out.state}${live ? "" : ` (archived in ${ARCHIVE_NAME})`}`);
      console.log(`  flags: ${r.flags.join(", ") || "—"}`);
      if (r.held) console.log(`  on hold since ${reg.heldText(r)}`);
      console.log(`  after: ${r.after.join(", ") || "—"}`);
      console.log(`  waiting: ${out.waiting}`);
      console.log(`  hot files: ${r.hot.join(", ") || "—"}`);
      console.log(`  notes: ${r.notes || "—"}`);
      if (r.review) console.log(`  design review: go ${reg.reviewText(r)}`);
      return;
    }
    case "archive": {
      if (topic)
        throw new fmt.BacklogError(`usage: ${toolCmd.backlog} prd archive (it moves every done row)`);
      const res = write(
        "prd archive",
        (x) => ({
          ids: [],
          text: `prd archive ${x.moved.length} done row${x.moved.length === 1 ? "" : "s"}: ${x.moved.map((r) => r.topic).join(", ")}`,
        }),
        (b, c) => {
          const x = reg.archiveDone(reg.rowsOf(b.preamble), registryFacts(b.items).worktrees);
          if (!x.moved.length) return x;
          b.preamble = reg.withRows(b.preamble, x.rows);
          const a = c.archive();
          a.preamble = reg.withArchivedRows(a.preamble, [...reg.archivedRowsOf(a.preamble), ...x.moved]);
          return x;
        },
      );
      console.log(
        res.moved.length
          ? `archived ${res.moved.length} done PRD row${res.moved.length === 1 ? "" : "s"} to ${ARCHIVE_NAME}: ${res.moved.map((r) => r.topic).join(", ")}`
          : "no done PRD rows to archive",
      );
      if (res.kept.length) console.log(`kept ${res.kept.join(", ")}: a prd/ worktree is still there`);
      return;
    }
    case "set":
      if (!topic) throw new fmt.BacklogError(`usage: ${toolCmd.backlog} prd set <topic> key=value…`);
      refuseUnknownAreas(pairs);
      // A lift with why= carries the lift's word in the commit, never on the row (RISA-1876).
      write(
        "prd set",
        (/** @type {{ lifted?: string } | undefined} */ x) => ({
          ids: [],
          text: `prd set ${topic}: ${x?.lifted ? `hold lifted: ${x.lifted}; ` : ""}${pairs.join(", ")}`,
        }),
        (b) => {
          const rows = reg.rowsOf(b.preamble);
          // The archive is read only for a missing row, to name the way back.
          const archived = rows.some((r) => r.topic === topic) ? [] : archivedRows();
          const next = reg.updateRow(rows, topic, pairs, { today: today(), archived });
          // A follow-on released empty starts with nothing to build (RISA-2333).
          const left = b.items.filter((i) => i.prd === topic && !fmt.FINISHED.includes(i.status)).length;
          const row = (/** @type {import("./registry.mjs").Row[]} */ r) =>
            /** @type {import("./registry.mjs").Row} */ (r.find((x) => x.topic === topic));
          const why = reg.liftRefusal(row(rows), row(next), left);
          if (why) throw new fmt.BacklogError(why);
          b.preamble = reg.withRows(b.preamble, next);
          return { lifted: reg.liftWord(row(rows), row(next), pairs) };
        },
      );
      return console.log(`updated ${topic}`);
    case "move": {
      if (!topic)
        throw new fmt.BacklogError(
          `usage: ${toolCmd.backlog} prd move <topic> --first|--last|--before T|--after T`,
        );
      const p = position(opts, null);
      const where =
        "first" in p
          ? "first"
          : "last" in p
            ? "last"
            : "before" in p
              ? `before ${p.before}`
              : `after ${p.after}`;
      writeRegistry("prd move", `prd move ${topic} ${where}`, (rows) => reg.moveRow(rows, topic, p));
      return console.log(`moved ${topic} ${where}`);
    }
    case "sweep": {
      // The close-out (RISA-1293): a done topic's in-progress items land. Nothing to sweep: no write.
      if (!topic || pairs.length) throw new fmt.BacklogError(`usage: ${toolCmd.backlog} prd sweep <topic>`);
      const some = read().items.some((it) => it.prd === topic && it.status === "in-progress");
      const swept = some
        ? write(
            "prd sweep",
            (ids) => ({ ids, text: `${amend.idList(ids)}: prd sweep ${topic}: its topic is done` }),
            (b) => fmt.sweepDone(b, topic, { by: who(), date: today() }),
          )
        : [];
      return console.log(`swept: ${swept.length ? swept.join(", ") : "none"}`);
    }
    default:
      throw new fmt.BacklogError(`unknown prd command "${sub}" (list, show, add, set, move, archive, sweep)`);
  }
}

function doctor(fix) {
  let found = findings();
  checkFrozen();
  if (fix && found.some((f) => f.fixable)) {
    const n = found.filter((f) => f.fixable).length;
    // With inbox.planning, the store inbox's filed lines go in the same store commit.
    const gone = write(
      "doctor",
      { ids: [], text: `doctor: fix ${n} finding${n === 1 ? "" : "s"} (statuses, summary)` },
      (b, c) => {
        if (!PLANNING || !c.storeInbox) return 0;
        const dropped = dropFiled(c.storeInbox.text, [
          ...b.items,
          ...(readArchive({ lenient: true })?.items ?? []),
        ]);
        c.storeInbox.text = dropped.text;
        return dropped.gone;
      },
      { lenient: true },
    );
    if (PLANNING && gone) {
      const st = /** @type {{ repo: string, file: string }} */ (STORE);
      console.log(`removed ${gone} filed line${gone === 1 ? "" : "s"} from ${st.repo} ${st.file}`);
    } else if (!PLANNING && found.some((f) => f.store)) for (const line of settleStore()) console.log(line);
    console.log(`fixed ${n}`);
    found = findings();
  }
  for (const f of found) console.log(`${f.id}  ${f.problem}${f.fixable && !fix ? " (--fix)" : ""}`);
  if (!found.length) return console.log("backlog ok");
  console.log(`${found.length} finding${found.length === 1 ? "" : "s"}`);
  process.exitCode = 1;
}

const ids = (pos) => {
  if (!pos.length) throw new fmt.BacklogError(`which item? (${fmt.IDS.prefix}n)`);
  return [...new Set(pos.map(fmt.normId))];
};
/** "B-1: …", "B-1, B-2, B-3 +2: …" */
/**
 * The item to change: in backlog.md, or with --archived in the archive too
 * (changed in place there; it stays archived). Without the flag an archived
 * id is refused, naming the flag.
 * @param {import("./format.mjs").Backlog} b @param {WriteContext} ctx @param {string} id @param {boolean} archived
 */
const target = (b, ctx, id, archived) =>
  archived && b.archived?.includes(fmt.normId(id))
    ? fmt.find(ctx.archive(), id)
    : fmt.find(b, id, { archivedFlag: true });

/** Whether the queue holds an entry: one to file, or a refused one to tell or let expire. */
const queueWaiting = () => /** @type {NonNullable<typeof queueing>} */ (queueing).hasEntries(QUEUE_DIR);

/** Who writes, and the day: a queued entry's when one is run. */
const ctx = () => ({ by: who(), date: today() });

const about = (list, what) => ({ ids: list, text: `${amend.idList(list)}: ${what}` });

/**
 * `ingest` with inbox.planning: the store inbox's new lines filed and every filed line
 * dropped from it, in the backlog's one store commit (no pickup, trunk fetch or push).
 */
function ingestToStore() {
  const filed = write(
    "ingest",
    (items) => {
      const list = items.map((f) => f.item.id);
      return {
        ids: list,
        text: list.length ? `file ${amend.idList(list)} from the inbox` : "drop filed inbox lines",
      };
    },
    (b, c) => {
      const st = /** @type {{ text: string | null }} */ (c.storeInbox);
      const out = ingest(b, c.inbox, st.text);
      st.text = dropFiled(st.text, [...b.items, ...(readArchive({ lenient: true })?.items ?? [])]).text;
      return out;
    },
  );
  for (const { item: it, similar } of filed) {
    console.log(`${it.id}  ${it.type.padEnd(8)}  ${it.title}`);
    for (const m of similar) console.log(`  looks like ${fmt.similarLine(m)}`);
  }
  console.log(filed.length ? `filed ${filed.length}` : "nothing new in the inbox");
}

/** A plan's kinds, as `plans show` takes them (plan-copy.mjs's PLAN_KINDS). */
const SHOW_KINDS = ["prd", "plan", "history"];

/** A usage error: the message on stderr, exit 2. */
class UsageError extends fmt.BacklogError {}

/**
 * `plans show`'s kind, checked before plan-copy runs: one that isn't a plan kind
 * is a usage error, and a plan kind where the topic goes, with a topic-shaped
 * kind, says the two look swapped.
 */
function showKindCheck(topic, kind) {
  if (SHOW_KINDS.includes(kind)) return;
  const shape = `show <topic> <${SHOW_KINDS.join("|")}>`;
  if (SHOW_KINDS.includes(topic) && /^[a-z0-9][a-z0-9-]*$/.test(kind ?? ""))
    throw new UsageError(
      `plans ${shape}: "${topic} ${kind}" looks swapped (try plans show ${kind} ${topic})`,
    );
  throw new UsageError(`plans ${shape}: "${kind ?? ""}" isn't one of ${SHOW_KINDS.join(", ")}`);
}

/** `plans pull|save|status|show`: the pulled copy (plan-copy.mjs). */
function plans(pos, opts) {
  const c = /** @type {NonNullable<typeof planCopy>} */ (planCopy);
  // `-m M` (a short flag parseArgs leaves in the positions), as `--message M`.
  const m = pos.indexOf("-m");
  const message = m >= 0 ? pos.splice(m, 2)[1] : opts.message;
  const [sub, topic, kind] = pos;
  if (!["pull", "save", "status", "show"].includes(sub)) {
    console.error(
      sub === undefined ? "backlog: plans needs a command:" : `backlog: unknown plans command "${sub}":`,
    );
    for (const line of usageLines("plans")) console.error(line);
    process.exitCode = 2;
    return;
  }
  if (sub === "show") showKindCheck(topic, kind);
  reg.checkTopic(topic);
  const dir = resolve(opts.dir ?? git(here, "rev-parse", "--show-toplevel"));
  // A `--dir` that isn't a git work tree: one line, not git's stack (RISA-2140).
  if (sub !== "show") {
    if (!existsSync(dir)) throw new fmt.BacklogError(`--dir ${dir} doesn't exist`);
    if (tryGit(dir, "rev-parse", "--is-inside-work-tree") !== "true")
      throw new fmt.BacklogError(
        `--dir ${dir} is not a git work tree (git init it first, or read the plan from the topic's worktree)`,
      );
  }
  const r =
    sub === "pull"
      ? c.pull(config, topic, dir, { fresh: Boolean(opts.new), keep: Boolean(opts.keep) })
      : sub === "save"
        ? c.save(config, topic, dir, message)
        : sub === "status"
          ? c.status(config, topic, dir)
          : sub === "show"
            ? c.show(config, mainCheckout, topic, kind, { ref: opts.ref })
            : null;
  if (!r) throw new fmt.BacklogError(`unknown plans command "${sub ?? ""}" (pull, save, status, show)`);
  // A show that finds no text exits 1 and says so, never silently 0.
  if (sub === "show" && "text" in r && !r.text && !r.code)
    Object.assign(r, { code: 1, lines: [...r.lines, `no ${kind} text for ${topic}`] });
  if ("text" in r && r.text !== null) process.stdout.write(r.text);
  for (const line of r.lines) ("text" in r ? console.error : console.log)(line);
  if (r.code) process.exitCode = r.code;
}

/** `prefs pull|save|show`: the pulled copy of the preferences (prefs-copy.mjs). */
function prefs(pos, opts) {
  const c = /** @type {NonNullable<typeof prefsCopy>} */ (prefsCopy);
  // `-m M` (a short flag parseArgs leaves in the positions), as `--message M`.
  const m = pos.indexOf("-m");
  const message = m >= 0 ? pos.splice(m, 2)[1] : opts.message;
  const [sub] = pos;
  const dir = resolve(opts.dir ?? git(here, "rev-parse", "--show-toplevel"));
  const r =
    sub === "pull"
      ? c.pull(config, dir)
      : sub === "save"
        ? c.save(config, dir, message)
        : sub === "show"
          ? c.show(config, dir)
          : null;
  if (!r) throw new fmt.BacklogError(`unknown prefs command "${sub ?? ""}" (pull, save, show)`);
  if ("text" in r && r.text !== null) process.stdout.write(r.text);
  for (const line of r.lines) ("text" in r ? console.error : console.log)(line);
  if (r.code) process.exitCode = r.code;
}

/** `memory sync|status|retire|notice`: the project's Claude memory through its store (memory-copy.mjs, memory-retire.mjs). */
function memory(pos, opts) {
  const c = /** @type {NonNullable<typeof memoryCopy>} */ (memoryCopy);
  const [sub] = pos;
  const how = opts["config-dir"] ? { configDir: resolve(opts["config-dir"]) } : {};
  const when = opts.when;
  if (when !== undefined && when !== "start" && when !== "end")
    throw new fmt.BacklogError(`--when takes start or end, not "${when}"`);
  const m = /** @type {NonNullable<typeof memoryRetire>} */ (memoryRetire);
  if (sub === "notice") {
    const line = m.memoryNotice(config);
    if (line) console.log(line);
    return;
  }
  if (sub === "retire") {
    const done = opts.undo ? m.undo(config) : m.retire(config, mainCheckout, how);
    for (const line of done.lines) (done.status === "refused" ? console.error : console.log)(line);
    if (done.status === "refused") process.exitCode = 2;
    return;
  }
  const r =
    sub === "sync"
      ? c.sync(config, mainCheckout, { ...how, ...(when ? { when } : {}) })
      : sub === "status"
        ? c.status(config, mainCheckout, how)
        : null;
  if (!r) throw new fmt.BacklogError(`unknown memory command "${sub ?? ""}" (sync, status, retire, notice)`);
  // A skipped sync (busy) is the one line --quiet still prints.
  if (opts.quiet && r.status !== "busy") return;
  for (const line of r.lines) console.log(line);
}

// ---- usage -----------------------------------------------------------------

/**
 * The usage: the command lines of this file's header comment (each `backlog …`
 * line and the deeper-indented lines that carry it on), read from the file
 * itself so the comment stays the one source (RISA-1346).
 * @returns {string[][]} each command's lines, without the comment marks
 */
function usageEntries() {
  const header = [];
  for (const line of readFileSync(fileURLToPath(import.meta.url), "utf8")
    .split("\n")
    .slice(1)) {
    if (!line.startsWith("//")) break;
    header.push(line.replace(/^\/\/ ?/, ""));
  }
  /** @type {string[][]} */
  const entries = [];
  let on = false;
  for (const line of header) {
    if (/^ {2}backlog \S/.test(line)) {
      entries.push([line]);
      on = true;
    } else if (on && /^ {6,}\S/.test(line)) entries[entries.length - 1].push(line);
    else on = false;
  }
  return entries;
}

/** The usage lines of one command (`plans`: every `backlog plans …` entry), or all of them. */
function usageLines(cmd) {
  const entries = usageEntries().filter((e) => !cmd || e[0].trim().split(/\s+/)[1] === cmd);
  return entries.flat();
}

// ---- unblock ----------------------------------------------------------------

/**
 * Other projects' digests, through the fleet's reader (whatever serves them); none when
 * no blocked item waits on another project. A reader that fails, no store, or no digest
 * for a waited-on project (a store that couldn't be fetched reads as none): one warning,
 * and those waits stay unknown.
 * @param {{ waits?: string, status: string }[]} items
 * @returns {{ digests: Record<string, any>, warning: string | null }}
 */
function fleetDigests(items) {
  const u = /** @type {NonNullable<typeof unblocking>} */ (unblocking);
  const prefixes = [
    ...new Set(
      items
        .filter((i) => i.status === "blocked" && i.waits && u.crossProject(i.waits, fmt.IDS.prefix))
        .map((i) => String(i.waits).replace(/-\d+$/, "")),
    ),
  ];
  if (!prefixes.length) return { digests: {}, warning: null };
  const unknown = "other projects' waits stay unknown";
  let fleet;
  try {
    fleet = u.fleetOf({ main: mainCheckout });
  } catch (e) {
    const why = String(e instanceof Error ? e.message : e).split("\n")[0];
    return { digests: {}, warning: `the fleet's digests can't be read (${why}): ${unknown}` };
  }
  if (fleet.store === null) return { digests: {}, warning: `no inbox store: ${unknown}` };
  const seen = new Set(Object.values(fleet.projects).map((d) => u.prefixOf(d?.items?.prefix)));
  const missing = prefixes.filter((p) => !seen.has(p));
  const warning = missing.length
    ? `no fleet digest names ${missing.join(", ")} (the store ${fleet.store} couldn't be read, or that project writes none): their waits stay unknown`
    : null;
  return { digests: fleet.projects, warning };
}

/** The items, archive included, with their derived statuses, for waitState's `own`. */
function ownWithStatuses(items) {
  const all = [...items, ...(readArchive({ lenient: true })?.items ?? [])];
  const status = containment(false);
  status.prime(all);
  return all.map((i) => ({ id: i.id, status: status(i) }));
}

/**
 * `unblock`: every blocked item whose wait is met or dropped to triaged, with its note,
 * in one write; nothing to flip writes nothing. `--tell`, once the write committed: one
 * message to the project's backlog session naming them.
 * @param {Record<string, any>} opts
 */
function unblock(opts) {
  const u = /** @type {NonNullable<typeof unblocking>} */ (unblocking);
  const before = read().items;
  const { digests, warning } = fleetDigests(before);
  if (warning) console.error(`backlog: unblock: ${warning}`);
  const planOf = (/** @type {import("./format.mjs").Item[]} */ items) =>
    u.unblockPlan(items, { own: ownWithStatuses(items), digests, prefix: fmt.IDS.prefix });
  let plan = planOf(before);
  if (plan.flips.length && !opts["dry-run"]) {
    plan = write(
      "unblock",
      (p) => ({ ids: p.flips.map((f) => f.id), text: `unblock ${amend.idList(p.flips.map((f) => f.id))}` }),
      (b) => {
        // Again under the lock: what changed since the first read counts.
        const p = planOf(b.items);
        const date = today();
        const by = who();
        for (const f of p.flips) {
          const it = fmt.find(b, f.id);
          fmt.setField(it, "status", "triaged");
          fmt.addNote(it, { text: /** @type {string} */ (f.note), by, date });
        }
        return p;
      },
    );
  }
  const flipped = opts["dry-run"] ? [] : plan.flips;
  let told = null;
  if (opts.tell && flipped.length) {
    const text = `unblocked ${flipped.length === 1 ? "item" : "items"}, back to triaged: ${flipped
      .map((f) => `${f.id} (${/** @type {string} */ (f.note).replace(/^unblocked: /, "")})`)
      .join(", ")}`;
    try {
      told = u.send({ main: mainCheckout, project: u.storeNameOf(config), text, session: "backlog" });
    } catch (e) {
      console.error(`backlog: unblock: not told: ${e instanceof Error ? e.message : e}`);
    }
  }
  if (opts.json)
    return console.log(
      JSON.stringify({
        dryRun: !!opts["dry-run"],
        items: plan.items.map(({ flip, ...r }) => ({ ...r, flipped: flip && !opts["dry-run"] })),
        warning,
        told,
      }),
    );
  const verb = opts["dry-run"] ? "would unblock" : "unblocked";
  for (const f of plan.flips)
    console.log(`${f.id} ${verb}: ${/** @type {string} */ (f.note).replace(/^unblocked: /, "")}`);
  if (!plan.flips.length) {
    const held = plan.items.length;
    console.log(`nothing to unblock${held ? ` (${held} still blocked)` : ""}`);
  }
  if (told) console.log(told);
}

/**
 * One of the six queueing commands (add, set, note, claim, release, done): its write, each
 * line it prints through SAY. Returns what the summary of a drain names (an add's id).
 * @param {string} cmd @param {string[]} pos @param {Record<string, any>} opts
 * @param {(line: string) => void} say
 * @returns {string | undefined}
 */
function six(cmd, pos, opts, say) {
  switch (cmd) {
    case "add": {
      const [type, ...words] = pos;
      if (!type) throw new fmt.BacklogError("usage: add <type> <title…>");
      if (opts.note !== undefined && opts.details !== undefined)
        throw new UsageError("add: --note and --details are one flag; give one");
      const note = opts.note ?? opts.details;
      const it = write(
        "add",
        (item) => ({ ids: [item.id], text: `add ${item.id} (${item.type}) ${item.title}` }),
        (b) => {
          // Under the lock, before anything is written: a stop leaves the backlog as it was.
          // A queued add filed by another command's drain is filed anyway, its look-alikes
          // named in a note, as ingest names them.
          const later = !!replaying && !replaying.own;
          const matches =
            opts.anyway && !later ? [] : fmt.similarItems(words.join(" "), similarPool(b.items));
          if (matches.length && !later) throw new LookAlikeStop(matches);
          const item = fmt.add(b, {
            type,
            title: words.join(" "),
            prd: opts.prd,
            status: opts.status,
            note,
            ...ctx(),
          });
          if (matches.length) fmt.addNote(item, { text: looksLikeNote(matches), ...ctx() });
          refuseFiling(b.preamble, [item]);
          return item;
        },
      );
      say(`added ${it.id}`);
      return it.id;
    }
    case "set": {
      const at = pos.findIndex((p) => p.includes("="));
      const list = ids(at < 0 ? pos : pos.slice(0, at));
      const given = at < 0 ? [] : pos.slice(at);
      const usage = `usage: set ${fmt.IDS.prefix}n… key=value… [--note TEXT] (or note=TEXT)`;
      // A `note=<text>` pair is `--note` (alone too).
      const notePairs = given.filter((p) => p.startsWith("note="));
      if (notePairs.length > 1 || (notePairs.length && opts.note !== undefined))
        throw new fmt.BacklogError(`${usage} (one note)`);
      const note = notePairs.length ? notePairs[0].slice("note=".length) : opts.note;
      // `waits=` goes first, so `status=blocked` beside it finds it set.
      const pairs = given
        .filter((p) => !p.startsWith("note="))
        .sort((x, y) => Number(!x.startsWith("waits=")) - Number(!y.startsWith("waits=")));
      // `--note` or a `note=` pair alone notes each item (RISA-2135).
      if (!pairs.length && note === undefined) throw new fmt.BacklogError(usage);
      if (note !== undefined && !note.trim()) throw new fmt.BacklogError(`${usage} (--note needs text)`);
      const waits = pairs
        .find((p) => p.startsWith("waits="))
        ?.slice("waits=".length)
        .trim();
      const otherStatus = pairs.find((p) => p.startsWith("status=") && p !== "status=blocked");
      if (waits && otherStatus)
        throw new fmt.BacklogError(`waits=${waits} blocks the item: it can't go with ${otherStatus}`);
      const what = pairs.length
        ? `set ${pairs.join(", ")}${note === undefined ? "" : ", with a note"}`
        : "note";
      // A waiting item into a topic with no PRD row (it would wait unseen, RISA-1291) or a
      // done one (a retired standing topic restarts with it, RISA-1623): refused.
      const filing = pairs.some((p) => p.startsWith("prd="));
      write("set", about(list, what), (b, c) => {
        const changed = [];
        for (const id of list) {
          const it = target(b, c, id, opts.archived);
          for (const p of pairs) {
            const eq = p.indexOf("=");
            if (eq < 1) throw new fmt.BacklogError(`"${p}" isn't key=value`);
            fmt.setField(it, p.slice(0, eq), p.slice(eq + 1));
          }
          // An own-project wait must be an item (archived counts), and not this one.
          if (waits && it.waits && fmt.IDS.is(it.waits)) {
            if (it.waits === it.id) throw new fmt.BacklogError(`${it.id} can't wait on itself`);
            if (!b.items.some((i) => i.id === it.waits) && !b.archived?.includes(it.waits))
              throw new fmt.BacklogError(`${it.id}: no item ${it.waits} to wait on`);
          }
          // A commit-derived status with no commit is counted by nothing, so its topic never
          // starts (RISA-1473). Checked only when this set touches status or commit: an old
          // item's other fields still set.
          const touches = pairs.some((p) => /^(status|commit)=/.test(p));
          if (touches && fmt.DERIVED.includes(it.status) && !it.commit)
            throw new fmt.BacklogError(
              `${id}: status ${it.status} follows from a commit; use ${toolCmd.backlog} done ${id}, or set commit= too, or leave it triaged`,
            );
          if (note !== undefined) fmt.addNote(it, { text: note, ...ctx() });
          changed.push(it);
        }
        if (filing) refuseFiling(b.preamble, changed);
      });
      return say(`updated ${list.join(", ")}`);
    }
    case "note": {
      // The first word is the id; more ids follow only in the B-n form, so a note can start with a number.
      let n = 1;
      while (n < pos.length && fmt.IDS.is(pos[n])) n++;
      const list = ids(pos.slice(0, n));
      const text = pos.slice(n).join(" ");
      if (!text.trim())
        throw new fmt.BacklogError(`usage: note ${fmt.IDS.prefix}n [${fmt.IDS.prefix}n…] <text…>`);
      write(
        "note",
        about(list, "note"),
        (b, c) => {
          for (const id of list) fmt.addNote(target(b, c, id, opts.archived), { text, ...ctx() });
        },
        { input: text },
      );
      return say(`noted ${list.join(", ")}`);
    }
    case "claim": {
      const owner = opts.as ?? myBranch();
      if (!owner || owner === TRUNK)
        throw new fmt.BacklogError(
          `claim from your ${PREFIX.prd} or ${PREFIX.plan} branch, or pass --as OWNER`,
        );
      const list = ids(pos);
      write("claim", about(list, `claimed by ${owner}`), (b) => {
        const items = list.map((id) => fmt.find(b, id));
        // All or nothing: name every conflict before changing anything.
        const taken = items.filter((it) => it.owner && it.owner !== owner && !opts.force);
        if (taken.length)
          throw new fmt.BacklogError(
            `${taken.map((it) => `${it.id} is already claimed by ${it.owner}`).join(", ")}; ` +
              `nothing claimed (pass --force to take ${taken.length === 1 ? "it" : "them"})`,
          );
        for (const it of items) fmt.claim(it, owner, !!opts.force);
      });
      // A commit on main naming an item may mean it is already fixed (RISA-1734): warn, never refuse.
      for (const [id, hits] of landedNames?.(here, list) ?? [])
        for (const h of hits)
          say(
            `${id}: main already has ${h.sha} "${h.subject}"; check it still reproduces before building it`,
          );
      for (const id of list) say(`${id} claimed by ${owner}`);
      return;
    }
    case "release": {
      const list = ids(pos);
      write("release", about(list, "released"), (b) => {
        for (const id of list) fmt.release(fmt.find(b, id));
      });
      return;
    }
    case "done": {
      // A queued done carries the commit resolved when it was queued (run in another folder later).
      const full = replaying?.commit ?? git(here, "rev-parse", `${opts.commit ?? "HEAD"}^{commit}`);
      doneCommit = full;
      const sha = git(here, "rev-parse", "--short", full);
      const list = ids(pos);
      // Given or defaulted: read from the arguments, which a queued entry keeps (its `commit`
      // is set either way).
      const given = opts.commit !== undefined;
      /** @type {{ id: string, sha: string }[]} */
      const kept = write(
        "done",
        (/** @type {{ id: string, sha: string }[]} */ k) => {
          const set = list.filter((id) => !k.some((x) => x.id === id));
          return {
            ids: list,
            text: [
              ...(set.length ? [`${amend.idList(set)}: ready at ${sha}`] : []),
              ...(k.length ? [`${amend.idList(k.map((x) => x.id))}: already landed, kept`] : []),
            ].join("; "),
          };
        },
        (b, c) => {
          const items = list.map((id) => target(b, c, id, opts.archived));
          // An item already landed (`land` recorded its commit) keeps that commit: the default
          // is only this worktree's HEAD (RISA-3701). Git says so, whatever status is stored.
          const asReady = items.map((it) => ({ ...it, status: "ready" }));
          const status = containment(false);
          if (!given) status.prime(asReady);
          const already = [];
          for (const [i, it] of items.entries()) {
            const now = given ? "ready" : status(asReady[i]);
            if (now !== "ready") already.push({ id: it.id, sha: it.commit });
            else it.commit = sha;
            it.status = now;
          }
          return already;
        },
      );
      const set = list.filter((id) => !kept.some((k) => k.id === id));
      if (set.length) say(`${set.join(", ")} ready at ${sha}`);
      for (const k of kept) say(`${k.id} already landed at ${k.sha}: kept (--commit <sha> replaces it)`);
      return;
    }
  }
  throw new fmt.BacklogError(`unknown command "${cmd}"`);
}

// ---- the filing queue (a moved project's six) --------------------------------

/** The commands that queue on a moved project. */
const SIX = new Set(["add", "set", "note", "claim", "release", "done"]);
/** A number of ms from the environment variable NAME, else FALLBACK (tests set a loaded runner's). */
const msFromEnv = (/** @type {string} */ name, /** @type {number} */ fallback) => {
  const v = Number(process.env[name]);
  return process.env[name] && Number.isFinite(v) && v > 0 ? v : fallback;
};
/** A drain stops after this long, leaving the rest to the next command. */
const DRAIN_BUDGET_MS = msFromEnv("RISA_BACKLOG_DRAIN_BUDGET_MS", 20_000);
/** One of the six waits this long for another command's drain. */
const SIX_LOCK_WAIT_MS = msFromEnv("RISA_BACKLOG_QUEUE_WAIT_MS", 10_000);
/** The commit a `done` resolved (its first run, which only checks its arguments). @type {string | null} */
let doneCommit = null;

/** Whether E is the backlog's own rules refusing a command (not the hub failing). */
const isRefusal = (/** @type {any} */ e) =>
  e instanceof fmt.BacklogError || e?.constructor?.name === "BacklogError" || e instanceof LookAlikeStop;

/**
 * Run queued ENTRY through its command's write, its name, date, branch and commit standing
 * in, its queue number sent with the write; its lines into LINES. Returns an add's id.
 * @param {NonNullable<typeof replaying> & { argv: string[] }} entry @param {string[]} lines
 */
function replay(entry, lines) {
  const [cmd, ...rest] = entry.argv;
  const { pos, opts } = parseArgs(rest);
  replaying = entry;
  hubTexts = null;
  try {
    const id = six(cmd, pos, opts, (l) => void lines.push(l));
    return cmd === "add" ? id : undefined;
  } catch (e) {
    if (e instanceof FiledEarlier) return undefined;
    throw e;
  } finally {
    replaying = null;
    hubTexts = null;
  }
}

/** A replayed entry the hub had applied before (its answer lost): its edit was not run again. */
class FiledEarlier extends Error {}

/**
 * Tell the project's backlog session, in one message, of the refused entries not told yet
 * (as unblock --tell tells it). Without the sender loaded (the queue was empty as this
 * command began) a later command tells them.
 */
function tellRefused() {
  const q = /** @type {NonNullable<typeof queueing>} */ (queueing);
  // One whose command still runs is its to report (it takes the outcome); told once it's gone.
  // This command's own counts: its drain runs before it takes the outcome another left it.
  const untold = q
    .refused(QUEUE_DIR)
    .filter((e) => e.told === false && !(Number.isSafeInteger(e.pid) && q.alive(e.pid)));
  if (!untold.length || !sender) return;
  const text = `backlog: queued while the hub was down, then refused: ${untold
    .map((e) => `f${e.n} ${e.argv.join(" ")} (${e.refused})`)
    .join("; ")}`;
  try {
    console.error(sender({ main: mainCheckout, project: storeNameOf(config), text, session: "backlog" }));
    q.markTold(
      QUEUE_DIR,
      untold.map((e) => e.n),
    );
  } catch (e) {
    console.error(`backlog: refused filings not told: ${e instanceof Error ? e.message : e}`);
  }
}

/**
 * File the queue: each unfiled entry, by number, through its command's write (replay),
 * only by the holder of the drain lock (one of the six waits SIX_LOCK_WAIT_MS for it, any
 * other command not at all) and no backlog lock. Stored or answered `already`: removed. The
 * hub down: marked down (backlog-queue.mjs downMark), the drain stops, the entries stay. The
 * backlog's rules refusing an entry not OWN: marked refused (its command still running: the
 * outcome left for it, which removes the entry), and the drain goes on (OWN's refusal:
 * removed, its error returned). Any other failure (a StoreError, HubOld, a hub
 * child with no result) or an entry it can't read stops it, the entry kept: a later number
 * stored first would put it out of reach. It stops after BUDGETMS too. While the hub was
 * just found down (before the lock and again once held) it tries nothing.
 * @param {{ own?: number | null, budgetMs?: number }} [opts]
 * @returns {{ down: boolean, held: boolean, stop: any,
 *   own: { stored: true, already: boolean, lines: string[] } | { error: any } | null }}
 */
function drainQueue({ own = null, budgetMs = DRAIN_BUDGET_MS } = {}) {
  const q = /** @type {NonNullable<typeof queueing>} */ (queueing);
  /** @type {ReturnType<typeof drainQueue>} */
  const result = { down: false, held: false, stop: null, own: null };
  if (q.recentlyDown(QUEUE_DIR, nowMs())) return { ...result, down: true };
  const lock = q.drainLock(QUEUE_DIR, { waitMs: own === null ? 0 : SIX_LOCK_WAIT_MS });
  if (!lock) return { ...result, held: true };
  /** @type {string[]} */
  const filed = [];
  try {
    // Waited behind a drain that found the hub dead: its timeout isn't paid again.
    if (q.recentlyDown(QUEUE_DIR, nowMs())) return { ...result, down: true };
    q.expire(QUEUE_DIR, nowMs());
    const key = q.queueOf(QUEUE_DIR, { now: nowMs() }).id;
    const start = Date.now();
    for (const e of q.unfiled(QUEUE_DIR)) {
      if (Date.now() - start >= budgetMs) {
        result.stop = "budget";
        break;
      }
      if (e.unreadable) {
        console.error(
          `backlog: the filing queue's f${e.n}.json can't be read (${e.unreadable}); filing stops there (${QUEUE_DIR})`,
        );
        result.stop = "unreadable";
        break;
      }
      const mine = e.n === own;
      // Its own command still waits for the lock: run as its own, the outcome left for it.
      const waiting = !mine && Number.isSafeInteger(e.pid) && e.pid !== process.pid && q.alive(e.pid);
      /** @type {string[]} */
      const lines = [];
      const entry = { ...e, own: mine || waiting, queue: { key, n: e.n } };
      try {
        const id = replay(entry, lines);
        const already = !!entry.queue.already;
        if (waiting) q.putResult(QUEUE_DIR, e.n, { lines, already });
        q.remove(QUEUE_DIR, e.n);
        if (mine) result.own = { stored: true, already, lines };
        else filed.push(`f${e.n}${already ? " earlier" : id ? ` as ${id}` : ""}`);
      } catch (err) {
        if (/** @type {any} */ (err)?.name === "HubDown") {
          q.downMark(QUEUE_DIR, nowMs());
          result.down = true;
          result.stop = err;
          break;
        }
        if (isRefusal(err)) {
          if (mine) {
            q.remove(QUEUE_DIR, e.n);
            result.own = { error: err };
          } else {
            // Never removed here: its command may have stopped waiting (printed `queued`)
            // during the replay. Marked first, the outcome left after: a command that takes
            // it removes the entry and prints the error; one gone leaves it refused, told
            // once and listed by doctor.
            const { message, matches } = /** @type {any} */ (err);
            q.markRefused(QUEUE_DIR, e.n, message, nowMs());
            if (waiting && q.alive(e.pid))
              q.putResult(QUEUE_DIR, e.n, {
                error: message,
                lookAlike: err instanceof LookAlikeStop,
                matches,
              });
          }
          continue;
        }
        if (/** @type {any} */ (err)?.name !== "HubOld")
          console.error(
            `backlog: filing the queue stopped at f${e.n}: ${err instanceof Error ? err.message : err}`,
          );
        result.stop = err;
        break;
      }
    }
  } finally {
    lock.release();
  }
  if (filed.length) console.error(`backlog: filed ${filed.length} queued (${filed.join(", ")})`);
  tellRefused();
  return result;
}

/**
 * One of the six on a moved project: the arguments checked as today (nothing written), no
 * hub configured refused (NoHub), then the entry queued and the queue filed, this entry
 * last. Stored: what the command prints. Refused by the backlog's rules: the entry removed,
 * the command's error. HubOld: the entry removed, the error. Else `queued f<n>: …`, exit 0.
 * @param {string[]} argv the command and its arguments
 */
function queueCommand(argv) {
  const q = /** @type {NonNullable<typeof queueing>} */ (queueing);
  /** @type {NonNullable<typeof home>} */ (home).checkHub(config);
  const [cmd, ...rest] = argv;
  const { pos, opts } = parseArgs(rest);
  checking = true;
  doneCommit = null;
  try {
    six(cmd, pos, opts, () => {});
  } catch (e) {
    if (!(e instanceof Checked)) throw e;
  } finally {
    checking = false;
  }
  let n;
  try {
    n = q.put(QUEUE_DIR, {
      argv,
      pid: process.pid,
      by: who(),
      date: today(),
      branch: myBranch(),
      head: tryGit(here, "rev-parse", "HEAD") ?? "",
      commit: cmd === "done" ? doneCommit : null,
      at: new Date(nowMs()).toISOString(),
    });
  } catch (e) {
    if (e instanceof q.QueueFull) throw new fmt.BacklogError(e.message);
    throw e;
  }
  const d = drainQueue({ own: n });
  // Run by another command's drain while this one waited: its outcome.
  const left = d.own ? null : q.takeResult(QUEUE_DIR, n);
  if (left?.error) q.remove(QUEUE_DIR, n);
  if (left?.error) throw left.lookAlike ? new LookAlikeStop(left.matches) : new fmt.BacklogError(left.error);
  if (left) d.own = { stored: true, already: !!left.already, lines: left.lines ?? [] };
  if (d.own && "error" in d.own) throw d.own.error;
  if (d.own?.stored) {
    if (d.own.already) console.log(`filed f${n} earlier`);
    else for (const line of d.own.lines) console.log(line);
    return;
  }
  if (d.stop?.name === "HubOld") {
    q.remove(QUEUE_DIR, n);
    throw d.stop;
  }
  const why = d.down ? "filed when the hub is back" : "another filing is running; filed with the next";
  console.log(`queued f${n}: ${argv.join(" ")} (${why})`);
}

/**
 * `to-hub [--refreeze]` (backlog-to-hub.mjs): the move, or the frozen files' hashes again.
 * Refused: one line, exit 1.
 * @param {Record<string, any>} opts
 */
function toHub(opts) {
  const m = /** @type {NonNullable<typeof hubMover>} */ (hubMover);
  if (opts.refreeze) {
    const r = m.refreeze(config, { now: nowMs() });
    if ("refused" in r) throw new fmt.BacklogError(`not refrozen: ${r.refused}`);
    return console.log(
      r.frozen
        ? `backlog: frozen again at ${r.frozen.slice(0, 7)}`
        : "backlog: the switch file already holds the frozen files' hashes",
    );
  }
  const r = m.moveToHub(config, { now: nowMs() });
  if ("refused" in r) throw new fmt.BacklogError(`not moved: ${r.refused}`);
  if ("already" in r) return console.log("backlog: already on the hub");
  const { items, archived, topics } = r.moved;
  console.log(
    `backlog: moved to the hub (${items} items, ${archived} archived, ${topics} topics); the git files stay, frozen`,
  );
  for (const machine of r.unchecked)
    console.log(
      `not checked: ${machine} (an older release there reads the frozen copy until it is on this release)`,
    );
}

/** Prints the usage (one command's, when it has lines) on stdout. */
function printUsage(cmd) {
  const lines = (cmd && usageLines(cmd).length && usageLines(cmd)) || usageLines();
  console.log(`usage: ${toolCmd.backlog} <command> … (${toolCmd.backlog} <command> --help: just its lines)`);
  for (const line of lines) console.log(line);
}

const HELP = ["help", "--help", "-h"];

/** The flags each checked command takes: any other is a usage error, never dropped (RISA-1377). */
const FLAGS = {
  add: ["prd", "status", "note", "details", "anyway"],
  set: ["note", "archived"],
  note: ["archived"],
  unblock: ["dry-run", "json", "tell"],
  "to-hub": ["refreeze"],
};

/** Refuses a `--flag` that `cmd` doesn't take (exit 2, with its usage lines). */
function refuseUnknownFlags(cmd, argv) {
  const bad = argv.find((a) => a.startsWith("--") && !FLAGS[cmd].includes(a.slice(2)));
  if (bad === undefined) return;
  throw new UsageError([`${cmd} takes no ${bad}; usage:`, ...usageLines(cmd)].join("\n"));
}

function main() {
  const [cmd, ...rest] = process.argv.slice(2);
  // Help goes before parseArgs, which would take `--help` for an option needing a value.
  if (cmd === undefined || HELP.includes(cmd)) return printUsage(HELP.includes(rest[0]) ? "" : rest[0]);
  if (rest.includes("--help") || rest.includes("-h")) return printUsage(cmd);
  if (FLAGS[cmd]) refuseUnknownFlags(cmd, rest);
  const { pos, opts } = parseArgs(rest);
  // On the hub every other command files the queue first, waiting for no one; a drain that
  // was skipped or stopped changes nothing for it.
  if (queueing && !SIX.has(cmd) && queueWaiting() && onHubNow() && home?.hubConfigured(config)) drainQueue();
  switch (cmd) {
    case "list":
      return list(opts);
    case "show":
      return show(ids(pos)[0]);
    case "path":
      if (onHubNow({ fetch: true })) return console.log(`the hub (${storeNameOf(config)})\n${inboxFile}`);
      return console.log(`${file}\n${inboxFile}`);
    case "inbox": {
      const [sub, ...args] = pos;
      if (sub === "to-repo" && mover) return inboxToRepo(args);
      if (STORE && store) {
        const at = {
          store: store.storeFor(STORE.repo),
          file: STORE.file,
          by: who(),
          pool: () => similarPool(read({ lenient: true }).items),
        };
        for (const line of store.storeInbox(at, sub, args, opts)) console.log(line);
        return;
      }
      if (sub === "add") return inboxAdd(args, opts);
      if (sub === "move") return inboxMove(args);
      if (sub === "edit") return inboxEdit(args, opts);
      if (sub === "remove") return inboxRemove(args);
      if (sub !== undefined)
        throw new fmt.BacklogError(`unknown inbox command "${sub}" (add, move, edit, remove)`);
      const merged = mergedInbox(true);
      const pending = merged === null ? [] : fmt.newInboxEntries(merged);
      for (const e of pending) console.log(`${e.type.padEnd(8)}  ${e.text}`);
      return console.log(
        pending.length
          ? `${pending.length} not filed yet (${toolCmd.backlog} ingest)`
          : "nothing new in the inbox",
      );
    }
    case "ingest": {
      if (PLANNING) {
        ingestToStore();
        // Its write fetched the store's inbox file.
        if (onHubNow()) checkFrozen();
        return;
      }
      pickup(`${toolCmd.backlog} ingest`); // before the lock: dev-sync takes it too
      // A store's file is read before the lock (a fetch); its lines are filed under it.
      const storeText = STORE ? projectStore().read(STORE.file) : undefined;
      if (STORE) storeFetched = true; // the guard reads that fetch's copy
      const filed = write(
        "ingest",
        (items) => {
          const list = items.map((f) => f.item.id);
          return { ids: list, text: `file ${amend.idList(list)} from the inbox` };
        },
        (b, ctx) => ingest(b, ctx.inbox, storeText),
      );
      for (const { item: it, similar } of filed) {
        console.log(`${it.id}  ${it.type.padEnd(8)}  ${it.title}`);
        for (const m of similar) console.log(`  looks like ${fmt.similarLine(m)}`);
      }
      console.log(filed.length ? `filed ${filed.length}` : "nothing new in the inbox");
      if (STORE) for (const line of settleStore()) console.log(line);
      return;
    }
    case "similar": {
      const text = pos.join(" ");
      if (!text.trim()) throw new fmt.BacklogError("usage: similar <text…>");
      const matches = fmt.similarItems(text, similarPool(read({ lenient: true }).items));
      for (const m of matches) console.log(fmt.similarLine(m));
      if (!matches.length) console.log("no look-alikes");
      return;
    }
    case "add":
    case "set":
    case "note":
    case "claim":
    case "release":
    case "done":
      // On the hub these six go through the filing queue, hub up or down.
      if (PLANNING && onHubNow()) return queueCommand([cmd, ...rest]);
      if (!PLANNING) return six(cmd, pos, opts, console.log);
      try {
        return six(cmd, pos, opts, console.log);
      } catch (e) {
        // RISA-1918: this clone hadn't fetched the switch; the write found it (on the tip, or
        // in the clone after a read fetched it) and stopped before any hub call. Queued, hub
        // up or down, so a stored write whose answer is lost is filed once.
        if (/** @type {any} */ (e)?.name === "SwitchFound") {
          movedSeen = true;
          hubTexts = null;
          return queueCommand([cmd, ...rest]);
        }
        // RISA-1900: a read inside the command found the switch with the hub down. Queued as
        // the queue path would, the hub not tried again for the quiet period.
        if (/** @type {any} */ (e)?.name !== "HubDown" || !onHubNow()) throw e;
        /** @type {NonNullable<typeof queueing>} */ (queueing).downMark(QUEUE_DIR, nowMs());
        return queueCommand([cmd, ...rest]);
      }
    case "reopen": {
      const usage = `usage: reopen ${fmt.IDS.prefix}n --why <text>`;
      if (pos.length !== 1 || !opts.why?.trim()) throw new fmt.BacklogError(usage);
      const [id] = ids(pos);
      write("reopen", about([id], "reopen"), (b, c) => {
        if (b.archived?.includes(id)) fmt.unarchive(b, c.archive(), id);
        fmt.reopen(b, id, { why: opts.why, ...ctx() });
      });
      return console.log(`reopened ${id}`);
    }
    case "hotfix-landed": {
      // RISA-1744: a landed hotfix's named in-progress items, whatever topic owns them.
      const [branch, tip] = pos;
      if (!branch || !tip || pos.length > 2)
        throw new fmt.BacklogError(`usage: ${toolCmd.backlog} hotfix-landed <branch> <tip>`);
      const named = hotfixNamed(tip);
      const some = read().items.some((it) => it.status === "in-progress" && named.has(it.id));
      const done = some
        ? write(
            "hotfix-landed",
            (list) => ({ ids: list, text: `${amend.idList(list)}: landed by ${branch}` }),
            (b) => fmt.landNamed(b, named, branch, ctx()),
          )
        : [];
      return console.log(`landed: ${done.length ? done.join(", ") : "none"}`);
    }
    case "refresh": {
      const changed = write("refresh", { ids: [], text: "refresh derived statuses" }, (b) =>
        refreshStatuses(b, !opts["no-fetch"]),
      );
      return console.log(changed.length ? changed.join("\n") : "no status changes");
    }
    case "commit":
      if (onHubNow({ fetch: true })) return console.log("nothing to commit: the backlog is on the hub");
      if (PLANNING)
        return console.log(`nothing to commit: the backlog is in the inbox store (${PLANNING.repo})`);
      write("commit", { ids: [], text: pos.join(" ") || "hand edits" }, (_b, c) => {
        c.commitHandEdits = true;
      });
      return console.log("committed");
    case "ci-file": {
      const { findings = [] } = JSON.parse(readFileSync(0, "utf8") || "{}");
      let pushed = null;
      // The project's own stale-entry check on a would-be list, on the trunk, once per list
      // (RISA-2702): the hub's second pass asks again for the same text. Its output's tail is
      // the cause the run prints (the result's refused, failed and stale).
      /** @type {Map<string, { status: number, detail: string } | null>} */ const checked = new Map();
      const check = (/** @type {string} */ text) => {
        if (!checked.has(text)) {
          const r = quarantineCheckHook(text, {
            repo: mainCheckout,
            ref: `refs/heads/${TRUNK}`,
            rel: /** @type {string} */ (QUARANTINE_REL),
          });
          checked.set(text, /** @type {NonNullable<typeof filing>} */ (filing).checkResult(r));
        }
        return checked.get(text) ?? null;
      };
      /**
       * The running topic holding an item with the quarantine list among its hot files
       * (RISA-2658): its flake gets a note, never an entry its sync would conflict on.
       * @param {import("./format.mjs").Backlog} b
       */
      const holder = (b) => {
        // A backlog with no PRD table has no running topic.
        const registry = reg.parseRegistry(b.preamble);
        const facts = registryFacts(b.items);
        // Only a running topic holds (RISA-3735): an idle row's leftover hot files hold nothing.
        const rows = (registry.format === "new" ? registry.rows : []).map((r) => ({
          topic: r.topic,
          state: reg.stateOf(r, facts),
          hot: liveHot(hotPrefixes(r.hot, hasContextClaim(r.hot) ? repoMap() : null), neverHot(config)),
        }));
        const kinds = branchKinds(config);
        return (/** @type {import("./format.mjs").Item} */ it) =>
          /** @type {NonNullable<typeof filing>} */ (filing).heldBy(
            it,
            rows,
            /** @type {string} */ (QUARANTINE_REL),
            kinds.topicOf,
          );
      };
      /** The findings applied to B and the trunk HEAD's quarantine list. @param {import("./format.mjs").Backlog} b */
      const applyCi = (b) =>
        /** @type {NonNullable<typeof filing>} */ (filing).applyFindings(
          b,
          headText(/** @type {string} */ (QUARANTINE_REL)),
          findings,
          {
            add: (f) =>
              fmt.add(b, {
                type: "bug",
                title: f.title,
                prd: f.prd,
                status: "triaged",
                note: f.note,
                ...ctx(),
              }),
            note: (it, text) => fmt.addNote(it, { text, ...ctx() }),
            hasFix: (it, commit) =>
              tryGit(
                mainCheckout,
                "merge-base",
                "--is-ancestor",
                `${it.commit}^{commit}`,
                `${commit}^{commit}`,
              ) !== null,
            check,
            held: holder(b),
          },
        );
      const out = write(
        "ci-file",
        (r) => {
          const list = r.filed.map((f) => f.id);
          return {
            ids: list,
            text: list.length ? `${amend.idList(list)}: filed from CI` : "tidy the quarantine",
          };
        },
        (b, c) => {
          refreshStatuses(b);
          if (!QUARANTINE_REL)
            throw new fmt.BacklogError("ci-file: the project config names no quarantine list");
          const r = applyCi(b);
          c.quarantine = r.quarantine;
          return r;
        },
        {
          // On the hub: the list again inside the trunk lock, on its HEAD's copy, from the
          // stored backlog (a copy: the items the first pass filed are found, not added).
          requarantine: (b) => applyCi(structuredClone(b)).quarantine,
          // Under the lock: never forced, so a diverged origin only leaves it for the next landing.
          trunk: true,
          afterCommit: (committed) => {
            if (!opts.push || !committed) return;
            pushed =
              tryGit(mainCheckout, "push", "--quiet", REMOTE, `refs/heads/${TRUNK}:refs/heads/${TRUNK}`) !==
              null;
          },
        },
      );
      return console.log(
        JSON.stringify({
          filed: out.filed,
          removed: out.removed,
          pushed,
          missed: out.missed,
          refused: out.refused,
          failed: out.failed,
          stale: out.stale,
          unchecked: out.unchecked,
          held: out.held,
        }),
      );
    }
    case "doctor":
      return doctor(!!opts.fix);
    case "to-store":
      return toStore(pos);
    case "to-hub":
      return toHub(opts);
    case "prd":
      return prd(pos, opts);
    case "plans":
      return plans(pos, opts);
    case "prefs":
      return prefs(pos, opts);
    case "memory":
      return memory(pos, opts);
    case "unblock":
      return unblock(opts);
    case "archive": {
      const wanted = pos.length ? ids(pos) : [];
      const moved = write(
        "archive",
        (items) => ({
          ids: items.map((i) => i.id),
          text: `archive ${items.length} finished item${items.length === 1 ? "" : "s"}`,
        }),
        (b, c) => archiveFinished(b, c, wanted),
      );
      return console.log(
        moved.length
          ? `archived ${moved.length} to ${ARCHIVE_NAME}: ${moved.map((i) => i.id).join(", ")}`
          : "nothing to archive",
      );
    }
    default:
      throw new fmt.BacklogError(`unknown command "${cmd}" (${toolCmd.backlog} help lists them)`);
  }
}

try {
  main();
} catch (e) {
  const hubError = e instanceof Error ? e.name : "";
  if (hubError === "NoHub" || hubError === "HubDown" || hubError === "HubOld") {
    console.error(
      hubError === "NoHub"
        ? `backlog: ${storeNameOf(config)}'s backlog is on the hub and this machine has no hub configured (hub.url in ~/.risa/machine.json)`
        : hubError === "HubDown"
          ? `backlog: the hub is down (${/** @type {Error} */ (e).message}); nothing was read or written`
          : "backlog: the hub's schema is older than this release (risa db migrate)",
    );
    process.exit(HUB_EXIT);
  }
  if (e instanceof LookAlikeStop) {
    console.error("backlog: this looks like what's already filed or in the inbox; nothing was added:");
    for (const m of e.matches) console.error(`  ${lookAlikeLine(m)}`);
    console.error(
      `Note the existing item (${toolCmd.backlog} note ${fmt.IDS.prefix}<n> …), or rerun with --anyway.`,
    );
    process.exit(3);
  }
  if (e instanceof UsageError) {
    console.error(`backlog: ${e.message}`);
    process.exit(2);
  }
  if (e instanceof fmt.BacklogError || (store && e instanceof store.StoreError)) {
    console.error(`backlog: ${e.message}`);
    process.exit(1);
  }
  if (e && typeof e === "object" && "stderr" in e && e.stderr) console.error(String(e.stderr));
  throw e;
}
