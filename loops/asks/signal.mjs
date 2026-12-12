#!/usr/bin/env node
// The signal reporter (self-healing): the one route by which the machinery reports a
// fault or an inefficiency it sees itself (a lost job, a check past its limit, a land
// retried, a repeated rescue). A signal is a `risa report` (report.mjs `runReport`, run
// in-process) to the project's own backlog session, from the session `signal-<source>`,
// its what and evidence tagged `[signal <key>]` and its evidence naming `Risa <version>`
// (the running release, its package.json). The tag is how the backlog finds the item
// again; keys are stable text (no ids, times, branches or machine paths). report.mjs
// folds the version into a tagged report's dedupe: once a day per release.
//
// A signal never throws, never exits non-zero and never waits on its caller: a refusal
// or an error (an unreachable backlog session, a config that won't load) appends a
// `signal` run-log event (key, source, outcome, why) unless one for that key is in the
// last 24 hours, and returns. RISA_SIGNAL=off turns every signal off.
//
//   node signal.mjs <source> <key> "<what>" [--kind fault|inefficiency] [--evidence "<text>"]
//
// always exits 0. Pure: signalTag, signalKey, foldLabel, rescueDue.
import { join } from "node:path";
import { AskError } from "../asks.mjs";
import { ConfigError, checkoutRoot } from "../config/config.mjs";
import { isMain } from "../shared/is-main.mjs";
import { MachineConfigError, mainOf } from "../config/machine.mjs";
import { DEDUPE_MS, KINDS, ReportError, SIGNAL_TAG, readRunLog, risaVersion, runReport } from "../report.mjs";
import { appendEvent } from "../landing/run-log.mjs";

/** How far back rescues count toward one being due, in ms. */
export const RESCUE_WINDOW_MS = 7 * 86_400_000;

/** The rescue that reports: the third of one command within the window. */
export const RESCUE_DUE_AT = 3;

/** KEY as a tag holds it: each run of whitespace or `]` as `-` (the backlog's look-alike search matches `[^\]\s]+`). */
const cleanKey = (/** @type {string} */ key) =>
  String(key ?? "")
    .trim()
    .replace(/[\s\]]+/g, "-");

/** The tag a signal's report carries for KEY. */
export const signalTag = (/** @type {string} */ key) => `[signal ${cleanKey(key)}]`;

/** The key in TEXT's signal tag, or null when it has none. */
export function signalKey(/** @type {string | null | undefined} */ text) {
  const m = SIGNAL_TAG.exec(text ?? "");
  return m ? m[1] : null;
}

/**
 * A label folded to a stable key part: lower case, each run of whitespace as `-`, each word of hex
 * holding a digit (a commit, an id) and each other run of digits as `#`.
 */
export function foldLabel(/** @type {string | null | undefined} */ text) {
  return (text ?? "")
    .toLowerCase()
    .trim()
    .replace(/\s+/g, "-")
    .replace(/(?<![a-z0-9])[0-9a-f]*\d[0-9a-f]*(?![a-z0-9])/g, "#")
    .replace(/\d+/g, "#");
}

/**
 * Whether a rescue by COMMAND is due a signal: its `rescue` events (`command`) in the 7
 * days to NOW number exactly three, so the third reports and the fourth doesn't.
 * @param {Record<string, any>[]} events the run log's events, the new rescue among them
 * @param {string} command @param {number} now
 */
export function rescueDue(events, command, now) {
  let n = 0;
  for (const e of events) {
    if (e?.kind !== "rescue" || e.command !== command) continue;
    const at = Date.parse(e.time);
    if (Number.isFinite(at) && at <= now && now - at < RESCUE_WINDOW_MS) n++;
  }
  return n === RESCUE_DUE_AT;
}

/** The run log runReport writes for CWD and ENV, or null when there's no checkout. */
function logFor(env, cwd) {
  if (env.RISA_RUN_LOG) return env.RISA_RUN_LOG;
  const top = checkoutRoot(cwd);
  if (!top) return null;
  return join(mainOf(top) ?? top, ".loops", ".run-log.jsonl");
}

/** Log a failed signal once per key a day; never throws. */
function logFailure({ env, cwd, now, key, source, outcome, why }) {
  try {
    const log = logFor(env, cwd);
    if (!log) return;
    const recent = readRunLog(log).some((e) => {
      if (e?.kind !== "signal" || e.key !== key) return false;
      const at = Date.parse(e.time);
      return Number.isFinite(at) && at <= now && now - at < DEDUPE_MS;
    });
    if (!recent) appendEvent(log, "signal", { key, source, outcome, why }, { now: new Date(now) });
  } catch {
    // a signal never fails its caller
  }
}

/**
 * Report a machine signal to the project's own backlog session. Never throws; returns
 * the outcome: off, sent, duplicate (held back by the report's dedupe), refused or error.
 * VERSION stands in for Risa's running one (tests).
 * @param {{ source: string, key: string, kind?: string, what: string, evidence?: string | null }} signal
 * @param {{ env?: Record<string, string | undefined>, cwd?: string, now?: number,
 *   version?: string | null }} [ctx]
 * @returns {{ outcome: string, lines: string[] }}
 */
export function signalReport(
  { source, key, kind = KINDS[0], what, evidence = null },
  { env = process.env, cwd = process.cwd(), now = Date.now(), version = null } = {},
) {
  if (env.RISA_SIGNAL === "off") return { outcome: "off", lines: [] };
  try {
    const tag = signalTag(key);
    const running = version ?? risaVersion() ?? "unknown";
    const argv = [
      `${what} ${tag}`,
      "--kind",
      kind,
      "--evidence",
      [evidence, tag, `Risa ${running}`].filter(Boolean).join("; "),
      "--session",
      `signal-${source}`,
    ];
    const lines = runReport(argv, { env, cwd, now, version: running });
    return { outcome: lines[0]?.startsWith("already reported") ? "duplicate" : "sent", lines };
  } catch (e) {
    const refusal = [ReportError, ConfigError, MachineConfigError, AskError].some((c) => e instanceof c);
    const outcome = refusal ? "refused" : "error";
    const why = String(e instanceof Error ? e.message : e).split("\n")[0];
    logFailure({ env, cwd, now, key: cleanKey(key), source, outcome, why });
    return { outcome, lines: [] };
  }
}

const USAGE = `usage: signal <source> <key> "<what>" [--kind ${KINDS.join("|")}] [--evidence "<text>"]`;

/** The command line's arguments, or null when they don't make a signal. */
export function parseArgs(/** @type {string[]} */ argv) {
  let kind = KINDS[0];
  /** @type {string | null} */ let evidence = null;
  const rest = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--kind" && i + 1 < argv.length) kind = argv[++i];
    else if (a === "--evidence" && i + 1 < argv.length) evidence = argv[++i];
    else if (a.startsWith("--")) return null;
    else rest.push(a);
  }
  if (rest.length !== 3 || rest.some((r) => !r.trim())) return null;
  const [source, key, what] = rest;
  return { source, key, what, kind, evidence };
}

if (isMain(import.meta.url)) {
  try {
    const args = parseArgs(process.argv.slice(2));
    if (!args) console.error(USAGE);
    else {
      const { outcome, lines } = signalReport(args);
      for (const line of lines) console.log(line);
      if (outcome === "refused" || outcome === "error") console.error(`signal: ${outcome}, logged`);
    }
  } catch {
    // a signal never fails its caller
  }
  process.exit(0);
}
