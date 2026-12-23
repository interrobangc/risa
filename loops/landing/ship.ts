#!/usr/bin/env node
// A ship (RISA-1053): one version through the project's phases, in order, each one
// of the project's hooks. The tool owns the order, the record, resuming and the
// report; the project owns the steps (its hooks know tags, package files and
// deploys; this module knows nothing of them).
//
//   PHASES                       check, ship, smoke, notify, each with its hook
//                                (shipCheck, ship, shipSmoke, shipNotify), then record,
//                                built in (no hook: recordPhase). Each hook
//                                is called with the version as its argument and
//                                RISA_SHIP_VERSION set, through hooks.ts's startHook.
//                                RISA_SHIP_AT (RISA-1453): --at's sha for every hook;
//                                without --at, once check has passed with a tip=<sha>
//                                fact (a resumed record's too), that sha for every
//                                later hook, so check and ship agree on one commit.
//   nextPhases(record, { from }) pure: { kept, run } (the results kept and the
//                                phases still to run), or { refused } for a finished
//                                record without --from, an unknown phase, or a
//                                --from past a phase that hasn't passed. --from drops
//                                that phase's result and every later one.
//   shipsDir()                   RISA_SHIPS_DIR, else the main checkout's .loops/.ships
//   readRecord / writeRecord     .ships/<version>.json: { version, startedAt,
//                                phases: [{ name, ok, at, facts, tail, skipped? }], doneAt }
//   takeLock / releaseLock       the folder's one .lock (pid and version), linked
//                                into place whole whatever the version: no two ships
//                                of a project at once. A dead pid's lock is taken over
//                                under .lock.takeover, so two takers never both win;
//                                an empty or unparsable lock is held, never dead.
//   setLockHook(dir, hookPid)    while a hook runs the lock also names it (hook=<pid>,
//                                written before the hook's command starts, cleared
//                                after): a ship killed mid-hook (SIGTERM or SIGKILL)
//                                leaves a lock no one takes over until that hook is
//                                gone too (RISA-1097). A lock with no hook= (an earlier
//                                release's) is judged by its pid alone.
//                                A rewound record (--from, or a finished one) is
//                                written before the first hook runs.
//   reportText(record, project)  pure: the report's text, finished or stopped; a
//                                finished one ends with the hooks' step= facts (stepsOf),
//                                as the command's output does
//   shipAtOf(record)             pure: the tip=<sha> fact of RECORD's passed check, or null
//   previousTag(tags, version)   pure: the highest v<x> tag below v<version>, or null
//   noticeText(name, version, items)   pure: the message a waiting project gets
//   recordPhase(version, opts)   the built-in record phase (chore-automation): with a
//                                v<version> tag, the release's hub record (releases.ts
//                                putRelease: the ids in the commit subjects since the
//                                previous tag; none: the whole history), then one message
//                                (commands/message-send.ts) to each project an item's `notify`
//                                names. Facts: release=<project>@<version> (<n> items),
//                                told=<project> (RISA-n, …). No such tag: it records
//                                nothing (release=none). A throw (a down hub, a refused
//                                send) fails the phase with its line.
//   lastShip(tags, finished, version)   pure: the version of the highest v<x> tag or finished
//                                record below VERSION (previousTag over both), or null
//   runShip(version, { dryRun, from, at, ciWait, ci, by, for })   the command; resolves to its exit code.
//                                Who starts it (self-healing-3, US 12): BY (default user)
//                                and FOR (an item id) go to ship-starter.ts starterProblem
//                                after the version and config checks and before the lock
//                                (a dry run skips it), with the facts it reads: lastShip, a
//                                breaking commit since v<last> (tag-proposal.ts
//                                breakingSince), the item (backlog and archive) and whether
//                                its id is among the subjects since v<last> (itemsBetween),
//                                each up to --at, else the record's check tip=, else HEAD
//                                (RISA-1877; an unresolvable sha refuses);
//                                a refusal exits 2. A `--by user` from a backlog-kind
//                                session (RISA_SESSION_NAME, else RISA_SESSION: `backlog`,
//                                `backlog-<stamp>`) while a coordinator is live (coordinator-live.ts
//                                coordinatorLiveIn over RISA_SESSIONS_DIR, else the main checkout's records; unreadable:
//                                none) is refused too (RISA-1779), except VERSION's ship task with the
//                                user's yes in the asks (tag-proposal.ts shipTaskYes, RISA-4560). The record keeps `by` and `for`; a
//                                coordinator's report names them and is filed a notice
//                                (`notice: true`) with `push` as a headless asker's question
//                                is ("go-between" while one is live, else "dispatcher"), so
//                                the user is told after.
//                                Where the landing line is live (land-line.ts queueLive),
//                                it is held as release/v<version> from before the first
//                                phase until the ship ends, passed or failed (line-hold.ts,
//                                RISA-4851): a landing waits its turn, since one would
//                                rewrite the main checkout the hooks run from; one already
//                                merged is let finish first, and the checkout synced
//                                (ship-settle.ts). Every hook gets the entry's id as
//                                RISA_SHIP_LINE_ID. A line that can't be taken refuses the
//                                ship; a hub too old for the line goes on without it, for
//                                the ship hook to migrate.
//                                A ship that ends tagged tells the coordinator itself
//                                (ship-end-notice.ts shipEndNotice, RISA-3394).
//                                The CI wait (RISA-1499, ship-ci-wait.ts): a hook phase
//                                failing with ciVerdict's "CI is still running on <sha>" or
//                                "no CI run on <sha>" waits for that commit's run (at most
//                                CIWAIT min, default 60; 0 off) and runs again, once per
//                                pending sha; each wait is a ci-wait=<sha> (<n> min) fact of
//                                the phase. Past the limit the phase fails with "CI on <sha>
//                                didn't finish within <n> min". CI: waitForCi's listRuns,
//                                sleep and now, injected in tests.
//
// CLI: node ship.ts <version> [--dry-run] [--from <phase>] [--at <sha>] [--ci-wait <min>] [--no-link]
// [--by user|coordinator] [--for <id>]   (prd ship;
// prd.sh sets RISA_ASKS_DIR and RISA_SHIPS_DIR). --no-link sets RISA_NO_LINK=1 for every
// hook: a project's hook that relinks the machine's `risa` (Risa's own notify) skips it. Generic pre-checks before any hook: the version
// has the config's version shape, the config sets hooks.ship, no other ship of the
// project runs, the version's record isn't finished. Each phase prints a line as it
// starts, then the hook's output; a missing optional hook prints `skipped`. Exit 0
// shipped, 1 a phase failed, 2 refused (usage, a pre-check, finished, running). One
// report (topic ship) in the asks when the ship finishes or a phase fails; --dry-run
// runs only the check phase, writes no record and files no report.
import { execFileSync, spawnSync } from "node:child_process";
import { linkSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { readBacklog } from "../../backlog/door.ts";
import { createAsk, listAsks } from "../attention/door.ts";
import { backlogIds, isVersion, loadConfigOrExit, storeNameOf, toolCmd } from "../config/config.ts";
import { startHook } from "../config/hooks.ts";
import { isMain } from "../shared/is-main.mjs";
import { QueueDown, QueueRefused, queueLive } from "./land-line.ts";
import { holdLine, hubTooOld, pidAlive } from "./line-hold.ts";
import { compareVersions } from "../shared/versions.ts";
import { itemsBetween, notices, putRelease } from "./releases.ts";
import { settle } from "./ship-settle.ts";
import { DEFAULT_CI_WAIT_MIN, ciPending, waitForCi } from "./ship-ci-wait.ts";
import { STARTERS, backlogSession, starterProblem } from "./ship-starter.ts";
import { coordinatorLiveIn } from "../sessions/coordinator-live.ts";
import { sessionsDirOf } from "../sessions/sessions.ts";
import type { HubKindOpts } from "../store/hub-kinds.ts";

/** The phases, in order, and each one's hook (null: built in, run by the runner). */
export const PHASES = Object.freeze([
  { name: "check", hook: "shipCheck" },
  { name: "ship", hook: "ship" },
  { name: "smoke", hook: "shipSmoke" },
  { name: "notify", hook: "shipNotify" },
  { name: "record", hook: null },
]);
const NAMES = PHASES.map((p) => p.name);
/** How many of a failed hook's last output lines the record and report keep. */
export const TAIL_LINES = 20;

export type PhaseResult = {
  name: string;
  ok: boolean;
  at: string;
  facts: string[];
  tail: string[];
  skipped?: boolean;
};
export type ShipRecord = {
  version: string;
  startedAt: string;
  by?: string;
  for?: string;
  phases: PhaseResult[];
  doneAt: string | null;
};

/** The phases still to run. */
export function nextPhases(
  record: ShipRecord | null | undefined,
  { from }: { from?: string } = {},
): { kept: PhaseResult[]; run: string[]; refused?: undefined } | { refused: string } {
  const done = record?.phases ?? [];
  const passed = (name: string) => done.some((p) => p.name === name && p.ok);
  if (from !== undefined) {
    const i = NAMES.indexOf(from);
    if (i < 0) return { refused: `no phase ${from} (the phases: ${NAMES.join(", ")})` };
    const missing = NAMES.slice(0, i).find((n) => !passed(n));
    if (missing) return { refused: `--from ${from}: ${missing} hasn't passed yet` };
    return { kept: done.filter((p) => NAMES.indexOf(p.name) < i), run: NAMES.slice(i) };
  }
  if (record?.doneAt)
    return {
      refused: `${record.version} is shipped (${record.doneAt}); --from <phase> runs a phase again`,
    };
  const kept: PhaseResult[] = [];
  for (const name of NAMES) {
    const p = done.find((r) => r.name === name);
    if (!p?.ok) break;
    kept.push(p);
  }
  return { kept, run: NAMES.slice(kept.length) };
}

/** The main checkout: RISA_MAIN, else git's first worktree, else the current folder. */
const mainCheckout = (env = process.env) => {
  if (env.RISA_MAIN) return env.RISA_MAIN;
  const r = spawnSync("git", ["worktree", "list", "--porcelain"], { encoding: "utf8" });
  return (r.status === 0 && /^worktree (.+)$/m.exec(r.stdout)?.[1]) || process.cwd();
};

/** The ships folder: RISA_SHIPS_DIR, else the main checkout's .loops/.ships. */
export function shipsDir(env = process.env) {
  if (env.RISA_SHIPS_DIR) return env.RISA_SHIPS_DIR;
  return join(mainCheckout(env), ".loops", ".ships");
}

const recordPath = (dir: string, version: string) => join(dir, `${version}.json`);

export function readRecord(dir: string, version: string): ShipRecord | null {
  try {
    return JSON.parse(readFileSync(recordPath(dir, version), "utf8"));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw e;
  }
}

/** Writes the record whole (a temp file renamed over it). */
export function writeRecord(dir: string, record: ShipRecord) {
  mkdirSync(dir, { recursive: true });
  const tmp = join(dir, `.tmp-${process.pid}-${Math.random().toString(36).slice(2)}`);
  writeFileSync(tmp, JSON.stringify(record, null, 2) + "\n");
  renameSync(tmp, recordPath(dir, record.version));
}

/**
 * Creates FILE with TEXT only when it doesn't exist; false when it does. The file
 * appears whole (a temp file linked into place), so a reader never sees it empty.
 */
const createExclusive = (file: string, text: string) => {
  const tmp = join(dirname(file), `.tmp-${process.pid}-${Math.random().toString(36).slice(2)}`);
  writeFileSync(tmp, text);
  try {
    linkSync(tmp, file);
    return true;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "EEXIST") return false;
    throw e;
  } finally {
    rmSync(tmp, { force: true });
  }
};

