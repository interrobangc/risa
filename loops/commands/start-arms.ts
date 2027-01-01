// start-arms.ts: the glue of plan and inbox, the session starts that were prd.sh's arms
// (ddd-command-router-1-3-3), each a function of the command map's shape (commands.ts). Their
// own steps are TypeScript; the bash library's functions they call (work_switch,
// backlog_id_normalize) run through the library runner (commands/arms-checkout.ts), never copied. The
// helpers whose answer they read (the captain, the prompt, the inbox
// keeper's home) run as children, as the arms ran them.
//
// loops/commands/arms-plan.test.mjs holds what each starts (the session, its folder and model, the
// helpers run) to what the bash arm did.
import { existsSync, mkdirSync, realpathSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import type { Command, Start } from "./commands.ts";
import { LOOPS_DIR, nodeSeen } from "./here.ts";
import type { Env, Here } from "./here.ts";
import { getValue } from "../config/config.ts";
import {
  backgroundLine,
  child,
  handGate,
  handedOn,
  nodeChild,
  programStart,
  put,
  refuse,
  shown,
  startAt,
} from "./arms-base.ts";
import { libChild } from "./arms-checkout.ts";
import { MachineConfigError, loadMachineConfig } from "../config/machine.ts";
import { describe } from "../roles/door.ts";
import { inboxModel } from "../sessions/door.ts";
import { backlogStart, startOf } from "./start-facts.ts";

/** TEXT as one word, as bash's `printf %q` writes it. */
export function shellWord(text: string): string {
  if (text === "") return "''";
  if ([...text].some((c) => c.charCodeAt(0) < 0x20 || c.charCodeAt(0) === 0x7f)) {
    const esc = (c: string): string => {
      if (c === "\n") return "\\n";
      if (c === "\t") return "\\t";
      if (c === "\r") return "\\r";
      if (c === "\\") return "\\\\";
      if (c === "'") return "\\'";
      const n = c.charCodeAt(0);
      return n < 0x20 || n === 0x7f ? `\\${n.toString(8).padStart(3, "0")}` : c;
    };
    return `$'${[...text].map(esc).join("")}'`;
  }
  const quoted = text.replace(/[^A-Za-z0-9_./:@%+,=^-]/g, (c) => `\\${c}`);
  // A leading ~ or # would be read as a home folder or a comment.
  return /^[~#]/.test(text) ? `\\${quoted}` : quoted;
}

/** Starts the script FILE (under this loops/ folder) with ARGS in DIR, as `cd DIR && exec`. */
function startIn(start: Start, dir: string, file: string, args: string[], env: Env): number {
  process.chdir(dir);
  const path = join(LOOPS_DIR, file);
  return start(path, [path, ...args], { ...env, PWD: dir }, { runs: true });
}

/** `--model <m>` or `--model=<m>` taken out of ARGS; a refusal line when it names no model. */
function modelOpt(word: string, args: string[]): { model: string; rest: string[] } | { refused: string } {
  const needs = `${word}: --model needs a model name (e.g. opus)`;
  let model = "";
  const rest: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i] ?? "";
    if (a === "--model") {
      const next = args[i + 1] ?? "";
      if (next === "" || next.startsWith("-")) return { refused: needs };
      model = next;
      i++;
    } else if (a.startsWith("--model=")) {
      model = a.slice("--model=".length);
      if (model === "") return { refused: needs };
    } else rest.push(a);
  }
  return { model, rest };
}

/** The config's backlog id prefix and former prefix as lib.sh sets them (`<prefix>-`; the former "" when unset). */
function idPrefixes(h: Here): { id: string; former: string } {
  const id = `${String(getValue(h.config, "backlog.idPrefix").value ?? "")}-`;
  const was = getValue(h.config, "backlog.formerIdPrefix").value;
  return { id, former: was === undefined ? "" : `${String(was)}-` };
}

/** Whether A is PREFIX followed by a digit (the arm's `"$prefix"[0-9]*`). */
const idOf = (a: string, prefix: string): boolean =>
  a.startsWith(prefix) && /^[0-9]/.test(a.slice(prefix.length));

/**
 * plan: the arm's steps in its order. With no topic, the backlog session in the main checkout
 * under a new captain's name; with one, the work switch, the items, the planner's worktree,
 * then the session start here (--open with a terminal), its background launch (--open
 * without one) or the printed start line.
 */
