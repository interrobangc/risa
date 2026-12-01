#!/usr/bin/env node
// risa report: one route for a session to report a tooling fault or an inefficiency
// (self-healing). The report goes, in one fixed form, to a backlog session through the
// peer messaging (message.mjs `send`): the project's own, or with --risa Risa's own,
// named by the machine config's repo whose config sets `tool.self` (the own one when
// this project is it; refused, saying why, when no such repo is set up). --upstream
// also files an ask report (asks.mjs `createAsk`, kind `report`) under the topic
// `upstream`, so the user hears it through the digest; it is never pushed.
//
//   risa report "<what>" [--kind fault|inefficiency] [--evidence "<text>"]
//     [--workaround "<text>"] [--risa] [--upstream] [--session <s>] [--main <m>]
//
// Each send appends a `report` event to the run log (run-log.mjs `appendEvent`;
// RISA_RUN_LOG, else the main checkout's .loops/.run-log.jsonl): report (the kind),
// hash, target, session, machine. A report whose hash (of kind, what and target, never
// the evidence or workaround) matches one from the same machine in the last 24 hours
// sends nothing and prints `already reported <when>` (exit 0). A target that can't be
// reached is named and exits 1, with nothing filed or logged; the session carries on.
//
// The session is --session, else RISA_SESSION_NAME, else RISA_SESSION, else the
// worktree's name, else `main`. The main checkout is --main, else the current folder's;
// the asks folder RISA_ASKS_DIR, else the main checkout's .loops/.asks. Pure:
// reportMessage, reportTarget, isDuplicate, reportHash; the CLI wires them.
import { createHash } from "node:crypto";
import { readFileSync, realpathSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { isMain } from "./is-main.mjs";
import { AskError, age, createAsk } from "./asks.mjs";
import { CONFIG_NAME, ConfigError, checkoutRoot, configIn, loadConfig, toolCmd } from "./config.mjs";
import { machineName } from "./home.mjs";
import { MachineConfigError, configFor, loadMachineConfig, mainOf } from "./machine.mjs";
import { send } from "./message.mjs";
import { MessageError } from "./messages.mjs";
import { storeNameOf } from "./peers.mjs";
import { appendEvent } from "./run-log.mjs";
import { StoreError } from "../backlog/inbox-store.mjs";

/** The report kinds; the first is the default. */
export const KINDS = ["fault", "inefficiency"];

/** How long a sent report holds back the same one, in ms. */
export const DEDUPE_MS = 86_400_000;

/** The ask topic an --upstream report is filed under: no registry row, so it retires by age only. */
export const UPSTREAM_TOPIC = "upstream";

export class ReportError extends Error {}

const fold = (/** @type {string | null | undefined} */ s) => (s ?? "").replace(/\s+/g, " ").trim();

/**
 * The report's text, in the one form a backlog session reads: a head line with its
 * kind and reporter, then what, the evidence and the workaround, one line each.
 * @param {{ kind: string, what: string, evidence?: string | null, workaround?: string | null,
 *   session: string, project: string }} report
 */
export function reportMessage({ kind, what, evidence, workaround, session, project }) {
  return [
    `Report (${kind}) from ${session} in ${project}`,
    `What: ${fold(what)}`,
    `Evidence: ${fold(evidence) || "none given"}`,
    `Workaround: ${fold(workaround) || "none"}`,
  ].join("\n");
}

/**
 * Whose backlog a report goes to: the own project's, or with RISA, Risa's own, named by
 * the repo in REPOS (the machine config's, each with its loaded config) whose config sets
 * `tool.self`; the own one when CONFIG sets it. Refused, with the reason, when RISA finds
 * no such repo.
 * @param {{ config: Record<string, any>, risa?: boolean,
 *   repos?: { path: string, config: Record<string, any> }[] }} facts
 * @returns {{ project: string, risa: boolean } | { refused: string }}
 */
export function reportTarget({ config, risa = false, repos = [] }) {
  const own = storeNameOf(config);
  if (!risa || config.tool?.self === true) return { project: own, risa: false };
  const tool = repos.find((r) => r.config?.tool?.self === true);
  if (!tool)
    return {
      refused:
        "--risa: no repo in the machine config sets `tool.self`, so Risa's own backlog isn't set up on this machine; report it to this project's backlog without --risa",
    };
  return { project: storeNameOf(tool.config), risa: true };
}

/** The dedupe hash: kind, what (whitespace folded) and target only. */
export function reportHash({ kind, what, target }) {
  return createHash("sha256")
    .update(`${kind}\n${fold(what)}\n${target}`)
    .digest("hex")
    .slice(0, 16);
}

/**
 * The run log's `report` entry from MACHINE with HASH in the 24 hours before NOW, the
 * latest one, or null.
 * @param {Record<string, any>[]} entries the run log's events
 * @param {{ hash: string, machine: string, now: number }} facts
 */
export function isDuplicate(entries, { hash, machine, now }) {
  let hit = null;
  for (const e of entries) {
    if (e?.kind !== "report" || e.hash !== hash || e.machine !== machine) continue;
    const at = Date.parse(e.time);
    if (!Number.isFinite(at) || now - at >= DEDUPE_MS || at > now) continue;
    if (!hit || at > Date.parse(hit.time)) hit = e;
  }
  return hit;
}

/** The events in the run log FILE (none when it's missing; bad lines skipped). */
export function readRunLog(file) {
  let text;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    return [];
  }
  return text.split("\n").flatMap((line) => {
    if (!line.trim()) return [];
    try {
      return [JSON.parse(line)];
    } catch {
      return [];
    }
  });
}

