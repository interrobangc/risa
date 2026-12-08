// The record of what `risa hotfix` starts and prints (ddd-command-router-1-3-3 slice 2), written
// from its bash arm in loops/prd.sh before the arm moves to TypeScript, and pinning the move. Each
// case runs through both doors, bin/risa and `bash loops/prd.sh`, each in a fresh temp project of
// its own: a git repo with the sample config, a copy of loops/ and bin/risa, a topic's worktree
// .loops/t (topic/t, with a `sub` folder), a real machine config naming the repo, and every
// program the command starts or reads replaced by a stub: new.sh (makes only the hotfix's folder),
// open-session.sh (exit STUB_OPEN: 0, 67, 124 or a failure), session.sh (exit STUB_SESSION),
// prompt.sh (answers `prompt <its args>`), dispatch/run.ts (--tabs-hung), the backlog command
// (backlog/backlog.mjs: `show` answers an item whose status STUB_ITEM picks, `add` answers as
// STUB_ADD says, `set` succeeds) and sessions.mjs (`get` and `set` on a JSON file, STUB_SESSIONS;
// imported, it is the real module). Each stub writes to a log the block holds its path, its
// arguments, its folder, every RISA_* variable and TRUNK, whether CDPATH is set and the folder
// put first on PATH. After the run the block lists the reservations folder (.loops/.hotfix-items:
// links and their targets) and the sessions records. A live holder is a sleeping child of this
// test, a dead one a pid that has exited; the two read <live> and <dead>, temp paths <root>, the
// running Node's version <node>, prd.sh's line number in bash's own usage line <n>. The two doors
// must print the same.
//
// A deliberate change to what hotfix starts or prints updates this record in the same change
// (`vitest -u`), and says so.
import {
  chmodSync,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { availableParallelism } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { SAMPLE_CONFIG } from "./sample-project/repo.mjs";
import { copyLoops } from "./test-loops-files.mjs";
import { runGroup, spawnGroup, testTempDir } from "./test-temp.mjs";

const RECORD = fileURLToPath(new URL("./sample-project/arm-hotfix-golden.txt", import.meta.url));
const BIN_RISA = fileURLToPath(new URL("../bin/risa", import.meta.url));
const SAMPLE = JSON.parse(readFileSync(SAMPLE_CONFIG, "utf8"));
const TRUNK = SAMPLE.branches.trunk;
const ID = `${SAMPLE.backlog.idPrefix}-7`;
const POOL = Math.max(2, Math.min(availableParallelism(), 12));
const NODE = process.execPath;
const RELEASE = ".risa/releases/v9.9.9";

/** The lines every script stub logs: its file, arguments, folder, variables, CDPATH, PATH. */
const SHELL_LINES = `stub_lines() {
  printf 'file %s\\n' "$0"
  for a in "$@"; do printf 'arg %s\\n' "$a"; done
  printf 'pwd %s\\n' "$(pwd -P)"
  env | grep -E '^(RISA_[A-Za-z0-9_]*|TRUNK)=' | LC_ALL=C sort | sed 's/^/env /'
  if [[ -n \${CDPATH+x} ]]; then echo 'cdpath set'; else echo 'cdpath unset'; fi
  if [[ $PATH == "$STUB_PATH" ]]; then echo 'path same'
  elif [[ $PATH == *":$STUB_PATH" ]]; then echo "path first \${PATH%":$STUB_PATH"}"
  else echo 'path other'; fi
}`;
const script = (/** @type {string} */ body) =>
  `#!/usr/bin/env bash\n${SHELL_LINES}\nstub_lines "$@" >> "$STUB_LOG"\n${body}\n`;

/** new.sh: the hotfix's folder in the main checkout's .loops, nothing else. */
const NEW_SH = script(`main=$(git worktree list --porcelain | sed -n '1s/^worktree //p')
mkdir -p "$main/.loops/hotfix-$2"`);
const OPEN_SH = script(`exit "\${STUB_OPEN:-0}"`);
const SESSION_SH = script(
  `if [[ -n \${STUB_SESSION:-} ]]; then echo "session stub: no start" >&2; exit "$STUB_SESSION"; fi`,
);
const PROMPT_SH = script(`echo "prompt $*"`);

/** The lines a Node stub logs, as SHELL_LINES's. */
const NODE_LINES = `const env = process.env;
const lines = [\`file \${process.argv[1]}\`, ...process.argv.slice(2).map((a) => \`arg \${a}\`), \`pwd \${process.cwd()}\`];
for (const k of Object.keys(env).filter((k) => /^RISA_/.test(k) || k === "TRUNK").sort()) lines.push(\`env \${k}=\${env[k]}\`);
lines.push(env.CDPATH === undefined ? "cdpath unset" : "cdpath set");
const p = env.PATH ?? "", base = env.STUB_PATH ?? "";
lines.push(p === base ? "path same" : p.endsWith(\`:\${base}\`) ? \`path first \${p.slice(0, -base.length - 1)}\` : "path other");
fs.appendFileSync(env.STUB_LOG, \`\${lines.join("\\n")}\\n\`);`;

const RUN_TS = `const fs = process.getBuiltinModule("node:fs");\n${NODE_LINES}\n`;

/**
 * The backlog command: show answers ID's item with STUB_ITEM's status (open: triaged; done: ready;
 * claimed, mine: in progress with hotfix-other's, or hotfix-x's, claim note; fail: exit 1), add
 * answers STUB_ADD's way (added SAM-90; queued f3; fail), set succeeds.
 */
const BACKLOG_STUB = `import * as fs from "node:fs";
${NODE_LINES}
const [cmd, id] = process.argv.slice(2);
const how = env.STUB_ITEM ?? "open";
if (cmd === "show") {
  if (how === "fail") { console.error("backlog stub: no such item"); process.exit(1); }
  const status = { open: "triaged", done: "ready", claimed: "in-progress", mine: "in-progress" }[how];
  const notes = { claimed: "- Hotfix hotfix-other opened by agent\\n", mine: "- Hotfix hotfix-x opened by agent\\n" }[how] ?? "- Seen on the export page\\n";
  process.stdout.write(\`\${id} · bug · Widget export drops the last row\\n  status: \${status}\\n  prd: fixes-urgent\\n\\n\${notes}\`);
} else if (cmd === "add") {
  const add = env.STUB_ADD ?? "added";
  if (add === "fail") { console.log("backlog stub: the backlog is locked"); process.exit(1); }
  console.log(add === "queued" ? "queued f3: the hub has it" : "added SAM-90");
}
`;

/** sessions.mjs: run, get and set on STUB_SESSIONS's JSON (get of no record fails); imported, the real one. */
const SESSIONS_STUB = `import * as fs from "node:fs";
import { fileURLToPath } from "node:url";
export * from "./sessions-real.mjs";
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  ${NODE_LINES}
  const file = env.STUB_SESSIONS;
  const all = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : {};
  const [cmd, name, ...rest] = process.argv.slice(2);
  if (cmd === "get") {
    if (!all[name]) process.exit(1);
    console.log(all[name][rest[0]] ?? "");
  } else if (cmd === "set") {
    all[name] ??= {};
    for (const kv of rest) {
      const at = kv.indexOf("=");
      all[name][kv.slice(0, at)] = kv.slice(at + 1);
    }
    fs.writeFileSync(file, JSON.stringify(all));
  }
}
`;

/** A Node in nvm's layout saying it is VERSION. */
const nvmNode = (/** @type {string} */ version) =>
  `#!/bin/bash\ncase \${1:-} in -v | --version) echo v${version}; exit 0 ;; esac\nexec ${JSON.stringify(NODE)} "$@"\n`;

/** git ARGS in CWD; a failure throws with its stderr. */
function git(/** @type {string | null} */ cwd, /** @type {string[]} */ ...args) {
  const r = runGroup("git", cwd ? ["-C", cwd, ...args] : args, { encoding: "utf8", limit: 30 });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${String(r.stderr)}`);
  return String(r.stdout).trim();
}

/** The tool in DIR: loops/ (prd.sh, lib.sh and what the front door runs), bin/risa, the stubs. */
function installTool(/** @type {string} */ dir) {
  copyLoops(dir, {
    roots: ["loops/machine.mjs", "loops/config.mjs", "loops/host.mjs", "loops/sessions.mjs"],
    extra: ["prd.sh", "lib.sh", "backlog-config.sh"],
  });
  mkdirSync(join(dir, "bin"), { recursive: true });
  copyFileSync(BIN_RISA, join(dir, "bin/risa"));
  chmodSync(join(dir, "bin/risa"), 0o755);
  renameSync(join(dir, "loops/sessions.mjs"), join(dir, "loops/sessions-real.mjs"));
  const stub = (/** @type {string} */ rel, /** @type {string} */ text) => {
    mkdirSync(dirname(join(dir, rel)), { recursive: true });
    writeFileSync(join(dir, rel), text, { mode: 0o755 });
  };
  stub("loops/new.sh", NEW_SH);
  stub("loops/open-session.sh", OPEN_SH);
  stub("loops/session.sh", SESSION_SH);
  stub("loops/prompt.sh", PROMPT_SH);
  stub("loops/dispatch/run.ts", RUN_TS);
  stub("loops/sessions.mjs", SESSIONS_STUB);
  stub("backlog/backlog.mjs", BACKLOG_STUB);
  // The notice board runs in the front door: silenced, and no part of a block.
  stub("loops/notice.mjs", "// The notice board, silenced.\n");
}

/**
 * A case's temp project: ROOT/repo (the trunk, the tool, the sample config), .loops/t on topic/t
 * with a sub folder, ROOT/home (nvm with a v23.1.0), ROOT/tmp, ROOT/machine.json naming the repo.
 */
function project() {
  const root = realpathSync(testTempDir("arm-hotfix-"));
  const repo = join(root, "repo");
  const home = join(root, "home");
  for (const d of [repo, home, join(root, "tmp")]) mkdirSync(d);
  git(null, "init", "-q", "-b", TRUNK, repo);
  for (const [k, v] of [
    ["user.email", "test@example.com"],
    ["user.name", "Test"],
    ["commit.gpgsign", "false"],
    ["core.hooksPath", "/dev/null"],
  ])
    git(repo, "config", k, v);
  installTool(repo);
  writeFileSync(join(repo, "risa.json"), `${JSON.stringify(SAMPLE, null, 2)}\n`);
  writeFileSync(join(repo, ".gitignore"), ".loops/\n.nvmrc\n");
  git(repo, "add", "-A");
  git(repo, "commit", "-qm", "init");
  const wt = join(repo, ".loops/t");
  git(repo, "worktree", "add", "-q", "-b", `${SAMPLE.branches.prefixes.prd}t`, wt);
  mkdirSync(join(wt, "sub"));
  const bin = join(home, "nvm/versions/node/v23.1.0/bin");
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, "node"), nvmNode("23.1.0"), { mode: 0o755 });
  writeFileSync(join(root, "machine.json"), `${JSON.stringify({ repos: [{ path: repo }] }, null, 2)}\n`);
  return { root, repo, home, wt, loops: join(repo, ".loops") };
}

/** @typedef {ReturnType<typeof project>} Project */
/**
 * One case: its name, the arguments after `risa`, where it runs (main, wt, sub, outside), the
 * variables over the base, more set-up, the tool folder (an installed copy), and a terminal.
 * @typedef {{ name: string, args: string[], at?: string, env?: Record<string, string>, setup?: (f: Project) => void, installed?: boolean, tty?: boolean }} Case
 */

/** The holders a reservation names: a live child of this test and a pid that has exited. */
const pids = { live: 0, dead: 0 };

/** A reservation of ID in F naming PID (live or dead) and hotfix-other; LOCK: none, fresh or stale. */
const held =
  (/** @type {"live" | "dead"} */ who, lock = "none") =>
  (/** @type {Project} */ f) => {
    const items = join(f.loops, ".hotfix-items");
    mkdirSync(items, { recursive: true });
    symlinkSync(`${pids[who]} other`, join(items, ID));
    if (lock === "none") return;
    mkdirSync(join(items, `${ID}.takeover`));
    const old = new Date(Date.now() - 60_000);
    if (lock === "stale") utimesSync(join(items, `${ID}.takeover`), old, old);
  };
/** The sessions records RECORD holds before the run. */
const records = (/** @type {object} */ record) => (/** @type {Project} */ f) =>
  writeFileSync(join(f.root, "sessions.json"), JSON.stringify(record));
const worktree = (/** @type {string} */ name) => (/** @type {Project} */ f) =>
  mkdirSync(join(f.loops, name), { recursive: true });

/** @type {Case[]} */
const CASES = [
  // The refusals: names, --by, options, the fix as more than one argument.
  { name: "no name", args: ["hotfix"] },
  { name: "one of the command's words", args: ["hotfix", "list"] },
  { name: "a name the worktree rule refuses", args: ["hotfix", "Bad_Name"] },
  { name: "--by someone else", args: ["hotfix", "x", "--by", "boss"] },
  { name: "--by= someone else", args: ["hotfix", "x", "--by=boss"] },
  { name: "--item with no id", args: ["hotfix", "x", "--item"] },
  { name: "--item followed by a flag", args: ["hotfix", "x", "--item", "--open"] },
  { name: "--model with no model", args: ["hotfix", "x", "--model"] },
  { name: "--model= empty", args: ["hotfix", "x", "--model="] },
  { name: "an unknown option", args: ["hotfix", "x", "--nope"] },
  { name: "the fix as two arguments", args: ["hotfix", "x", "Fix it", "now"] },
  // Without --open: the printed start line; who started it; the urgent item.
  { name: "by the user, a fix", args: ["hotfix", "x", "--by", "user", "Fix the export"] },
  { name: "by the user, no fix, --model sonnet", args: ["hotfix", "x", "--by=user", "--model", "sonnet"] },
  { name: "--model=sonnet", args: ["hotfix", "x", "--by", "user", "--model=sonnet", "Fix it"] },
  { name: "by an agent: the urgent item filed", args: ["hotfix", "x", "--by", "agent", "Fix the export"] },
  {
    name: "by the coordinator, a fix over 100 characters and two lines",
    args: ["hotfix", "x", "--by", "coordinator", `${"Fix the export ".repeat(8)}row\nmore`],
  },
  { name: "by an agent, no fix", args: ["hotfix", "x", "--by", "agent"] },
  { name: "no --by, no terminal: an agent's", args: ["hotfix", "x", "Fix the export"] },
  { name: "no --by, from a terminal: the user's", args: ["hotfix", "x", "Fix the export"], tty: true },
  {
    name: "no --by, a rerun keeps the record's",
    args: ["hotfix", "x", "Fix the export"],
    setup: records({ "hotfix-x": { kind: "hotfix", topic: "x", by: "user" } }),
  },
  {
    name: "the urgent item queued by the hub",
    args: ["hotfix", "x", "--by", "agent", "Fix it"],
    env: { STUB_ADD: "queued" },
  },
  {
    name: "a queued filing already recorded",
    args: ["hotfix", "x", "Fix it"],
    setup: records({ "hotfix-x": { by: "agent", filing: "f3" } }),
  },
  {
    name: "the urgent item's filing fails",
    args: ["hotfix", "x", "--by", "agent", "Fix it"],
    env: { STUB_ADD: "fail" },
  },
  {
    name: "the worktree already there",
    args: ["hotfix", "x", "--by", "user", "Fix it"],
    setup: worktree("hotfix-x"),
  },
  {
    name: "the worktree already there, --open with no fix",
    args: ["hotfix", "x", "--by", "user", "--open"],
    setup: worktree("hotfix-x"),
  },
  // --open: a terminal stand-in, and headless.
  {
    name: "--open in place",
    args: ["hotfix", "x", "--by", "user", "--open", "Fix it"],
    env: { RISA_OPEN_HERE: "1" },
  },
  {
    name: "--open in place with an item",
    args: ["hotfix", "x", "--item", ID, "--open"],
    env: { RISA_OPEN_HERE: "1" },
  },
  { name: "--open headless, opened", args: ["hotfix", "x", "--by", "user", "--open", "Fix it"] },
  {
    name: "--open headless, still starting (67)",
    args: ["hotfix", "x", "--by", "agent", "--open", "Fix it"],
    env: { STUB_OPEN: "67" },
  },
  {
    name: "--open headless, the open fails",
    args: ["hotfix", "x", "--by", "agent", "--item", ID, "--open"],
    env: { STUB_OPEN: "1" },
  },
  {
    name: "--open headless, an agent's filed item and the open fails",
    args: ["hotfix", "x", "--by", "agent", "--open", "Fix it"],
    env: { STUB_OPEN: "1" },
  },
  {
    name: "--open headless, iTerm2 doesn't answer (124): an agent's starts headless",
    args: ["hotfix", "x", "--by", "agent", "--item", ID, "--open", "Fix it"],
    env: { STUB_OPEN: "124" },
  },
  {
    name: "--open headless, 124, the recorded starter (coordinator)",
    args: ["hotfix", "x", "--item", ID, "--open"],
    env: { STUB_OPEN: "124" },
    setup: records({ "hotfix-x": { by: "coordinator" } }),
  },
  {
    name: "--open headless, 124: the user's stops",
    args: ["hotfix", "x", "--by", "user", "--item", ID, "--open", "Fix it"],
    env: { STUB_OPEN: "124" },
  },
  {
    name: "--open headless, 124: the headless start fails too",
    args: ["hotfix", "x", "--by", "agent", "--item", ID, "--open", "Fix it"],
    env: { STUB_OPEN: "124", STUB_SESSION: "1" },
  },
  // --item: open, done, claimed by a live hotfix, by a gone one, by this one; unreadable.
  { name: "--item open, its title the brief", args: ["hotfix", "x", "--item", ID, "--by", "agent"] },
  {
    name: "--item= open, a brief given",
    args: ["hotfix", "x", `--item=${ID}`, "--by", "user", "Keep the row"],
  },
  { name: "--item done", args: ["hotfix", "x", "--item", ID], env: { STUB_ITEM: "done" } },
  {
    name: "--item claimed by a hotfix whose worktree lives",
    args: ["hotfix", "x", "--item", ID],
    env: { STUB_ITEM: "claimed" },
    setup: worktree("hotfix-other"),
  },
  {
    name: "--item claimed by a hotfix whose worktree is gone",
    args: ["hotfix", "x", "--item", ID, "--by", "agent"],
    env: { STUB_ITEM: "claimed" },
  },
  {
    name: "--item claimed by this hotfix",
    args: ["hotfix", "x", "--item", ID, "--by", "agent"],
    env: { STUB_ITEM: "mine" },
    setup: worktree("hotfix-x"),
  },
  { name: "--item unreadable", args: ["hotfix", "x", "--item", ID], env: { STUB_ITEM: "fail" } },
  // The reservation: held by a live start, taken over from a dead one (no lock, a fresh lock, a stale one).
  { name: "the reservation held by a live start", args: ["hotfix", "x", "--item", ID], setup: held("live") },
  {
    name: "the reservation of a dead start, taken over",
    args: ["hotfix", "x", "--item", ID, "--by", "agent"],
    setup: held("dead"),
  },
  {
    name: "the reservation of a dead start, another taking it over",
    args: ["hotfix", "x", "--item", ID, "--by", "agent"],
    setup: held("dead", "fresh"),
  },
  {
    name: "the reservation of a dead start, a takeover lock left past 10 s",
    args: ["hotfix", "x", "--item", ID, "--by", "agent"],
    setup: held("dead", "stale"),
  },
  // A rerun with no --item restores its recorded item.
  {
    name: "a rerun restoring its item, a fix given",
    args: ["hotfix", "x", "Keep the row"],
    setup: records({ "hotfix-x": { by: "agent", item: ID } }),
  },
  {
    name: "a rerun restoring its item, the fix already citing it",
    args: ["hotfix", "x", `${ID}: Keep the row`],
    setup: records({ "hotfix-x": { by: "agent", item: ID } }),
  },
  {
    name: "a rerun restoring an item another hotfix claimed",
    args: ["hotfix", "x"],
    env: { STUB_ITEM: "claimed" },
    setup: (f) => {
      records({ "hotfix-x": { by: "agent", item: ID } })(f);
      worktree("hotfix-other")(f);
    },
  },
  {
    name: "--open headless, the machine config's permission mode",
    args: ["hotfix", "x", "--by", "user", "--open", "Fix it"],
    setup: (f) =>
      writeFileSync(
        join(f.root, "machine.json"),
        JSON.stringify({ repos: [{ path: f.repo }], sessions: { permissionMode: "acceptEdits" } }),
      ),
  },
  // The machine config not loading.
  {
    name: "the machine config doesn't load",
    args: ["hotfix", "x", "--by", "user", "Fix it"],
    setup: (f) => writeFileSync(join(f.root, "machine.json"), "{ not json"),
  },
];

// The places its rules read: a topic's worktree, a subfolder, an installed copy; an .nvmrc naming a
// Node not installed.
for (const [args, more] of [
  [["hotfix", "x", "--by", "agent", "Fix it"], {}],
  [["hotfix", "x", "--item", ID, "--by", "agent", "--open"], {}],
])
  for (const [where, place] of [
    ["a topic's worktree", { at: "wt" }],
    ["a subfolder", { at: "sub" }],
    ["an installed copy", { installed: true }],
  ])
    CASES.push({ name: `in ${where}`, args, ...more, ...place });
CASES.push({
  name: "an .nvmrc naming a Node not installed",
  args: ["hotfix", "x", "--by", "agent", "Fix it"],
  setup: (f) => writeFileSync(join(f.repo, ".nvmrc"), "21\n"),
});

/** The same environment everywhere: no inherited RISA_*, a temp HOME and TMPDIR, the project's machine config. */
function envOf(/** @type {Project} */ f, /** @type {Case} */ c, /** @type {string} */ log) {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(
      ([k]) =>
        !k.startsWith("RISA_") &&
        !k.startsWith("STUB_") &&
        !k.startsWith("GIT_") &&
        !["TRUNK", "CDPATH"].includes(k),
    ),
  );
  const path = `${dirname(NODE)}:${process.env.PATH}`;
  return {
    ...env,
    HOME: f.home,
    TMPDIR: join(f.root, "tmp"),
    PATH: path,
    STUB_PATH: path,
    CDPATH: f.root,
    NVM_DIR: join(f.home, "nvm"),
    RISA_MACHINE_CONFIG: join(f.root, "machine.json"),
    RISA_NO_PIN: "1",
    STUB_LOG: log,
    STUB_SESSIONS: join(f.root, "sessions.json"),
    ...c.env,
  };
}

/** The reservations folder and the sessions records after the run. */
function after(/** @type {Project} */ f) {
  const items = join(f.loops, ".hotfix-items");
  const lines = [];
  if (!existsSync(items)) lines.push("no .hotfix-items");
  else {
    const names = readdirSync(items).sort();
    if (!names.length) lines.push(".hotfix-items empty");
    for (const n of names) {
      const p = join(items, n);
      const s = lstatSync(p);
      lines.push(s.isSymbolicLink() ? `${n} -> ${readlinkSync(p)}` : s.isDirectory() ? `${n}/` : n);
    }
  }
  const sessions = join(f.root, "sessions.json");
  lines.push(`sessions ${existsSync(sessions) ? readFileSync(sessions, "utf8") : "none"}`);
  return `${lines.join("\n")}\n`;
}

/** Runs C through DOOR in F: code, stdout, stderr (with a terminal, script's one stream), the log. */
function runDoor(/** @type {Project} */ f, /** @type {Case} */ c, /** @type {string} */ door) {
  const log = join(f.root, "stub.log");
  writeFileSync(log, "");
  const tool = c.installed ? join(f.home, RELEASE) : f.repo;
  const env = envOf(f, c, log);
  if (c.installed) installTool(tool);
  let argv =
    door === "risa" ? [join(tool, "bin/risa"), ...c.args] : ["bash", join(tool, "loops/prd.sh"), ...c.args];
  if (c.tty) {
    const line = argv.map((a) => `'${a.replaceAll("'", "'\\''")}'`).join(" ");
    argv =
      process.platform === "darwin"
        ? ["script", "-q", "/dev/null", ...argv]
        : ["script", "-qec", line, "/dev/null"];
  }
  const cwd = { main: f.repo, wt: f.wt, sub: join(f.wt, "sub") }[c.at ?? "main"];
  return new Promise((resolve, reject) => {
    const child = spawnGroup(argv[0], argv.slice(1), {
      cwd,
      env,
      stdio: ["ignore", "pipe", "pipe"],
      limit: 60,
    });
    let out = "";
    let err = "";
    child.stdout?.on("data", (d) => {
      out += d;
    });
    child.stderr?.on("data", (d) => {
      err += d;
    });
    child.on("error", reject);
    child.on("close", (code, signal) =>
      resolve({
        code: code ?? `signal ${signal}`,
        out: c.tty ? untty(out) : out,
        err,
        log: readFileSync(log, "utf8"),
      }),
    );
  });
}

/** Script's stream as plain lines: no carriage returns, no "^D" echo of stdin's end first. */
const untty = (/** @type {string} */ s) => {
  const t = s.replaceAll("\r\n", "\n");
  return t.startsWith("^D\b\b") ? t.slice(4) : t;
};

const quote = (/** @type {string} */ a) => (/^[\w./=@:-]+$/.test(a) ? a : `'${a.replaceAll("'", "'\\''")}'`);

/** C through DOOR in a fresh project of its own: the block. */
async function caseBlock(/** @type {Case} */ c, /** @type {string} */ door) {
  const f = project();
  try {
    c.setup?.(f);
    const r = await runDoor(f, c, door);
    const at = c.installed ? "main, an installed copy" : (c.at ?? "main");
    const parts = [
      `===== hotfix: ${c.name}\nrisa ${c.args.map(quote).join(" ")}  ·  in ${at}  ·  exit ${r.code}\n`,
    ];
    if (r.out) parts.push(`--- stdout\n${r.out}`);
    if (r.err) parts.push(`--- stderr\n${r.err}`);
    if (r.log) parts.push(`--- log\n${r.log}`);
    parts.push(`--- after\n${after(f)}`);
    return parts
      .map((p) => (p.endsWith("\n") ? p : `${p}\n(no newline at end)\n`))
      .join("")
      .replaceAll(f.root, "<root>")
      .replaceAll(process.version, "<node>")
      .replace(/prd\.sh: line \d+: /g, "prd.sh: line <n>: ")
      .replace(new RegExp(`\\b${pids.live}\\b`, "g"), "<live>")
      .replace(new RegExp(`\\b${pids.dead}\\b`, "g"), "<dead>");
  } finally {
    rmSync(f.root, { recursive: true, force: true });
  }
}

describe("what risa hotfix starts and prints, from the bash", () => {
  it("each case runs the same through both doors, as the record says", async () => {
    const sleeper = spawnGroup("sleep", ["300"], { stdio: "ignore", limit: 170 });
    pids.live = /** @type {number} */ (sleeper.pid);
    pids.dead = Number(
      String(runGroup("bash", ["-c", "true & echo $!; wait"], { encoding: "utf8" }).stdout).trim(),
    );
    const jobs = CASES.flatMap((c, i) => ["risa", "prd.sh"].map((door) => ({ i, c, door })));
    /** @type {Record<string, string>[]} */
    const got = CASES.map(() => ({}));
    let next = 0;
    const worker = async () => {
      while (next < jobs.length) {
        const j = jobs[next++];
        got[j.i][j.door] = await caseBlock(j.c, j.door);
      }
    };
    await Promise.all(Array.from({ length: POOL }, worker));
    sleeper.stopGroup();
    const differ = got
      .filter((b) => b.risa !== b["prd.sh"])
      .map((b) => `bin/risa:\n${b.risa}\nprd.sh:\n${b["prd.sh"]}`);
    expect(differ.join("\n")).toBe("");
    await expect(got.map((b) => b.risa).join("")).toMatchFileSnapshot(RECORD);
  }, 170_000);
});