/** The lock's holder: { pid, version }, or null when there's no lock. */
const lockHolder = (file: string) => {
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw e;
  }
  const [pid, version = "?", ...rest] = text.trim().split(/\s+/);
  // An empty or unreadable lock names no holder that can be judged dead: valid is false.
  const n = Number(pid);
  const hook = Number(/^hook=(\d+)$/.exec(rest.find((w) => w.startsWith("hook=")) ?? "")?.[1] ?? 0);
  return { pid: n, version, hook, text, valid: Number.isInteger(n) && n > 0 };
};

/** Replaces the lock's text whole (a temp file renamed over it). */
const rewriteLock = (file: string, text: string) => {
  const tmp = join(dirname(file), `.tmp-${process.pid}-${Math.random().toString(36).slice(2)}`);
  writeFileSync(tmp, text);
  renameSync(tmp, file);
};

/** Takes the project's one ship lock for VERSION. */
export function takeLock(
  dir: string,
  version: string,
  pid: number = process.pid,
): { ok: true; why?: undefined } | { ok: false; why: string } {
  mkdirSync(dir, { recursive: true });
  const file = join(dir, ".lock");
  const text = `${pid} ${version}\n`;
  for (let tries = 0; tries < 2; tries++) {
    if (createExclusive(file, text)) return { ok: true };
    const holder = lockHolder(file);
    if (!holder) continue;
    if (!holder.valid) return { ok: false, why: "the ship lock names no pid (another ship may hold it)" };
    if (pidAlive(holder.pid))
      return { ok: false, why: `a ship of ${holder.version} is running (pid ${holder.pid})` };
    if (holder.hook && pidAlive(holder.hook))
      return {
        ok: false,
        why: `a hook of the ship of ${holder.version} is still running (pid ${holder.hook}; its ship, pid ${holder.pid}, is gone)`,
      };
    // A dead holder: take it over, one taker at a time, re-reading inside.
    const takeover = join(dir, ".lock.takeover");
    if (!createExclusive(takeover, text))
      return { ok: false, why: "another ship is taking over a dead ship's lock" };
    try {
      const again = lockHolder(file);
      if (again && again.text === holder.text) rmSync(file, { force: true });
    } finally {
      rmSync(takeover, { force: true });
    }
  }
  return { ok: false, why: "the ship lock is held" };
}

