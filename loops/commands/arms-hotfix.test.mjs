// What `risa hotfix` starts and writes (ddd-command-router-1-3-3 slice 2). Each case runs through the
// front door, `node loops/commands/cli.ts`, and the one from a terminal through bin/risa too, which
// must print the same (that the doors hand on alike is arms-starts.test.mjs's; the arguments refused
// before anything is read are arms-hotfix-args.test.mjs's), each in a fresh temp project of its own
// (test-support/arms-record.ts's harness, as plan and inbox's): a git repo with the sample config, a
// copy of loops/ and bin/risa, a topic's worktree .loops/t, a real machine config naming the repo
// (ROOT/machine.json), and every program the command starts or reads replaced by a stub
// (test-support/arms-hotfix-stubs.ts): commands/new.sh (makes only the hotfix's folder),
// session.sh (exit STUB_SESSION),
// prompt.sh (answers `prompt <its args>`), the backlog command
// (loops/commands/backlog-front.ts: `show` answers an item whose status STUB_ITEM picks, `add` answers as
// STUB_ADD says, `list` as STUB_LIST says, `set` succeeds) and sessions.ts (the real module, its records in a JSON file, STUB_SESSIONS, a record's `live` and
// `pending` fields answering for its session and its start claim). Each stub logs what it was given. Each case checks what it did, read from those logs
// and the files after the run: the exit code; the sessions started (session.sh run here or headless, or the command printed for the user: folder, name,
// model, permission mode, flags, prompt); the worktree made and where; the backlog written (the
// urgent item filed, the item taken); the reservations folder
// (.loops/.hotfix-items) and the sessions records. A dead holder is a pid that has exited. No output
// is compared as text. What the item's checks, its claim and a failed start do on a real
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
import { openingIn } from "../sessions/hotfix-opening.ts";
import { stubTool } from "../test-support/arms-hotfix-stubs.ts";
import { SAMPLE, installed, launches, runs } from "../test-support/arms-record.ts";
import { scaledWait } from "../test-support/test-limits.mjs";
import { copyBacklog } from "../test-support/test-backlog-files.mjs";
import { runGroup } from "../test-support/test-temp.mjs";

/** @typedef {import("../test-support/arms-record.ts").Project} Project */
/** @typedef {import("../test-support/arms-record.ts").Seen} Seen */
/**
 * What a case does: its exit code; the sessions started ([how, model, flags before `--`]), all in
 * .loops/hotfix-x as hotfix-x, with PERM (auto unless named) and PROMPT's arguments; whether commands/new.sh
 * made the worktree, and from AT (repo unless named); the backlog command's writes (each run in
 * the main checkout); the reservations ([name, target]; none
 * unless named) and the sessions records (none unless named); the variables every start was
 * given (RISA_MAIN the repo's); the tool folder (the repo's unless named); the words a refusal's
 * stderr must name (NAMES); the words it was opened with (OPENING), as the start is given them or, with none, as its worktree keeps them, checked where named.
 * @typedef {{ code: number, names?: string[], launch?: [string, string, string[]][], prompt?: string[], perm?: string, made?: boolean, at?: string, backlog?: string[][], items?: string[][], sessions?: object, opening?: string, env?: Record<string, string>, tool?: string }} Want
 */
/**
 * One case here: its name, the arguments after `risa`, where it runs (main, wt), the
 * variables over the base, more set-up, whether in an installed copy, a terminal, and its want.
 * @typedef {{ name: string, args: string[], at?: string, env?: Record<string, string>, setup?: (f: Project) => void, installed?: boolean, tty?: boolean, want: Want }} HotfixCase
 */

const ID = `${SAMPLE.backlog.idPrefix}-7`;
const RELEASE = "home/.risa/releases/v9.9.9";
/** @type {string[]} */
/** The machine every case runs on, as its claims name it. */
const MACHINE = "galley";
const KIND = ["--kind", "hotfix", "--topic", "x"];
/** @type {[string, string, string[]]} */
const HINT = ["hint", "opus", []];
/** @type {[string, string, string[]]} */
const HERE = ["session", "opus", [...KIND, "--alone", "start"]];
/** @type {[string, string, string[]]} */
const HEADLESS = ["session", "opus", [...KIND, "--headless", "--alone", "start"]];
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
  `Hotfix hotfix-x opened by ${by} on ${MACHINE}`,
  "--anyway",
];
/** The same item filed with no topic, where the project has no fixes-urgent row (RISA-3127). */
const ADD_BARE = (/** @type {string} */ title, by = "agent") =>
  ADD(title, by).filter((a) => a !== "--prd" && a !== "fixes-urgent");
