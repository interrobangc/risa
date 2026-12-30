// A backlog session's hotfix and dispatcher restart, handed to the live coordinator (hand-over.ts,
// RISA-4701): the two real commands in a throwaway project with session records, its hub out of
// reach, so a message sent waits signed in the machine's outbox, read here. new.sh, session.sh and
// prompt.sh are stubs (the worktree's folder, a log of the start), the running dispatcher a process
// holding the lock, and the tool's command a stub that records the dispatcher it would start.
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { listAsks } from "../attention/door.ts";
import { storeFor } from "../store/private-store-write.ts";
import { entries, outboxDir } from "../messaging/outbox.ts";
import { MAX_TEXT } from "../messaging/messages.ts";
import { FIXTURE_CONFIG } from "../test-support/config-fixture.mjs";
import { liveProcess } from "../test-support/mailbox-fixture.ts";
import { copyBacklog } from "../test-support/test-backlog-files.mjs";
import { scaledWait } from "../test-support/test-limits.mjs";
import { copyLoops } from "../test-support/test-loops-files.mjs";
import { runGroup, tempDir } from "../test-support/test-temp.mjs";
import { inProcess } from "../test-support/in-process.ts";
import { send as sendMessage } from "../commands/message-send.ts";
import { NO_HAND_OVER, handOverTo } from "./hand-over.ts";
import { isRequestError } from "./request-error.ts";
import { sessionCommand } from "./session-command.ts";
import { useCompileCache } from "../test-support/compile-cache.ts";

const compileCache = useCompileCache();

vi.setConfig({ testTimeout: scaledWait(90_000), hookTimeout: scaledWait(90_000) });

const SCRIPTS = {
  // A real worktree: a hotfix's opening words lie in its git folder. -f: an earlier test's may be gone unsaid.
  "loops/commands/new.sh": 'git -C "$RISA_MAIN" worktree add -q -f --detach "$LOOPS/hotfix-$2"',
  "loops/sessions/session.sh": 'echo "$1" >> "$LOG/started"',
  "loops/prompt.sh": "echo prompt",
  // The tool's command (`pnpm prd dispatch …`): what starts the new dispatcher, and its environment's mark.
  "bin/pnpm": 'echo "$* mark=${RISA_NO_HAND_OVER-unset}" >> "$LOG/dispatcher"\nexit 3',
};

/** @type {string} */ let root;
/** @type {string} */ let main;
/** @type {string} */ let loops;
/** @type {string} */ let log;
/** @type {Record<string, string | undefined>} */ let env;

beforeAll(() => {
  root = tempDir("hand-over-");
  main = join(root, "sample");
  loops = join(main, ".loops");
  log = join(root, "log");
  const remote = join(root, "store.git");
  runGroup("git", ["init", "-q", "--bare", "-b", "main", remote]);
  runGroup("git", ["init", "-q", "-b", "dev", main]);
  copyLoops(main, {
    roots: ["cli", "launch"]
      .map((f) => `loops/commands/${f}.ts`)
      .concat([
        "loops/dispatch.mjs",
        "loops/dispatch/open-hotfix.ts",
        "loops/commands/message-send.ts",
        "loops/commands/session-front.ts",
        "loops/sessions/sessions.ts",
      ]),
    extra: ["shared/lib.sh", "backlog-config.sh"],
  });
  copyBacklog(main);
  for (const [file, text] of Object.entries(SCRIPTS)) {
    mkdirSync(join(main, file, ".."), { recursive: true });
    writeFileSync(join(main, file), `#!/usr/bin/env bash\n${text}\n`);
    chmodSync(join(main, file), 0o755);
  }
  const fixture = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));
  writeFileSync(
    join(main, "risa.json"),
    JSON.stringify({ ...fixture, name: "sample", inbox: { repo: remote } }),
  );
  mkdirSync(join(main, "plans"));
  writeFileSync(
    join(main, "plans/backlog.md"),
    "# Backlog\n\n## Items\n\n### B-1 · bug · Widget export drops the last row\n\n- status: triaged\n- prd: fixes-urgent\n- owner:\n- commit:\n",
  );
  const machine = join(root, "machine.json");
  writeFileSync(machine, JSON.stringify({ repos: [{ path: main }] }));
  env = {
    ...process.env,
    ...compileCache(root),
    GIT_AUTHOR_NAME: "Fleet Test",
    GIT_AUTHOR_EMAIL: "fleet@example.invalid",
    GIT_COMMITTER_NAME: "Fleet Test",
    GIT_COMMITTER_EMAIL: "fleet@example.invalid",
    PATH: `${join(main, "bin")}:${process.env.PATH}`,
    HOME: join(root, "home"),
    LOOPS: loops,
    LOG: log,
    RISA_MAIN: main,
    RISA_CONFIG: join(main, "risa.json"),
    RISA_MACHINE_CONFIG: machine,
    RISA_MACHINE_NAME: "alpha",
    RISA_MACHINE_KEY: join(root, "alpha.key"),
    RISA_INBOX_STORE: join(root, "clones"),
    // Nothing listens on port 1: a send waits in the outbox.
    RISA_HUB_URL: "postgres://fleet:secret@127.0.0.1:1/fleet",
    RISA_DISPATCH_START_SECS: "2",
    RISA_SESSIONS_DIR: "",
    RISA_OPEN_HERE: "",
  };
  writeFileSync(join(main, ".gitignore"), ".loops/\n");
  for (const args of [
    ["add", "."],
    ["commit", "-q", "-m", "chore: init"],
  ])
    expect(runGroup("git", args, { cwd: main, env }).status).toBe(0);
  const store = storeFor(remote, { env });
  store.write("README.md", () => "the fixture store\n", "fixture", { log: () => {} });
});

