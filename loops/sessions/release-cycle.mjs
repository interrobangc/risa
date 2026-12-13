// The release cycle (RISA-1559): a managed tender or coordinator keeps the prompt it
// started with, so a release that changes its role's prompt would leave it running the
// old one until someone ends and reopens it. session.sh records the release a session
// starts on (its tool folder's package.json version) as the record's `release`; this
// ends and reopens, in the background, each live managed tender and coordinator whose
// recorded release is below the target's and whose role's rendered prompt
// (`prompt.sh <role>` from each release, in the main checkout) differs between the two:
// the target's end-session.sh, then its open-session.sh <kind> --background, what
// `risa end tender; risa open tender --background` does by hand.
//
// Never a session opened by hand (its record not managed), one with no recorded release
// (started before it was recorded), or a coordinator with a landing under way (a landing/land.sh
// process or a landing journal's pid under it, dispatch/drain-core.mjs landingUnder): that one is left,
// and its line says why; a later tick cycles it once the landing is done. A prompt that
// renders the same has its record's release moved up to the target's, so it isn't
// rendered again. An older release whose folder is gone counts as changed.
//
// Nothing while the repo's work switch is off (machine.mjs workSwitch), and nothing is
// ended where no terminal backend can reopen it (host.mjs canOpenTabs): open-session.sh
// would only print its command, so the session is left running and its line says why.
//
// One caller cycles: the dispatcher's tick (target: cycleTarget, the release the `risa`
// link runs for an unpinned repo, else launchBin's folder, the pinned release), not while
// paused, draining, limited or away from the home. The link, not the dispatcher's own
// folder: a release that changes only shell prompts never re-execs the dispatcher (its
// code hash reads .mjs files), so its own folder would stay the old release. Each cycled
// kind gets the keep-alive's start grace (OPENING: its keepAlive entry's openedAt), so
// a tick before the new tab writes its record opens no second one.
// landing/install.mjs, once it relinked the machine's `risa` link to the new release, only says
// (cycleAfterRelink): for each machine repo that runs the link (its pin unset or the new
// release) and has its work switch on, each managed session on an older release, which
// that repo's dispatcher cycles on its next tick, its pause and usage state respected.
//
//   cycleSessions({ main, root, … })   one line per kind it acted on or left; the acts
//   cycleAfterRelink(folder, env, out)  a line per session the dispatcher will cycle
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { dirname, join } from "node:path";
import { ConfigError, configIn, loadConfig } from "../config/config.mjs";
import { landingUnder } from "../dispatch/drain-core.mjs";
import { canOpenTabs } from "../config/host.mjs";
import { COORDINATOR_KIND, TENDER_KIND } from "../dispatch/keep-alive.mjs";
import { listRecords as listLandings } from "../landing/land-journal.mjs";
import {
  binLink,
  compareVersions,
  linkedVersion,
  machineRepos,
  releasesDir,
  versionParts,
} from "../landing/link-check.mjs";
import { workSwitch } from "../config/machine.mjs";
import { processTable, readRecord, recordLive, writeRecord } from "./sessions.mjs";

/** The kinds a new release cycles. */
export const CYCLED_KINDS = [TENDER_KIND, COORDINATOR_KIND];

/** The release (package.json version) of the tool folder ROOT, or null. */
export function releaseOf(/** @type {string} */ root) {
  try {
    const v = JSON.parse(readFileSync(join(root, "package.json"), "utf8")).version;
    return typeof v === "string" && versionParts(v) ? v.replace(/^v/, "") : null;
  } catch (e) {
    const err = /** @type {any} */ (e);
    if (err?.code !== "ENOENT")
      console.error(`release-cycle: reading ${root}'s release failed: ${err?.message}`);
    return null;
  }
}

/**
 * @typedef {(cmd: string, args: string[], opts: { cwd: string, env: Record<string, string | undefined> }) =>
 *   { ok: boolean, code: number | null, out: string, err: string }} CycleRunner
 * @typedef {{ kind: string, action: "cycle" | "kept" | "left" | "failed", line: string }} CycleAct
 */

