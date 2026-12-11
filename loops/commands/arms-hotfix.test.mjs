// What `risa hotfix` starts and writes (ddd-command-router-1-3-3 slice 2). Each case runs through
// both doors, bin/risa and the front door, `node loops/commands/cli.ts`, which must print the same, each in a fresh temp
// project of its own (test-support/arms-record.ts's harness, as plan and inbox's): a git repo with the sample
// config, a copy of loops/ and bin/risa, a topic's worktree .loops/t (with a `sub` folder), a real
// machine config naming the repo (ROOT/machine.json), and every program the command starts or
// reads replaced by a stub: commands/new.sh (makes only the hotfix's folder), open-session.sh (exit
// STUB_OPEN: 0, 67, 124 or a failure), session.sh (exit STUB_SESSION), prompt.sh (answers `prompt
// <its args>`), dispatch/run.ts (--tabs-hung), the backlog command (backlog/backlog.mjs: `show`
// answers an item whose status STUB_ITEM picks, `add` answers as STUB_ADD says, `set` succeeds)
// and sessions.mjs (`get` and `set` on a JSON file, STUB_SESSIONS; imported, it is the real
// module). Each stub logs what it was given. Each case checks what it did, read from those logs
// and the files after the run: the exit code; the sessions started (open-session.sh given its
// command, session.sh run here or headless, or the command printed for the user: folder, name,
// model, permission mode, flags, prompt); the worktree made and where; the backlog written (the
// urgent item filed, the item taken); the hung tab reported; the reservations folder
// (.loops/.hotfix-items) and the sessions records. A live holder is a sleeping child of this test,
// a dead one a pid that has exited; the two read <live> and <dead>. No output is compared as text.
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
import { describe, expect, it } from "vitest";
import { SAMPLE, installed, launches, runs } from "../test-support/arms-record.ts";
import { runGroup, spawnGroup } from "../test-support/test-temp.mjs";

/** @typedef {import("../test-support/arms-record.ts").Project} Project */
/** @typedef {import("../test-support/arms-record.ts").Seen} Seen */
/**
 * What a case does: its exit code; the sessions started ([how, model, flags before `--`]), all in
 * .loops/hotfix-x as hotfix-x, with PERM (auto unless named) and PROMPT's arguments; whether commands/new.sh
 * made the worktree, and from AT (repo unless named); the backlog command's writes (each run in
 * the main checkout); whether the hung tab was reported; the reservations ([name, target]; none
 * unless named) and the sessions records (none unless named); the variables every start was
 * given (RISA_MAIN the repo's); the tool folder (the repo's unless named); the folder every start
 * put first on PATH ("" for PATH as given), checked only when named.
 * @typedef {{ code: number, launch?: [string, string, string[]][], prompt?: string[], perm?: string, made?: boolean, at?: string, backlog?: string[][], hung?: boolean, items?: string[][], sessions?: object, env?: Record<string, string>, tool?: string, first?: string }} Want
 */
/**
 * One case here: its name, the arguments after `risa`, where it runs (main, wt, sub), the
 * variables over the base, more set-up, whether in an installed copy, a terminal, and its want.
 * @typedef {{ name: string, args: string[], at?: string, env?: Record<string, string>, setup?: (f: Project) => void, installed?: boolean, tty?: boolean, want: Want }} HotfixCase
 */

const ID = `${SAMPLE.backlog.idPrefix}-7`;
const RELEASE = "home/.risa/releases/v9.9.9";
/** @type {string[]} */
const KIND = ["--kind", "hotfix", "--topic", "x"];
/** @type {[string, string, string[]]} */
const HINT = ["hint", "opus", []];
/** @type {[string, string, string[]]} */
const OPEN = ["open", "opus", KIND];
/** @type {[string, string, string[]]} */
const HERE = ["session", "opus", KIND];
/** @type {[string, string, string[]]} */
const HEADLESS = ["session", "opus", [...KIND, "--headless"]];
/** The prompt's arguments for BRIEF. */
const P = (/** @type {string} */ brief) => ["hotfix", "x", brief];
/** The brief an item gives: its title and its note (NOTE). */
const BRIEF_OF = (note = "Seen on the export page") =>
  `${ID}: Widget export drops the last row\n\nIts notes:\n- ${note}`;
