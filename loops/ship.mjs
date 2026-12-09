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
//                                RISA_SHIP_VERSION set, through hooks.mjs's startHook.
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
//                                v<version> tag, the release's hub record (landing/releases.ts
//                                putRelease: the ids in the commit subjects since the
//                                previous tag; none: the whole history), then one message
//                                (message.mjs send) to each project an item's `notify`
//                                names. Facts: release=<project>@<version> (<n> items),
//                                told=<project> (RISA-n, …). No such tag: it records
//                                nothing (release=none). A throw (a down hub, a refused
//                                send) fails the phase with its line.
//   lastShip(tags, finished, version)   pure: the version of the highest v<x> tag or finished
//                                record below VERSION (previousTag over both), or null
//   runShip(version, { dryRun, from, at, ciWait, ci, by, for })   the command; resolves to its exit code.
//                                Who starts it (self-healing-3, US 12): BY (default user)
//                                and FOR (an item id) go to ship-starter.mjs starterProblem
//                                after the version and config checks and before the lock
//                                (a dry run skips it), with the facts it reads: lastShip, a
//                                breaking commit since v<last> (landing/tag-proposal.ts
//                                breakingSince), the item (backlog and archive) and whether
//                                its id is among the subjects since v<last> (itemsBetween);
//                                a refusal exits 2. The record keeps `by` and `for`; a
//                                coordinator's report names them and is filed a notice
//                                (`notice: true`) with `push` as a headless asker's question
//                                is ("go-between" while one is live, else "dispatcher"), so
//                                the user is told after.
//                                The CI wait (RISA-1499, landing/ship-ci-wait.ts): a hook phase
//                                failing with ciVerdict's "CI is still running on <sha>" or
//                                "no CI run on <sha>" waits for that commit's run (at most
//                                CIWAIT min, default 60; 0 off) and runs again, once per
//                                pending sha; each wait is a ci-wait=<sha> (<n> min) fact of
//                                the phase. Past the limit the phase fails with "CI on <sha>
//                                didn't finish within <n> min". CI: waitForCi's listRuns,
//                                sleep and now, injected in tests.
//
// CLI: node ship.mjs <version> [--dry-run] [--from <phase>] [--at <sha>] [--ci-wait <min>] [--no-link]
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
import { archiveText, backlogText } from "../backlog/backlog-home.mjs";
import { createAsk } from "./asks.mjs";
import { backlogIds, isVersion, loadConfigOrExit, toolCmd } from "./config.mjs";
import { startHook } from "./hooks.mjs";
import { isMain } from "./is-main.mjs";
import { compareVersions } from "./link-check.mjs";
import { itemsBetween, notices, putRelease } from "./landing/releases.ts";
import { DEFAULT_CI_WAIT_MIN, ciPending, waitForCi } from "./landing/ship-ci-wait.ts";
import { STARTERS, starterProblem } from "./ship-starter.mjs";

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

/**
 * @typedef {{ name: string, ok: boolean, at: string, facts: string[], tail: string[], skipped?: boolean }} PhaseResult
 * @typedef {{ version: string, startedAt: string, by?: string, for?: string, phases: PhaseResult[],
 *   doneAt: string | null }} ShipRecord
 */

/**
 * The phases still to run.
 * @param {ShipRecord | null | undefined} record
 * @param {{ from?: string }} [opts]
 * @returns {{ kept: PhaseResult[], run: string[] } | { refused: string }}
 */
