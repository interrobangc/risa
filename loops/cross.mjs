#!/usr/bin/env node
// A topic's sides: the configured projects (subprojects) whose code its slices
// change. A slice names one with an optional `Repo: <project name>` field
// (slice-fields.mjs); left out, the slice is the topic's own repo's (its home).
// This module is the only code that reads `Repo` fields, finds a subproject on
// this machine, names a side or reads a marker; the shell scripts (new.sh,
// prompts/slice.sh, land.sh, rm.sh) and cross-gate.mjs call its CLI.
//
// A subproject is a repo the machine config (machine.mjs) lists whose project
// config's `name` is the slice's `Repo`, with its work switch on; otherwise the
// slice refuses with one line naming what to fix. In the side, the topic is named
// `<home>-<topic>`: its worktree `.loops/<home>-<topic>` on the side's own prd
// prefix, its slices `.loops/<home>-<topic>-<n>` on the side's slice prefix, so a
// side never meets the subproject's own topics. A marker, JSON at
// `<side main>/.loops/.cross/<home>-<topic>.json` ({ home, homeMain, topic }),
// tells the side's land and rm that the branch is a side, and of which topic.
//
//   node cross.mjs project <name>          main= and config= lines; the refusal on
//                                          stderr, exit 1
//   node cross.mjs repo <n>                the plan on stdin: slice N's Repo, or an
//                                          empty line; a bad Repo: the error, exit 1
//   node cross.mjs repos                   the plan on stdin: each side, one a line
//   node cross.mjs names <home> <topic> --main <side main> [--slice <n>]
//                                          topic=, worktree=, prd=, trunk= (and slice=,
//                                          sliceWorktree= with --slice), from the
//                                          side's config
//   node cross.mjs mark <home> <topic> --main <side main> --home-main <home main>
//                                          writes the marker; prints marker=
//   node cross.mjs marker --main <side main> (--topic <side topic> | --branch <b>)
//                                          the marker as key=value lines; exit 1
//                                          when there is none
//   node cross.mjs unmark <home> <topic> --main <side main>
//                                          drops the marker (none: nothing to do)
// Exit 2 on a usage error or a config that doesn't load.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isMain } from "./is-main.mjs";
import { ConfigError, branchKinds, loadConfig } from "./config.mjs";
import {
  MACHINE_NAME,
  MachineConfigError,
  configFor,
  loadMachineConfig,
  machineConfigPath,
  workOffLine,
  workSwitch,
} from "./machine.mjs";
import { sliceFields, sliceSections } from "./slice-fields.mjs";

/** The folder of a repo's worktrees, and the markers' folder in it. */
const LOOPS = ".loops";
const CROSS = ".cross";

/** A refusal or a usage problem, as the one line the CLI prints. */
export class CrossError extends Error {
  /** @param {string} line */
  constructor(line) {
    super(line);
    this.name = "CrossError";
  }
}

/**
 * @typedef {{ main: string, configPath: string, config: Record<string, any> }} Project
 * @typedef {{ home: string, homeMain: string, topic: string }} Marker
 */

/**
 * The machine config's repo whose project config has NAME as its `name`, with its
 * work switch on; or the refusal line: no machine config, not listed on this
 * machine (naming the line to add), or its switch off (the switch's own line).
 * A listed repo whose config doesn't load is passed over.
 * @param {string} name
 * @param {{ env?: Record<string, string | undefined>, who?: string }} [opts] WHO: the
 *   command the work switch's line names (default `slice`)
 * @returns {({ ok: true } & Project) | { ok: false, refusal: string }}
 */
export function projectNamed(name, { env = process.env, who = "slice" } = {}) {
  /** @param {string} refusal */
  const no = (refusal) => /** @type {{ ok: false, refusal: string }} */ ({ ok: false, refusal });
  let machine;
  try {
    machine = loadMachineConfig({ env });
  } catch (e) {
    if (!(e instanceof MachineConfigError)) throw e;
    return no(`${who}: the machine config doesn't load: ${e.problems.join("; ")}`);
  }
  const file = machineConfigPath(env) ?? join("~", ".risa", MACHINE_NAME);
  const add = `{ "path": "<${name}'s main checkout>", "work": true }`;
  if (!machine)
    return no(
      `${who}: no machine config (${file}), so no repo named "${name}" here; write it with "repos": [${add}]`,
    );
  for (const repo of machine.repos) {
    let loaded;
    try {
      const configPath = configFor({ top: repo.path, main: repo.path });
      loaded = { configPath, config: loadConfig({ path: configPath, env }).config };
    } catch (e) {
      if (e instanceof ConfigError) continue;
      throw e;
    }
    if (loaded.config.name !== name) continue;
    const sw = workSwitch({ main: repo.path, config: loaded.config, machine, env });
    if (!sw.on) return no(workOffLine(who, sw));
    return { ok: true, main: repo.path, ...loaded };
  }
  return no(`${who}: ${file} lists no repo named "${name}"; add its main checkout to "repos" there: ${add}`);
}