/**
 * Names HOOKPID in this process's lock (0 clears it); nothing when the lock isn't its.
 */
export function setLockHook(dir: string, hookPid: number, pid: number = process.pid) {
  const file = join(dir, ".lock");
  const holder = lockHolder(file);
  if (holder?.pid !== pid) return;
  rewriteLock(file, `${pid} ${holder.version}${hookPid ? ` hook=${hookPid}` : ""}\n`);
}

/** Removes the lock when it is still this process's. */
export function releaseLock(dir: string, pid: number = process.pid) {
  const file = join(dir, ".lock");
  if (lockHolder(file)?.pid === pid) rmSync(file, { force: true });
}

/** A hook's facts: its key=value lines, in order (a key may repeat). */
const factLines = (out: string) => out.split("\n").filter((l) => /^[A-Za-z][\w.-]*=/.test(l));

/** A step a hook leaves the user (RISA-1316): its `step=` facts end the report and the output. */
const STEP = "step=";

/** The steps in RECORD's phases, in order. */
export const stepsOf = (record: ShipRecord) =>
  record.phases.flatMap((p) => p.facts.filter((f) => f.startsWith(STEP)).map((f) => f.slice(STEP.length)));

/** The report's text; PROJECT: the project's name and the tool's command. */
export function reportText(record: ShipRecord, { name, cmd }: { name: string; cmd: string }) {
  const hookOf = (n: string) => PHASES.find((p) => p.name === n)?.hook;
  const line = (p: PhaseResult) => {
    if (p.skipped) return `- ${p.name}: skipped (no hooks.${hookOf(p.name)})`;
    const kept = p.facts.filter((f) => !f.startsWith(STEP));
    const facts = kept.length ? `: ${kept.join(", ")}` : "";
    return `- ${p.name}: ${p.ok ? "ok" : "failed"}${facts}`;
  };
  const coordinator = record.by === "coordinator";
  const starter = coordinator
    ? [`Started by the coordinator for ${record.for ?? "?"}, an urgent fix: a patch.`]
    : [];
  if (record.doneAt) {
    const skipped = record.phases.filter((p) => p.skipped).map((p) => p.name);
    return [
      `${name} ${record.version} shipped.`,
      ...starter,
      ...record.phases.map(line),
      ...(skipped.length ? [`Skipped: ${skipped.join(", ")}.`] : []),
      ...stepsOf(record),
    ].join("\n");
  }
  const failed = record.phases.find((p) => !p.ok);
  const passed = record.phases.filter((p) => p.ok);
  return [
    `${name} ${record.version}: the ship stopped at ${failed?.name ?? "?"}.`,
    ...starter,
    ...passed.map(line),
    ...(failed ? [line(failed)] : []),
    ...(failed?.tail.length ? [`${failed.name}'s last lines:`, ...failed.tail.map((l) => `  ${l}`)] : []),
    `Resume: ${cmd} ship ${record.version}${coordinator ? ` --by coordinator --for ${record.for ?? "<id>"}` : ""}`,
  ].join("\n");
}