const plan: Command = (_word, args, h, start) => {
  const env = handedOn(h);
  const opt = modelOpt("plan", args);
  if ("refused" in opt) return refuse(opt.refused);
  const rest = opt.rest;
  const first = rest[0] ?? "";
  const topicless = first === "" || first === "--open";
  const workOff = () => libChild("work_switch", ["plan"], h.dir, env, {}, { stdout: "inherit" }).status;
  // With no model named, the topic's row is read for one: that can fetch the whole store, which work that is off
  // has no use for (RISA-6076).
  if (!topicless && !opt.model) {
    const off = workOff();
    if (off !== 0) return off;
  }
  // The model named here, else what the session's own record, if it has one, and its topic's row say; its program
  // follows. A model no program runs is refused before anything is made.
  const program = programStart("plan", {
    kind: topicless ? "backlog" : "plan",
    role: topicless ? null : "topic-planner",
    asked: opt.model,
    env,
    ...(opt.model
      ? {}
      : {
          choose: () => (topicless ? backlogStart(h.main, { env }) : startOf("plan", first, h.main, { env })),
        }),
  });
  if ("refused" in program) return refuse(program.refused);
  // With no topic it is the backlog session's own, unless one is named.
  const model =
    program.model || opt.model || (program.other ? "" : describe("backlog", { when: "open" }).model.claude);
  if (first === "" || first === "--open") {
    if (rest.length > 1) return refuse("plan: give a topic before other arguments");
    // Its display name is a captain's (captain.ts), unlike the last; the record stays backlog.
    const sessions = env.RISA_SESSIONS_DIR || `${h.loops}/.sessions`;
    const captain = nodeChild("sessions/captain.ts", ["next"], h.dir, {
      ...env,
      RISA_SESSIONS_DIR: sessions,
    });
    if (captain.status !== 0) return refuse("plan: couldn't pick the backlog session's captain");
    const prompt = child(join(LOOPS_DIR, "prompt.sh"), ["backlog"], h.main, {
      ...env,
      ...program.promptEnv,
      PWD: h.main,
      RISA_CAPTAIN: captain.out,
    }).out;
    const words = program.words({ model, remote: captain.out });
    if (program.other) put(2, backgroundLine("plan", "backlog", program));
    const sessionArgs = [
      "backlog",
      "--kind",
      "backlog",
      ...program.by,
      ...program.flags,
      "--",
      ...words,
      prompt,
    ];
    return startIn(start, h.main, "sessions/session.sh", sessionArgs, env);
  }
  // A model named: refused above where no program runs it, whatever the switch says.
  if (opt.model) {
    const off = workOff();
    if (off !== 0) return off;
  }
  const topic = first;
  let open = false;
  const items: string[] = [];
  const prefix = idPrefixes(h);
  for (const a of rest.slice(1)) {
    if (a === "--open") open = true;
    else if (idOf(a, prefix.id) || idOf(a, prefix.former || prefix.id))
      items.push(libChild("backlog_id_normalize", [a], h.dir, env, { read: true }).out);
    else return refuse(`plan: unknown argument ${a}`);
  }
  const dir = `${h.loops}/plan-${topic}`;
  if (!isDir(dir)) {
    // Claimed before its worktree is made, as the dispatcher's planners are (RISA-6299).
    const gate = handGate().handStart(topic, { kind: "plan" }, startAt(h, env));
    if (gate.ok === false) return refuse(`plan: ${topic} isn't started: ${gate.why}`);
    const made = shown(join(LOOPS_DIR, "commands/new.sh"), ["plan", topic], h.dir, env);
    if (made !== 0) {
      const left = isDir(dir) ? "" : gate.giveBack();
      if (left) put(2, `plan: ${topic}: ${left}\n`);
      return made;
    }
  }
  const session = join(LOOPS_DIR, "sessions", "session.sh");
  const promptSh = join(LOOPS_DIR, "prompt.sh");
  const words = program.words({ model, remote: `plan-${topic}` });
  if (open) {
    // No terminal (a tool call, RISA-1421): claude here would run one turn inline and exit, so
    // the session starts in the background (--headless). RISA_OPEN_HERE=1 keeps it here anyway
    // (the tests' in-place path).
    const background = env.RISA_OPEN_HERE !== "1" && (!process.stdin.isTTY || !process.stdout.isTTY);
    if (program.other && !background) put(2, backgroundLine("plan", `plan-${topic}`, program));
    const promptEnv = { ...env, ...program.promptEnv, PWD: dir };
    const prompt = child(promptSh, ["plan", topic, ...items], dir, promptEnv).out;
    const sessionArgs = [
      `plan-${topic}`,
      "--kind",
      "plan",
      "--topic",
      topic,
      ...program.by,
      ...(program.other ? program.flags : background ? ["--headless"] : []),
      "--",
      ...words,
    ];
    return startIn(start, dir, "sessions/session.sh", [...sessionArgs, prompt], env);
  }
  // On another program than the default one the line names it, and whose prompt it renders.
  const flags = [...program.by, ...program.flags].map((f) => `${f} `).join("");
  const promptVars = Object.entries(program.promptEnv)
    .map(([k, v]) => `${k}=${v} `)
    .join("");
  const cmdLine = `cd ${dir} && ${session} plan-${topic} ${flags}-- ${words.map(shellWord).join(" ")} "$(${promptVars}${promptSh} plan ${topic} ${items.join(" ")})"`;
  put(1, `\nStart its planning session in a new terminal (or rerun with --open):\n  ${cmdLine}\n`);
  return 0;
};

