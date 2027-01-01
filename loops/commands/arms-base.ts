// arms-base.ts: what the glue modules of the converted commands share (arms.ts, and
// arms-checkout.ts of ddd-command-router-1-3-2): the environment handed on, the refusals, the
// program starts, the children, and the small readers of files, config and the worktree.
import { spawnSync } from "node:child_process";
import { statSync, writeSync } from "node:fs";
import { createRequire } from "node:module";
import { constants } from "node:os";
import { join } from "node:path";
import type { Start } from "./commands.ts";
import { LOOPS_DIR, hereName, nodeDir, nodeVersion, topicOf, wantedNode } from "./here.ts";
import type { Env, Here } from "./here.ts";
import { getValue } from "../config/config.ts";
import { onPath } from "../config/host.ts";
import type { Machine } from "../config/machine.ts";
import type { Adapter } from "../providers/door.ts";
import { topicOfName } from "../roles/door.ts";
import type { StartChoice } from "../sessions/door.ts";

const require = createRequire(import.meta.url);
/** The default program's words for a session's start (providers' adapter), loaded on the call: every command loads this file. */
export const startWords: Adapter["startWords"] = (ask) =>
  (require("../providers/door.ts") as typeof import("../providers/door.ts")).adapterFor(null).startWords(ask);

/** How a start by hand runs on the program its model names (sessions' programFor). */
export type ProgramStart = {
  /** The program's id when it isn't the default one, else null. */
  other: string | null;
  /** What a person calls the program. */
  label: string;
  /** The model the start or the machine's entry named, if either did. */
  model?: string;
  /** Who chose the model, for the session's record (session.sh --model-by). */
  by: string[];
  /** session.sh's options for it: the background and `--cli <program>` on another program than the default one. */
  flags: string[];
  /** What the prompt script's environment adds: whose prompt it renders. */
  promptEnv: Env;
  /** The words that ask for a start (all but the prompt), the chosen program's: what it doesn't take is left out. */
  words: Adapter["startWords"];
};

/**
 * The program a start by hand of KIND runs on: ASKED's (its `--model`, or the setting that names its
 * model), else the machine's entry for ROLE, else the default one. A refusal (a model no program
 * runs, a kind the program can't run) is the line to say, before anything is made. A machine config
 * that doesn't load names no entry. CHOOSE: the choice made otherwise, by a session's record and row.
 */
export function programStart(
  word: string,
  {
    kind,
    role,
    asked,
    env,
    choose,
  }: {
    kind: string;
    role: string | null;
    asked?: string;
    env: Env;
    choose?: (machine: Machine | null) => StartChoice;
  },
): ProgramStart | { refused: string } {
  const providers = require("../providers/door.ts") as typeof import("../providers/door.ts");
  const sessions = require("../sessions/door.ts") as typeof import("../sessions/door.ts");
  const { loadMachineConfig } = require("../config/machine.ts") as typeof import("../config/machine.ts");
  let machine: Machine | null = null;
  try {
    machine = loadMachineConfig({ env });
  } catch (e) {
    // fallback: a machine config that doesn't load names no agent for the start, and the line says so
    put(
      2,
      `${word}: the machine config doesn't load (${String(e instanceof Error ? e.message : e).split("\n")[0]}), so its agents entry doesn't count\n`,
    );
  }
  let choice: StartChoice;
  try {
    choice = choose?.(machine) ?? {
      ...sessions.programFor({ role, asked: asked || undefined, machine }),
      ...(asked ? { by: "asked" } : {}),
    };
  } catch (e) {
    if (!(e instanceof providers.Refusal)) throw e;
    return { refused: `${word}: ${e.message}` };
  }
  const why = sessions.startRefusal({ cli: choice.cli, kind });
  if (why) return { refused: `${word}: ${why}` };
  const program = providers.adapterFor(choice.cli);
  const other = program.id === providers.programOf(null) ? null : program.id;
  return {
    other,
    label: program.label,
    ...(choice.model ? { model: choice.model } : {}),
    by: choice.by ? ["--model-by", choice.by] : [],
    flags: other ? ["--headless", "--cli", other] : [],
    promptEnv: other ? { [sessions.AGENT_CLI_VAR]: other } : {},
    words: (ask) => program.startWords(ask),
  };
}

/** The line that says a start which would open here runs in the background instead, on a program with no terminal start. */
export const backgroundLine = (word: string, session: string, start: ProgramStart): string =>
  `${word}: ${session} runs on ${start.label}, which runs in the background only: started there, with no tab\n`;

/** Writes TEXT whole to descriptor FD; false when the reader has gone (a closed pipe). */
export function put(fd: number, text: string): boolean {
  const buf = Buffer.from(text);
  try {
    for (let at = 0; at < buf.length;) at += writeSync(fd, buf, at);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "EPIPE") throw e;
    return false;
  }
  return true;
}