/** The tip=<sha> fact of PHASES' passed check, or null (RISA-1453). */
export const shipAtOf = (phases: PhaseResult[]) => {
  const check = phases.find((p) => p.name === "check" && p.ok && !p.skipped);
  const tip = check?.facts
    .findLast((f) => f.startsWith("tip="))
    ?.slice("tip=".length)
    .trim();
  return tip || null;
};

const nowIso = () => new Date().toISOString();
const say = (s: string) => process.stdout.write(`${s}\n`);
const warn = (s: string) => process.stderr.write(`${s}\n`);

/** The highest v<x> tag below v<VERSION> (by compareVersions), or null when there is none. */
export function previousTag(tags: string[], version: string) {
  let found: string | null = null;
  for (const tag of tags) {
    const v = /^v(\d+\.\d+\.\d+)$/.exec(tag.trim())?.[1];
    if (!v || compareVersions(v, version) >= 0) continue;
    if (!found || compareVersions(found.slice(1), v) < 0) found = `v${v}`;
  }
  return found;
}

/** The version of the highest v<x> tag or finished record below VERSION, or null; FINISHED: the finished records' versions. */
export const lastShip = (tags: string[], finished: string[], version: string) =>
  previousTag([...tags, ...finished.map((v) => `v${v}`)], version)?.slice(1) ?? null;