/** The brief an open item gives. */
const BRIEF = BRIEF_OF();
const LONG = `${"Fix the export ".repeat(8)}row\nmore`;
/** The urgent item filed with TITLE, by BY. */
const ADD = (/** @type {string} */ title, by = "agent") => [
  "add",
  "bug",
  title,
  "--prd",
  "fixes-urgent",
  "--status",
  "in-progress",
  "--note",
  `Hotfix hotfix-x opened by ${by}`,
  "--anyway",
];
/** The item taken, by BY. */
const SET = (by = "agent") => ["set", ID, "status=in-progress", "--note", `Hotfix hotfix-x opened by ${by}`];
const KINDS = { kind: "hotfix", topic: "x" };
const BY_USER = { "hotfix-x": { ...KINDS, by: "user" } };
/** The record of a hotfix by BY with the urgent item it filed. */
const FILED = (by = "agent") => ({ "hotfix-x": { ...KINDS, by, item: "SAM-90", filing: "" } });
/** The record of a hotfix by BY that took ID. */
const TAKEN = (by = "agent") => ({ "hotfix-x": { ...KINDS, by, item: ID, filing: "" } });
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

/** commands/new.sh: the hotfix's folder in the main checkout's .loops, nothing else. */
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
  renameSync(join(tool, "loops/sessions/sessions.mjs"), join(tool, "loops/sessions/sessions-real.mjs"));
  const stub = (/** @type {string} */ rel, /** @type {string} */ text) => {
    mkdirSync(dirname(join(tool, rel)), { recursive: true });
    writeFileSync(join(tool, rel), text, { mode: 0o755 });
  };
  stub("loops/commands/new.sh", NEW_SH);
  stub("loops/sessions/open-session.sh", OPEN_SH);
  stub("loops/sessions/session.sh", SESSION_SH);
  stub("loops/prompt.sh", PROMPT_SH);
  stub("loops/dispatch/run.ts", RUN_TS);
  stub("loops/sessions/sessions.mjs", SESSIONS_STUB);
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
/** The sessions records before the run. */
const records = (/** @type {object} */ record) => (/** @type {Project} */ f) =>
  writeFileSync(join(f.root, "sessions.json"), JSON.stringify(record));
const worktree = (/** @type {string} */ name) => (/** @type {Project} */ f) =>
  mkdirSync(join(loopsOf(f), name), { recursive: true });

