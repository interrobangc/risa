#!/usr/bin/env node
// A topic's sides: the configured projects (subprojects) whose code its slices
// change. A slice names one with an optional `Repo: <project name>` field
// (loops/prompts/slice-fields.mjs); left out, the slice is the topic's own repo's (its home).
// This module is the only code that reads `Repo` fields, finds a subproject on
// this machine, names a side or reads a marker; the shell scripts (commands/new.sh,
// prompts/slice.sh, land.sh, commands/rm.sh) and cross-gate.ts call its CLI.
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
//   node landing/cross.ts project <name>          main= and config= lines; the refusal on
//                                          stderr, exit 1
//   node landing/cross.ts repo <n>                the plan on stdin: slice N's Repo, or an
//                                          empty line; a bad Repo: the error, exit 1
//   node landing/cross.ts repos                   the plan on stdin: each side, one a line
//   node landing/cross.ts names <home> <topic> --main <side main> [--slice <n>]
//                                          topic=, worktree=, prd=, trunk= (and slice=,
//                                          sliceWorktree= with --slice), from the
//                                          side's config
//   node landing/cross.ts mark <home> <topic> --main <side main> --home-main <home main>
//                                          writes the marker; prints marker=
//   node landing/cross.ts marker --main <side main> (--topic <side topic> | --branch <b>)
//                                          the marker as key=value lines; exit 1
//                                          when there is none
//   node landing/cross.ts unmark <home> <topic> --main <side main>
//                                          drops the marker (none: nothing to do)
// Exit 2 on a usage error or a config that doesn't load.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isMain } from "../shared/is-main.mjs";
import { ConfigError, branchKinds, loadConfig } from "../config/config.mjs";
import {
  MACHINE_NAME,
  MachineConfigError,
  configFor,
  loadMachineConfig,
  machineConfigPath,
  workOffLine,
  workSwitch,
} from "../config/machine.mjs";
import { sliceFields, sliceSections } from "../prompts/slice-fields.mjs";

/** The folder of a repo's worktrees, and the markers' folder in it. */
const LOOPS = ".loops";
const CROSS = ".cross";

/** A refusal or a usage problem, as the one line the CLI prints. */
export class CrossError extends Error {
  constructor(line: string) {
    super(line);
    this.name = "CrossError";
  }
}

export type Project = { main: string; configPath: string; config: Record<string, any> };
export type Marker = { home: string; homeMain: string; topic: string };

/**
 * The machine config's repo whose project config has NAME as its `name`, with its
 * work switch on; or the refusal line: no machine config, not listed on this
 * machine (naming the line to add), or its switch off (the switch's own line).
 * A listed repo whose config doesn't load is passed over. WHO: the command the work
 * switch's line names (default `slice`).
 */
