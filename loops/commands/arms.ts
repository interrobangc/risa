// arms.ts: the glue of the commands that were prd.sh's arms (ddd-command-router-1-3), each
// a function of the command map's shape (commands.ts), in the commands context whatever
// context owns its program (the route table's `context` names that owner). Each does what
// its bash arm did after lib.sh's setup: the environment handed on, the defaults, the
// refusals, then the front door's start of its program, named under this loops/ folder as
// the bash named it beside itself. Before the start it writes only by descriptor. The helpers
// the glue modules share (the environment handed on, the refusals, the program starts, the
// children) are in arms-base.ts.
//
// loops/commands/arms-starts.test.mjs holds what each starts (the program, its arguments, folder and
// variables) to the bash arm's rules; loops/commands/arms-logic*.test.mjs hold what start, status-watch,
// tier and test-db start and run, as data.
//
// Run as a file, `node loops/arms.ts status-watch-loop <seconds> <command>` is status-watch's
// loop, started by its function in a process of its own, so a signal can end it at once.
// `node loops/arms.ts parity <rule> <arg>…` prints the answer of a rule copied from the bash
// library (use-node, work-switch, propose-tier, stack-hook) for loops/commands/arms-parity.test.mjs,
// which holds it to the bash function's until the bash library goes (ddd-command-router-1-4).
import { spawn, spawnSync } from "node:child_process";
import {
  closeSync,
  existsSync,
  fstatSync,
  mkdtempSync,
  openSync,
  readSync,
  realpathSync,
  rmdirSync,
  unlinkSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { isatty } from "node:tty";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { Command, Start } from "./commands.ts";
import { HereError, LOOPS_DIR, here, hereName, topicOf } from "./here.ts";
import type { Env, Here } from "./here.ts";
import { configPath, getValue, loadConfig } from "../config/config.ts";
import { docBudgetArgs } from "../config/hooks.ts";
import { onPath } from "../config/host.ts";
import { machineName } from "../config/machine-name.ts";
import { orchestratorLine, startOf } from "./start-facts.ts";
import { SKEPTIC_DIR_VAR, skepticDir } from "../review/skeptic-dir.ts";
import { topicFolder } from "../shared/topic-folder.ts";
import { commandUsage, namesOf } from "./usage.ts";
import { MachineConfigError, loadMachineConfig, workOffLine, workSwitch } from "../config/machine.ts";
import {
  child,
  configText,
  folder,
  handGate,
  handedOn,
  hereArgs,
  isFile,
  nodeChild,
  put,
  refuse,
  shown,
  startAt,
  startNode,
  startScript,
} from "./arms-base.ts";
import { TS_HOOK_ARGS } from "../shared/ts-hook-args.ts";

const require = createRequire(import.meta.url);
// On a call: every command loads this file.
const landingDoor = (): typeof import("../landing/door.ts") => require("../landing/door.ts");

/** The topic argument: the first one unless empty or a flag, else the worktree's; null when neither. */
function topicArg(args: string[], h: Here): { topic: string; rest: string[] } | null {
  const first = args[0] ?? "";
  if (first !== "" && !first.startsWith("-")) return { topic: first, rest: args.slice(1) };
  const name = hereName(h.dir, h.loops, h.top);
  if (!name) return null;
  return { topic: topicOf(name, h.loops, h.prefixes), rest: args };
}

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

/** ask, asks, answer: commands/ask-front.ts with the word; `ask` adds the worktree's session and topic. */
const ask: Command = (word, args, h, start) => {
  const env = handedOn(h);
  env.RISA_ASKS_DIR = folder(env, "RISA_ASKS_DIR", ".asks", h);
  env[SKEPTIC_DIR_VAR] = skepticDir(h.main, env);
  const here = word === "ask" ? hereArgs(h) : [];
  return startNode(start, "commands/ask-front.ts", [word, ...args, ...here], env);
};

/** skeptic: commands/skeptic-front.ts; `skeptic record` adds the worktree's session and topic. */
const skeptic: Command = (_word, args, h, start) => {
  const env = handedOn(h);
  env[SKEPTIC_DIR_VAR] = skepticDir(h.main, env);
  const here = args[0] === "record" ? hereArgs(h) : [];
  return startNode(start, "commands/skeptic-front.ts", [...args, ...here], env);
};

/** notice (notices): attention/notice.ts with the word; `notice` adds the worktree's session and topic. */
const notice: Command = (word, args, h, start) => {
  const env = handedOn(h);
  env.RISA_NOTICES_DIR = folder(env, "RISA_NOTICES_DIR", ".notices", h);
  const here = word === "notice" ? hereArgs(h) : [];
  return startNode(start, "attention/notice.ts", [word, ...args, ...here], env);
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
  return startNode(start, "commands/watch-front.ts", [topic, ...rest], env);
});