/** @type {HotfixCase[]} */
const CASES = [
  // The refusals: names, --by, options, the fix as more than one argument.
  { name: "no name", want: { code: 1 }, args: ["hotfix"] },
  { name: "one of the command's words", want: { code: 1 }, args: ["hotfix", "list"] },
  { name: "a name the worktree rule refuses", want: { code: 1 }, args: ["hotfix", "Bad_Name"] },
  { name: "--by someone else", want: { code: 1 }, args: ["hotfix", "x", "--by", "boss"] },
  { name: "--by= someone else", want: { code: 1 }, args: ["hotfix", "x", "--by=boss"] },
  { name: "--item with no id", want: { code: 1 }, args: ["hotfix", "x", "--item"] },
  { name: "--item followed by a flag", want: { code: 1 }, args: ["hotfix", "x", "--item", "--open"] },
  { name: "--model with no model", want: { code: 1 }, args: ["hotfix", "x", "--model"] },
  { name: "--model= empty", want: { code: 1 }, args: ["hotfix", "x", "--model="] },
  { name: "an unknown option", want: { code: 1 }, args: ["hotfix", "x", "--nope"] },
  { name: "the fix as two arguments", want: { code: 1 }, args: ["hotfix", "x", "Fix it", "now"] },
  // Without --open: the printed start line; who started it; the urgent item.
  {
    name: "by the user, a fix",
    want: { code: 0, launch: [HINT], prompt: P("Fix the export"), made: true, sessions: BY_USER },
    args: ["hotfix", "x", "--by", "user", "Fix the export"],
  },
  {
    name: "by the user, no fix, --model sonnet",
    want: {
      code: 0,
      launch: [["hint", "sonnet", []]],
      prompt: P("<the fix>"),
      made: true,
      sessions: BY_USER,
    },
    args: ["hotfix", "x", "--by=user", "--model", "sonnet"],
  },
  {
    name: "--model=sonnet",
    want: { code: 0, launch: [["hint", "sonnet", []]], prompt: P("Fix it"), made: true, sessions: BY_USER },
    args: ["hotfix", "x", "--by", "user", "--model=sonnet", "Fix it"],
  },
  {
    name: "by an agent: the urgent item filed",
    want: {
      code: 0,
      launch: [HINT],
      prompt: P("SAM-90: Fix the export"),
      made: true,
      backlog: [ADD("Fix the export")],
      sessions: FILED(),
    },
    args: ["hotfix", "x", "--by", "agent", "Fix the export"],
  },
  {
    name: "by the coordinator, a fix over 100 characters and two lines",
    want: {
      code: 0,
      launch: [HINT],
      prompt: P(`SAM-90: ${LONG}`),
      made: true,
      backlog: [ADD(`${LONG.slice(0, 99)}…`, "coordinator")],
      sessions: FILED("coordinator"),
    },
    args: ["hotfix", "x", "--by", "coordinator", `${"Fix the export ".repeat(8)}row\nmore`],
  },
  {
    name: "by an agent, no fix",
    want: {
      code: 0,
      launch: [HINT],
      prompt: P("<the fix>"),
      made: true,
      backlog: [ADD("hotfix-x, started by agent")],
      sessions: FILED(),
    },
    args: ["hotfix", "x", "--by", "agent"],
  },
  {
    name: "no --by, no terminal: an agent's",
    want: {
      code: 0,
      launch: [HINT],
      prompt: P("SAM-90: Fix the export"),
      made: true,
      backlog: [ADD("Fix the export")],
      sessions: FILED(),
    },
    args: ["hotfix", "x", "Fix the export"],
  },
  {
    name: "no --by, from a terminal: the user's",
    want: { code: 0, launch: [HINT], prompt: P("Fix the export"), made: true, sessions: BY_USER },
    args: ["hotfix", "x", "Fix the export"],
    tty: true,
  },
  {
    name: "no --by, a rerun keeps the record's",
    want: { code: 0, launch: [HINT], prompt: P("Fix the export"), made: true, sessions: BY_USER },
    args: ["hotfix", "x", "Fix the export"],
    setup: records({ "hotfix-x": { kind: "hotfix", topic: "x", by: "user" } }),
  },
  {
    name: "the urgent item queued by the hub",
    want: {
      code: 1,
      made: true,
      backlog: [ADD("Fix it")],
      sessions: { "hotfix-x": { ...KINDS, by: "agent", filing: "f3" } },
    },
    args: ["hotfix", "x", "--by", "agent", "Fix it"],
    env: { STUB_ADD: "queued" },
  },
  {
    name: "a queued filing already recorded",
    want: { code: 1, made: true, sessions: { "hotfix-x": { by: "agent", filing: "f3" } } },
    args: ["hotfix", "x", "Fix it"],
    setup: records({ "hotfix-x": { by: "agent", filing: "f3" } }),
  },
  {
    name: "the urgent item's filing fails",
    want: {
      code: 1,
      made: true,
      backlog: [ADD("Fix it")],
      sessions: { "hotfix-x": { ...KINDS, by: "agent" } },
    },
    args: ["hotfix", "x", "--by", "agent", "Fix it"],
    env: { STUB_ADD: "fail" },
  },
  {
    name: "the worktree already there",
    want: { code: 0, launch: [HINT], prompt: P("Fix it"), sessions: BY_USER },
    args: ["hotfix", "x", "--by", "user", "Fix it"],
    setup: worktree("hotfix-x"),
  },
  {
    name: "the worktree already there, --open with no fix",
    want: { code: 0, launch: [OPEN], prompt: ["hotfix", "x"], sessions: BY_USER },
    args: ["hotfix", "x", "--by", "user", "--open"],
    setup: worktree("hotfix-x"),
  },
  // --open: a terminal stand-in, and headless.
  {
    name: "--open in place",
    want: {
      code: 0,
      launch: [HERE],
      prompt: P("Fix it"),
      made: true,
      sessions: BY_USER,
      env: { RISA_OPEN_HERE: "1" },
    },
    args: ["hotfix", "x", "--by", "user", "--open", "Fix it"],
    env: { RISA_OPEN_HERE: "1" },
  },
  {
    name: "--open in place with an item",
    want: {
      code: 0,
      launch: [HERE],
      prompt: P(BRIEF),
      made: true,
      backlog: [SET()],
      items: [],
      sessions: TAKEN(),
      env: { RISA_OPEN_HERE: "1" },
    },
    args: ["hotfix", "x", "--item", ID, "--open"],
    env: { RISA_OPEN_HERE: "1" },
  },
  {
    name: "--open headless, opened",
    want: { code: 0, launch: [OPEN], prompt: P("Fix it"), made: true, sessions: BY_USER },
    args: ["hotfix", "x", "--by", "user", "--open", "Fix it"],
  },
  {
    name: "--open headless, still starting (67)",
    want: {
      code: 0,
      launch: [OPEN],
      prompt: P("SAM-90: Fix it"),
      made: true,
      backlog: [ADD("Fix it")],
      sessions: FILED(),
    },
    args: ["hotfix", "x", "--by", "agent", "--open", "Fix it"],
    env: { STUB_OPEN: "67" },
  },
  {
    name: "--open headless, the open fails",
    want: { code: 1, launch: [OPEN], prompt: P(BRIEF), made: true, items: [], sessions: TAKEN() },
    args: ["hotfix", "x", "--by", "agent", "--item", ID, "--open"],
    env: { STUB_OPEN: "1" },
  },
  {
    name: "--open headless, an agent's filed item and the open fails",
    want: {
      code: 1,
      launch: [OPEN],
      prompt: P("SAM-90: Fix it"),
      made: true,
      backlog: [ADD("Fix it")],
      sessions: FILED(),
    },
    args: ["hotfix", "x", "--by", "agent", "--open", "Fix it"],
    env: { STUB_OPEN: "1" },
  },
  {
    name: "--open headless, iTerm2 doesn't answer (124): an agent's starts headless",
    want: {
      code: 0,
      launch: [OPEN, HEADLESS],
      prompt: P("SAM-7: Fix it"),
      made: true,
      hung: true,
      backlog: [SET()],
      items: [],
      sessions: TAKEN(),
    },
    args: ["hotfix", "x", "--by", "agent", "--item", ID, "--open", "Fix it"],
    env: { STUB_OPEN: "124" },
  },
  {
    name: "--open headless, 124, the recorded starter (coordinator)",
    want: {
      code: 0,
      launch: [OPEN, HEADLESS],
      prompt: P(BRIEF),
      made: true,
      hung: true,
      backlog: [SET("coordinator")],
      items: [],
      sessions: { "hotfix-x": { by: "coordinator", item: ID, filing: "" } },
    },
    args: ["hotfix", "x", "--item", ID, "--open"],
    env: { STUB_OPEN: "124" },
    setup: records({ "hotfix-x": { by: "coordinator" } }),
  },
  {
    name: "--open headless, 124: the user's stops",
    want: {
      code: 1,
      launch: [OPEN],
      prompt: P("SAM-7: Fix it"),
      made: true,
      hung: true,
      items: [],
      sessions: TAKEN("user"),
    },
    args: ["hotfix", "x", "--by", "user", "--item", ID, "--open", "Fix it"],
    env: { STUB_OPEN: "124" },
  },
  {
    name: "--open headless, 124: the headless start fails too",
    want: {
      code: 1,
      launch: [OPEN, HEADLESS],
      prompt: P("SAM-7: Fix it"),
      made: true,
      hung: true,
      items: [],
      sessions: TAKEN(),
    },
    args: ["hotfix", "x", "--by", "agent", "--item", ID, "--open", "Fix it"],
    env: { STUB_OPEN: "124", STUB_SESSION: "1" },
  },
  // --item: open, done, claimed by a live hotfix, by a gone one, by this one; unreadable.
  {
    name: "--item open, its title the brief",
    want: {
      code: 0,
      launch: [HINT],
      prompt: P(BRIEF),
      made: true,
      backlog: [SET()],
      items: [],
      sessions: TAKEN(),
    },
    args: ["hotfix", "x", "--item", ID, "--by", "agent"],
  },
  {
    name: "--item= open, a brief given",
    want: {
      code: 0,
      launch: [HINT],
      prompt: P("SAM-7: Keep the row"),
      made: true,
      backlog: [SET("user")],
      items: [],
      sessions: TAKEN("user"),
    },
    args: ["hotfix", "x", `--item=${ID}`, "--by", "user", "Keep the row"],
  },
  {
    name: "--item done",
    want: { code: 1, items: [] },
    args: ["hotfix", "x", "--item", ID],
    env: { STUB_ITEM: "done" },
  },
  {
    name: "--item claimed by a hotfix whose worktree lives",
    want: { code: 1, items: [] },
    args: ["hotfix", "x", "--item", ID],
    env: { STUB_ITEM: "claimed" },
    setup: worktree("hotfix-other"),
  },
  {
    name: "--item claimed by a hotfix whose worktree is gone",
    want: {
      code: 0,
      launch: [HINT],
      prompt: P(BRIEF_OF("Hotfix hotfix-other opened by agent")),
      made: true,
      backlog: [SET()],
      items: [],
      sessions: TAKEN(),
    },
    args: ["hotfix", "x", "--item", ID, "--by", "agent"],
    env: { STUB_ITEM: "claimed" },
  },
  {
    name: "--item claimed by this hotfix",
    want: {
      code: 0,
      launch: [HINT],
      prompt: P(BRIEF_OF("Hotfix hotfix-x opened by agent")),
      items: [],
      sessions: TAKEN(),
    },
    args: ["hotfix", "x", "--item", ID, "--by", "agent"],
    env: { STUB_ITEM: "mine" },
    setup: worktree("hotfix-x"),
  },
  {
    name: "--item unreadable",
    want: { code: 1 },
    args: ["hotfix", "x", "--item", ID],
    env: { STUB_ITEM: "fail" },
  },
  // The reservation: held by a live start, taken over from a dead one (no lock, a fresh lock, a stale one).
  {
    name: "the reservation held by a live start",
    want: { code: 1, items: [[ID, "<live> other"]] },
    args: ["hotfix", "x", "--item", ID],
    setup: held("live"),
  },
  {
    name: "the reservation of a dead start, taken over",
    want: {
      code: 0,
      launch: [HINT],
      prompt: P(BRIEF),
      made: true,
      backlog: [SET()],
      items: [],
      sessions: TAKEN(),
    },
    args: ["hotfix", "x", "--item", ID, "--by", "agent"],
    setup: held("dead"),
  },
  {
    name: "the reservation of a dead start, another taking it over",
    want: {
      code: 1,
      items: [
        [ID, "<dead> other"],
        [`${ID}.takeover`, "folder"],
      ],
    },
    args: ["hotfix", "x", "--item", ID, "--by", "agent"],
    setup: held("dead", "fresh"),
  },
  {
    name: "the reservation of a dead start, a takeover lock left past 10 s",
    want: {
      code: 0,
      launch: [HINT],
      prompt: P(BRIEF),
      made: true,
      backlog: [SET()],
      items: [],
      sessions: TAKEN(),
    },
    args: ["hotfix", "x", "--item", ID, "--by", "agent"],
    setup: held("dead", "stale"),
  },
  // A rerun with no --item restores its recorded item.
  {
    name: "a rerun restoring its item, a fix given",
    want: {
      code: 0,
      launch: [HINT],
      prompt: P("SAM-7: Keep the row"),
      made: true,
      backlog: [SET()],
      items: [],
      sessions: { "hotfix-x": { by: "agent", item: ID, filing: "" } },
    },
    args: ["hotfix", "x", "Keep the row"],
    setup: records({ "hotfix-x": { by: "agent", item: ID } }),
  },
  {
    name: "a rerun restoring its item, the fix already citing it",
    want: {
      code: 0,
      launch: [HINT],
      prompt: P("SAM-7: Keep the row"),
      made: true,
      backlog: [SET()],
      items: [],
      sessions: { "hotfix-x": { by: "agent", item: ID, filing: "" } },
    },
    args: ["hotfix", "x", `${ID}: Keep the row`],
    setup: records({ "hotfix-x": { by: "agent", item: ID } }),
  },
  {
    name: "a rerun restoring an item another hotfix claimed",
    want: { code: 1, items: [], sessions: { "hotfix-x": { by: "agent", item: ID } } },
    args: ["hotfix", "x"],
    env: { STUB_ITEM: "claimed" },
    setup: (f) => {
      records({ "hotfix-x": { by: "agent", item: ID } })(f);
      worktree("hotfix-other")(f);
    },
  },
  {
    name: "--open headless, the machine config's permission mode",
    want: {
      code: 0,
      launch: [OPEN],
      prompt: P("Fix it"),
      perm: "acceptEdits",
      made: true,
      sessions: BY_USER,
    },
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
    want: { code: 2 },
    args: ["hotfix", "x", "--by", "user", "Fix it"],
    setup: (f) => writeFileSync(join(f.root, "machine.json"), "{ not json"),
  },
];