/** Whether PATH is a folder (`[[ -d PATH ]]`). */
function isDir(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    // fallback: nothing there (or unreadable) is no folder, as `[[ -d ]]` says
    return false;
  }
}

/** A folder's real path (`cd D && pwd -P`), or "" when it can't be entered. */
function realDir(dir: string): string {
  try {
    return realpathSync(dir);
  } catch {
    // fallback: a folder that can't be entered: the caller checks for ""
    return "";
  }
}

/**
 * inbox: the arm's steps in its order. With an inbox store, the re-run from the inbox keeper's
 * checkout when that is another (the front door started there, RISA_INBOX_FROM marking the
 * hop); then the inbox model, the options, the folder made and checked (outside any repository,
 * no CLAUDE.md, CLAUDE.local.md or AGENTS.md at or above it), the prompt and the session start.
 * --check stops after the folder's checks, exit 0, nothing started: rotate-into.sh runs it before
 * it ends the old inbox session, then this arm again to start the successor (RISA-4100). Passing,
 * --check prints what it read as `inbox-check <key> <value>` lines (tab-separated): keeper (the
 * checkout it ran in), model and node (RISA_NODE_SEEN's text, when a `node -v` was asked), which
 * rotate-into.sh hands the start, so a rotation reads each once (RISA-4573).
 */
