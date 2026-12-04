// arms.ts: the glue of the commands that were prd.sh's arms (ddd-command-router-1-3), each
// a function of the command map's shape (commands.ts), in the commands context whatever
// context owns its program (the route table's `context` names that owner). Each does what
// its bash arm did after lib.sh's setup: the environment handed on, the defaults, the
// refusals, then the front door's start of its program, named under this loops/ folder as
// the bash named it beside itself. Before the start it writes only by descriptor.
//
// The record (loops/arms-starts.test.mjs, sample-project/arm-starts-golden.txt) holds what
// each starts to what the bash arm started.
import { execFileSync } from "node:child_process";
import { readFileSync, statSync, writeSync } from "node:fs";
import { join, resolve } from "node:path";
import type { Command, Start } from "./commands.ts";
import { LOOPS_DIR, hereName, nodeDir, topicOf } from "./here.ts";
import type { Env, Here } from "./here.ts";
import { getValue } from "./config.mjs";
import { onPath } from "./host.mjs";
import { MachineConfigError, loadMachineConfig, workOffLine, workSwitch } from "./machine.mjs";

/** Writes TEXT whole to descriptor FD. */
function put(fd: number, text: string): void {
  const buf = Buffer.from(text);
  try {
    for (let at = 0; at < buf.length;) at += writeSync(fd, buf, at);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "EPIPE") throw e;
  }
}