// The places its rules read: a topic's worktree, a subfolder, an installed copy; an .nvmrc naming a
// Node not installed. The fix is filed, or the item taken, from where the command ran; the backlog
// command runs in the main checkout.
for (const [args, want] of /** @type {[string[], Want][]} */ ([
  [
    ["hotfix", "x", "--by", "agent", "Fix it"],
    {
      code: 0,
      launch: [HINT],
      prompt: P("SAM-90: Fix it"),
      made: true,
      backlog: [ADD("Fix it")],
      sessions: FILED(),
    },
  ],
  [
    ["hotfix", "x", "--item", ID, "--by", "agent", "--open"],
    { code: 0, launch: [OPEN], prompt: P(BRIEF), made: true, backlog: [SET()], items: [], sessions: TAKEN() },
  ],
]))
  for (const [where, place, more] of /** @type {[string, Partial<HotfixCase>, Partial<Want>][]} */ ([
    ["a topic's worktree", { at: "wt" }, { at: "repo/.loops/t" }],
    ["a subfolder", { at: "sub" }, { at: "repo/.loops/t/sub" }],
    ["an installed copy", { installed: true }, { tool: RELEASE }],
  ]))
    CASES.push({ name: `in ${where}`, args, ...place, want: { ...want, ...more } });
CASES.push({
  name: "an .nvmrc naming a Node not installed",
  args: ["hotfix", "x", "--by", "agent", "Fix it"],
  setup: (f) => writeFileSync(join(f.repo, ".nvmrc"), "21\n"),
  want: {
    code: 0,
    launch: [HINT],
    prompt: P("SAM-90: Fix it"),
    made: true,
    backlog: [ADD("Fix it")],
    sessions: FILED(),
    first: "",
  },
});

