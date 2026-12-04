// arms.ts: the glue of the commands that were prd.sh's arms (ddd-command-router-1-3), each
// a function of the command map's shape (commands.ts), in the commands context whatever
// context owns its program (the route table's `context` names that owner). Each does what
// its bash arm did after lib.sh's setup: the environment handed on, the defaults, the
// refusals, then the front door's start of its program, named under this loops/ folder as
// the bash named it beside itself. Before the start it writes only by descriptor.
//
// The records (loops/arms-starts.test.mjs and loops/arms-logic.test.mjs, their golden files
// under sample-project/) hold what each starts and prints to what the bash arm did.
//
// Run as a file, `node loops/arms.ts status-watch-loop <seconds> <command>` is status-watch's
// loop, started by its function in a process of its own, so a signal can end it at once.
import { execFileSync, spawn, spawnSync } from "node:child_process";
import {
  closeSync,
  existsSync,
  fstatSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readSync,
  realpathSync,
  rmdirSync,
  statSync,
  unlinkSync,
  writeSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { isatty } from "node:tty";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { Command, Start } from "./commands.ts";
import { LOOPS_DIR, hereName, nodeDir, topicOf } from "./here.ts";
import type { Env, Here } from "./here.ts";
import { getValue } from "./config.mjs";
import { onPath } from "./host.mjs";
import { MachineConfigError, loadMachineConfig, workOffLine, workSwitch } from "./machine.mjs";

/** Writes TEXT whole to descriptor FD; false when the reader has gone (a closed pipe). */
function put(fd: number, text: string): boolean {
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

/** The model the hint's orchestrator runs on (prd.sh's `agent_model`). */
const AGENT_MODEL = "opus";

/**
 * start: the topic as typed first, `--by-user` taken out, the work switch; the topic's
 * worktree there: the hint; else the design gate (a child, its stdout read) and new.sh's prd.
 */
const startTopic: Command = (_word, args, h, start) => {
  const env = handedOn(h);
  const topic = args[0] ?? "";
  if (topic === "") return refuse("start: name a topic");
  // --by-user: the user starts a design topic its review hasn't cleared (RISA-1412).
  const byUser = args.includes("--by-user");
  const rest = args.filter((a) => a !== "--by-user");
  const off = workOff("start", h, env);
  if (off !== null) return off;
  const dir = `${h.loops}/${topic}`;
  if (existsSync(dir) && statSync(dir).isDirectory()) {
    put(
      1,
      `Worktree ${topic} already exists at ${dir}.\n\nOpen its orchestrator in a new terminal:\n` +
        `  cd ${dir} && ${LOOPS_DIR}/session.sh prd-${topic} -- --model ${AGENT_MODEL} --remote-control prd-${topic} "$(${LOOPS_DIR}/prompt.sh orchestrator ${topic})"\n`,
    );
    return 0;
  }
  // A design topic starts only on a design review's go for its current plan.
  const node = onPath("node", env);
  const gate = node
    ? spawnSync(node, [join(LOOPS_DIR, "skeptic.mjs"), "gate", topic], {
        env: { ...env, RISA_SKEPTIC_DIR: folder(env, "RISA_SKEPTIC_DIR", ".skeptic", h) },
        stdio: ["inherit", "pipe", "inherit"],
        encoding: "utf8",
      })
    : null;
  if (!node) put(2, "risa: node: command not found\n");
  if (gate?.status !== 0) {
    const why = (gate?.stdout ?? "").replace(/\n+$/, "");
    if (why === "")
      return refuse(`start: the design review gate failed for ${topic} (above), so it didn't start`);
    if (!byUser) return refuse(`start: ${topic}: ${why} (--by-user starts it anyway, on the user's word)`);
    put(1, `${topic}: ${why}: starting it anyway, on the user's word (--by-user).\n`);
  }
  return startScript(start, "new.sh", ["prd", ...rest], env);
};

/** The first word of `node arms.ts` that runs the status-watch loop (no command's name). */
const WATCH_LOOP = "status-watch-loop";

/** status-watch: the seconds checked, then the loop in a Node process of its own (this file). */
const statusWatch: Command = (_word, args, h, start) => {
  const env = handedOn(h);
  const every = args[0] || "5";
  if (!/^[0-9]+$/.test(every) || Number(every) <= 0)
    return refuse("status-watch takes a whole number of seconds (default 5)");
  const tool = getValue(h.config, "tool.prd").value;
  const prd = typeof tool === "string" ? tool : "";
  // The front door's own Node: the project's may be too old to run TypeScript.
  return start(process.execPath, ["node", fileURLToPath(import.meta.url), WATCH_LOOP, every, prd], env);
};

/**
 * The status-watch loop: ls.sh's output (both streams) collected, then the screen cleared
 * (a terminal only), the output and the time line, then the sleep. SIGINT or SIGTERM: a new
 * line and exit 0, at once, the status script stopped (SIGTERM adds the line bash gave for
 * the child it ended). Its reader gone (`| head`), a write fails: the status script stopped,
 * exit 141, as bash's loop died of SIGPIPE.
 */
function watchLoop(every: string, prd: string): void {
  let child: ReturnType<typeof spawn> | null = null;
  const out = (text: string) => {
    if (put(1, text)) return;
    child?.kill();
    process.exit(141);
  };
  const stop = (signal: NodeJS.Signals) => {
    child?.kill(signal);
    if (signal === "SIGTERM") put(2, "Terminated: 15\n");
    out("\n");
    process.exit(0);
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  const ls = join(LOOPS_DIR, "ls.sh");
  const tick = () => {
    // Both streams to one unlinked file, so their lines keep the order they were written in.
    // A private folder, the file made new in it (never one already there), both gone at once.
    const dir = mkdtempSync(join(tmpdir(), "risa-status-watch-"));
    const path = join(dir, "out");
    const fd = openSync(path, "wx+", 0o600);
    unlinkSync(path);
    rmdirSync(dir);
    const done = (failed: boolean) => {
      child = null;
      const buf = Buffer.alloc(fstatSync(fd).size);
      for (let at = 0; at < buf.length;) {
        const n = readSync(fd, buf, at, buf.length - at, at);
        if (n === 0) break;
        at += n;
      }
      closeSync(fd);
      let text = buf.toString("utf8").replace(/\n+$/, "");
      if (failed) text += `\n(${prd} status failed; retrying)`;
      if (isatty(1)) out("\u001b[H\u001b[2J\u001b[3J");
      out(`${text}\n\n${clock()}  ·  every ${every}s  ·  Ctrl-C to stop\n`);
      setTimeout(tick, Number(every) * 1000);
    };
    try {
      child = spawn(ls, [], { stdio: ["inherit", fd, fd] });
    } catch {
      done(true);
      return;
    }
    child.on("error", () => done(true));
    child.on("exit", (code) => done(code !== 0));
  };
  tick();
}

/** The local time, as `date '+%H:%M:%S'`. */
function clock(): string {
  const d = new Date();
  return [d.getHours(), d.getMinutes(), d.getSeconds()].map((n) => String(n).padStart(2, "0")).join(":");
}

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
  ["start", startTopic],
  ["status-watch", statusWatch],
];

/** Run as a file (`node loops/arms.ts <word> …`): the word's work; imported, nothing runs. */
const asFile: Record<string, (args: string[]) => void> = {
  [WATCH_LOOP]: ([every = "5", prd = ""]) => watchLoop(every, prd),
};
/** Whether this module is the file Node was started on. */
function runAsFile(): boolean {
  try {
    return (
      !!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))
    );
  } catch {
    return false;
  }
}
if (runAsFile()) {
  const run = asFile[process.argv[2] ?? ""];
  if (!run) {
    put(2, `arms.ts: run as a file it takes one of: ${Object.keys(asFile).join(", ")}\n`);
    process.exit(2);
  }
  run(process.argv.slice(3));
}