export function projectNamed(
  name: string,
  { env = process.env, who = "slice" }: { env?: Record<string, string | undefined>; who?: string } = {},
): ({ ok: true } & Project) | { ok: false; refusal: string } {
  const no = (refusal: string) => ({ ok: false, refusal }) as { ok: false; refusal: string };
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
 */
export function sliceRepo(planText: string, n: number | string): string | null {
  const f = sliceFields(planText, n);
  const bad = (f.errors as string[]).find((e) => e.startsWith("Repo "));
  if (bad) throw new CrossError(`slice ${n}: ${bad}`);
  return f.repo;
}

/** Each slice of the plan with its `Repo` field (null: the home's own), in plan order. Throws as sliceRepo. */
export const sliceRepos = (planText: string): { n: number; repo: string | null }[] =>
  sliceSections(planText).map(({ n }) => ({ n, repo: sliceRepo(planText, n) }));

/**
 * Every distinct `Repo` field of the plan's slices, in plan order. Throws a
 * CrossError on a bad one.
 */
export const sideRepos = (planText: string): string[] => [
  ...new Set(sliceRepos(planText).flatMap((s) => (s.repo ? [s.repo] : []))),
];

/**
 * The side's names for HOME's TOPIC, from the side's own prefixes: its topic
 * (`<home>-<topic>`), its worktree (under `.loops`, relative to the side's main
 * checkout), prd branch and trunk, and each slice's branch and worktree. HOME: the home
 * project's name; SIDECONFIG: the side's project config.
 */
export function sideNames(home: string, topic: string, sideConfig: Record<string, any>) {
  const b = branchKinds(sideConfig);
  const sideTopic = `${home}-${topic}`;
  return {
    topic: sideTopic,
    worktree: join(LOOPS, sideTopic),
    prd: b.branch("prd", sideTopic),
    trunk: b.trunk,
    slice: (n: number | string) => b.branch("slice", sideTopic, n),
    sliceWorktree: (n: number | string) => join(LOOPS, `${sideTopic}-${n}`),
  };
}

/** Where the marker of SIDETOPIC is. */
export const markerPath = (sideMain: string, sideTopic: string) =>
  join(sideMain, LOOPS, CROSS, `${sideTopic}.json`);

/** Writes the side's marker for HOME's TOPIC; its path. */
export function writeMarker(sideMain: string, { home, homeMain, topic }: Marker) {
  const file = markerPath(sideMain, `${home}-${topic}`);
  mkdirSync(join(sideMain, LOOPS, CROSS), { recursive: true });
  writeFileSync(file, `${JSON.stringify({ home, homeMain, topic }, null, 2)}\n`);
  return file;
}

/**
 * The marker of the side's topic SIDETOPIC (`<home>-<topic>`), or null when there
 * is none (or it isn't a marker).
 */
export function readMarker(sideMain: string, sideTopic: string): Marker | null {
  let raw;
  try {
    raw = JSON.parse(readFileSync(markerPath(sideMain, sideTopic), "utf8"));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT")
      console.error(
        `cross: can't read the marker ${markerPath(sideMain, sideTopic)}: ${(e as Error).message}`,
      );
    return null;
  }
  const ok = ["home", "homeMain", "topic"].every((k) => typeof raw?.[k] === "string");
  return ok ? { home: raw.home, homeMain: raw.homeMain, topic: raw.topic } : null;
}

/**
 * The marker of a side branch (any kind: its topic by the side's prefixes), or
 * null when BRANCH is no side's. SIDECONFIG: the side's config (default: its main
 * checkout's).
 */
export function markerFor(sideMain: string, branch: string, sideConfig?: Record<string, any>) {
  const config = sideConfig ?? loadConfig({ path: configFor({ top: sideMain, main: sideMain }) }).config;
  const topic = branchKinds(config).topicOf(branch);
  return topic ? readMarker(sideMain, topic) : null;
}

/** Drops the marker of SIDETOPIC; whether there was one. */
export function dropMarker(sideMain: string, sideTopic: string) {
  const file = markerPath(sideMain, sideTopic);
  const had = readMarker(sideMain, sideTopic) !== null;
  rmSync(file, { force: true });
  return had;
}

/** KEY=VALUE lines. */
const lines = (pairs: Record<string, string>) =>
  Object.entries(pairs)
    .map(([k, v]) => `${k}=${v}\n`)
    .join("");

const USAGE =
  "usage: landing/cross.ts project <name> | repo <n> | repos | names <home> <topic> --main <side main> [--slice <n>] | " +
  "mark <home> <topic> --main <side main> --home-main <home main> | " +
  "marker --main <side main> (--topic <side topic> | --branch <b>) | unmark <home> <topic> --main <side main>";

/** The CLI: what it prints and its exit code. */
export function run(
  argv: string[],
  {
    stdin = () => readFileSync(0, "utf8"),
    env = process.env,
  }: { stdin?: () => string; env?: Record<string, string | undefined> } = {},
): { out: string; err: string; code: number } {
  const [verb, ...rest] = argv;
  const opts: Record<string, string> = {};
  const args = [];
  for (let i = 0; i < rest.length; i++)
    if (rest[i].startsWith("--")) opts[rest[i].slice(2)] = rest[++i] ?? "";
    else args.push(rest[i]);
  const usage = { out: "", err: `${USAGE}\n`, code: 2 };
  const ok = (out: string) => ({ out, err: "", code: 0 });
  const refuse = (line: string) => ({ out: "", err: `${line}\n`, code: 1 });
  /** The side's config, from its main checkout. */
  const sideConfig = (main: string) => loadConfig({ path: configFor({ top: main, main }), env }).config;
  try {
    if (verb === "project" && args.length === 1) {
      const p = projectNamed(args[0], { env, who: opts.who || "slice" });
      return p.ok
        ? ok(lines({ main: p.main, config: p.configPath }))
        : refuse((p as { ok: false; refusal: string }).refusal);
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