/** The versions of DIR's finished records. */
const finishedVersions = (dir: string): string[] => {
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch (e) {
    // A missing ships folder is a project with no ship yet.
    if ((e as NodeJS.ErrnoException).code !== "ENOENT")
      warn(`ship: ships folder unread: ${e instanceof Error ? e.message : String(e)}`);
    return [];
  }
  return names.flatMap((f) => {
    const v = /^(\d+\.\d+\.\d+)\.json$/.exec(f)?.[1];
    if (!v) return [];
    try {
      return readRecord(dir, v)?.doneAt ? [v] : [];
    } catch (e) {
      warn(`ship: ship record ${f} unread: ${e instanceof Error ? e.message : String(e)}`);
      return [];
    }
  });
};

/**
 * The message a project waiting on ITEMS gets: "<name> v<version> carries RISA-n (<title>), …,
 * which you wait on or reported".
 */
export const noticeText = (name: string, version: string, items: { id: string; title?: string }[]) =>
  `${name} v${version} carries ${items.map((i) => (i.title ? `${i.id} (${i.title})` : i.id)).join(", ")}, which you wait on or reported`;

/** The default git: ARGS run in the current folder, stdout returned. */
const runGit = (args: string[]) =>
  execFileSync("git", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });

/** The project's backlog items, the archive's too (a release may carry an item already archived). */
async function backlogItems(
  config: Record<string, any>,
  main: string,
): Promise<
  {
    id: string;
    title: string;
    prd?: string;
    status?: string;
    notes?: string;
    notify?: string;
    archived?: boolean;
  }[]
> {
  const read = readBacklog(config, main, { archived: true });
  return [...read.items(), ...read.archivedItems().map((i) => ({ ...i, archived: true }))];
}

/**
 * Why BY may not start VERSION's ship (ship-starter.ts starterProblem), or null: the facts
 * from git in the current folder, the ships folder DIR and the backlog. A starter it
 * doesn't know is refused before any of them is read. The coordinator's range ends at AT
 * (--at's sha), else the resumed record's check tip=, else HEAD (RISA-1877); a sha git
 * can't resolve is refused, naming it.
 */
async function starterCheck(
  version: string,
  {
    by,
    forId,
    at,
    config,
    dir,
    asks,
    git = runGit,
  }: {
    by: string;
    forId?: string;
    at?: string;
    config: Record<string, any>;
    dir: string;
    /** the asks folder, read for the ship task's recorded yes */
    asks?: string;
    git?: (args: string[]) => string;
  },
) {
  if (by === "user") {
    // RISA-1779: only a backlog-kind session reads the records, so a user's shell reads none.
    const session = process.env.RISA_SESSION_NAME || process.env.RISA_SESSION || null;
    const records = process.env.RISA_SESSIONS_DIR || sessionsDirOf(mainCheckout());
    const coordinatorLive = backlogSession(session) && coordinatorLiveIn(records);
    // The ship task the user's tag yes opened ships (RISA-4560): the asks are read for it alone.
    let yes = false;
    if (coordinatorLive && asks) {
      const { shipTaskYes } = await import("./tag-proposal.ts");
      try {
        yes = shipTaskYes(session, version, listAsks(asks, { all: true }));
      } catch (e) {
        console.error(`ship: the asks couldn't be read for the user's yes: ${(e as Error).message}`);
      }
    }
    return starterProblem({ by, version, session, coordinatorLive, shipTaskYes: yes });
  }
  if (!STARTERS.includes(by)) return starterProblem({ by, version });
  const record = readRecord(dir, version);
  const pin = at ?? shipAtOf(record?.phases ?? []) ?? "HEAD";
  const tags = git(["tag", "--list", "v*"]).split("\n").filter(Boolean);
  const last = lastShip(tags, finishedVersions(dir), version);
  const tagged = last !== null && tags.includes(`v${last}`);
  const ids = backlogIds(config);
  const id = forId ? ids.normalize(forId) : null;
  let breaking = false;
  let inRange = true;
  if (tagged) {
    try {
      git(["rev-parse", "--verify", "--quiet", `${pin}^{commit}`]);
    } catch {
      return `${at ? "--at" : "the record's check tip"} ${pin}: git can't resolve it to a commit here`;
    }
    const { breakingSince } = await import("./tag-proposal.ts");
    const messages = git(["log", "--format=%B%x00", `v${last}..${pin}`, "--"]).split("\0");
    breaking = breakingSince(messages.map((m) => m.replace(/^\n+/, "")));
    inRange = id !== null && itemsBetween(`v${last}`, pin, { git, ids }).includes(id);
  }
  const items = id ? await backlogItems(config, mainCheckout()) : [];
  const item = id ? (items.find((i) => ids.normalize(i.id) === id) ?? null) : null;
  return starterProblem({ by, version, last, for: id, item, inRange, breaking, record });
}