const statusTrim = topical("status-trim", (topic, rest, _h, env, start) =>
  startNode(start, "planning/status-trim.ts", [topic, ...rest], env),
);

const anchors = topical("anchors", (topic, rest, h, env, start) => {
  const trunk = h.env.TRUNK || configText(h, "branches.trunk");
  const plans = configText(h, "paths.plans");
  return startNode(start, "planning/anchors.ts", [topic, "--base", trunk, "--plans", plans, ...rest], env);
});

const orchestratorStart = topical("orchestrator start", (topic, rest, h, env, start) => {
  const trunk = h.env.TRUNK || configText(h, "branches.trunk");
  const plans = configText(h, "paths.plans");
  return startNode(start, "build/start-digest.ts", [topic, "--base", trunk, "--plans", plans, ...rest], env);
});

/** orchestrator start <topic>: the wave's start digest (RISA-2214); any other first word, the usage. */
const orchestrator: Command = (word, args, h, start) => {
  if (args[0] !== "start") {
    put(2, commandUsage(namesOf(h), "orchestrator"));
    return 2;
  }
  return orchestratorStart(word, args.slice(1), h, start);
};

/** metrics: cost/metrics.ts with the main checkout (whose run log it finds), its other two logs and the skeptic record folder. */
const metrics: Command = (_word, args, h, start) => {
  const env = handedOn(h);
  return startNode(
    start,
    "cost/metrics.ts",
    [
      "--main",
      h.main,
      "--check-log",
      folder(env, "RISA_CHECK_LOG", ".check-times.log", h),
      "--flake-log",
      folder(env, "RISA_BROWSER_FLAKES", ".browser-flakes.log", h),
      "--skeptic-dir",
      skepticDir(h.main, env),
      ...args,
    ],
    env,
  );
};

/** wait: `any`, the session's one wait (sessions/wait-any.ts); else lease.sh's wait, on the kind given first (default check). */
const wait: Command = (_word, args, h, start) => {
  const env = handedOn(h);
  if (args[0] === "any") {
    env.RISA_ASKS_DIR = folder(env, "RISA_ASKS_DIR", ".asks", h);
    return startNode(start, "sessions/wait-any.ts", ["--main", h.main, ...args.slice(1)], env);
  }
  const first = args[0] ?? "";
  const [kind, rest] = first !== "" && !first.startsWith("-") ? [first, args.slice(1)] : ["check", args];
  return startScript(start, "lease.sh", ["wait", kind, ...rest], env);
};

/** queue: commands/queue-front.ts, under the work switch. */
const queue: Command = (_word, args, h, start) => {
  const env = handedOn(h);
  return workOff("queue", h, env) ?? startNode(start, "commands/queue-front.ts", args, env);
};

/** slice: commands/new.sh's slice, under the work switch. */
const slice: Command = (_word, args, h, start) => {
  const env = handedOn(h);
  return workOff("slice", h, env) ?? startScript(start, "commands/new.sh", ["slice", ...args], env);
};

/** `--on <machine>` or `--on=<machine>` taken out of ARGS; ON null when it isn't there, "" when it names none. */
function onOpt(args: string[]): { on: string | null; rest: string[] } {
  const at = args.findIndex((a) => a === "--on" || a.startsWith("--on="));
  if (at < 0) return { on: null, rest: args };
  const word = args[at] ?? "";
  const next = args[at + 1] ?? "";
  const on = word === "--on" ? (next.startsWith("-") ? "" : next) : word.slice("--on=".length);
  return { on, rest: [...args.slice(0, at), ...args.slice(at + (word === "--on" ? 2 : 1))] };
}