// ---- CLI ---------------------------------------------------------------------

const USAGE = `usage: ${toolCmd.prd} report "<what>" [--kind ${KINDS.join("|")}] [--evidence "<text>"] [--workaround "<text>"] [--risa] [--upstream]`;

/** The arguments: what, and the flags. */
export function parseArgs(argv) {
  const opts = { kind: KINDS[0], evidence: null, workaround: null, risa: false, upstream: false };
  /** @type {string | null} */ let session = null;
  /** @type {string | null} */ let main = null;
  const rest = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const value = () => {
      const v = argv[++i];
      if (v === undefined) throw new ReportError(`${a} needs a value; ${USAGE}`);
      return v;
    };
    if (a === "--kind") opts.kind = value();
    else if (a === "--evidence") opts.evidence = value();
    else if (a === "--workaround") opts.workaround = value();
    else if (a === "--session") session = value();
    else if (a === "--main") main = value();
    else if (a === "--risa") opts.risa = true;
    else if (a === "--upstream") opts.upstream = true;
    else if (a.startsWith("--")) throw new ReportError(`unknown flag ${a}; ${USAGE}`);
    else rest.push(a);
  }
  if (!KINDS.includes(opts.kind))
    throw new ReportError(`--kind is one of ${KINDS.join(", ")}, not ${opts.kind}`);
  if (rest.length !== 1 || !rest[0].trim()) throw new ReportError(`name what broke, once, quoted; ${USAGE}`);
  return { ...opts, what: rest[0], session, main };
}

/** The machine config's repos with their configs (a repo whose config won't load is left out). */
function machineRepos(env) {
  const machine = loadMachineConfig({ env });
  if (!machine) return [];
  return machine.repos.flatMap((r) => {
    try {
      const path = configIn(r.path) ?? join(r.path, CONFIG_NAME);
      return [{ path: r.path, config: loadConfig({ path, env }).config }];
    } catch (e) {
      if (!(e instanceof ConfigError)) throw e;
      return [];
    }
  });
}

const real = (/** @type {string} */ p) => {
  try {
    return realpathSync(p);
  } catch {
    return resolve(p);
  }
};

/**
 * Run `report` with ARGV; returns the lines it prints. Throws a ReportError on a refusal.
 * @param {string[]} argv
 * @param {{ env?: Record<string, string | undefined>, cwd?: string, now?: number }} [ctx]
 */
export function runReport(argv, { env = process.env, cwd = process.cwd(), now = Date.now() } = {}) {
  const args = parseArgs(argv);
  const top = checkoutRoot(cwd);
  const main = args.main ?? (top ? (mainOf(top) ?? top) : null);
  if (!main) throw new ReportError("not in a project's checkout: run it from one (or pass --main)");
  // The project's config, as message.mjs's send reads it (RISA_CONFIG, set here when unset).
  const configFile = env.RISA_CONFIG || configFor({ top: top ?? main, main });
  const runEnv = { ...env, RISA_CONFIG: configFile };
  const { config } = loadConfig({ path: configFile, env: runEnv });
  const target = reportTarget({ config, risa: args.risa, repos: args.risa ? machineRepos(runEnv) : [] });
  if ("refused" in target) throw new ReportError(target.refused);
  const session =
    args.session ||
    env.RISA_SESSION_NAME?.trim() ||
    env.RISA_SESSION?.trim() ||
    (top && real(top) !== real(main) ? basename(top) : "main");
  const machine = machineName(runEnv);
  const hash = reportHash({ kind: args.kind, what: args.what, target: target.project });
  const log = env.RISA_RUN_LOG || join(main, ".loops", ".run-log.jsonl");
  const dup = isDuplicate(readRunLog(log), { hash, machine, now });
  if (dup)
    return [
      `already reported ${age(dup.time, now)} ago (to ${dup.target}, by ${dup.session}): nothing sent; it holds 24 hours`,
    ];
  const text = reportMessage({ ...args, session, project: storeNameOf(config) });
  const out = [];
  try {
    out.push(send({ main, project: target.project, text, session, env: runEnv }));
  } catch (e) {
    if (e instanceof MessageError || e instanceof StoreError)
      throw new ReportError(
        `${target.project} can't be reached: ${e.message.replace(/\n/g, "; ")}; nothing filed, carry on`,
      );
    throw e;
  }
  if (args.upstream) {
    const dir = env.RISA_ASKS_DIR || join(main, ".loops", ".asks");
    const ask = createAsk(dir, { kind: "report", topic: UPSTREAM_TOPIC, text, session, now });
    out.push(`filed ask report ${ask.id} under ${UPSTREAM_TOPIC}`);
  }
  appendEvent(
    log,
    "report",
    { report: args.kind, hash, target: target.project, session, machine },
    { now: new Date(now) },
  );
  return out;
}

if (isMain(import.meta.url)) {
  if (process.argv[2] === "--help" || process.argv[2] === "-h") {
    console.log(USAGE);
    process.exit(0);
  }
  try {
    for (const line of runReport(process.argv.slice(2))) console.log(line);
  } catch (e) {
    if (
      e instanceof ReportError ||
      e instanceof ConfigError ||
      e instanceof MachineConfigError ||
      e instanceof AskError
    ) {
      console.error(`report: ${e.message.replace(/\n/g, "; ")}`);
      process.exit(1);
    }
    throw e;
  }
}