/** @type {CycleRunner} */
const runCmd = (cmd, args, { cwd, env }) => {
  const r = spawnSync(cmd, args, { cwd, env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  return { ok: r.status === 0, code: r.status, out: (r.stdout ?? "").trim(), err: (r.stderr ?? "").trim() };
};

/** A runner's last line, or its failure. */
const said = (/** @type {ReturnType<CycleRunner>} */ r) =>
  r.ok
    ? r.out.split("\n").pop() || "ok"
    : `exit ${r.code ?? "signal"}: ${(r.err || r.out).split("\n").pop()}`;

/**
 * Whether a session's recorded release is worth a look: a managed record with a release
 * below TARGET's, live. Pure.
 * @param {{ managed?: boolean, release?: string } | null} record @param {boolean} live @param {string} target
 */
export function behind(record, live, target) {
  if (!record || record.managed !== true || !live) return false;
  const at = String(record.release ?? "");
  if (!versionParts(at) || !versionParts(target)) return false;
  return compareVersions(at, target) < 0;
}

/**
 * The tool folder a cycle targets for MAIN: for a repo whose config pins no risaVersion,
 * the folder the machine's `risa` link runs (its bin/risa's parent), when that resolves to
 * a release; else FALLBACK (launchBin's folder: the pinned release, or the dispatcher's).
 * @param {{ main: string, fallback: string, env?: Record<string, string | undefined> }} opts
 */
export function cycleTarget({ main, fallback, env = process.env }) {
  try {
    const path = configIn(main);
    if (!path || loadConfig({ path, env }).config.risaVersion) return fallback;
  } catch (e) {
    if (!(e instanceof ConfigError)) throw e;
    return fallback;
  }
  const link = binLink(env);
  if (!link || !linkedVersion(link)) return fallback;
  try {
    const folder = dirname(dirname(realpathSync(link)));
    return releaseOf(folder) ? folder : fallback;
  } catch {
    return fallback;
  }
}

/**
 * KEEP (the dispatcher's keepAlive state) with KIND's entry marked opened at NOW, its
 * deaths kept: a cycled session's start grace, as a keep-alive open sets. Pure.
 * @param {Record<string, any> | undefined} keep @param {string} kind @param {number} now
 */
export function cycledEntry(keep, kind, now) {
  return { ...keep, [kind]: { ...keep?.[kind], deaths: keep?.[kind]?.deaths ?? 0, openedAt: now } };
}

/**
 * MAIN's work switch (machine.mjs workSwitch), with MAIN's own config; off when that
 * config doesn't load.
 * @param {string} main @param {Record<string, string | undefined>} env
 * @returns {{ on: boolean, why: string }}
 */
export function workOf(main, env) {
  try {
    const path = configIn(main);
    if (!path) return { on: false, why: `no config in ${main}` };
    return workSwitch({ main, config: loadConfig({ path, env }).config, env });
  } catch (e) {
    if (!(e instanceof ConfigError)) throw e;
    return { on: false, why: e.message };
  }
}

/**
 * Cycle MAIN's managed tender and coordinator started on a release below ROOT's (the
 * target tool folder). The rest are injected for tests: LIVE (a record's liveness),
 * LANDING (whether a pid runs a landing), RENDER (a release folder's prompt for a role,
 * or null when it can't be read), RUN (end-session.sh and open-session.sh), WORK (the
 * repo's work switch; off, nothing), TABS (whether a terminal backend can reopen one) and
 * OPENING (called with a kind just before its reopen; the function it returns, if any,
 * is called when that reopen fails).
 * @param {{ main: string, root: string, env?: Record<string, string | undefined>,
 *   sessions?: string, landingDir?: string, kinds?: string[], out?: (line: string) => void,
 *   run?: CycleRunner, live?: (record: any) => boolean, landing?: (pid: number) => boolean,
 *   render?: (root: string, role: string) => string | null,
 *   work?: { on: boolean, why: string }, tabs?: () => boolean,
 *   opening?: (kind: string) => (() => void) | void }} opts
 * @returns {CycleAct[]}
 */
export function cycleSessions({
  main,
  root,
  env = process.env,
  sessions = env.RISA_SESSIONS_DIR || join(main, ".loops", ".sessions"),
  landingDir = env.RISA_LANDING_DIR || join(main, ".loops", ".landing"),
  kinds = CYCLED_KINDS,
  out = () => {},
  run = runCmd,
  live = (r) => recordLive(r),
  landing,
  render,
  work,
  tabs = () => canOpenTabs(env),
  opening = () => {},
}) {
  const target = releaseOf(root);
  /** @type {CycleAct[]} */
  const acts = [];
  if (!target || !(work ?? workOf(main, env)).on) return acts;
  const cmdEnv = { ...env, RISA_SESSIONS_DIR: sessions, RISA_LANDING_DIR: landingDir };
  const rendered =
    render ??
    ((/** @type {string} */ dir, /** @type {string} */ role) => {
      const r = run("bash", [join(dir, "loops", "prompt.sh"), role], { cwd: main, env: cmdEnv });
      return r.ok ? r.out : null;
    });
  const landingOf =
    landing ??
    ((/** @type {number} */ pid) => {
      const pids = new Set(
        listLandings(landingDir)
          .map((r) => Number(r.pid))
          .filter((n) => Number.isInteger(n) && n > 0),
      );
      try {
        return landingUnder(pid, processTable(), pids);
      } catch (e) {
        console.error(`release-cycle: reading the process table failed: ${String(e)}`);
        return true; // an unreadable process list: a landing may be under way
      }
    });
  const act = (/** @type {CycleAct} */ a) => {
    acts.push(a);
    out(a.line);
  };
  for (const kind of kinds.filter((k) => CYCLED_KINDS.includes(k))) {
    const record = readRecord(sessions, kind);
    if (!record || !behind(record, live(record), target)) continue;
    const from = String(record.release);
    const step = `v${from} → v${target}`;
    const fresh = rendered(root, kind);
    if (fresh === null) {
      act({
        kind,
        action: "failed",
        line: `release-cycle ${kind}: left (${step}: v${target}'s prompt didn't render)`,
      });
      continue;
    }
    const old = rendered(join(releasesDir(env), `v${from}`), kind);
    if (old === fresh) {
      writeRecord(sessions, kind, { release: target });
      act({ kind, action: "kept", line: `release-cycle ${kind}: kept (${step} renders the same prompt)` });
      continue;
    }
    const why = old === null ? `v${from}'s prompt can't be read` : "its prompt changed";
    if (kind === COORDINATOR_KIND && landingOf(Number(record.pid))) {
      act({
        kind,
        action: "left",
        line: `release-cycle ${kind}: left on v${from} (${why} in v${target}, but a landing is under way; cycled once it ends)`,
      });
      continue;
    }
    if (!tabs()) {
      act({
        kind,
        action: "left",
        line: `release-cycle ${kind}: left on v${from} (${why} in v${target}, but no terminal backend here can reopen it; left running)`,
      });
      continue;
    }
    // release-script.ts's choice, inline: a project runs modules reaching this one from node_modules.
    const script = (/** @type {string} */ name) => {
      const nested = join(root, "loops", "sessions", name);
      return existsSync(nested) ? nested : join(root, "loops", name);
    };
    const ended = run("bash", [script("end-session.sh"), kind], { cwd: main, env: cmdEnv });
    if (!ended.ok) {
      act({
        kind,
        action: "failed",
        line: `release-cycle ${kind}: its end failed (${said(ended)}); left on v${from}`,
      });
      continue;
    }
    const undo = opening(kind);
    const opened = run("bash", [script("open-session.sh"), kind, "--background"], {
      cwd: main,
      env: cmdEnv,
    });
    if (!opened.ok && typeof undo === "function") undo();
    act({
      kind,
      action: opened.ok ? "cycle" : "failed",
      line: `release-cycle ${kind}: ${opened.ok ? "cycled" : "ended, but its reopen failed"} (${step}, ${why}): ${said(opened)}`,
    });
  }
  return acts;
}

/**
 * After landing/install.mjs relinked the machine's link to FOLDER: for each machine repo that runs
 * the link (its config pins no risaVersion, or FOLDER's) with its work switch on, a line
 * to OUT per live managed tender or coordinator on an older release, which that repo's
 * dispatcher cycles on its next tick (cycleSessions, its pause and usage state respected).
 * Nothing is ended or opened here. A repo whose config doesn't load is left out.
 * @param {string} folder @param {Record<string, string | undefined>} [env]
 * @param {(line: string) => void} [out] @param {{ live?: (record: any) => boolean }} [inject]
 * @returns {CycleAct[]}
 */
export function cycleAfterRelink(folder, env = process.env, out = (l) => console.log(l), inject = {}) {
  const target = releaseOf(folder);
  if (!target) return [];
  const live = inject.live ?? ((/** @type {any} */ r) => recordLive(r));
  // The repo's own records, whatever the caller's environment names.
  const { RISA_SESSIONS_DIR: _s, RISA_LANDING_DIR: _l, ...rest } = env;
  /** @type {CycleAct[]} */
  const acts = [];
  for (const repo of [...new Set(machineRepos(env))]) {
    try {
      const path = configIn(repo);
      if (!path) continue;
      const config = loadConfig({ path, env: rest }).config;
      const pin = config.risaVersion;
      if (pin && String(pin).replace(/^v/, "") !== target) continue;
      if (!workSwitch({ main: repo, config, env: rest }).on) continue;
    } catch (e) {
      if (!(e instanceof ConfigError)) throw e;
      continue;
    }
    const sessions = join(repo, ".loops", ".sessions");
    for (const kind of CYCLED_KINDS) {
      const record = readRecord(sessions, kind);
      if (!record || !behind(record, live(record), target)) continue;
      const a = /** @type {CycleAct} */ ({
        kind,
        action: "left",
        line: `release-cycle ${kind} (${repo}): on v${record.release}; its dispatcher cycles it onto v${target} on its next tick if its prompt changed (not while paused, draining or limited)`,
      });
      acts.push(a);
      out(a.line);
    }
  }
  return acts;
}