/** The item taken, by BY. */
const SET = (by = "agent") => [
  "set",
  ID,
  "status=in-progress",
  "--note",
  `Hotfix hotfix-x opened by ${by} on ${MACHINE}`,
];
const KINDS = { kind: "hotfix", topic: "x" };
const BY_USER = { "hotfix-x": { ...KINDS, by: "user" } };
/** The record of a hotfix by BY with the urgent item it filed. */
const FILED = (by = "agent") => ({ "hotfix-x": { ...KINDS, by, item: "SAM-90" } });
/** The record of a hotfix by BY that took ID. */
const TAKEN = (by = "agent") => ({ "hotfix-x": { ...KINDS, by, item: ID } });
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
  copyBacklog(f.repo, { roots: ["backlog/door.ts"], cli: false });
/** Entry f3 still waiting in F's filing queue. */
const queued = (/** @type {Project} */ f) => {
  queueModule(f);
  const dir = join(loopsOf(f), ".backlog-queue");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "f3.json"), JSON.stringify({ n: 3, argv: ["add"], at: 0 }));
};
const worktree = (/** @type {string} */ name) => (/** @type {Project} */ f) =>
  mkdirSync(join(loopsOf(f), name), { recursive: true });

/** The machine's config with TAGS, what it offers (its own probe is off). */
const offers =
  (/** @type {string[]} */ ...tags) =>
  (/** @type {Project} */ f) =>
    writeFileSync(join(f.root, "machine.json"), JSON.stringify({ repos: [{ path: f.repo }], tags }));
/** The item's topic, and another, each marked with a need. */
const MARKED = {
  STUB_FLAGS: JSON.stringify({ "fixes-urgent": ["needs-ios-build", "on-pantry"], oat: ["needs-safari"] }),
};