/** TOPIC marked for the machine ON, which starts it in its turn (hand-start.ts keepFor); nothing starts here. */
function startOn(topic: string, on: string, h: Here, env: Env): number {
  const { backlogRunner } = require("./hotfix-item.ts") as typeof import("./hotfix-item.ts");
  const backlog = backlogRunner(h, env);
  const read = backlog(["prd", "show", topic, "--json"]);
  let row = null;
  try {
    if (read.status === 0) row = JSON.parse(read.out) as { flags: string[]; state: string };
  } catch {
    // fallback: an answer that isn't the row's refuses below, as one that can't be read
    row = null;
  }
  const kept = handGate().keepFor(topic, on, { row, at: startAt(h, env) });
  if (kept.ok === false) return refuse(`start: ${topic} isn't marked for ${on}: ${kept.why}`);
  if (backlog(["prd", "set", topic, ...kept.set]).status !== 0)
    return refuse(`start: ${topic}'s row couldn't be marked for ${on} (above)`);
  put(1, `${topic} is kept for ${on}, whose dispatcher starts it in its turn.\n`);
  return 0;
}

/**
 * start: the topic, `--by-user` and `--on` taken out wherever they stand; another machine named: its mark on the
 * row, and no more; the work switch; the topic's worktree there: the hint; else the design gate (a child, its stdout
 * read), what the topic needs of this machine and its claim (hand-start.ts), and commands/new.sh's prd, as a child: a
 * start that makes no worktree gives the claim back.
 */
const startTopic: Command = (_word, args, h) => {
  const env = handedOn(h);
  if ((args[0] ?? "") === "") return refuse("start: name a topic");
  // --by-user: the user starts a design topic its review hasn't cleared (RISA-1412).
  const byUser = args.includes("--by-user");
  const { on, rest } = onOpt(args.filter((a) => a !== "--by-user"));
  if (on === "") return refuse("start: --on needs a machine's name");
  // The topic wherever --by-user stands: the gate is asked about the one started (RISA-2989).
  const name = rest[0] ?? "";
  // commands/new.sh's own rule, read before the folder check below may clear anything (PR #574).
  if (!/^[a-z0-9][a-z0-9-]*$/.test(name))
    return refuse(
      `refused: topic "${name}": lowercase letters, digits and dashes, starting with a letter or digit`,
    );
  const here = on !== null && on === machineName(env);
  if (on !== null && !here) return startOn(name, on, h, env);
  const off = workOff("start", h, env);
  if (off !== null) return off;
  const dir = `${h.loops}/${name}`;
  // A folder there is the topic's worktree only when git lists it on a prd/ branch (RISA-2232).
  const prdPrefix = getValue(h.config, "branches.prefixes.prd").value;
  const there = topicFolder({
    main: h.main,
    dir,
    prefix: typeof prdPrefix === "string" ? prdPrefix : "prd/",
  });
  if (there.state === "refused") return refuse(`start: ${there.line}`);
  if (there.state === "stray") put(1, `${there.clear()}\n`);
  if (there.state === "worktree") {
    put(
      1,
      `Worktree ${name} already exists at ${dir}.\n\nOpen its orchestrator in a new terminal:\n` +
        `  ${orchestratorLine(name, dir, startOf("prd", name, h.main, { env }))}\n`,
    );
    return 0;
  }
  // A design topic starts only on a design review's go for its current plan.
  const node = onPath("node", env);
  const gate = node
    ? spawnSync(node, [join(LOOPS_DIR, "commands", "skeptic-front.ts"), "gate", name], {
        env: { ...env, [SKEPTIC_DIR_VAR]: skepticDir(h.main, env) },
        stdio: ["inherit", "pipe", "inherit"],
        encoding: "utf8",
      })
    : null;
  if (!node) put(2, "risa: node: command not found\n");
  if (gate?.status !== 0) {
    const why = (gate?.stdout ?? "").replace(/\n+$/, "");
    if (why === "")
      return refuse(`start: the design review gate failed for ${name} (above), so it didn't start`);
    if (!byUser) return refuse(`start: ${name}: ${why} (--by-user starts it anyway, on the user's word)`);
    put(1, `${name}: ${why}: starting it anyway, on the user's word (--by-user).\n`);
  }
  const claim = handGate().handStart(name, { kind: "lane", here }, startAt(h, env));
  if (claim.ok === false) return refuse(`start: ${name} isn't started here: ${claim.why}`);
  const made = shown(join(LOOPS_DIR, "commands/new.sh"), ["prd", ...rest], h.dir, env);
  if (made !== 0) {
    const left = existsSync(dir) ? "" : claim.giveBack();
    if (left) put(2, `start: ${name}: ${left}\n`);
  }
  return made;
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
 * The status-watch loop: commands/ls.sh's output (both streams) collected, then the screen cleared
 * (a terminal only), the output and the time line, then the sleep. SIGINT or SIGTERM: a new
 * line and exit 0, at once, the status script stopped (SIGTERM adds the line bash gave for
 * the child it ended). Its reader gone (`| head`), a write fails: the status script stopped,
 * exit 141, as bash's loop died of SIGPIPE. A status script ended by SIGINT or SIGTERM draws no
 * frame: a Ctrl-C reaches it too, and its end may be read before the loop's own signal (RISA-6171).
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
  const ls = join(LOOPS_DIR, "commands/ls.sh");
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
      after(Number(every) * 1000, tick);
    };
    try {
      child = spawn(ls, [], { stdio: ["inherit", fd, fd] });
    } catch {
      done(true);
      return;
    }
    child.on("error", () => done(true));
    child.on("exit", (code: number | null, signal: NodeJS.Signals | null) => {
      if (signal !== "SIGINT" && signal !== "SIGTERM") return done(code !== 0);
      child = null;
      closeSync(fd);
      after(Number(every) * 1000, tick);
    });
  };
  tick();
}