/**
 * Slice N's `Repo` field, or null when it gives none. Throws a CrossError on a
 * Repo that isn't a project's name.
 * @param {string} planText @param {number | string} n
 * @returns {string | null}
 */
export function sliceRepo(planText, n) {
  const f = sliceFields(planText, n);
  const bad = f.errors.find((e) => e.startsWith("Repo "));
  if (bad) throw new CrossError(`slice ${n}: ${bad}`);
  return f.repo;
}

/**
 * Every distinct `Repo` field of the plan's slices, in plan order. Throws a
 * CrossError on a bad one.
 * @param {string} planText
 * @returns {string[]}
 */
export function sideRepos(planText) {
  const seen = new Set();
  for (const { n } of sliceSections(planText)) {
    const repo = sliceRepo(planText, n);
    if (repo) seen.add(repo);
  }
  return [...seen];
}

/**
 * The side's names for HOME's TOPIC, from the side's own prefixes: its topic
 * (`<home>-<topic>`), its worktree (under `.loops`, relative to the side's main
 * checkout), prd branch and trunk, and each slice's branch and worktree.
 * @param {string} home the home project's name @param {string} topic
 * @param {Record<string, any>} sideConfig the side's project config
 */
export function sideNames(home, topic, sideConfig) {
  const b = branchKinds(sideConfig);
  const sideTopic = `${home}-${topic}`;
  return {
    topic: sideTopic,
    worktree: join(LOOPS, sideTopic),
    prd: b.branch("prd", sideTopic),
    trunk: b.trunk,
    /** @param {number | string} n */
    slice: (n) => b.branch("slice", sideTopic, n),
    /** @param {number | string} n */
    sliceWorktree: (n) => join(LOOPS, `${sideTopic}-${n}`),
  };
}

/** Where the marker of SIDETOPIC is. @param {string} sideMain @param {string} sideTopic */
export const markerPath = (sideMain, sideTopic) => join(sideMain, LOOPS, CROSS, `${sideTopic}.json`);

/**
 * Writes the side's marker for HOME's TOPIC; its path.
 * @param {string} sideMain @param {Marker} marker
 */
export function writeMarker(sideMain, { home, homeMain, topic }) {
  const file = markerPath(sideMain, `${home}-${topic}`);
  mkdirSync(join(sideMain, LOOPS, CROSS), { recursive: true });
  writeFileSync(file, `${JSON.stringify({ home, homeMain, topic }, null, 2)}\n`);
  return file;
}

/**
 * The marker of the side's topic SIDETOPIC (`<home>-<topic>`), or null when there
 * is none (or it isn't a marker).
 * @param {string} sideMain @param {string} sideTopic
 * @returns {Marker | null}
 */
export function readMarker(sideMain, sideTopic) {
  let raw;
  try {
    raw = JSON.parse(readFileSync(markerPath(sideMain, sideTopic), "utf8"));
  } catch {
    return null;
  }
  const ok = ["home", "homeMain", "topic"].every((k) => typeof raw?.[k] === "string");
  return ok ? { home: raw.home, homeMain: raw.homeMain, topic: raw.topic } : null;
}

/**
 * The marker of a side branch (any kind: its topic by the side's prefixes), or
 * null when BRANCH is no side's.
 * @param {string} sideMain @param {string} branch
 * @param {Record<string, any>} [sideConfig] the side's config (default: its main checkout's)
 */
export function markerFor(sideMain, branch, sideConfig) {
  const config = sideConfig ?? loadConfig({ path: configFor({ top: sideMain, main: sideMain }) }).config;
  const topic = branchKinds(config).topicOf(branch);
  return topic ? readMarker(sideMain, topic) : null;
}