/** The reservations folder ([name, a link's target or "folder"], or null with none) and the sessions records after the run, as JSON. */
function after(/** @type {Project} */ f) {
  const items = join(loopsOf(f), ".hotfix-items");
  const held = existsSync(items)
    ? readdirSync(items)
        .sort()
        .map((n) => {
          const p = join(items, n);
          return [n, lstatSync(p).isSymbolicLink() ? readlinkSync(p) : "folder"];
        })
    : null;
  const sessions = join(f.root, "sessions.json");
  return JSON.stringify({
    items: held,
    sessions: existsSync(sessions) ? JSON.parse(readFileSync(sessions, "utf8")) : null,
  });
}

/** C as the harness's case: the stubs, the machine config and a sub folder before C's own set-up; its environment, place, tool, markers and the after lines. */
const harnessCase = (/** @type {HotfixCase} */ c) =>
  /** @type {import("../test-support/arms-record.ts").Case} */ ({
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

/** A folder under <root> as a want names it. */
const rel = (/** @type {string} */ p) => p.replace(/^<root>\/?/, "");

/** Checks one door's run SEEN of case C against its want. */
function check(/** @type {HotfixCase} */ c, /** @type {Seen} */ seen) {
  const w = c.want;
  const tool = `<root>/${w.tool ?? "repo"}/`;
  const at = `${c.name}: `;
  expect(seen.code, `${at}exit code (stderr: ${seen.err})`).toBe(w.code);
  const got = launches(seen);
  expect(
    got.map((l) => [l.how, l.model, l.flags]),
    `${at}the sessions started`,
  ).toEqual(w.launch ?? []);
  for (const l of got) {
    expect([rel(l.dir), l.name, l.script], `${at}the session's place`).toEqual([
      "repo/.loops/hotfix-x",
      "hotfix-x",
      `${tool}loops/sessions/session.sh`,
    ]);
    expect(l.perm, `${at}the permission mode`).toBe(w.perm ?? "auto");
    expect(l.prompt, `${at}the prompt's arguments`).toEqual(w.prompt);
  }
  const ran = (/** @type {string} */ file) => seen.logged.filter((s) => s.file === `${tool}${file}`);
  expect(
    ran("loops/commands/new.sh").map((s) => [s.args, rel(s.pwd)]),
    `${at}the worktree made`,
  ).toEqual(w.made ? [[["hotfix", "x"], w.at ?? "repo"]] : []);
  expect(
    ran("backlog/backlog.mjs")
      .filter((s) => s.args[0] !== "show")
      .map((s) => [s.args, rel(s.pwd)]),
    `${at}the backlog written`,
  ).toEqual((w.backlog ?? []).map((a) => [a, "repo"]));
  expect(ran("loops/dispatch/run.ts").length, `${at}the hung tab reported`).toBe(w.hung ? 1 : 0);
  const headless = got.filter((l) => l.flags.includes("--headless"));
  const env = { RISA_MAIN: "<root>/repo", ...w.env };
  for (const s of [...seen.started, ...seen.logged]) {
    expect(s.file.startsWith(tool), `${at}${s.file} from the tool`).toBe(true);
    expect(s.cdpath, `${at}${s.file}: CDPATH unset`).toBe(false);
    for (const [k, v] of Object.entries(env)) expect(s.env[k], `${at}${s.file}: ${k}`).toBe(v);
    if (w.first !== undefined) expect(s.first, `${at}${s.file}: PATH's first folder`).toBe(w.first);
    if (s.file.endsWith("/session.sh"))
      expect(Boolean(s.env.RISA_START_NOTE), `${at}the start note`).toBe(headless.length > 0);
  }
  const state = JSON.parse(seen.after);
  expect(state.items, `${at}the reservations`).toEqual(w.items ?? null);
  expect(state.sessions, `${at}the sessions records`).toEqual(w.sessions ?? null);
}

describe("what risa hotfix starts and writes", () => {
  it("each case does what it should, the same through both doors", async () => {
    const sleeper = spawnGroup("sleep", ["300"], { stdio: "ignore", limit: 170 });
    pids.live = /** @type {number} */ (sleeper.pid);
    pids.dead = Number(
      String(runGroup("bash", ["-c", "true & echo $!; wait"], { encoding: "utf8" }).stdout).trim(),
    );
    const { seen, differ } = await runs(CASES.map((c) => ["hotfix", harnessCase(c)]));
    sleeper.stopGroup();
    expect(differ.join("\n")).toBe("");
    CASES.forEach((c, i) => check(c, seen[i]));
  }, 170_000);
});