/** The longest wait setTimeout holds; past it the wait is 1 ms (RISA-2152). */
const MAX_TIMEOUT = 2 ** 31 - 1;

/** Runs THEN after MS, a long wait in pieces setTimeout holds, as bash's sleep waited. */
function after(ms: number, then: () => void): void {
  if (ms > MAX_TIMEOUT) setTimeout(() => after(ms - MAX_TIMEOUT, then), MAX_TIMEOUT);
  else setTimeout(then, ms);
}

/** The local time, as `date '+%H:%M:%S'`. */
function clock(): string {
  const d = new Date();
  return [d.getHours(), d.getMinutes(), d.getSeconds()].map((n) => String(n).padStart(2, "0")).join(":");
}

/**
 * The environment the backlog runs with, as `backlog_config` (backlog-config.sh) leaves it,
 * run in the main checkout: when RISA_CONFIG is unset or its found mark and the machine file
 * exists, the config of the project the machine config maps the folder to, the found mark
 * gone; null where it returns 2 (a machine config that doesn't load, a project with no config).
 */
function backlogEnv(h: Here, env: Env): Env | null {
  const out: Env = { ...env };
  const machine = env.RISA_MACHINE_CONFIG ?? `${env.HOME ?? ""}/.risa/machine.json`;
  if ((env.RISA_CONFIG || "") !== "" && env.RISA_CONFIG !== (env.RISA_CONFIG_FOUND ?? "")) return out;
  if (!machine || !isFile(resolve(h.main, machine))) return out;
  const listed = nodeChild("config/machine.ts", ["repo", "--cwd", h.main], h.main, env, "ignore");
  if (listed.status === 1) return out;
  if (listed.status !== 0) return null;
  const where = nodeChild(
    "config/config.ts",
    ["where", listed.out.split("\n")[0] ?? ""],
    h.main,
    env,
    "ignore",
  );
  if (where.status !== 0) return null;
  out.RISA_CONFIG = where.out;
  delete out.RISA_CONFIG_FOUND;
  return out;
}

/** Whether ROWS (the backlog's `prd list --json`, as read) flag TOPIC's row standing; unreadable: true. */
function rowStanding(rows: string, topic: string): boolean {
  let parsed: any;
  try {
    parsed = JSON.parse(rows);
  } catch {
    return true;
  }
  try {
    return Boolean(parsed.find((r: any) => r.topic === topic)?.flags?.includes("standing"));
  } catch {
    return false;
  }
}

/**
 * The plan checker's arguments for BASE...TIP, as `propose_tier` (landing-lib.sh) builds them: the
 * branch (else TIP when it names one) for the wave cap, `--standing` when it has the topic
 * prefix and the backlog's row list fails or flags its row standing.
 */