const outbox = () => outboxDir(/** @type {NodeJS.ProcessEnv} */ (env));

beforeEach(() => {
  for (const dir of [loops, log, outbox()]) rmSync(dir, { recursive: true, force: true });
  mkdirSync(join(loops, ".sessions"), { recursive: true });
  mkdirSync(log);
});

/** A live session's record. */
const record = (/** @type {string} */ name, /** @type {string} */ kind, extra = {}) =>
  writeFileSync(
    join(loops, ".sessions", `${name}.json`),
    JSON.stringify({ pid: liveProcess().pid, kind, started: new Date().toISOString(), ...extra }),
  );
const run = (/** @type {string[]} */ args, /** @type {Record<string, string>} */ extra = {}) => {
  const r = runGroup(process.execPath, args, { cwd: main, encoding: "utf8", env: { ...env, ...extra } });
  return { status: r.status, out: `${r.stdout}${r.stderr}` };
};
/** `session ARGS` in this process, its exits those of its front (session-front.ts), which `run` starts. */
const command = async (/** @type {string[]} */ args, /** @type {Record<string, string>} */ extra = {}) => {
  const never = () => {
    throw new Error("not expected here");
  };
  const given = { plans: never, send: () => sendMessage, report: never, topics: never, chat: never };
  const call = async () => {
    try {
      await sessionCommand(args, /** @type {any} */ (given));
      return 0;
    } catch (e) {
      console.error(e.message);
      return isRequestError(e) ? 2 : 1;
    }
  };
  const r = await inProcess(call, { env: { ...env, ...extra }, cwd: main });
  return { status: r.status, out: `${r.stdout}${r.stderr}` };
};
const FRONT = "loops/commands/session-front.ts";
const hotfix = (/** @type {string[]} */ args, /** @type {Record<string, string>} */ extra = {}) =>
  run([join(main, "loops/commands/cli.ts"), "hotfix", "x", ...args], extra);
const restart = (/** @type {Record<string, string>} */ extra = {}, /** @type {string[]} */ args = []) =>
  run([join(main, "loops/dispatch.mjs"), "--restart", ...args], extra);
const as = (/** @type {string} */ name) => ({ RISA_SESSION_NAME: name });
/** Who hands over a hotfix, then a restart, the caller's environment being EXTRA's: handOverTo's answers. */
const asked = (/** @type {Record<string, string>} */ extra) =>
  [false, true].map((liveOnly) =>
    handOverTo({ main, env: /** @type {NodeJS.ProcessEnv} */ ({ ...env, ...extra }), liveOnly }),
  );
/** The two ways a project has no coordinator set up. */
const NONE_KEPT = [{ RISA_HUB_URL: "" }, { RISA_KEEP_SESSIONS: "off" }];
const sent = () => (existsSync(outbox()) ? entries({ dir: outbox() }) : []);
const logged = (/** @type {string} */ file) =>
  existsSync(join(log, file)) ? readFileSync(join(log, file), "utf8") : "";
