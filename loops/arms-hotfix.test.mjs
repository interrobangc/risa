// The record of what `risa hotfix` starts and prints (ddd-command-router-1-3-3 slice 2), written
// from its bash arm in loops/prd.sh before the arm moves to TypeScript, and pinning the move. Each
// case runs through both doors, bin/risa and `bash loops/prd.sh`, each in a fresh temp project of
// its own (arms-record.ts's harness, as the plan and inbox record's): a git repo with the sample
// config, a copy of loops/ and bin/risa, a topic's worktree .loops/t (with a `sub` folder), a real
// machine config naming the repo (ROOT/machine.json), and every
// program the command starts or reads replaced by a stub: new.sh (makes only the hotfix's folder),
// open-session.sh (exit STUB_OPEN: 0, 67, 124 or a failure), session.sh (exit STUB_SESSION),
// prompt.sh (answers `prompt <its args>`), dispatch/run.ts (--tabs-hung), the backlog command
// (backlog/backlog.mjs: `show` answers an item whose status STUB_ITEM picks, `add` answers as
// STUB_ADD says, `set` succeeds) and sessions.mjs (`get` and `set` on a JSON file, STUB_SESSIONS;
// imported, it is the real module). Each stub writes to a log the block holds its path, its
// arguments, its folder, every RISA_* variable and TRUNK, whether CDPATH is set and the folder
// put first on PATH. After the run the block lists the reservations folder (.loops/.hotfix-items:
// links and their targets) and the sessions records. A live holder is a sleeping child of this
// test, a dead one a pid that has exited; the two read <live> and <dead> (the harness's other
// markers as it says). The two doors must print the same.
//
// A deliberate change to what hotfix starts or prints updates this record in the same change
// (`vitest -u`), and says so.
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  renameSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { SAMPLE, installed, record } from "./arms-record.ts";
import { runGroup, spawnGroup } from "./test-temp.mjs";

/** @typedef {import("./arms-record.ts").Project} Project */
/**
 * One case here: its name, the arguments after `risa`, where it runs (main, wt, sub), the
 * variables over the base, more set-up, whether in an installed copy, and a terminal.
 * @typedef {{ name: string, args: string[], at?: string, env?: Record<string, string>, setup?: (f: Project) => void, installed?: boolean, tty?: boolean }} HotfixCase
 */

const RECORD = fileURLToPath(new URL("./sample-project/arm-hotfix-golden.txt", import.meta.url));
const ID = `${SAMPLE.backlog.idPrefix}-7`;
const loopsOf = (/** @type {Project} */ f) => join(f.repo, ".loops");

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

/** The stubs over TOOL: the real sessions module kept as sessions-real.mjs, under the stub's re-export. */
function stubTool(/** @type {string} */ tool) {
  renameSync(join(tool, "loops/sessions.mjs"), join(tool, "loops/sessions-real.mjs"));
  const stub = (/** @type {string} */ rel, /** @type {string} */ text) => {
    mkdirSync(dirname(join(tool, rel)), { recursive: true });
    writeFileSync(join(tool, rel), text, { mode: 0o755 });
  };
  stub("loops/new.sh", NEW_SH);
  stub("loops/open-session.sh", OPEN_SH);
  stub("loops/session.sh", SESSION_SH);
  stub("loops/prompt.sh", PROMPT_SH);
  stub("loops/dispatch/run.ts", RUN_TS);
  stub("loops/sessions.mjs", SESSIONS_STUB);
  stub("backlog/backlog.mjs", BACKLOG_STUB);
}

/** The holders a reservation names: a live child of this test and a pid that has exited. */
const pids = { live: 0, dead: 0 };

/** A reservation of ID in F naming PID (live or dead) and hotfix-other; LOCK: none, fresh or stale. */
const held =
  (/** @type {"live" | "dead"} */ who, lock = "none") =>
  (/** @type {Project} */ f) => {
    const items = join(loopsOf(f), ".hotfix-items");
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
  mkdirSync(join(loopsOf(f), name), { recursive: true });

/** @type {HotfixCase[]} */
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

/** The reservations folder and the sessions records after the run. */
function after(/** @type {Project} */ f) {
  const items = join(loopsOf(f), ".hotfix-items");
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

/** C as the harness's case: the stubs, the machine config and a sub folder before C's own set-up; its environment, place, tool, markers and the after lines. */
const harnessCase = (/** @type {HotfixCase} */ c) =>
  /** @type {import("./arms-record.ts").Case} */ ({
    name: c.name,
    args: c.args,
    at: c.at === "sub" ? ".loops/t/sub" : c.at,
    tty: c.tty,
    setup: (f) => {
      stubTool(f.repo);
      if (c.installed) {
        installed.setup(f);
        stubTool(installed.tool(f));
      }
      writeFileSync(
        join(f.root, "machine.json"),
        `${JSON.stringify({ repos: [{ path: f.repo }] }, null, 2)}\n`,
      );
      c.setup?.(f);
    },
    env: (f) => ({
      RISA_MACHINE_CONFIG: join(f.root, "machine.json"),
      STUB_SESSIONS: join(f.root, "sessions.json"),
      ...c.env,
    }),
    tool: c.installed ? installed.tool : undefined,
    after,
    marks: () => [
      [String(pids.live), "<live>"],
      [String(pids.dead), "<dead>"],
    ],
  });

describe("what risa hotfix starts and prints, from the bash", () => {
  it("each case runs the same through both doors, as the record says", async () => {
    const sleeper = spawnGroup("sleep", ["300"], { stdio: "ignore", limit: 170 });
    pids.live = /** @type {number} */ (sleeper.pid);
    pids.dead = Number(
      String(runGroup("bash", ["-c", "true & echo $!; wait"], { encoding: "utf8" }).stdout).trim(),
    );
    const { blocks, differ } = await record(CASES.map((c) => ["hotfix", harnessCase(c)]));
    sleeper.stopGroup();
    expect(differ.join("\n")).toBe("");
    await expect(blocks.join("")).toMatchFileSnapshot(RECORD);
  }, 170_000);
});