export function nextPhases(record, { from } = {}) {
  const done = record?.phases ?? [];
  const passed = (/** @type {string} */ name) => done.some((p) => p.name === name && p.ok);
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
  /** @type {PhaseResult[]} */
  const kept = [];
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

const recordPath = (/** @type {string} */ dir, /** @type {string} */ version) => join(dir, `${version}.json`);

/** @returns {ShipRecord | null} */
export function readRecord(/** @type {string} */ dir, /** @type {string} */ version) {
  try {
    return JSON.parse(readFileSync(recordPath(dir, version), "utf8"));
  } catch (e) {
    if (/** @type {NodeJS.ErrnoException} */ (e).code === "ENOENT") return null;
    throw e;
  }
}

/** Writes the record whole (a temp file renamed over it). */
export function writeRecord(/** @type {string} */ dir, /** @type {ShipRecord} */ record) {
  mkdirSync(dir, { recursive: true });
  const tmp = join(dir, `.tmp-${process.pid}-${Math.random().toString(36).slice(2)}`);
  writeFileSync(tmp, JSON.stringify(record, null, 2) + "\n");
  renameSync(tmp, recordPath(dir, record.version));
}

const pidAlive = (/** @type {number} */ pid) => {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return /** @type {NodeJS.ErrnoException} */ (e).code === "EPERM";
  }
};

/**
 * Creates FILE with TEXT only when it doesn't exist; false when it does. The file
 * appears whole (a temp file linked into place), so a reader never sees it empty.
 */
const createExclusive = (/** @type {string} */ file, /** @type {string} */ text) => {
  const tmp = join(dirname(file), `.tmp-${process.pid}-${Math.random().toString(36).slice(2)}`);
  writeFileSync(tmp, text);
  try {
    linkSync(tmp, file);
    return true;
  } catch (e) {
    if (/** @type {NodeJS.ErrnoException} */ (e).code === "EEXIST") return false;
    throw e;
  } finally {
    rmSync(tmp, { force: true });
  }
};

/** The lock's holder: { pid, version }, or null when there's no lock. */
const lockHolder = (/** @type {string} */ file) => {
  let text;
  try {
    text = readFileSync(file, "utf8");
  } catch (e) {
    if (/** @type {NodeJS.ErrnoException} */ (e).code === "ENOENT") return null;
    throw e;
  }
  const [pid, version = "?", ...rest] = text.trim().split(/\s+/);
  // An empty or unreadable lock names no holder that can be judged dead: valid is false.
  const n = Number(pid);
  const hook = Number(/^hook=(\d+)$/.exec(rest.find((w) => w.startsWith("hook=")) ?? "")?.[1] ?? 0);
  return { pid: n, version, hook, text, valid: Number.isInteger(n) && n > 0 };
};

/** Replaces the lock's text whole (a temp file renamed over it). */
const rewriteLock = (/** @type {string} */ file, /** @type {string} */ text) => {
  const tmp = join(dirname(file), `.tmp-${process.pid}-${Math.random().toString(36).slice(2)}`);
  writeFileSync(tmp, text);
  renameSync(tmp, file);
};

/**
 * Takes the project's one ship lock for VERSION.
 * @returns {{ ok: true } | { ok: false, why: string }}
 */