const item = () => readFileSync(join(main, "plans/backlog.md"), "utf8");

/** A process holding the dispatcher's lock; its pid. */
const holder = () => {
  const { pid } = liveProcess();
  writeFileSync(join(loops, ".dispatch.lock"), `${pid}\n`);
  return pid;
};
const runs = (/** @type {number} */ pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

describe("with a coordinator live", () => {
  beforeEach(() => record("coordinator", "coordinator"));

  it("a backlog session's hotfix --open is one message to it, and makes nothing", () => {
    record("backlog", "backlog");
    const before = item();
    const r = hotfix(["--item", "B-1", "--model", "sonnet", "--open", "Keep the last row"], as("backlog"));
    expect(r.status, r.out).toBe(0);
    expect(r.out).toMatch(/coordinator/);
    const [m, ...more] = sent();
    expect(more).toEqual([]);
    expect(m).toMatchObject({ to: "sample", session: "coordinator", from: { session: "backlog" } });
    for (const part of ["B-1", "sonnet", "Keep the last row", "--by coordinator"])
      expect(m.text).toContain(part);
    expect(existsSync(join(loops, "hotfix-x"))).toBe(false);
    expect(existsSync(join(loops, ".hotfix-items"))).toBe(false);
    expect(logged("started")).toBe("");
    expect(item()).toBe(before);
  });

  it("carries the mark, in place of who opens it, and never gains one; --now is refused (RISA-5728)", () => {
    record("backlog", "backlog");
    expect(hotfix(["--open", "--interactive", "Keep the last row"], as("backlog")).status).toBe(0);
    expect(hotfix(["--open", "Keep the last row"], as("backlog")).status).toBe(0);
    expect(sent().map((m) => [/ --interactive /.test(m.text), / --by /.test(m.text)])).toEqual([
      [true, false],
      [false, true],
    ]);
    expect(hotfix(["--open", "--now", "Keep the last row"], as("backlog")).status).toBe(1);
    expect(sent()).toHaveLength(2);
  });

  it("a rerun of a follow-up hands over the topic its record follows, and no model (RISA-5242)", () => {
    record("backlog", "backlog");
    record("hotfix-x", "hotfix", { topic: "x", follows: "garden" });
    const r = hotfix(["--open", "Keep the last row"], as("backlog"));
    expect(r.status, r.out).toBe(0);
    const [m] = sent();
    expect(m.text).toContain("--follows garden");
    expect(m.text).not.toContain("--model");
  });

  it("a backlog session's dispatch --restart is one message to it, the running one left alone", () => {
    record("backlog", "backlog");
    const pid = holder();
    const r = restart(as("backlog"), ["--every", "45"]);
    expect(r.status, r.out).toBe(0);
    expect(sent().map((m) => m.session)).toEqual(["coordinator"]);
    expect(sent()[0].text).toContain("--every 45");
    expect(runs(pid)).toBe(true);
    expect(logged("dispatcher")).toBe("");
  });

  // Both commands ask handOverTo; one caller of each answer runs them, the others are asked of it.
  it("a researcher hands both over too, as a named backlog session does", () => {
    const name = "backlog-charts";
    record(name, "backlog", { role: "researcher" });
    expect(hotfix(["--open", "Keep the last row"], as(name)).status).toBe(0);
    expect(restart(as(name)).status).toBe(0);
    expect(sent()).toHaveLength(2);
    expect(existsSync(join(loops, "hotfix-x"))).toBe(false);
    record("backlog-reefs", "backlog");
    expect(asked(as("backlog-reefs"))).toEqual(Array(2).fill({ session: "backlog-reefs", live: true }));
  });

  it("a task does both itself, as a hotfix session, the tender and a terminal do", () => {
    record("hotfix-y", "hotfix");
    record("tender", "tender");
    for (const name of ["hotfix-y", "tender", ""]) expect(asked(as(name)), name).toEqual([null, null]);
    record("backlog-chore", "backlog", { role: "task" });
    const r = hotfix(["--item", "B-1", "--by", "agent", "--open"], as("backlog-chore"));
    expect(r.status, r.out).toBe(0);
    expect(logged("started")).toContain("hotfix-x");
    restart(as("backlog-chore"));
    expect(logged("dispatcher")).toContain("dispatch --every");
    expect(sent()).toEqual([]);
  });

  it("a send that fails exits 1 and makes nothing", () => {
    record("backlog", "backlog");
    const r = hotfix(["--open", "x".repeat(MAX_TEXT)], as("backlog"));
    expect(r.status, r.out).toBe(1);
    expect(sent()).toEqual([]);
    expect(existsSync(join(loops, "hotfix-x"))).toBe(false);
  });

  it("no hub, or the kept sessions off: none is set up, so one still live takes a restart alone (RISA-5728)", () => {
    record("backlog", "backlog");
    for (const extra of NONE_KEPT)
      expect(asked({ ...as("backlog"), ...extra })).toEqual([null, { session: "backlog", live: true }]);
    const r = hotfix(["--item", "B-1", "--by", "agent", "--open"], { ...as("backlog"), ...NONE_KEPT[0] });
    expect(r.status, r.out).toBe(0);
    expect(logged("started")).toContain("hotfix-x");
    expect(sent()).toEqual([]);
  });

  it("a hotfix with neither a fix nor an item is refused, not handed over", () => {
    record("backlog", "backlog");
    expect(hotfix(["--open"], as("backlog")).status).toBe(1);
    expect(sent()).toEqual([]);
  });

  it("without --open the worktree is made here", () => {
    record("backlog", "backlog");
    expect(hotfix(["--interactive", "Keep the last row"], as("backlog")).status).toBe(0);
    expect(existsSync(join(loops, "hotfix-x"))).toBe(true);
    expect(sent()).toEqual([]);
  });

  it("the dispatcher's own hotfix opens, whoever's name it inherited", () => {
    record("backlog", "backlog");
    const open = `
      import { openHotfix } from ${JSON.stringify(join(main, "loops/dispatch/open-hotfix.ts"))};
      const hotfix = { name: "x", by: "coordinator", what: "a pin bump", key: "k", brief: "Keep the last row" };
      const opts = { bin: ${JSON.stringify(join(main, "loops"))}, tell: () => {}, out: console.log, now: Date.now() };
      process.exitCode = openHotfix({ main: ${JSON.stringify(main)} }, hotfix, opts) ? 0 : 1;`;
    const r = run(["--input-type=module", "-e", open], as("backlog"));
    expect(r.status, r.out).toBe(0);
    expect(logged("started")).toContain("hotfix-x");
    expect(sent()).toEqual([]);
  });

  it("a marked restart runs, and the dispatcher it starts carries no mark", () => {
    record("backlog", "backlog");
    restart({ ...as("backlog"), [NO_HAND_OVER]: "1" });
    expect(logged("dispatcher")).toContain("mark=unset");
    expect(sent()).toEqual([]);
  });
});

describe("with no coordinator live (RISA-5728)", () => {
  beforeEach(() => record("backlog", "backlog"));
  const OPEN = ["--item", "B-1", "--by", "agent", "--open"];

  it("a hotfix waits in its mailbox for the next one, and says so; a restart is done here", () => {
    const r = hotfix(OPEN, as("backlog"));
    expect(r.status, r.out).toBe(0);
    expect(r.out).toMatch(/None is live/);
    expect(sent()).toHaveLength(1);
    expect(logged("started")).toBe("");
    restart(as("backlog"));
    expect(logged("dispatcher")).toContain("dispatch --every");
    expect(sent()).toHaveLength(1);
  });

  it("--now opens it here", () => {
    const r = hotfix([...OPEN, "--now"], as("backlog"));
    expect(r.status, r.out).toBe(0);
    expect(logged("started")).toContain("hotfix-x");
    expect(sent()).toEqual([]);
  });

  it("no hub, or the kept sessions off: no coordinator is set up, so nothing is handed over", () => {
    expect(asked(as("backlog"))).toEqual([{ session: "backlog", live: false }, null]);
    for (const extra of NONE_KEPT) expect(asked({ ...as("backlog"), ...extra })).toEqual([null, null]);
  });
});

describe("a session's mark (RISA-5749)", () => {
  const session = (/** @type {string[]} */ args, /** @type {Record<string, string>} */ extra = {}) =>
    command(args, { RISA_SESSIONS_DIR: join(loops, ".sessions"), ...extra });
  /** The same, the command started as itself. */
  const started = (/** @type {string[]} */ args, /** @type {Record<string, string>} */ extra = {}) =>
    run([join(main, FRONT), ...args], { RISA_SESSIONS_DIR: join(loops, ".sessions"), ...extra });
  const recorded = (/** @type {string} */ name) =>
    JSON.parse(readFileSync(join(loops, ".sessions", `${name}.json`), "utf8"));
  const marked = (/** @type {string} */ name) => recorded(name).interactive;
  const TIDES = "backlog-tides";
  const LEFT_OUT = { role: "researcher", interactive: false, cameUnmarked: "2026-12-30T09:00:00.000Z" };

  it("is set and taken back by the main backlog session, the coordinator or a terminal, and the session told", async () => {
    record("backlog", "backlog");
    record("coordinator", "coordinator");
    record(TIDES, "backlog", { role: "researcher" });
    expect(started(["mark", TIDES, "--interactive"], as("backlog")).status).toBe(0);
    expect(marked(TIDES)).toBe(true);
    expect((await session(["mark", TIDES, "--interactive"], as("coordinator"))).status).toBe(0);
    expect(sent()).toMatchObject([{ session: TIDES, from: { session: "backlog" } }]);
    expect((await session(["mark", TIDES, "--unmark"], as("coordinator"))).status).toBe(0);
    expect(marked(TIDES)).toBe(false);
    expect((await session(["mark", TIDES, "--interactive"])).status).toBe(0);
    expect(marked(TIDES)).toBe(true);
    expect(sent()).toHaveLength(3);
  });

  it("changes nothing for another session, its own included, nor on one with no mark or handing over", async () => {
    const mine = { role: "researcher", interactive: false };
    record("backlog", "backlog");
    record(TIDES, "backlog", mine);
    record("backlog-reefs", "backlog", { ...mine, rotating: true, rotatingAt: new Date().toISOString() });
    record("task-chore", "backlog", { role: "task" });
    record("hotfix-x", "hotfix");
    expect((await session(["mark", TIDES, "--interactive"], as(TIDES))).status).toBe(2);
    for (const name of ["backlog-reefs", "task-chore", "hotfix-x", "backlog", "researcher-nobody"])
      expect((await session(["mark", name, "--interactive"], as("backlog"))).status, name).toBe(2);
    for (const name of [TIDES, "backlog-reefs"]) expect(marked(name)).toBe(false);
    for (const name of ["task-chore", "hotfix-x", "backlog"]) expect(marked(name)).toBeUndefined();
    expect(existsSync(join(loops, ".sessions", "researcher-nobody.json"))).toBe(false);
    expect(sent()).toEqual([]);
  });

  it("is refused for an ended session, and once a hand-over has said it is rotating", async () => {
    record(TIDES, "backlog", { role: "researcher", interactive: false, rotating: true });
    // The mark it has already is no answer either: the hand-over may have read another.
    for (const flag of ["--interactive", "--unmark"])
      expect((await session(["mark", TIDES, flag])).status, flag).toBe(2);
    record(TIDES, "backlog", { role: "researcher", interactive: false, ended: new Date().toISOString() });
    expect((await session(["mark", TIDES, "--interactive"])).status).toBe(2);
    expect(marked(TIDES)).toBe(false);
    expect(sent()).toEqual([]);
  });

  it("stands when the session can't be told, which is said", async () => {
    record(TIDES, "backlog", { role: "researcher", interactive: false });
    mkdirSync(join(outbox(), ".."), { recursive: true });
    writeFileSync(outbox(), "");
    const r = await session(["mark", TIDES, "--interactive"]);
    expect(r.status, r.out).toBe(0);
    expect(r.out).toContain("wasn't told");
    expect(marked(TIDES)).toBe(true);
    // The same command again tells it, once (RISA-5755).
    rmSync(outbox());
    for (let i = 0; i < 2; i++) expect((await session(["mark", TIDES, "--interactive"])).status).toBe(0);
    expect(sent()).toMatchObject([{ session: TIDES }]);
    expect(recorded(TIDES)).not.toHaveProperty("markUntold");
  });

  it("is refused past a hand-over's grace where no process can be read, and given where it runs on (RISA-5764)", async () => {
    const old = new Date(Date.now() - 3_600_000).toISOString();
    record(TIDES, "backlog", { role: "researcher", interactive: false, rotating: true, rotatingAt: old });
    // One process can't be looked up; the whole table, which tells who asks, can.
    const broken = join(root, "no-ps");
    mkdirSync(broken, { recursive: true });
    writeFileSync(join(broken, "ps"), '#!/bin/sh\ncase "$*" in *"-p "*) exit 3;; esac\nexec /bin/ps "$@"\n', {
      mode: 0o755,
    });
    const blind = await session(["mark", TIDES, "--interactive"], { PATH: `${broken}:${env.PATH}` });
    expect(blind.status, blind.out).toBe(2);
    expect(marked(TIDES)).toBe(false);
    expect((await session(["mark", TIDES, "--interactive"])).status).toBe(0);
    expect(marked(TIDES)).toBe(true);
  });

  it("that a hand-over left out is told to the main backlog session, one it kept isn't", async () => {
    record(TIDES, "backlog", { role: "researcher", interactive: true });
    expect((await session(["unmarked", TIDES])).status).toBe(0);
    expect(sent()).toEqual([]);
    record(TIDES, "backlog", { ...LEFT_OUT });
    // Said to nobody yet, it is told by the same command again, and then no more (RISA-5756).
    mkdirSync(join(outbox(), ".."), { recursive: true });
    writeFileSync(outbox(), "");
    expect((await session(["unmarked", TIDES])).status).toBe(1);
    rmSync(outbox());
    expect((await session(["unmarked", TIDES])).status).toBe(0);
    expect((await session(["unmarked", TIDES])).status).toBe(2);
    const [m, ...more] = sent();
    expect(more).toEqual([]);
    expect(m).toMatchObject({ session: "backlog", from: { session: TIDES } });
    expect(m.text).toContain(`session mark ${TIDES} --interactive`);
  });

  it("is told of no session a hand-over didn't leave out (RISA-5756)", async () => {
    record(TIDES, "backlog", { role: "researcher", interactive: false });
    record("task-chore", "backlog", { role: "task" });
    for (const name of [TIDES, "task-chore", "researcher-nobody"])
      expect((await session(["unmarked", name])).status, name).toBe(2);
    expect(sent()).toEqual([]);
  });

  it("left out with no hub is a report in the session's name, which the main backlog session relays", () => {
    record(TIDES, "backlog", { ...LEFT_OUT });
    const asks = join(root, "asks-hubless");
    // The second as after one cut off before the record said it was told: the same report.
    for (let i = 0; i < 2; i++) {
      record(TIDES, "backlog", { ...LEFT_OUT });
      const r = started(["unmarked", TIDES], { RISA_HUB_URL: "", RISA_ASKS_DIR: asks });
      expect(r.status, r.out).toBe(0);
    }
    expect(sent()).toEqual([]);
    expect(listAsks(asks, { all: true })).toMatchObject([{ kind: "report", session: TIDES }]);
  });
});

describe("a session request (RISA-5728)", () => {
  // With no private store, so its requests are files here; on the hub: session-requests-hub.test.mjs.
  const config = () => join(main, "risa.json");
  let withStore = "";
  beforeAll(() => {
    withStore = readFileSync(config(), "utf8");
    const { inbox: _inbox, ...rest } = JSON.parse(withStore);
    writeFileSync(config(), JSON.stringify(rest));
  });
  afterAll(() => writeFileSync(config(), withStore));

  const request = (/** @type {string[]} */ args, /** @type {Record<string, string>} */ extra = {}) =>
    command(args, { ...folders(), ...extra });
  const folders = () => ({
    RISA_SESSIONS_DIR: join(loops, ".sessions"),
    RISA_REQUESTS_DIR: join(loops, ".requests"),
  });
  const stored = () => {
    const dir = join(loops, ".requests");
    const files = existsSync(dir) ? readdirSync(dir).filter((f) => /^r\d+\.json$/.test(f)) : [];
    return files.map((f) => JSON.parse(readFileSync(join(dir, f), "utf8")));
  };
  const TIDES = ["request", "researcher", "tides", "--interactive"];

  it("a backlog session's is asked of the live coordinator in one message, which opens it", async () => {
    record("coordinator", "coordinator");
    record("backlog", "backlog");
    const r = run([join(main, FRONT), ...TIDES], { ...folders(), ...as("backlog") });
    expect(r.status, r.out).toBe(0);
    expect(stored()).toMatchObject([{ state: "asked", interactive: true, from: "backlog" }]);
    const [m, ...more] = sent();
    expect(more).toEqual([]);
    expect(m).toMatchObject({ session: "coordinator", from: { session: "backlog" } });
    expect(m.text).toMatch(/Open researcher tides, interactive: .* session open r1$/);
    expect((await request(["open", "r1"], as("backlog"))).status).toBe(2);
    expect(stored()[0].state).toBe("asked");
    expect((await request(["open", "r1"], as("coordinator"))).status).toBe(0);
    expect(stored()[0]).toMatchObject({ state: "pending", interactive: true });
    expect((await request(["open", "r1"], as("coordinator"))).status).toBe(2);
  });

  it("--now is refused while one is live, and files it for the dispatcher while none is; without it, it waits", async () => {
    record("backlog", "backlog");
    expect((await request(TIDES, as("backlog"))).out).toMatch(/None is live/);
    expect((await request(["open", "r1"])).status).toBe(0);
    expect((await request(["request", "researcher", "reefs", "--now"], as("backlog"))).status).toBe(0);
    record("coordinator", "coordinator");
    expect((await request(["request", "researcher", "shoals", "--now"], as("backlog"))).status).toBe(2);
    expect(stored().map((x) => [x.name, x.state])).toEqual([
      ["tides", "pending"],
      ["reefs", "pending"],
    ]);
    expect(sent()).toHaveLength(1);
  });

  it("the user's terminal is no session, though one is live in its checkout: it files and opens itself", async () => {
    record("researcher-reefs", "backlog", { role: "researcher", dir: main });
    expect((await request(TIDES)).status).toBe(0);
    expect(stored()).toMatchObject([{ state: "pending" }]);
    expect((await request(["request", "researcher", "shoals"], as("researcher-reefs"))).status).toBe(0);
    const { id } = stored().find((r) => r.name === "shoals");
    expect((await request(["open", id])).status).toBe(0);
  });

  it("files and opens nothing for a caller it can't tell: the process table can't be read", async () => {
    const bin = join(root, "no-ps");
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(bin, "ps"), "#!/usr/bin/env bash\nexit 1\n", { mode: 0o755 });
    const blind = { PATH: `${bin}:${env.PATH}` };
    const r = await request(TIDES, blind);
    expect(r.status, r.out).not.toBe(0);
    expect(r.out).toMatch(/can't tell which session asks/);
    expect(stored()).toEqual([]);
    const h = hotfix(["--item", "B-1", "--by", "agent", "--open"], blind);
    expect(h.status, h.out).toBe(1);
    expect(logged("started")).toBe("");
  });

  it("one that can't be asked for is withdrawn, and says why", async () => {
    record("backlog", "backlog");
    // A file where the outbox's folder goes: the message can't even wait on this machine.
    mkdirSync(join(outbox(), ".."), { recursive: true });
    writeFileSync(outbox(), "");
    const r = await request(TIDES, as("backlog"));
    expect(r.status, r.out).not.toBe(0);
    expect(r.out).toMatch(/withdrawn/);
    expect(stored()).toMatchObject([{ state: "cancelled" }]);
  });

  it.each([
    ["a task", "task-chore", "backlog", { role: "task" }, {}],
    ["the coordinator", "coordinator", "coordinator", {}, {}],
    ["a terminal", "", "", {}, {}],
    ["Risa's own call", "backlog", "backlog", {}, { [NO_HAND_OVER]: "1" }],
    ["a project with no coordinator set up", "backlog", "backlog", {}, { RISA_KEEP_SESSIONS: "off" }],
  ])("%s files it for the dispatcher at once", async (_who, name, kind, extra, vars) => {
    if (name) record(name, kind, extra);
    expect((await request(TIDES, { ...as(name), ...vars })).status).toBe(0);
    expect(stored()).toMatchObject([{ state: "pending" }]);
    expect(stored()[0]).not.toHaveProperty("askedAt");
    expect(sent()).toEqual([]);
  });
});