function proposeArgs(h: Here, env: Env, base: string, tip: string, branch: string): string[] {
  let b = branch;
  if (
    !b &&
    child("git", ["-C", h.main, "show-ref", "--verify", "--quiet", `refs/heads/${tip}`], h.dir, env)
      .status === 0
  )
    b = tip;
  const wave: string[] = [];
  if (b) {
    wave.push("--branch", b);
    if (b.startsWith(h.prefixes.prd)) {
      const benv = backlogEnv(h, env);
      const rows =
        benv &&
        child(
          "node",
          [...TS_HOOK_ARGS, join(LOOPS_DIR, "commands/backlog-front.ts"), "prd", "list", "--json"],
          h.main,
          benv,
          "ignore",
        );
      if (!rows || rows.status !== 0 || rowStanding(rows.out, b.slice(h.prefixes.prd.length)))
        wave.push("--standing");
    }
  }
  return ["--propose", "--repo", h.main, "--base", base, "--head", tip, ...wave];
}

/** tier: the tier the branch's diff from the trunk (or --base) should wait for, and why. */
const tier: Command = (_word, args, h, _start) => {
  const env = handedOn(h);
  let base = h.env.TRUNK || configText(h, "branches.trunk");
  const prd = getValue(h.config, "tool.prd").value;
  const usage = `usage: ${typeof prd === "string" ? prd : ""} tier [--base <ref>]`;
  for (let i = 0; i < args.length; i += 2) {
    if (args[i] !== "--base") return refuse(usage);
    // No value: bash's `${2:?usage}` printed its own file and line; the usage line now.
    if (!args[i + 1]) return refuse(usage);
    base = args[i + 1] as string;
  }
  const tip = child("git", ["rev-parse", "HEAD"], h.dir, env);
  if (tip.status !== 0) return refuse("not in a git worktree");
  const ref = child("git", ["branch", "--show-current"], h.dir, env).out;
  // A landing's own branch is proposed for as the one it lands: its row, its wave cap. On none, a check of a
  // landing is told which.
  const { LANDING_BRANCH, landingOfRef } = landingDoor();
  const branch = landingOfRef(ref) ?? (ref || h.env[LANDING_BRANCH] || "");
  const proposed = nodeChild("check-plan.mjs", proposeArgs(h, env, base, tip.out, branch), h.dir, env);
  if (proposed.status !== 0) return refuse(`can't propose a tier for ${base}...HEAD`);
  // `read -r` per line: leading and trailing blanks go.
  const [ptier = "", pwhy = ""] = proposed.out
    .split("\n")
    .map((l: string) => l.replace(/^[ \t]+|[ \t]+$/g, ""));
  put(1, `${ptier} (${pwhy})\n`);
  // The doc budget land refuses on, ahead of the tier's CI time (RISA-2550): a warning only.
  const budget = stackHook(h, env, "docBudget");
  if (budget) {
    const args = docBudgetArgs(base, tip.out, h.main);
    const r = child(
      "bash",
      ["-c", `${budget.command} "$@"`, "docBudget", ...args],
      budget.top,
      env,
      "ignore",
    );
    if (r.status === 1)
      put(
        1,
        `${r.out ? `${r.out}\n` : ""}warning: HEAD grows a doc past its budget (the config's docBudget hook): land refuses it, and \`ci run\` won't request a run: trim it first\n`,
      );
  }
  if (child("git", ["status", "--porcelain"], h.dir, env).out !== "")
    put(2, "(uncommitted changes don't count: commit them first)\n");
  return 0;
};

/**
 * test-db (testdb): `use` or `create` alone gets the worktree's name; then the config's testDb
 * hook, as `stack_hook` runs it: in the main checkout of the config's root, a fresh bash under
 * the strict options in this process's place, so its output streams and stdin passes.
 */
const testDb: Command = (_word, args, h, start) => {
  const env = handedOn(h);
  let argv = args;
  if (argv.length === 1 && (argv[0] === "use" || argv[0] === "create")) {
    const name = hereName(h.dir, h.loops, h.top);
    if (name) argv = [argv[0], name];
  }
  const hook = stackHook(h, env, "testDb");
  if (!hook) return refuse("risa.json: no value for hooks.testDb", 127);
  const bash = onPath("bash", env);
  if (!bash) return refuse("risa: bash: command not found", 127);
  process.chdir(hook.top);
  return start(bash, hookArgv(hook.command, "testDb", argv), hookEnv(env, hook.top, h));
};

/**
 * The config's hook NAME as `stack_hook` (lib.sh) finds it: its command, and the folder it
 * runs in, the main checkout of the config's root (the root when it is in no checkout); null
 * when the config sets none.
 */
