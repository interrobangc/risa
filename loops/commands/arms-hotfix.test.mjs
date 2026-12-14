// What `risa hotfix` starts and writes (ddd-command-router-1-3-3 slice 2). Each case runs through the
// front door, `node loops/commands/cli.ts`, and the one from a terminal through bin/risa too, which
// must print the same (that the doors hand on alike is arms-starts.test.mjs's; the arguments refused
// before anything is read are arms-hotfix-args.test.mjs's), each in a fresh temp project of its own
// (test-support/arms-record.ts's harness, as plan and inbox's): a git repo with the sample config, a
// copy of loops/ and bin/risa, a topic's worktree .loops/t, a real machine config naming the repo
// (ROOT/machine.json), and every program the command starts or reads replaced by a stub
// (test-support/arms-hotfix-stubs.ts): commands/new.sh (makes only the hotfix's folder),
// open-session.sh (exit STUB_OPEN: 0, 67, 124 or a failure), session.sh (exit STUB_SESSION),
// prompt.sh (answers `prompt <its args>`), dispatch/run.ts (--tabs-hung), the backlog command
// (backlog/backlog.mjs: `show` answers an item whose status STUB_ITEM picks, `add` answers as
// STUB_ADD says, `list` as STUB_LIST says, `set` succeeds) and sessions.mjs (`get` and `set` on a JSON file, STUB_SESSIONS, `pending` and `live` failing; imported, it is the real
// module). Each stub logs what it was given. Each case checks what it did, read from those logs
// and the files after the run: the exit code; the sessions started (open-session.sh given its
// command, session.sh run here or headless, or the command printed for the user: folder, name,
// model, permission mode, flags, prompt); the worktree made and where; the backlog written (the
// urgent item filed, the item taken); the hung tab reported; the reservations folder
// (.loops/.hotfix-items) and the sessions records. A dead holder is a pid that has exited. No output
// is compared as text. What the item's checks, its claim and a failed or hung open do on a real
// backlog is ../hotfix-cmd.test.mjs's, and not repeated here.
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { stubTool } from "../test-support/arms-hotfix-stubs.ts";
import { SAMPLE, installed, launches, runs, startsIn } from "../test-support/arms-record.ts";
import { scaledWait } from "../test-support/test-limits.mjs";
import { copyBacklog } from "../test-support/test-backlog-files.mjs";
import { runGroup } from "../test-support/test-temp.mjs";

/** @typedef {import("../test-support/arms-record.ts").Project} Project */
/** @typedef {import("../test-support/arms-record.ts").Seen} Seen */
/**
 * What a case does: its exit code; the sessions started ([how, model, flags before `--`]), all in
 * .loops/hotfix-x as hotfix-x, with PERM (auto unless named) and PROMPT's arguments; whether commands/new.sh
 * made the worktree, and from AT (repo unless named); the backlog command's writes (each run in
 * the main checkout); whether the hung tab was reported; the reservations ([name, target]; none
 * unless named) and the sessions records (none unless named); the variables every start was
 * given (RISA_MAIN the repo's); the tool folder (the repo's unless named); the words a refusal's
 * stderr must name (NAMES).
 * @typedef {{ code: number, names?: string[], launch?: [string, string, string[]][], prompt?: string[], perm?: string, made?: boolean, at?: string, backlog?: string[][], hung?: boolean, items?: string[][], sessions?: object, env?: Record<string, string>, tool?: string }} Want
 */
/**
 * One case here: its name, the arguments after `risa`, where it runs (main, wt), the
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

/** The holder a reservation names: a pid that has exited. */
const pids = { dead: 0 };

/** A reservation of ID in F naming the dead pid and hotfix-other. */
const heldByDead = (/** @type {Project} */ f) => {
  const items = join(loopsOf(f), ".hotfix-items");
  mkdirSync(items, { recursive: true });
  symlinkSync(`${pids.dead} other`, join(items, ID));
};
/** The sessions records before the run. */
const records = (/** @type {object} */ record) => (/** @type {Project} */ f) =>
  writeFileSync(join(f.root, "sessions.json"), JSON.stringify(record));
/** The filing queue's module in F's tool, which a rerun with a recorded filing loads. */
const queueModule = (/** @type {Project} */ f) =>
  copyBacklog(f.repo, { roots: ["backlog/backlog-queue.mjs"], cli: false });
/** Entry f3 still waiting in F's filing queue. */
const queued = (/** @type {Project} */ f) => {
  queueModule(f);
  const dir = join(loopsOf(f), ".backlog-queue");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "f3.json"), JSON.stringify({ n: 3, argv: ["add"], at: 0 }));
};
const worktree = (/** @type {string} */ name) => (/** @type {Project} */ f) =>
  mkdirSync(join(loopsOf(f), name), { recursive: true });