/**
 * A coordinator's report's `push`, as `risa ask` sets it for a headless asker: "go-between"
 * while one is live (coordinator-live.ts goBetweenLive over the asks folder's sessions, each read by
 * sessions.ts recordLive), else "dispatcher". LIVE (recordLive's probe and daemon) is for tests.
 */
export async function headlessPush(
  asks: string,
  live: Pick<
    NonNullable<Parameters<typeof import("../sessions/sessions.ts").recordLive>[1]>,
    "probe" | "daemon"
  > = {},
): Promise<"go-between" | "dispatcher"> {
  const { goBetweenLive } = await import("../sessions/coordinator-live.ts");
  const { factsPaths } = await import("../sessions/facts-paths.ts");
  const { readRecords, recordLive } = await import("../sessions/sessions.ts");
  const now = Date.now();
  let sessions: { name: string; kind?: string; live: boolean }[] = [];
  try {
    sessions = readRecords(factsPaths(asks).sessionsDir).map(
      ({ name, record }: { name: string; record: any }) => ({
        name,
        kind: record.kind,
        live: recordLive(record, { ...live, now }),
      }),
    );
  } catch {
    // fallback: an unreadable sessions folder counts as no sessions
  }
  return goBetweenLive({ sessions }) ? "go-between" : "dispatcher";
}

/**
 * The built-in record phase: the release's hub record, then each waiting project told.
 * Every fact is printed as it is made. GIT, ITEMS, SEND, IDS and HUB (putRelease's hub
 * options) are injected in tests.
 */
export async function recordPhase(
  version: string,
  {
    project,
    main,
    git = runGit,
    items,
    send,
    ids,
    hub = {},
    print = say,
  }: {
    project: string;
    main: string;
    git?: (args: string[]) => string;
    items: () =>
      | Promise<{ id: string; title?: string; notify?: string }[]>
      | { id: string; title?: string; notify?: string }[];
    send?: (args: { main: string; project: string; text: string; session?: string | null }) => string;
    ids?: any;
    hub?: HubKindOpts;
    print?: (line: string) => void;
  },
): Promise<PhaseResult> {
  const facts: string[] = [];
  const fact = (f: string) => (facts.push(f), print(f));
  const result = (ok = true, tail: string[] = []) => ({
    name: "record",
    ok,
    at: nowIso(),
    facts,
    tail,
  });
  try {
    const tag = `v${version}`;
    const tags = git(["tag", "--list", "v*"]).split("\n").filter(Boolean);
    if (!tags.includes(tag)) {
      fact(`release=none (no tag ${tag})`);
      return result();
    }
    const commit = git(["rev-parse", `${tag}^{commit}`]).trim();
    const carried = itemsBetween(previousTag(tags, version), tag, { git, ...(ids ? { ids } : {}) });
    const release = { project, version, commit, items: carried };
    putRelease({ ...release, ...hub });
    fact(`release=${project}@${version} (${carried.length} ${carried.length === 1 ? "item" : "items"})`);
    const all = await items();
    const tell = notices(release, all);
    if (!tell.length) return result();
    const sendTo = send ?? (await import("../commands/message-send.ts")).send;
    for (const n of tell) {
      const named = n.ids.map((id) => all.find((i) => i.id === id) ?? { id });
      sendTo({ main, project: n.project, text: noticeText(project, version, named), session: "ship" });
      fact(`told=${n.project} (${n.ids.join(", ")})`);
    }
    return result();
  } catch (e) {
    const why = `record: ${(e as Error).message}`;
    warn(why);
    return result(false, [...facts, why]);
  }
}

/**
 * Runs one phase's hook and prints it; its result. The lock in DIR names the hook
 * while it runs. LINE: the ship's entry in the landing line, when it holds one.
 */
async function runPhase(
  phase: { name: string; hook: string },
  version: string,
  config: Record<string, any>,
  dir: string,
  at: string | null = null,
  line: number | null = null,
): Promise<PhaseResult> {
  say(`ship ${version}: ${phase.name} (hooks.${phase.hook})`);
  if (!config.hooks?.[phase.hook]) {
    say(`${phase.name}: skipped`);
    return { name: phase.name, ok: true, skipped: true, at: nowIso(), facts: [], tail: [] };
  }
  const r = await startHook(phase.hook, [version], {
    env: {
      ...process.env,
      RISA_SHIP_VERSION: version,
      ...(at ? { RISA_SHIP_AT: at } : {}),
      ...(line ? { RISA_SHIP_LINE_ID: String(line) } : {}),
    },
    onStart: (pid) => setLockHook(dir, pid),
  });
  setLockHook(dir, 0);
  if (r.out) say(r.out);
  if (r.err) warn(r.err);
  const all = [r.out, r.err].filter(Boolean).join("\n");
  return {
    name: phase.name,
    ok: r.ok,
    at: nowIso(),
    facts: factLines(r.out),
    tail: r.ok ? [] : all.split("\n").filter(Boolean).slice(-TAIL_LINES),
  };
}