function stackHook(h: Here, env: Env, name: string): { command: string; top: string } | null {
  const hook = getValue(h.config, `hooks.${name}`).value;
  if (hook === undefined) return null;
  const command = Array.isArray(hook) ? hook.join("\n") : String(hook);
  const root = loadConfig({ path: configPath(h.env, h.dir, join(LOOPS_DIR, "..")), env: h.env }).root;
  const list = child("git", ["-C", root, "worktree", "list", "--porcelain"], h.dir, env, "ignore");
  const first = list.status === 0 ? /^worktree (.*)$/.exec(list.out.split("\n")[0] ?? "")?.[1] : undefined;
  return { command, top: first || root };
}

/** A fresh bash's arguments running COMMAND, as hook NAME, with ARGS, under the strict options. */
const hookArgv = (command: string, name: string, args: string[]): string[] =>
  // The hook on a line of its own: bash names the line of an error past the first, as it did.
  ["bash", "-c", `set -euo pipefail\n${command} "$@"`, name, ...args];

/** ENV with PWD at TOP and OLDPWD where it was, as bash's `cd` leaves them (changes ENV). */
function hookEnv(env: Env, top: string, h: Here): Env {
  env.OLDPWD = env.PWD ?? h.dir;
  env.PWD = top;
  return env;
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
  ["orchestrator", orchestrator],
  ["metrics", metrics],
  ["wait", wait],
  ["queue", queue],
  ["slice", slice],
  ["start", startTopic],
  ["status-watch", statusWatch],
  ["tier", tier],
  ["test-db", testDb],
];

/** The first word of `node arms.ts` that prints a rule's answer for the parity test (no command's name). */
const PARITY = "parity";

/**
 * Each rule copied from the bash library, its answer printed as loops/commands/arms-parity.test.mjs
 * compares it with the bash function's, sourced, in the same folder and environment. Each
 * starts from the environment handed on, as the commands do (its Node line on stderr).
 */
const parityRules: Record<string, (h: Here, args: string[]) => number> = {
  /** `use_node`: the folder put first on PATH, or `path same`. */
  "use-node": (h) => {
    const before = h.env.PATH ?? "";
    const after = handedOn(h).PATH ?? "";
    put(1, after === before ? "path same\n" : `path first ${after.slice(0, -before.length - 1)}\n`);
    return 0;
  },
  /** `work_switch WHO`: `on`, else its line and code. */
  "work-switch": (h, [who = ""]) => workOff(who, h, handedOn(h)) ?? (put(1, "on\n"), 0),
  /** `propose_tier BASE TIP "" BRANCH`: the plan checker's arguments, one `arg` line each. */
  "propose-tier": (h, [base = "", tip = "", branch = ""]) => {
    put(
      1,
      proposeArgs(h, handedOn(h), base, tip, branch)
        .map((a) => `arg ${a}\n`)
        .join(""),
    );
    return 0;
  },
  /** `stack_hook NAME ARG…`: the hook run where and as test-db runs it, its code; none: 127. */
  "stack-hook": (h, [name = "", ...args]) => {
    const env = handedOn(h);
    const hook = stackHook(h, env, name);
    if (!hook) return refuse(`risa.json: no value for hooks.${name}`, 127);
    const r = spawnSync("bash", hookArgv(hook.command, name, args).slice(1), {
      cwd: hook.top,
      env: hookEnv(env, hook.top, h),
      stdio: "inherit",
    });
    return r.status ?? 1;
  },
};

/** `node arms.ts parity <rule> <arg>…`: the setup as lib.sh's, then the rule's answer; its code. */
function parity([rule = "", ...args]: string[]): number {
  const run = parityRules[rule];
  if (!run) return refuse(`arms.ts parity: the rules are ${Object.keys(parityRules).join(", ")}`, 2);
  const pwd = process.env.PWD;
  const dir = pwd && realpathSync(pwd) === process.cwd() ? pwd : process.cwd();
  try {
    return run(here(dir, process.env), args);
  } catch (e) {
    if (!(e instanceof HereError)) throw e;
    return refuse(e.message, e.code);
  }
}

/** Run as a file (`node loops/arms.ts <word> …`): the word's work; imported, nothing runs. */
const asFile: Record<string, (args: string[]) => void> = {
  [WATCH_LOOP]: ([every = "5", prd = ""]) => watchLoop(every, prd),
  [PARITY]: (args) => {
    process.exitCode = parity(args);
  },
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