/** A refusal: TEXT as one line on stderr; its exit code. */
function refuse(text: string, code = 1): number {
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
 * The environment handed on, as lib.sh's setup leaves it: its exports, CDPATH gone, the
 * `.nvmrc` Node first on PATH (`use_node`); when that Node still isn't the one wanted,
 * `use_node`'s line on stderr, and the command carries on.
 */
function handedOn(h: Here): Env {
  const env: Env = { ...h.env };
  delete env.CDPATH;
  const dir = nodeDir(h.dir, h.main, env);
  if (dir) env.PATH = `${dir}:${env.PATH ?? ""}`;
  let want = catText(join(h.dir, ".nvmrc")) ?? catText(`${h.main}/.nvmrc`) ?? "24";
  if (want.startsWith("v")) want = want.slice(1);
  const have = nodeVersion(env);
  if (have === null || !(have === `v${want}` || have.startsWith(`v${want}.`)))
    put(2, `need Node ${want} (from .nvmrc); got ${have ?? "none"}\n`);
  return env;
}

/** A folder variable's value: its own unless unset or empty (bash `:-`), else DIR under `.loops`. */
const folder = (env: Env, name: string, dir: string, h: Here): string => env[name] || `${h.loops}/${dir}`;

/** Starts `node <loops>/FILE ARGS` with ENV, the node ENV's PATH finds. */
function startNode(start: Start, file: string, args: string[], env: Env): number {
  const node = onPath("node", env);
  if (!node) return refuse("risa: node: command not found", 127);
  return start(node, ["node", join(LOOPS_DIR, file), ...args], env);
}

/** Starts the script `<loops>/FILE ARGS` with ENV. */
function startScript(start: Start, file: string, args: string[], env: Env): number {
  const path = join(LOOPS_DIR, file);
  return start(path, [path, ...args], env, { runs: true });
}

/** The worktree's session and topic arguments (`--here-topic`, `--here-session`), none outside one. */
function hereArgs(h: Here): string[] {
  const name = hereName(h.dir, h.loops);
  if (!name) return [];
  if (name.startsWith("plan-")) return ["--here-topic", name.slice("plan-".length), "--here-session", name];
  const topic = topicOf(name, h.loops, h.prefixes);
  return ["--here-topic", topic, "--here-session", `prd-${topic}`];
}

/** The topic argument: the first one unless empty or a flag, else the worktree's; null when neither. */
function topicArg(args: string[], h: Here): { topic: string; rest: string[] } | null {
  const first = args[0] ?? "";
  if (first !== "" && !first.startsWith("-")) return { topic: first, rest: args.slice(1) };
  const name = hereName(h.dir, h.loops);
  if (!name) return null;
  return { topic: topicOf(name, h.loops, h.prefixes), rest: args };
}

/** A config value as `config_get` prints it (a list: one item per line), "" when it has none. */
function configText(h: Here, key: string): string {
  const v = getValue(h.config, key).value;
  if (v === undefined) {
    put(2, `risa.json: no value for ${key}\n`);
    return "";
  }
  return Array.isArray(v) ? v.join("\n") : v;
}

const isFile = (path: string): boolean => {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
};

/** `work_switch WHO`: null when work may start, else the exit code after its line. */
function workOff(who: string, h: Here, env: Env): number | null {
  const file = env.RISA_MACHINE_CONFIG ?? `${env.HOME ?? ""}/.risa/machine.json`;
  if (env.RISA_WORK_SELF === "1" || !file || !isFile(resolve(h.dir, file))) return null;
  let machine;
  try {
    machine = loadMachineConfig({ path: resolve(h.dir, file), env });
  } catch (e) {
    if (!(e instanceof MachineConfigError)) throw e;
    return refuse(`machine config: ${e.problems.join("; ")}`, 2);
  }
  const sw = workSwitch({ main: h.main, config: h.config, machine, env });
  return sw.on ? null : refuse(workOffLine(who, sw), 3);
}

/** ask, asks, answer: ask.mjs with the word; `ask` adds the worktree's session and topic. */
const ask: Command = (word, args, h, start) => {
  const env = handedOn(h);
  env.RISA_ASKS_DIR = folder(env, "RISA_ASKS_DIR", ".asks", h);
  env.RISA_SKEPTIC_DIR = folder(env, "RISA_SKEPTIC_DIR", ".skeptic", h);
  const here = word === "ask" ? hereArgs(h) : [];
  return startNode(start, "ask.mjs", [word, ...args, ...here], env);
};

/** skeptic: skeptic.mjs; `skeptic record` adds the worktree's session and topic. */
const skeptic: Command = (_word, args, h, start) => {
  const env = handedOn(h);
  env.RISA_SKEPTIC_DIR = folder(env, "RISA_SKEPTIC_DIR", ".skeptic", h);
  const here = args[0] === "record" ? hereArgs(h) : [];
  return startNode(start, "skeptic.mjs", [...args, ...here], env);
};

/** notice (notices): notice.mjs with the word; `notice` adds the worktree's session and topic. */
const notice: Command = (word, args, h, start) => {
  const env = handedOn(h);
  env.RISA_NOTICES_DIR = folder(env, "RISA_NOTICES_DIR", ".notices", h);
  const here = word === "notice" ? hereArgs(h) : [];
  return startNode(start, "notice.mjs", [word, ...args, ...here], env);
};

/** A command taking a topic first (watch, status-trim, anchors): its program's start. */
const topical =
  (name: string, go: (topic: string, rest: string[], h: Here, env: Env, start: Start) => number): Command =>
  (_word, args, h, start) => {
    const env = handedOn(h);
    const t = topicArg(args, h);
    if (!t) return refuse(`${name}: name a topic, or run it inside its worktree`);
    return go(t.topic, t.rest, h, env, start);
  };

const watch = topical("watch", (topic, rest, h, env, start) => {
  env.RISA_SESSIONS_DIR = folder(env, "RISA_SESSIONS_DIR", ".sessions", h);
  env.RISA_ASKS_DIR = folder(env, "RISA_ASKS_DIR", ".asks", h);
  return startNode(start, "watch.mjs", [topic, ...rest], env);
});

const statusTrim = topical("status-trim", (topic, rest, _h, env, start) =>
  startNode(start, "status-trim.mjs", [topic, ...rest], env),
);

const anchors = topical("anchors", (topic, rest, h, env, start) => {
  const trunk = h.env.TRUNK || configText(h, "branches.trunk");
  const plans = configText(h, "paths.plans");
  return startNode(start, "anchors.mjs", [topic, "--base", trunk, "--plans", plans, ...rest], env);
});

/** metrics: metrics.mjs with the main checkout and its three logs. */
const metrics: Command = (_word, args, h, start) => {
  const env = handedOn(h);
  return startNode(
    start,
    "metrics.mjs",
    [
      "--main",
      h.main,
      "--run-log",
      folder(env, "RISA_RUN_LOG", ".run-log.jsonl", h),
      "--check-log",
      folder(env, "RISA_CHECK_LOG", ".check-times.log", h),
      "--flake-log",
      folder(env, "RISA_BROWSER_FLAKES", ".browser-flakes.log", h),
      ...args,
    ],
    env,
  );
};

/** wait: lease.sh's wait, on the kind given first (default check). */
const wait: Command = (_word, args, h, start) => {
  const env = handedOn(h);
  const first = args[0] ?? "";
  const [kind, rest] = first !== "" && !first.startsWith("-") ? [first, args.slice(1)] : ["check", args];
  return startScript(start, "lease.sh", ["wait", kind, ...rest], env);
};

/** queue: queue.mjs, under the work switch. */
const queue: Command = (_word, args, h, start) => {
  const env = handedOn(h);
  return workOff("queue", h, env) ?? startNode(start, "queue.mjs", args, env);
};

/** slice: new.sh's slice, under the work switch. */
const slice: Command = (_word, args, h, start) => {
  const env = handedOn(h);
  return workOff("slice", h, env) ?? startScript(start, "new.sh", ["slice", ...args], env);
};

/** Each command's name (its route entry's) to its function. */
export const arms: [string, Command][] = [
  ["ask", ask],
  ["asks", ask],
  ["answer", ask],
  ["skeptic", skeptic],
  ["notice", notice],
  ["watch", watch],
  ["status-trim", statusTrim],
  ["anchors", anchors],
  ["metrics", metrics],
  ["wait", wait],
  ["queue", queue],
  ["slice", slice],
];