/** The record phase as the command runs it: its line, then recordPhase over this project. */
async function runRecord(version: string, config: Record<string, any>) {
  say(`ship ${version}: record (built in)`);
  const main = mainCheckout();
  return recordPhase(version, { project: config.name, main, items: () => backlogItems(config, main) });
}

/**
 * RUN (one phase's run) until it passes or fails for a reason other than CI pending on
 * a commit: each pending sha is waited for once (waitForCi), then RUN runs again. The
 * last result, with a ci-wait= fact per wait; a wait past LIMITMIN fails it.
 */
export async function withCiWait(
  run: () => Promise<PhaseResult>,
  { limitMin, ci = {} }: { limitMin: number; ci?: Partial<Parameters<typeof waitForCi>[1]> },
): Promise<PhaseResult> {
  const waits: string[] = [];
  const waited = new Set();
  for (;;) {
    const result = await run();
    const sha = result.ok || !limitMin ? null : ciPending(result.tail.join("\n"));
    if (!sha || waited.has(sha)) return { ...result, facts: [...waits, ...result.facts] };
    waited.add(sha);
    const w = await waitForCi(sha, { ...ci, limitMin });
    waits.push(`ci-wait=${sha} (${w.minutes} min)`);
    if (w.step === "give-up") {
      const why = `CI on ${sha} didn't finish within ${limitMin} min`;
      warn(why);
      return {
        ...result,
        facts: [...waits, ...result.facts],
        tail: [...result.tail, why].slice(-TAIL_LINES),
      };
    }
  }
}

/**
 * The command: resolves to its exit code (0 shipped, 1 a phase failed, 2 refused). AT: --at's
 * sha, RISA_SHIP_AT for every hook; CIWAIT: the CI wait's limit in minutes (0 off); CI: the
 * wait's listRuns, sleep and now; BY: who starts it (user, coordinator); FOR: its urgent item
 */