/** A refusal: TEXT as one line on stderr; its exit code. */
export function refuse(text: string, code = 1): number {
  put(2, `${text}\n`);
  return code;
}

/**
 * `use_node` run in DIR: the `.nvmrc` Node (DIR's, else MAIN's) put first on ENV's PATH;
 * false, after its line on stderr, when that Node still isn't the one wanted.
 */
export function useNode(dir: string, main: string, env: Env): boolean {
  const found = nodeDir(dir, main, env);
  if (found) env.PATH = `${found}:${env.PATH ?? ""}`;
  const want = wantedNode(dir, main);
  const have = nodeVersion(env, want);
  if (have !== null && (have === `v${want}` || have.startsWith(`v${want}.`))) return true;
  put(2, `need Node ${want} (from .nvmrc); got ${have ?? "none"}\n`);
  return false;
}

/**
 * The environment handed on, as lib.sh's setup leaves it: its exports, CDPATH gone, the
 * `.nvmrc` Node first on PATH (`use_node`); when that Node still isn't the one wanted,
 * `use_node`'s line on stderr, and the command carries on.
 */
export function handedOn(h: Here): Env {
  const env: Env = { ...h.env };
  delete env.CDPATH;
  useNode(h.dir, h.main, env);
  // One rotation's own (nodeSeen): no command or session started from here inherits it.
  delete env.RISA_NODE_SEEN;
  return env;
}

/** A folder variable's value: its own unless unset or empty (bash `:-`), else DIR under `.loops`. */
export const folder = (env: Env, name: string, dir: string, h: Here): string =>
  env[name] || `${h.loops}/${dir}`;

/** Starts `node <loops>/FILE ARGS` with ENV, the node ENV's PATH finds. */
export function startNode(start: Start, file: string, args: string[], env: Env): number {
  const node = onPath("node", env);
  if (!node) return refuse("risa: node: command not found", 127);
  return start(node, ["node", join(LOOPS_DIR, file), ...args], env);
}

/** Starts the script `<loops>/FILE ARGS` with ENV. */
export function startScript(start: Start, file: string, args: string[], env: Env): number {
  const path = join(LOOPS_DIR, file);
  return start(path, [path, ...args], env, { runs: true });
}

/** The worktree's session and topic arguments (`--here-topic`, `--here-session`), none outside one. */
export function hereArgs(h: Here): string[] {
  const name = hereName(h.dir, h.loops, h.top);
  if (!name) return [];
  const plan = topicOfName(name, "plan");
  if (plan) return ["--here-topic", plan, "--here-session", name];
  const topic = topicOf(name, h.loops, h.prefixes);
  return ["--here-topic", topic, "--here-session", `prd-${topic}`];
}

/** A config value as `config_get` prints it (a list: one item per line), "" when it has none. */
export function configText(h: Here, key: string): string {
  const v = getValue(h.config, key).value;
  if (v === undefined) {
    put(2, `risa.json: no value for ${key}\n`);
    return "";
  }
  return Array.isArray(v) ? v.join("\n") : v;
}

export const isFile = (path: string): boolean => {
  try {
    return statSync(path).isFile();
  } catch {
    // fallback: a missing path is no file
    return false;
  }
};

/** FILE ARGS run in DIR with ENV, every stream passed on; its exit code, as a shell gives it. */
export function shown(file: string, args: string[], dir: string, env: Env): number {
  const r = spawnSync(file, args, { cwd: dir, env, stdio: "inherit" });
  if (r.error) return 127;
  return r.status ?? 128 + (r.signal ? (constants.signals[r.signal] ?? 0) : 0);
}

/** The gate of a start by hand (hand-start.ts), loaded on the call: every command loads this file. */
export const handGate = (): typeof import("./hand-start.ts") => require("./hand-start.ts");

/** Where a start by hand of H's project runs, for its gate. */
export const startAt = (h: Here, env: Env) => ({ main: h.main, loops: h.loops, config: h.config, env });

/** A child's run in DIR with ENV: stdin and stderr passed on, its stdout read; its exit code (null: it didn't run). */
export function child(
  file: string,
  args: string[],
  dir: string,
  env: Env,
  stderr: "inherit" | "ignore" = "inherit",
) {
  const r = spawnSync(file, args, { cwd: dir, env, stdio: ["inherit", "pipe", stderr], encoding: "utf8" });
  return { status: r.error ? null : r.status, out: (r.stdout ?? "").replace(/\n+$/, "") };
}

/** A Node child running `<loops>/FILE ARGS` in DIR with ENV. */
export const nodeChild = (
  file: string,
  args: string[],
  dir: string,
  env: Env,
  stderr: "inherit" | "ignore" = "inherit",
) => child("node", [join(LOOPS_DIR, file), ...args], dir, env, stderr);