/**
 * Drops the marker of SIDETOPIC; whether there was one.
 * @param {string} sideMain @param {string} sideTopic
 */
export function dropMarker(sideMain, sideTopic) {
  const file = markerPath(sideMain, sideTopic);
  const had = readMarker(sideMain, sideTopic) !== null;
  rmSync(file, { force: true });
  return had;
}

/** KEY=VALUE lines. @param {Record<string, string>} pairs */
const lines = (pairs) =>
  Object.entries(pairs)
    .map(([k, v]) => `${k}=${v}\n`)
    .join("");

const USAGE =
  "usage: cross.mjs project <name> | repo <n> | repos | names <home> <topic> --main <side main> [--slice <n>] | " +
  "mark <home> <topic> --main <side main> --home-main <home main> | " +
  "marker --main <side main> (--topic <side topic> | --branch <b>) | unmark <home> <topic> --main <side main>";

/**
 * The CLI: what it prints and its exit code.
 * @param {string[]} argv
 * @param {{ stdin?: () => string, env?: Record<string, string | undefined> }} [io]
 * @returns {{ out: string, err: string, code: number }}
 */
export function run(argv, { stdin = () => readFileSync(0, "utf8"), env = process.env } = {}) {
  const [verb, ...rest] = argv;
  /** @type {Record<string, string>} */
  const opts = {};
  const args = [];
  for (let i = 0; i < rest.length; i++)
    if (rest[i].startsWith("--")) opts[rest[i].slice(2)] = rest[++i] ?? "";
    else args.push(rest[i]);
  const usage = { out: "", err: `${USAGE}\n`, code: 2 };
  /** @param {string} out */
  const ok = (out) => ({ out, err: "", code: 0 });
  /** @param {string} line */
  const refuse = (line) => ({ out: "", err: `${line}\n`, code: 1 });
  /** The side's config, from its main checkout. @param {string} main */
  const sideConfig = (main) => loadConfig({ path: configFor({ top: main, main }), env }).config;
  try {
    if (verb === "project" && args.length === 1) {
      const p = projectNamed(args[0], { env, who: opts.who || "slice" });
      return p.ok ? ok(lines({ main: p.main, config: p.configPath })) : refuse(p.refusal);
    }
    if (verb === "repo" && args.length === 1 && /^\d+$/.test(args[0]))
      return ok(`${sliceRepo(stdin(), args[0]) ?? ""}\n`);
    if (verb === "repos" && !args.length)
      return ok(
        sideRepos(stdin())
          .map((r) => `${r}\n`)
          .join(""),
      );
    if (verb === "names" && args.length === 2 && opts.main) {
      const n = sideNames(args[0], args[1], sideConfig(opts.main));
      const out = { topic: n.topic, worktree: join(opts.main, n.worktree), prd: n.prd, trunk: n.trunk };
      if (opts.slice)
        Object.assign(out, {
          slice: n.slice(opts.slice),
          sliceWorktree: join(opts.main, n.sliceWorktree(opts.slice)),
        });
      return ok(lines(out));
    }
    if (verb === "mark" && args.length === 2 && opts.main && opts["home-main"])
      return ok(
        lines({
          marker: writeMarker(opts.main, { home: args[0], homeMain: opts["home-main"], topic: args[1] }),
        }),
      );
    if (verb === "marker" && !args.length && opts.main && (opts.topic || opts.branch)) {
      const m = opts.topic
        ? readMarker(opts.main, opts.topic)
        : markerFor(opts.main, opts.branch, sideConfig(opts.main));
      return m ? ok(lines(m)) : refuse(`cross: no marker for ${opts.topic || opts.branch} in ${opts.main}`);
    }
    if (verb === "unmark" && args.length === 2 && opts.main) {
      dropMarker(opts.main, `${args[0]}-${args[1]}`);
      return ok("");
    }
  } catch (e) {
    if (e instanceof CrossError) return refuse(e.message);
    if (e instanceof ConfigError) return { out: "", err: `cross: ${e.problems.join("; ")}\n`, code: 2 };
    throw e;
  }
  return usage;
}

if (isMain(import.meta.url)) {
  const r = run(process.argv.slice(2));
  process.stdout.write(r.out);
  process.stderr.write(r.err);
  process.exitCode = r.code;
}
