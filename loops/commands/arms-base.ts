// arms-base.ts: what the glue modules of the converted commands share (arms.ts, and
// arms-checkout.ts of ddd-command-router-1-3-2): the environment handed on, the refusals, the
// program starts, the children, and the small readers of files, config and the worktree.
import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync, statSync, writeSync } from "node:fs";
import { join } from "node:path";
import type { Start } from "./commands.ts";
import { LOOPS_DIR, hereName, nodeDir, topicOf } from "./here.ts";
import type { Env, Here } from "./here.ts";
import { getValue } from "../config/config.ts";
import { onPath } from "../config/host.ts";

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

/** A file's text with its trailing newlines dropped (as `$(cat …)`), or null. */
function catText(path: string): string | null {
  try {
    return readFileSync(path, "utf8").replace(/\n+$/, "");
  } catch {
    return null;
  }
}

/** `node -v` along ENV's PATH, or null. */
function nodeVersion(env: Env): string | null {
  try {
    return execFileSync("node", ["-v"], {
      encoding: "utf8",
      env,
      stdio: ["ignore", "pipe", "ignore"],
    }).replace(/\n+$/, "");
  } catch {
    return null;
  }
}

/**
 * `use_node` run in DIR: the `.nvmrc` Node (DIR's, else MAIN's) put first on ENV's PATH;
 * false, after its line on stderr, when that Node still isn't the one wanted.
 */
export function useNode(dir: string, main: string, env: Env): boolean {
  const found = nodeDir(dir, main, env);
  if (found) env.PATH = `${found}:${env.PATH ?? ""}`;
  let want = catText(join(dir, ".nvmrc")) ?? catText(`${main}/.nvmrc`) ?? "24";
  if (want.startsWith("v")) want = want.slice(1);
  const have = nodeVersion(env);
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
  if (name.startsWith("plan-")) return ["--here-topic", name.slice("plan-".length), "--here-session", name];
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
    return false;
  }
};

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