/** @type {HotfixCase[]} */
const CASES = [
  // Without --open: the printed start line; who started it; the urgent item.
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
    env: { CLAUDECODE: "" },
    tty: true,
  },
  {
    // An agent's Bash shell can pass the terminal test; a Claude session's is never the user's (RISA-2446).
    name: "no --by, from a terminal in a Claude session: an agent's",
    want: {
      code: 0,
      launch: [HINT],
      prompt: P("SAM-90: Fix the export"),
      made: true,
      backlog: [ADD("Fix the export")],
      sessions: FILED(),
    },
    args: ["hotfix", "x", "Fix the export"],
    env: { CLAUDECODE: "1" },
    tty: true,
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
    setup: (f) => {
      records({ "hotfix-x": { by: "agent", filing: "f3" } })(f);
      queued(f);
    },
    env: { STUB_LIST: "filed" },
  },
  {
    // The queue drained (RISA-3712): the item its claim note names is taken, as --item takes it.
    name: "a recorded filing the queue has filed",
    want: {
      code: 0,
      launch: [HINT],
      prompt: P("SAM-90: Fix it"),
      made: true,
      items: [],
      sessions: { "hotfix-x": { by: "agent", item: "SAM-90", filing: "" } },
    },
    args: ["hotfix", "x", "Fix it"],
    setup: (f) => {
      records({ "hotfix-x": { by: "agent", filing: "f3" } })(f);
      queueModule(f);
    },
    env: { STUB_LIST: "filed", STUB_ITEM: "mine" },
  },
  {
    name: "a recorded filing the queue has filed, with no item of its",
    want: { code: 1, sessions: { "hotfix-x": { by: "agent", filing: "f3" } } },
    args: ["hotfix", "x", "Fix it"],
    setup: (f) => {
      records({ "hotfix-x": { by: "agent", filing: "f3" } })(f);
      queueModule(f);
    },
    env: { STUB_LIST: "none" },
  },
  {
    // A hotfix name reused (RISA-3769): the past hotfix's ready item carrying the same claim note
    // is passed over for the in-progress one.
    name: "a recorded filing the queue has filed, after an older item of the same name",
    want: {
      code: 0,
      launch: [HINT],
      prompt: P("SAM-90: Fix it"),
      made: true,
      items: [],
      sessions: { "hotfix-x": { by: "agent", item: "SAM-90", filing: "" } },
    },
    args: ["hotfix", "x", "Fix it"],
    setup: (f) => {
      records({ "hotfix-x": { by: "agent", filing: "f3" } })(f);
      queueModule(f);
    },
    env: { STUB_LIST: "older", STUB_ITEM: "mine" },
  },
  {
    name: "a recorded filing the queue has filed, with only past items of the same name",
    want: { code: 1, sessions: { "hotfix-x": { by: "agent", filing: "f3" } } },
    args: ["hotfix", "x", "Fix it"],
    setup: (f) => {
      records({ "hotfix-x": { by: "agent", filing: "f3" } })(f);
      queueModule(f);
    },
    env: { STUB_LIST: "past" },
  },
  {
    name: "a recorded filing the queue has filed, with two in-progress items of its",
    want: {
      code: 1,
      names: ["SAM-8", "SAM-90", "--item"],
      sessions: { "hotfix-x": { by: "agent", filing: "f3" } },
    },
    args: ["hotfix", "x", "Fix it"],
    setup: (f) => {
      records({ "hotfix-x": { by: "agent", filing: "f3" } })(f);
      queueModule(f);
    },
    env: { STUB_LIST: "two" },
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
    name: "the worktree already there, --open with no fix",
    want: { code: 0, launch: [OPEN], prompt: ["hotfix", "x"], sessions: BY_USER },
    args: ["hotfix", "x", "--by", "user", "--open"],
    setup: worktree("hotfix-x"),
  },
  // --open: a terminal stand-in, and headless.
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
    env: { STUB_OPEN: "124", RISA_HOTFIX_TAB_LATE_WAIT: "1" },
    setup: records({ "hotfix-x": { by: "coordinator" } }),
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
    env: { STUB_OPEN: "124", STUB_SESSION: "1", RISA_HOTFIX_TAB_LATE_WAIT: "1" },
  },
  // --item: a brief given, unreadable; its checks and claims are ../hotfix-cmd.test.mjs's.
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
    name: "--item unreadable",
    want: { code: 1 },
    args: ["hotfix", "x", "--item", ID],
    env: { STUB_ITEM: "fail" },
  },
  // The reservation of a dead start, with no takeover lock there (the others: ../hotfix-cmd.test.mjs).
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
    setup: heldByDead,
  },
  // A rerun with no --item restores its recorded item.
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
];