export function takeLock(/** @type {string} */ dir, /** @type {string} */ version, pid = process.pid) {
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
export function setLockHook(/** @type {string} */ dir, /** @type {number} */ hookPid, pid = process.pid) {
  const file = join(dir, ".lock");
  const holder = lockHolder(file);
  if (holder?.pid !== pid) return;
  rewriteLock(file, `${pid} ${holder.version}${hookPid ? ` hook=${hookPid}` : ""}\n`);
}

/** Removes the lock when it is still this process's. */
export function releaseLock(/** @type {string} */ dir, pid = process.pid) {
  const file = join(dir, ".lock");
  if (lockHolder(file)?.pid === pid) rmSync(file, { force: true });
}

/** A hook's facts: its key=value lines, in order (a key may repeat). */
const factLines = (/** @type {string} */ out) => out.split("\n").filter((l) => /^[A-Za-z][\w.-]*=/.test(l));

/** A step a hook leaves the user (RISA-1316): its `step=` facts end the report and the output. */
const STEP = "step=";

/** The steps in RECORD's phases, in order. @param {ShipRecord} record */
export const stepsOf = (record) =>
  record.phases.flatMap((p) => p.facts.filter((f) => f.startsWith(STEP)).map((f) => f.slice(STEP.length)));

/**
 * The report's text.
 * @param {ShipRecord} record
 * @param {{ name: string, cmd: string }} project the project's name and the tool's command
 */
export function reportText(record, { name, cmd }) {
  const hookOf = (/** @type {string} */ n) => PHASES.find((p) => p.name === n)?.hook;
  const line = (/** @type {PhaseResult} */ p) => {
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

/** The tip=<sha> fact of PHASES' passed check, or null (RISA-1453). @param {PhaseResult[]} phases */
export const shipAtOf = (phases) => {
  const check = phases.find((p) => p.name === "check" && p.ok && !p.skipped);
  const tip = check?.facts
    .findLast((f) => f.startsWith("tip="))
    ?.slice("tip=".length)
    .trim();
  return tip || null;
};

const nowIso = () => new Date().toISOString();
const say = (/** @type {string} */ s) => process.stdout.write(`${s}\n`);
const warn = (/** @type {string} */ s) => process.stderr.write(`${s}\n`);

/**
 * The highest v<x> tag below v<VERSION> (by compareVersions), or null when there is none.
 * @param {string[]} tags
 * @param {string} version
 */
export function previousTag(tags, version) {
  /** @type {string | null} */
  let found = null;
  for (const tag of tags) {
    const v = /^v(\d+\.\d+\.\d+)$/.exec(tag.trim())?.[1];
    if (!v || compareVersions(v, version) >= 0) continue;
    if (!found || compareVersions(found.slice(1), v) < 0) found = `v${v}`;
  }
  return found;
}

/**
 * The version of the highest v<x> tag or finished record below VERSION, or null.
 * @param {string[]} tags @param {string[]} finished the finished records' versions @param {string} version
 */
export const lastShip = (tags, finished, version) =>
  previousTag([...tags, ...finished.map((v) => `v${v}`)], version)?.slice(1) ?? null;

/** The versions of DIR's finished records. @param {string} dir @returns {string[]} */
const finishedVersions = (dir) => {
  let names;
  try {
    names = readdirSync(dir);
  } catch {
    return [];
  }
  return names.flatMap((f) => {
    const v = /^(\d+\.\d+\.\d+)\.json$/.exec(f)?.[1];
    if (!v) return [];
    try {
      return readRecord(dir, v)?.doneAt ? [v] : [];
    } catch {
      return [];
    }
  });
};

/**
 * The message a project waiting on ITEMS gets: "<name> v<version> carries RISA-n (<title>), …,
 * which you wait on or reported".
 * @param {string} name @param {string} version @param {{ id: string, title?: string }[]} items
 */
export const noticeText = (name, version, items) =>
  `${name} v${version} carries ${items.map((i) => (i.title ? `${i.id} (${i.title})` : i.id)).join(", ")}, which you wait on or reported`;

/** The default git: ARGS run in the current folder, stdout returned. @param {string[]} args */
const runGit = (args) => execFileSync("git", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });

/**
 * The project's backlog items, the archive's too (a release may carry an item already archived).
 * @param {Record<string, any>} config @param {string} main
 * @returns {Promise<{ id: string, title: string, prd?: string, status?: string, notes?: string,
 *   notify?: string, archived?: boolean }[]>}
 */
async function backlogItems(config, main) {
  const fmt = await import("../backlog/format.mjs");
  const read = (/** @type {string | null} */ t) => (t === null ? [] : fmt.parse(t, { lenient: true }).items);
  return [
    ...read(backlogText(config, main)),
    ...read(archiveText(config, main)).map((i) => ({ ...i, archived: true })),
  ];
}

/**
 * Why BY may not start VERSION's ship (ship-starter.mjs starterProblem), or null: the facts
 * from git in the current folder, the ships folder DIR and the backlog. A starter it
 * doesn't know is refused before any of them is read.
 * @param {string} version
 * @param {{ by: string, forId?: string, config: Record<string, any>, dir: string,
 *   git?: (args: string[]) => string }} opts
 */
async function starterCheck(version, { by, forId, config, dir, git = runGit }) {
  if (by === "user" || !STARTERS.includes(by)) return starterProblem({ by, version });
  const record = readRecord(dir, version);
  const tags = git(["tag", "--list", "v*"]).split("\n").filter(Boolean);
  const last = lastShip(tags, finishedVersions(dir), version);
  const tagged = last !== null && tags.includes(`v${last}`);
  const ids = backlogIds(config);
  const id = forId ? ids.normalize(forId) : null;
  let breaking = false;
  let inRange = true;
  if (tagged) {
    const { breakingSince } = await import("./landing/tag-proposal.ts");
    const messages = git(["log", "--format=%B%x00", `v${last}..HEAD`, "--"]).split("\0");
    breaking = breakingSince(messages.map((m) => m.replace(/^\n+/, "")));
    inRange = id !== null && itemsBetween(`v${last}`, "HEAD", { git, ids }).includes(id);
  }
  const items = id ? await backlogItems(config, mainCheckout()) : [];
  const item = id ? (items.find((i) => ids.normalize(i.id) === id) ?? null) : null;
  return starterProblem({ by, version, last, for: id, item, inRange, breaking, record });
}

/**
 * A coordinator's report's `push`, as `risa ask` sets it for a headless asker: "go-between"
 * while one is live (asks.mjs goBetweenLive over the asks folder's sessions), else "dispatcher".
 * @param {string} asks
 * @returns {Promise<"go-between" | "dispatcher">}
 */
async function headlessPush(asks) {
  const { factsPaths, goBetweenLive } = await import("./asks.mjs");
  const { isLive, processOf, readRecords } = await import("./sessions.mjs");
  const now = Date.now();
  let sessions = [];
  try {
    sessions = readRecords(factsPaths(asks).sessionsDir).map(({ name, record }) => ({
      name,
      kind: record.kind,
      live: isLive(record, record.ended || !record.pid ? null : processOf(record.pid, now), now),
    }));
  } catch {
    /* an unreadable sessions folder: no sessions */
  }
  return goBetweenLive({ sessions }) ? "go-between" : "dispatcher";
}

/**
 * The built-in record phase: the release's hub record, then each waiting project told.
 * Every fact is printed as it is made. GIT, ITEMS, SEND, IDS and HUB (putRelease's hub
 * options) are injected in tests.
 * @param {string} version
 * @param {{ project: string, main: string, git?: (args: string[]) => string,
 *   items: () => Promise<{ id: string, title?: string, notify?: string }[]> | { id: string, title?: string, notify?: string }[],
 *   send?: (args: { main: string, project: string, text: string, session?: string | null }) => string,
 *   ids?: any, hub?: import("./store/hub-kinds.ts").HubKindOpts, print?: (line: string) => void }} opts
 * @returns {Promise<PhaseResult>}
 */
export async function recordPhase(
  version,
  { project, main, git = runGit, items, send, ids, hub = {}, print = say },
) {
  /** @type {string[]} */
  const facts = [];
  const fact = (/** @type {string} */ f) => (facts.push(f), print(f));
  const result = (ok = true, tail = /** @type {string[]} */ ([])) => ({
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
    const sendTo = send ?? (await import("./message.mjs")).send;
    for (const n of tell) {
      const named = n.ids.map((id) => all.find((i) => i.id === id) ?? { id });
      sendTo({ main, project: n.project, text: noticeText(project, version, named), session: "ship" });
      fact(`told=${n.project} (${n.ids.join(", ")})`);
    }
    return result();
  } catch (e) {
    const why = `record: ${/** @type {Error} */ (e).message}`;
    warn(why);
    return result(false, [...facts, why]);
  }
}

/**
 * Runs one phase's hook and prints it; its result. The lock in DIR names the hook
 * while it runs.
 * @returns {Promise<PhaseResult>}
 */
async function runPhase(
  /** @type {{ name: string, hook: string }} */ phase,
  /** @type {string} */ version,
  /** @type {Record<string, any>} */ config,
  /** @type {string} */ dir,
  /** @type {string | null} */ at = null,
) {
  say(`ship ${version}: ${phase.name} (hooks.${phase.hook})`);
  if (!config.hooks?.[phase.hook]) {
    say(`${phase.name}: skipped`);
    return { name: phase.name, ok: true, skipped: true, at: nowIso(), facts: [], tail: [] };
  }
  const r = await startHook(phase.hook, [version], {
    env: { ...process.env, RISA_SHIP_VERSION: version, ...(at ? { RISA_SHIP_AT: at } : {}) },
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
async function runRecord(/** @type {string} */ version, /** @type {Record<string, any>} */ config) {
  say(`ship ${version}: record (built in)`);
  const main = mainCheckout();
  return recordPhase(version, { project: config.name, main, items: () => backlogItems(config, main) });
}

/**
 * RUN (one phase's run) until it passes or fails for a reason other than CI pending on
 * a commit: each pending sha is waited for once (waitForCi), then RUN runs again. The
 * last result, with a ci-wait= fact per wait; a wait past LIMITMIN fails it.
 * @param {() => Promise<PhaseResult>} run
 * @param {{ limitMin: number, ci?: Partial<Parameters<typeof waitForCi>[1]> }} opts
 * @returns {Promise<PhaseResult>}
 */
export async function withCiWait(run, { limitMin, ci = {} }) {
  /** @type {string[]} */
  const waits = [];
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
 * The command: resolves to its exit code (0 shipped, 1 a phase failed, 2 refused).
 * @param {string} version
 * @param {{ dryRun?: boolean, from?: string, at?: string, ciWait?: number,
 *   ci?: Partial<Parameters<typeof waitForCi>[1]>, by?: string, for?: string }} [opts] AT: --at's
 *   sha, RISA_SHIP_AT for every hook; CIWAIT: the CI wait's limit in minutes (0 off); CI: the
 *   wait's listRuns, sleep and now; BY: who starts it (user, coordinator); FOR: its urgent item
 */
export async function runShip(
  version,
  { dryRun = false, from, at, ciWait = DEFAULT_CI_WAIT_MIN, ci, by = "user", for: forId } = {},
) {
  const refuse = (/** @type {string} */ why) => (warn(`ship: ${why}`), 2);
  if (!isVersion(version)) return refuse(`${version} isn't a version (1.2.3)`);
  const { config } = loadConfigOrExit("ship");
  if (!config.hooks?.ship) return refuse("the config sets no hooks.ship: this project has no ship steps");
  const asks = process.env.RISA_ASKS_DIR;
  if (!dryRun && !asks) return refuse(`RISA_ASKS_DIR isn't set (run this through ${toolCmd.prd})`);
  const dir = shipsDir();
  if (!dryRun) {
    const why = await starterCheck(version, { by, ...(forId ? { forId } : {}), config, dir });
    if (why) return refuse(why);
  }
  const lock = takeLock(dir, version);
  if (!lock.ok) return refuse(`${lock.why}; one ship of ${config.name} at a time`);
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
    if ("refused" in next) return refuse(next.refused);
    /** @type {ShipRecord} */
    const rec = {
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
      const phase = /** @type {{ name: string, hook: string | null }} */ (
        PHASES.find((p) => p.name === name)
      );
      const hook = phase.hook;
      const result = hook
        ? await withCiWait(() => runPhase({ name, hook }, version, config, dir, at ?? shipAtOf(rec.phases)), {
            limitMin: ciWait,
            ...(ci ? { ci } : {}),
          })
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
    say(`ship ${version}: shipped (report ${ask.id})`);
    for (const step of stepsOf(rec)) say(step);
    return 0;
  } finally {
    releaseLock(dir);
  }
}

const USAGE =
  "usage: ship <version> [--dry-run] [--from <phase>] [--at <sha>] [--ci-wait <min>] [--no-link] [--by user|coordinator] [--for <id>]";

if (isMain(import.meta.url)) {
  const args = process.argv.slice(2);
  /** @type {string | undefined} */
  let version;
  /** @type {string | undefined} */
  let from;
  /** @type {string | undefined} */
  let at;
  let by = "user";
  /** @type {string | undefined} */
  let forId;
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
    await runShip(/** @type {string} */ (version), {
      dryRun,
      from,
      at,
      ciWait,
      by,
      ...(forId ? { for: forId } : {}),
    }),
  );
}