/** @type {HotfixCase[]} */
const CASES = [
  // What its item's topic, and the one it follows, need of the machine (RISA-6299).
  {
    name: "an item of a topic whose need this machine lacks: no worktree, and the item let go",
    want: { code: 1, names: ["ios-build"], items: [] },
    args: ["hotfix", "x", "--by", "user", "--item", ID],
    env: MARKED,
  },
  {
    name: "an item of a topic whose need this machine offers, kept for another machine",
    want: {
      code: 0,
      launch: [HEADLESS],
      prompt: P(BRIEF),
      made: true,
      backlog: [SET("user")],
      items: [],
      sessions: TAKEN("user"),
    },
    args: ["hotfix", "x", "--by", "user", "--item", ID, "--open"],
    setup: offers("ios-build"),
    env: MARKED,
  },
  {
    name: "following a topic whose need this machine lacks",
    want: { code: 1, names: ["safari"] },
    args: ["hotfix", "x", "--by", "user", "--follows", "oat", "--model", "sonnet", "Fix it"],
    env: MARKED,
  },
  {
    name: "no item and no topic to follow, other topics marked",
    want: { code: 0, launch: [HINT], prompt: P("Fix it"), made: true, sessions: BY_USER },
    args: ["hotfix", "x", "--by", "user", "Fix it"],
    env: MARKED,
  },
  // Without --open: the printed start line; who started it; the urgent item.
  {
    name: "by the user, no fix, --model sonnet",
    want: {
      code: 0,
      launch: [["hint", "sonnet", ["--model-by", "asked"]]],
      prompt: P("<the fix>"),
      made: true,
      sessions: BY_USER,
    },
    args: ["hotfix", "x", "--by=user", "--model", "sonnet"],
  },
  {
    // With no --open, no start to give its words to: kept at once.
    name: "--model=sonnet",
    want: {
      code: 0,
      launch: [["hint", "sonnet", ["--model-by", "asked"]]],
      prompt: P("Fix it"),
      made: true,
      sessions: BY_USER,
      opening: "Fix it",
    },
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
    want: { code: 1, made: true, sessions: { "hotfix-x": { ...KINDS, by: "agent", filing: "f3" } } },
    args: ["hotfix", "x", "Fix it"],
    setup: (f) => {
      records({ "hotfix-x": { by: "agent", filing: "f3" } })(f);
      queued(f);
    },
    env: { STUB_LIST: "filed" },
  },
  {
    // The queue drained (RISA-3712): the item its claim note names is taken, as --item takes it. And
    // a hotfix name reused (RISA-3769): the past hotfix's ready item carrying the same claim note
    // is passed over for the in-progress one.
    name: "a recorded filing the queue has filed, after an older item of the same name",
    want: {
      code: 0,
      launch: [HINT],
      prompt: P("SAM-90: Fix it"),
      made: true,
      items: [],
      sessions: { "hotfix-x": { ...KINDS, by: "agent", item: "SAM-90" } },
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
    name: "--open in a project with no fixes-urgent row: the item has no topic, and the session opens",
    want: {
      code: 0,
      launch: [HEADLESS],
      prompt: P("SAM-90: Fix it"),
      made: true,
      backlog: [ADD("Fix it", "coordinator"), ADD_BARE("Fix it", "coordinator")],
      sessions: FILED("coordinator"),
    },
    args: ["hotfix", "x", "--by", "coordinator", "--open", "Fix it"],
    env: { STUB_ADD: "no-row" },
  },
  {
    name: "the urgent item's filing fails",
    want: {
      code: 1,
      names: ["--item"],
      made: true,
      backlog: [ADD("Fix it"), ADD_BARE("Fix it")],
      sessions: { "hotfix-x": { ...KINDS, by: "agent" } },
    },
    args: ["hotfix", "x", "--by", "agent", "Fix it"],
    env: { STUB_ADD: "fail" },
  },
  {
    name: "the worktree already there, --open with no fix",
    want: { code: 0, launch: [HEADLESS], prompt: ["hotfix", "x"], sessions: BY_USER },
    args: ["hotfix", "x", "--by", "user", "--open"],
    setup: worktree("hotfix-x"),
  },
  // The words it was opened with, for its review (RISA-4768): as given, with no item's id or notes put to
  // them, to the start, which keeps them once it holds the claim (session-headless-resume.test.mjs).
  {
    name: "--open with an item and words: the words alone go with the start",
    want: {
      code: 0,
      launch: [HEADLESS],
      prompt: P(`${ID}: Fix it`),
      made: true,
      backlog: [SET("user")],
      items: [],
      sessions: TAKEN("user"),
      opening: "Fix it",
    },
    args: ["hotfix", "x", "--by", "user", "--item", ID, "--open", "Fix it"],
  },
  {
    name: "a session that is open though its item can't be claimed",
    want: {
      code: 1,
      names: [ID],
      launch: [HEADLESS],
      prompt: P(`${ID}: Fix it`),
      made: true,
      backlog: [SET("user")],
      items: [],
      sessions: TAKEN("user"),
      opening: "Fix it",
    },
    args: ["hotfix", "x", "--by", "user", "--item", ID, "--open", "Fix it"],
    env: { STUB_SET: "1" },
  },
  // The program follows the model: another program's runs in the background, named on its line; a
  // model no program runs is refused where it is named, before anything is made.
  {
    name: "--model of another program's model, --open: started in the background on that program",
    want: {
      code: 0,
      launch: [
        [
          "session",
          "gpt-test",
          [...KIND, "--model-by", "asked", "--headless", "--cli", "codex", "--alone", "start"],
        ],
      ],
      prompt: P("Fix it"),
      // Its program's own words: a model, and no permission mode.
      perm: "",
      made: true,
      sessions: BY_USER,
    },
    args: ["hotfix", "x", "--by", "user", "--model", "gpt-test", "--open", "Fix it"],
  },
  {
    name: "--model of a name no program runs",
    want: { code: 1, names: ["warble-3"] },
    args: ["hotfix", "x", "--by", "user", "--model", "warble-3", "--open", "Fix it"],
  },
  // One session per hotfix (RISA-4135): an open while its session is live, or still starting,
  // starts, makes, files and claims nothing.
  {
    name: "--open while the hotfix's session is live",
    want: { code: 1, names: ["4242"], sessions: { "hotfix-x": { ...KINDS, by: "agent", live: "4242" } } },
    args: ["hotfix", "x", "--item", ID, "--open"],
    setup: records({ "hotfix-x": { ...KINDS, by: "agent", live: "4242" } }),
  },
  {
    name: "--open while the hotfix's session is starting",
    want: { code: 1, names: ["4343"], sessions: { "hotfix-x": { pending: "4343" } } },
    args: ["hotfix", "x", "--by", "agent", "--open", "Fix it"],
    setup: records({ "hotfix-x": { pending: "4343" } }),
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
    want: { code: 1, items: [] },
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
      sessions: { "hotfix-x": { ...KINDS, by: "agent", item: ID } },
    },
    args: ["hotfix", "x", `${ID}: Keep the row`],
    setup: records({ "hotfix-x": { by: "agent", item: ID } }),
  },
  // The mark (RISA-5728): a new worktree's is its own start's, a standing one's its record's.
  {
    name: "--interactive in a Claude session: the user's",
    want: { code: 0, launch: [HINT], prompt: P("Fix it"), made: true, sessions: BY_USER },
    args: ["hotfix", "x", "--interactive", "Fix it"],
    env: { CLAUDECODE: "1" },
  },
  {
    name: "a new hotfix under a name the user's once had, its worktree gone",
    want: {
      code: 0,
      launch: [HINT],
      prompt: P("SAM-90: Fix it"),
      made: true,
      backlog: [ADD("Fix it", "coordinator")],
      sessions: FILED("coordinator"),
    },
    args: ["hotfix", "x", "--by", "coordinator", "Fix it"],
    setup: records(BY_USER),
  },
  {
    name: "a rerun of the user's standing one by the coordinator",
    want: { code: 1, names: ["interactive"], sessions: BY_USER },
    args: ["hotfix", "x", "--by", "coordinator", "Fix it"],
    setup: (f) => {
      worktree("hotfix-x")(f);
      records(BY_USER)(f);
    },
  },
  {
    name: "--interactive on a standing one whose record names no starter",
    want: { code: 1, names: ["unmarked"], sessions: { "hotfix-x": { ...KINDS, item: ID } } },
    args: ["hotfix", "x", "--interactive", "Fix it"],
    setup: (f) => {
      worktree("hotfix-x")(f);
      records({ "hotfix-x": { ...KINDS, item: ID } })(f);
    },
  },
  {
    name: "--interactive on a standing unmarked one",
    want: { code: 1, names: ["unmarked"], sessions: TAKEN("tender") },
    args: ["hotfix", "x", "--interactive", "Fix it"],
    setup: (f) => {
      worktree("hotfix-x")(f);
      records(TAKEN("tender"))(f);
    },
  },
  {
    name: "--open headless, the machine config's permission mode",
    want: {
      code: 0,
      launch: [HEADLESS],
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
  ["a topic's worktree", { at: "wt" }, { at: "repo/.loops/t", opening: "" }],
  ["an installed copy", { installed: true }, { tool: RELEASE }],
]))
  CASES.push({
    name: `in ${where}`,
    args: ["hotfix", "x", "--item", ID, "--by", "agent", "--open"],
    ...place,
    want: {
      code: 0,
      launch: [HEADLESS],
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
    opening: openingIn(join(loopsOf(f), "hotfix-x")),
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
      RISA_MACHINE_NAME: MACHINE,
      RISA_MACHINE_PROBE: "off",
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
    ran("loops/commands/backlog-front.ts")
      .filter((s) => !["show", "list"].includes(s.args[0] ?? ""))
      .map((s) => [s.args, rel(s.pwd)]),
    `${at}the backlog written`,
  ).toEqual((w.backlog ?? []).map((a) => [a, "repo"]));
  const env = { RISA_MAIN: "<root>/repo", ...w.env };
  for (const s of [...seen.started, ...seen.logged]) {
    expect(s.file.startsWith(tool), `${at}${s.file} from the tool`).toBe(true);
    expect(s.cdpath, `${at}${s.file}: CDPATH unset`).toBe(false);
    for (const [k, v] of Object.entries(env)) expect(s.env[k], `${at}${s.file}: ${k}`).toBe(v);
  }
  const state = JSON.parse(seen.after);
  expect(state.items, `${at}the reservations`).toEqual(w.items ?? null);
  expect(state.sessions, `${at}the sessions records`).toEqual(w.sessions ?? null);
  if (w.opening !== undefined) {
    const start = [...seen.started, ...seen.logged].find((l) => l.file.endsWith("/sessions/session.sh"));
    const opening = start ? (start.env.RISA_HOTFIX_OPENING ?? "") : state.opening;
    expect(opening, `${at}the words it was opened with`).toBe(w.opening);
  }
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
});