export async function runShip(
  version: string,
  {
    dryRun = false,
    from,
    at,
    ciWait = DEFAULT_CI_WAIT_MIN,
    ci,
    by = "user",
    for: forId,
  }: {
    dryRun?: boolean;
    from?: string;
    at?: string;
    ciWait?: number;
    ci?: Partial<Parameters<typeof waitForCi>[1]>;
    by?: string;
    for?: string;
  } = {},
) {
  const refuse = (why: string) => (warn(`ship: ${why}`), 2);
  if (!isVersion(version)) return refuse(`${version} isn't a version (1.2.3)`);
  const { config } = loadConfigOrExit("ship") as NonNullable<ReturnType<typeof loadConfigOrExit>>;
  if (!config.hooks?.ship) return refuse("the config sets no hooks.ship: this project has no ship steps");
  const asks = process.env.RISA_ASKS_DIR;
  if (!dryRun && !asks) return refuse(`RISA_ASKS_DIR isn't set (run this through ${toolCmd.prd})`);
  const dir = shipsDir();
  if (!dryRun) {
    const why = await starterCheck(version, {
      by,
      ...(forId ? { forId } : {}),
      ...(at ? { at } : {}),
      config,
      dir,
      ...(asks ? { asks } : {}),
    });
    if (why) return refuse(why);
  }
  const lock = takeLock(dir, version);
  if (!lock.ok) return refuse(`${lock.why}; one ship of ${config.name} at a time`);
  let line: Awaited<ReturnType<typeof holdLine>> | null = null;
  try {
    const record = readRecord(dir, version);
    if (dryRun) {
      if (record?.doneAt && from === undefined) return refuse(nextPhases(record).refused ?? "");
      const r = await runPhase({ name: "check", hook: "shipCheck" }, version, config, dir, at ?? null);
      say(
        r.ok
          ? `ship ${version}: the checks pass (a dry run: nothing shipped)`
          : `ship ${version}: check failed`,
      );
      return r.ok ? 0 : 1;
    }
    const next = nextPhases(record, { from });
    if ("refused" in next) return refuse(next.refused!);
    if (queueLive({ config }))
      try {
        line = await holdLine({
          project: storeNameOf(config),
          branch: `release/v${version}`,
          ship: { dir, version },
          settled: () =>
            settle({ config, project: storeNameOf(config), main: mainCheckout(), log: say, warn }),
          log: say,
          warn,
        });
      } catch (e) {
        if (!(e instanceof QueueDown || e instanceof QueueRefused)) throw e;
        if (!hubTooOld(e)) return refuse(`the landing line can't be taken, so nothing ran: ${e.message}`);
        warn(`ship: the landing line isn't held, the hub is too old for it: ${e.message}`);
      }
    const rec: ShipRecord = {
      version,
      startedAt: record?.startedAt ?? nowIso(),
      by,
      ...(forId ? { for: backlogIds(config).normalize(forId) } : {}),
      phases: [...next.kept],
      doneAt: null,
    };
    // A --from or a finished record rewinds it: write that first, so a ship killed
    // in the first hook leaves a record a plain re-run resumes at that phase.
    if (record && JSON.stringify(record) !== JSON.stringify(rec)) writeRecord(dir, rec);
    const project = { name: config.name, cmd: toolCmd.prd };
    const push = by === "coordinator" ? await headlessPush(asks) : null;
    for (const name of next.run) {
      const phase = PHASES.find((p) => p.name === name) as { name: string; hook: string | null };
      const hook = phase.hook;
      await line?.again();
      const result = hook
        ? await withCiWait(
            () =>
              runPhase({ name, hook }, version, config, dir, at ?? shipAtOf(rec.phases), line?.id() ?? null),
            { limitMin: ciWait, ...(ci ? { ci } : {}) },
          )
        : await runRecord(version, config);
      rec.phases.push(result);
      if (!result.ok) {
        writeRecord(dir, rec);
        const ask = createAsk(asks, {
          kind: "report",
          topic: "ship",
          session: "ship",
          text: reportText(rec, project),
          ...(push ? { push, notice: true } : {}),
        });
        say(`ship ${version}: ${name} failed; resume with ${toolCmd.prd} ship ${version} (report ${ask.id})`);
        return 1;
      }
      if (name === NAMES.at(-1)) rec.doneAt = nowIso();
      writeRecord(dir, rec);
    }
    const ask = createAsk(asks, {
      kind: "report",
      topic: "ship",
      session: "ship",
      text: reportText(rec, project),
      ...(push ? { push, notice: true } : {}),
    });
    const { shipEndNotice } = await import("./ship-end-notice.ts");
    shipEndNotice(version, { main: mainCheckout(), project: storeNameOf(config), say, warn });
    say(`ship ${version}: shipped (report ${ask.id})`);
    for (const step of stepsOf(rec)) say(step);
    return 0;
  } finally {
    await line?.end();
    releaseLock(dir);
  }
}

const USAGE =
  "usage: ship <version> [--dry-run] [--from <phase>] [--at <sha>] [--ci-wait <min>] [--no-link] [--by user|coordinator] [--for <id>]";

if (isMain(import.meta.url)) {
  const args = process.argv.slice(2);
  let version: string | undefined;
  let from: string | undefined;
  let at: string | undefined;
  let by = "user";
  let forId: string | undefined;
  let dryRun = false;
  let ciWait = DEFAULT_CI_WAIT_MIN;
  let bad = "";
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "--dry-run") dryRun = true;
    else if (a === "--no-link") process.env.RISA_NO_LINK = "1";
    else if (a === "--from") {
      from = args[++i];
      if (!from) bad = "--from needs a phase";
    } else if (a === "--at") {
      at = args[++i];
      if (!at || at.startsWith("-")) bad = "--at needs a sha";
    } else if (a === "--by") {
      const w = args[++i];
      if (!w || w.startsWith("-")) bad = "--by needs a starter (user or coordinator)";
      else by = w;
    } else if (a === "--for") {
      forId = args[++i];
      if (!forId || forId.startsWith("-")) bad = "--for needs an item id";
    } else if (a === "--ci-wait") {
      const n = args[++i];
      if (!n || !/^\d+$/.test(n)) bad = "--ci-wait needs minutes (0 turns the wait off)";
      else ciWait = Number(n);
    } else if (a.startsWith("-")) bad = `unknown flag ${a}`;
    else if (version === undefined) version = a;
    else bad = `one version only, not ${a} too`;
  }
  if (!bad && version === undefined) bad = "which version?";
  if (bad) {
    warn(`ship: ${bad}\n${USAGE}`);
    process.exit(2);
  }
  process.exit(
    await runShip(version as string, {
      dryRun,
      from,
      at,
      ciWait,
      by,
      ...(forId ? { for: forId } : {}),
    }),
  );
}