// The places its rules read: a topic's worktree, an installed copy. The item is taken from where the
// command ran; the backlog command runs in the main checkout.
for (const [where, place, more] of /** @type {[string, Partial<HotfixCase>, Partial<Want>][]} */ ([
  ["a topic's worktree", { at: "wt" }, { at: "repo/.loops/t" }],
  ["an installed copy", { installed: true }, { tool: RELEASE }],
]))
  CASES.push({
    name: `in ${where}`,
    args: ["hotfix", "x", "--item", ID, "--by", "agent", "--open"],
    ...place,
    want: {
      code: 0,
      launch: [OPEN],
      prompt: P(BRIEF),
      made: true,
      backlog: [SET()],
      items: [],
      sessions: TAKEN(),
      ...more,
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

/** C as the harness's case: the stubs and the machine config before C's own set-up; its environment, place, tool, markers and the after lines. */
const harnessCase = (/** @type {HotfixCase} */ c) =>
  /** @type {import("../test-support/arms-record.ts").Case} */ ({
    name: c.name,
    args: c.args,
    at: c.at,
    tty: c.tty,
    base: stubTool,
    setup: (f) => {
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
    frontOnly: !c.tty,
  });

/** A folder under <root> as a want names it. */
const rel = (/** @type {string} */ p) => p.replace(/^<root>\/?/, "");

/** Checks one door's run SEEN of case C against its want. */
function check(/** @type {HotfixCase} */ c, /** @type {Seen} */ seen) {
  const w = c.want;
  const tool = `<root>/${w.tool ?? "repo"}/`;
  const at = `${c.name}: `;
  expect(seen.code, `${at}exit code (stderr: ${seen.err})`).toBe(w.code);
  for (const word of w.names ?? []) expect(seen.err, `${at}the refusal names ${word}`).toContain(word);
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
      .filter((s) => !["show", "list"].includes(s.args[0] ?? ""))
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
    if (s.file.endsWith("/session.sh"))
      expect(Boolean(s.env.RISA_START_NOTE), `${at}the start note`).toBe(headless.length > 0);
  }
  const state = JSON.parse(seen.after);
  expect(state.items, `${at}the reservations`).toEqual(w.items ?? null);
  expect(state.sessions, `${at}the sessions records`).toEqual(w.sessions ?? null);
}

describe("what risa hotfix starts and writes", () => {
  it(
    "each case does what it should; one from a terminal, the same through both doors",
    async () => {
      pids.dead = Number(
        String(runGroup("bash", ["-c", "true & echo $!; wait"], { encoding: "utf8" }).stdout).trim(),
      );
      const { seen, differ } = await runs(CASES.map((c) => ["hotfix", harnessCase(c)]));
      expect(differ.join("\n")).toBe("");
      CASES.forEach((c, i) => check(c, seen[i]));
    },
    scaledWait(90_000),
  );

  it(
    "--open with no terminal hands open-session.sh a line that, run, gives prompt.sh a quoted brief whole (RISA-1966)",
    async () => {
      const brief = "it's a 'quoted' brief";
      const c = /** @type {HotfixCase} */ ({
        name: "--open, a quoted brief",
        args: ["hotfix", "x", "--open", "--by", "user", brief],
        want: { code: 0 },
      });
      // Runs the --command line open-session.sh was given, as its tab would, on the stubs; the
      // arguments prompt.sh got, as JSON.
      const ranLine = (/** @type {Project} */ f) => {
        const opened = startsIn(readFileSync(join(f.root, "stub.log"), "utf8")).starts.find((s) =>
          s.file.endsWith("/loops/sessions/open-session.sh"),
        );
        const line = opened?.args[opened.args.indexOf("--command") + 1] ?? "false";
        const log = join(f.root, "line.log");
        writeFileSync(log, "");
        runGroup("bash", ["-c", line], { encoding: "utf8", env: { ...process.env, STUB_LOG: log } });
        const prompt = startsIn(readFileSync(log, "utf8")).starts.find((s) =>
          s.file.endsWith("/loops/prompt.sh"),
        );
        return JSON.stringify(prompt?.args ?? null);
      };
      const { seen } = await runs([["hotfix", { ...harnessCase(c), after: ranLine }]]);
      expect(seen[0].code, seen[0].err).toBe(0);
      expect(JSON.parse(seen[0].after)).toEqual(["hotfix", "x", brief]);
    },
    scaledWait(60_000),
  );
});