const inbox: Command = (_word, args, h, start) => {
  const env = handedOn(h);
  // With an inbox store (the config's inbox group) it is one session for every project on
  // this machine, opened from the inbox keeper's main checkout (inbox-keeper.ts inbox-repo), so its
  // record, name and prompt are the same whichever project runs this. RISA_INBOX_FROM marks
  // the hop, so it is made once; an inherited RISA_SESSIONS_DIR moves to the keeper's (RISA-1072).
  if (!env.RISA_INBOX_FROM && getValue(h.config, "inbox.repo").value !== undefined) {
    const keeper = nodeChild("fleet/inbox-keeper.ts", ["inbox-repo"], h.dir, env);
    if (keeper.status !== 0) return refuse("inbox: no repo in the machine config has an inbox group");
    const home = keeper.out;
    if (home !== "" && realDir(home) !== realDir(h.main) && realDir(home) !== "") {
      const hop: Env = { ...env, PWD: home, RISA_INBOX_FROM: h.main };
      const seen = nodeSeen(h.dir, h.main, env);
      if (seen) hop.RISA_NODE_SEEN = seen;
      if (env.RISA_SESSIONS_DIR) hop.RISA_SESSIONS_DIR = `${home}/.loops/.sessions`;
      process.chdir(home);
      // The front door's own Node, as prd.sh's start of it found one new enough.
      return start(process.execPath, ["node", join(LOOPS_DIR, "commands/cli.ts"), "inbox", ...args], hop);
    }
  }
  delete env.RISA_INBOX_FROM;
  let model = "";
  let dir = env.RISA_INBOX_DIR || `${env.HOME ?? ""}/.risa/inbox`;
  let managed: string[] = [];
  let headless: string[] = [];
  let check = false;
  for (let i = 0; i < args.length; i++) {
    const a = args[i] ?? "";
    const next = args[i + 1] ?? "";
    if (a === "--model") {
      if (next === "" || next.startsWith("-")) return refuse("inbox: --model needs a model name (e.g. opus)");
      model = next;
      i++;
    } else if (a.startsWith("--model=")) {
      model = a.slice("--model=".length);
      if (model === "") return refuse("inbox: --model needs a model name (e.g. opus)");
    } else if (a === "--dir") {
      if (next === "") return refuse("inbox: --dir needs a directory");
      dir = next;
      i++;
    } else if (a === "--managed") managed = ["--managed"];
    else if (a === "--headless") headless = ["--headless"];
    else if (a === "--check") check = true;
    else
      return refuse(`inbox: unknown argument ${a} (--model <m>, --dir <d>, --managed, --headless, --check)`);
  }
  let asked = model;
  if (model === "") {
    let machine;
    try {
      machine = loadMachineConfig({ env });
    } catch (e) {
      if (!(e instanceof MachineConfigError)) throw e;
      put(2, `machine config: ${e.problems.join("; ")}\n`);
      return refuse("inbox: the machine config didn't load");
    }
    ({ asked, model } = inboxModel(machine));
  }
  // The program follows the model named here or by the machine's setting; one no program runs is refused
  // before the folder is made.
  const program = programStart("inbox", { kind: "inbox", role: null, asked, env });
  if ("refused" in program) return refuse(program.refused);
  if (program.other) {
    model = program.model ?? "";
    headless = [];
  }
  let fresh = false;
  const at = resolve(h.dir, dir);
  if (!isDir(at)) {
    try {
      mkdirSync(at, { recursive: true });
    } catch {
      return refuse(`inbox: can't create ${dir}`);
    }
    fresh = true;
  }
  dir = realDir(at);
  if (dir === "") return 1;
  const top = child("git", ["-C", dir, "rev-parse", "--show-toplevel"], h.dir, env, "ignore");
  if (top.status === 0)
    return refuse(
      `inbox: ${dir} is inside the git repository ${top.out}, where AGENTS.md would load; set RISA_INBOX_DIR to a directory outside any repository`,
    );
  for (let d = dir; ; d = dirname(d)) {
    for (const f of ["CLAUDE.md", "CLAUDE.local.md", "AGENTS.md"])
      if (existsSync(`${d}/${f}`))
        return refuse(
          `inbox: ${d}/${f} would load into the inbox session; set RISA_INBOX_DIR to a directory with none above it`,
        );
    if (d === "/") break;
  }
  if (check) {
    const facts = { keeper: h.main, model, node: nodeSeen(h.dir, h.main, env) };
    put(
      1,
      Object.entries(facts)
        .map(([k, v]) => `inbox-check\t${k}\t${v}\n`)
        .join(""),
    );
    return 0;
  }
  if (fresh)
    put(
      2,
      `Made ${dir} for the inbox session. Its first open asks whether you trust this folder: choose Yes, once.\n`,
    );
  // prompt_text=$(prompt.sh inbox) under errexit: its failure ends the command with its code.
  const prompted = child(join(LOOPS_DIR, "prompt.sh"), ["inbox"], h.dir, { ...env, ...program.promptEnv });
  if (prompted.status !== 0) return prompted.status ?? 127;
  const prompt = prompted.out;
  const words = program.words({ model, remote: "inbox" });
  if (program.other) put(2, backgroundLine("inbox", "inbox", program));
  const sessionArgs = [
    "inbox",
    "--kind",
    "inbox",
    ...managed,
    ...headless,
    ...program.flags,
    "--",
    ...words,
    prompt,
  ];
  return startIn(start, dir, "sessions/session.sh", sessionArgs, {
    ...env,
    RISA_MAIN: h.main,
  });
};

/** Each command's name (its route entry's) to its function. */
export const startArms: [string, Command][] = [
  ["plan", plan],
  ["inbox", inbox],
];
