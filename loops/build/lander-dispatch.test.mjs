// The dispatcher's lander tick (fix-lander slice 8, RISA-2064): after the job tick; paused or
// not (RISA-2305); never in the outage tick; a failure or a timeout one line; the closer's
// reopen; and a wave stepped after `risa lander start`. On dispatch-fixture.mjs's repo, with a
// stand-in lander.ts and, for the stepped wave, the real one on a hub (freshHub). The pick and
// the opener are lander-dispatch-pick.test.mjs's, the session mark lander-dispatch-mark.test.mjs's.
// All fictional: a bakery project, topic `crust`, machine oven-a.
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { FIXTURE_CONFIG } from "../test-support/config-fixture.mjs";
import {
  HERE,
  T0,
  askFile,
  calls,
  deadRecord,
  dstate,
  env as fixtureEnv,
  loops,
  main,
  ok,
  openCalls,
  scripts,
  sessions,
  setRows,
  useDispatchRepo,
  worktree,
  copyHub,
} from "../dispatch/dispatch-fixture.mjs";
import { readWave } from "./lander-store.ts";
import { commands as startCommands } from "./lander-start.ts";
import { readRecord, writeRecord } from "../sessions/record.ts";
import { ROOT } from "../test-support/test-backlog-files.mjs";
import { freshHub } from "../test-support/test-hub.ts";
import { leadDoor, leadsHere } from "../test-support/test-lead.ts";
import { scaledWait } from "../test-support/test-limits.mjs";
import { removeTemp, tempDir } from "../test-support/test-temp.mjs";
import { lineWith } from "../test-support/line-with.ts";

const iso = (/** @type {number} */ ms) => new Date(ms).toISOString();

// ---- the dispatcher --------------------------------------------------------------------------

useDispatchRepo();

// One hub for the file (freshHub: a test Postgres database, else a PGlite folder), for the real lander's wave.
const hubRoot = tempDir("lander-dispatch-hub-");
let hubUrl = "";
let dropHub = async () => {};
afterAll(() => dropHub());
beforeAll(async () => {
  ({ url: hubUrl, drop: dropHub } = await freshHub(join(hubRoot, "hub")));
  // The hub child the copy's store spawns, the hub's migrations it reads its schema from, and
  // the packages it loads.
  copyHub();
  cpSync(join(ROOT, "db", "migrations"), join(main, "db", "migrations"), { recursive: true });
  if (!existsSync(join(main, "node_modules")))
    symlinkSync(join(ROOT, "node_modules"), join(main, "node_modules"));
}, scaledWait(120_000));
afterAll(() => removeTemp(hubRoot));

// A stand-in for the lander's front (commands/lander-front.ts, what the tick starts): records its arguments, prints a line, exits STUB_LANDER_EXIT, sleeps
// STUB_LANDER_SLEEP seconds first.
const LANDER_STUB = `import { appendFileSync } from "node:fs";
appendFileSync(process.env.STUB_STATE + "/lander.calls", process.argv.slice(2).join(" ") + "\\n");
const exit = Number(process.env.STUB_LANDER_EXIT || 0);
const sleep = Number(process.env.STUB_LANDER_SLEEP || 0);
setTimeout(() => {
  console.log("lander crust: stepped");
  if (exit) console.error("the lander broke");
  process.exit(exit);
}, sleep * 1000);
`;
// The stand-in, and a marker so the dispatcher spawns it (no marker and no running mark: no child).
const STUB_MARKER = () => join(loops, ".lander", "crust-stub.json");
const useStub = () => {
  writeFileSync(scripts("commands/lander-front.ts"), LANDER_STUB);
  mkdirSync(dirname(STUB_MARKER()), { recursive: true });
  writeFileSync(STUB_MARKER(), JSON.stringify({ topic: "crust-stub", wave: 1, startedAt: iso(T0 * 1000) }));
};
const useReal = () =>
  cpSync(join(HERE, "..", "commands", "lander-front.ts"), scripts("commands/lander-front.ts"));

/** @type {NodeJS.ProcessEnv} */
let saved;
let cwd = "";
beforeEach(() => {
  saved = { ...process.env };
  Object.assign(process.env, fixtureEnv, { RISA_MACHINE_NAME: "oven-a", RISA_MESSAGES_WATCH: "off" });
  cwd = process.cwd();
  process.chdir(main);
});
afterEach(() => {
  rmSync(STUB_MARKER(), { force: true });
  process.chdir(cwd);
  for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
  Object.assign(process.env, saved);
});

/** A stand-in for fleet's lead: this machine leads the project. */
const homeHere = leadDoor(
  {
    INBOX_LEAD: "inbox",
    targetOf: () => ({ project: "bakery", store: { read: () => null, write: () => null } }),
    inboxKeeper: () => null,
  },
  { bakery: leadsHere },
  "oven-a",
);

/** One tick in this process with EXTRA in its environment; its result. */
const tick = async (
  /** @type {Record<string, any>} */ opts = {},
  /** @type {Record<string, string>} */ extra = {},
) => {
  const { pathsOf, tick: run } = await import(scripts("dispatch.mjs"));
  for (const k of ["STUB_BACKLOG_EXIT", "STUB_BACKLOG_ERR", "STUB_LANDER_EXIT", "STUB_LANDER_SLEEP"])
    delete process.env[k];
  Object.assign(process.env, extra);
  const e = { ...process.env };
  return run(pathsOf(main, e), {
    env: e,
    say: () => {},
    releases: () => [],
    outage: null,
    fleet: null,
    home: homeHere,
    backlogHub: () => false,
    pinMarks: () => null,
    ...opts,
  });
};

/** A job record a reboot left (its runner gone): the job tick says it was lost. */
function lostJob(/** @type {string} */ dir) {
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, "proof.json"),
    JSON.stringify({
      id: "proof",
      label: "proof",
      cmd: ["true"],
      cwd: main,
      owner: "main",
      started: iso(T0 * 1000 - 60_000),
      state: "running",
      runnerPid: 999_999,
      pid: 999_999,
    }),
  );
}

describe("the dispatcher's lander tick", () => {
  it(
    "runs once after the job tick and logs its line; a paused tick too",
    async () => {
      useStub();
      const jobs = join(hubRoot, "jobs-proof");
      lostJob(jobs);
      const r = await tick({}, { RISA_JOBS_DIR: jobs });
      expect(calls("lander")).toEqual(["tick --drain normal"]);
      const jobAt = r.lines.findIndex((/** @type {string} */ l) => l.startsWith("jobs: "));
      const landerAt = r.lines.indexOf("lander: lander crust: stepped");
      expect(jobAt).toBeGreaterThanOrEqual(0);
      expect(landerAt).toBeGreaterThan(jobAt);

      writeFileSync(
        join(loops, ".dispatch.json"),
        JSON.stringify({ ...dstate(), paused: { why: "baking" } }),
      );
      const paused = await tick();
      expect(calls("lander")).toEqual(["tick --drain normal", "tick --drain normal"]);
      expect(paused.lines).toContain("lander: lander crust: stepped");
    },
    scaledWait(60_000),
  );

  it(
    "the outage tick doesn't run it, and still drains jobs",
    async () => {
      useStub();
      const jobs = join(hubRoot, "jobs-outage");
      lostJob(jobs);
      const r = await tick(
        { backlogHub: () => true },
        {
          RISA_JOBS_DIR: jobs,
          STUB_BACKLOG_EXIT: "69",
          STUB_BACKLOG_ERR:
            "backlog: the hub is down (connect ECONNREFUSED 127.0.0.1:1); nothing was read or written",
        },
      );
      expect(dstate().hubDown).toBe(true);
      expect(r.lines.some((/** @type {string} */ l) => l.startsWith("jobs: "))).toBe(true);
      expect(calls("lander")).toEqual([]);
    },
    scaledWait(60_000),
  );

  it(
    "a failing lander tick and one past its timeout are one line each, and the tick goes on",
    async () => {
      useStub();
      const failed = await tick({}, { STUB_LANDER_EXIT: "3" });
      expect(
        failed.lines.filter((/** @type {string} */ l) => l.startsWith("lander: the lander tick")),
      ).toEqual([lineWith(/^lander: /, "exit 3", "the lander broke")]);
      expect(dstate().lastTickAt).toBe(T0 * 1000);

      const { landerStep } = await import(scripts("dispatch.mjs"));
      const { pathsOf } = await import(scripts("dispatch.mjs"));
      /** @type {string[]} */
      const out = [];
      const env = { ...process.env, STUB_LANDER_SLEEP: "5" };
      landerStep(pathsOf(main, env), "normal", { dryRun: false, env, out: (l) => out.push(l), timeout: 500 });
      expect(out).toEqual([lineWith(/^lander: /, "0.5s")]);
    },
    scaledWait(60_000),
  );
});

describe("the closer's reopen", () => {
  const closer = (/** @type {string} */ lander) => {
    worktree("crust", "prd/crust");
    deadRecord("prd-crust", { kind: "prd", topic: "crust", lander });
    setRows([{ topic: "crust", state: "running", flags: ["standing", "lander"], waiting: 1 }]);
  };

  it(
    "two planned cycles file no question and count no reopen; a closer that keeps dying is asked about",
    async () => {
      useStub();
      closer("open");
      for (let i = 1; i <= 2; i++) {
        // The first by the dispatcher's own process, the rest in this one.
        if (i === 1) ok();
        else await tick();
        expect(openCalls()).toHaveLength(i);
        expect(readRecord(sessions, "prd-crust")).toMatchObject({ lander: "opened", managed: true });
        expect(dstate().reopens?.["prd-crust"] ?? 0).toBe(0);
        // It ended and the lander marked it again, inside 30 minutes.
        writeRecord(sessions, "prd-crust", { lander: "open" });
      }
      expect(existsSync(join(loops, ".asks", "a1.json"))).toBe(false);

      // The record left `opened` each time: counted, then the question.
      writeRecord(sessions, "prd-crust", { lander: "opened" });
      await tick();
      await tick();
      expect(openCalls()).toHaveLength(4);
      expect(dstate().reopens["prd-crust"]).toBe(2);
      expect((await tick()).lines.join("\n")).toContain(
        "ask prd-crust: prd-crust died again after 2 reopens",
      );
      expect(askFile("a1")).toMatchObject({ topic: "crust", session: "dispatch" });
    },
    scaledWait(120_000),
  );
});

describe("a flagged wave after `risa lander start` (RISA-2064)", () => {
  it(
    "is stepped by the next dispatcher tick",
    async () => {
      useReal();
      worktree("crust", "prd/crust");
      const config = join(main, "risa.json");
      writeFileSync(
        config,
        JSON.stringify({ ...JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8")), name: "bakery" }),
      );
      // The front door (commands/cli.ts, a Node file `node` runs) and bin/risa (the lander's `risa`, m1021)
      // answer the row read with the flag; everything else as the fixture's stub.
      const stub = `#!/usr/bin/env bash
echo "$*" >> "$STUB_STATE/prd.calls"
if [[ $1 == backlog && $2 == prd && $3 == show ]]; then echo '{"topic":"crust","flags":["standing","lander"]}'; exit 0; fi
if [[ $1 == job && $2 == list ]]; then echo '[]'; exit 0; fi
if [[ $1 == job && $2 == start ]]; then echo "job j1"; exit 0; fi
echo "dev-sync: dev already has origin/dev"
`;
      const frontStub = `const { appendFileSync } = process.getBuiltinModule("node:fs");
const a = process.argv.slice(2);
appendFileSync(process.env.STUB_STATE + "/prd.calls", a.join(" ") + "\\n");
if (a[0] === "backlog" && a[1] === "prd" && a[2] === "show") console.log('{"topic":"crust","flags":["standing","lander"]}');
else if (a[0] === "job" && a[1] === "list") console.log("[]");
else if (a[0] === "job" && a[1] === "start") console.log("job j1");
else console.log("dev-sync: dev already has origin/dev");
`;
      const risaBin = join(main, "bin", "risa");
      mkdirSync(dirname(risaBin), { recursive: true });
      writeFileSync(scripts("commands/cli.ts"), frontStub);
      writeFileSync(risaBin, stub);
      chmodSync(risaBin, 0o755);
      const machine = join(hubRoot, "machine.json");
      writeFileSync(machine, JSON.stringify({ repos: [], headless: ["prd", "slice", "side"] }));
      const env = {
        ...process.env,
        RISA_HUB_URL: hubUrl,
        RISA_CONFIG: config,
        RISA_SESSIONS_DIR: sessions,
        RISA_MACHINE_CONFIG: machine,
      };
      writeRecord(sessions, "prd-crust", { kind: "prd", topic: "crust", auto: true, managed: true });
      const hub = { env, log: () => {} };
      /** @type {string[]} */
      const said = [];
      const code = await startCommands.start(
        ["crust", "--wave", "1", "--slices", "1:BAKE-1"],
        /** @type {any} */ ({
          env,
          now: () => T0 * 1000,
          log: (/** @type {string} */ l) => said.push(l),
          mainDir: main,
          project: "bakery",
          machine: "oven-a",
          hub,
          dispatcher: () => ({ running: true, why: "the dispatcher runs" }),
          sliceSession: () => ({ live: true, headless: true }),
          run: (/** @type {string[]} */ args) =>
            args[0] === "backlog" && args[1] === "prd"
              ? {
                  status: 0,
                  stdout: JSON.stringify({ topic: "crust", flags: ["standing", "lander"] }),
                  stderr: "",
                }
              : { status: 0, stdout: args[1] === "list" ? "[]" : "", stderr: "" },
        }),
      );
      expect(code, said.join("\n")).toBe(0);
      expect(readRecord(sessions, "prd-crust")?.lander).toBe("running");
      expect(readWave("bakery", "crust", hub)).toMatchObject({ state: "running", exceptions: [] });

      // Slice 1's session ended with no final hand-off: the lander's first step restarts it (RISA-2556).
      deadRecord("slice-crust-1", { kind: "slice", topic: "crust" });
      const r = await tick({}, { RISA_HUB_URL: hubUrl, RISA_CONFIG: config });
      const lines = r.lines.filter((/** @type {string} */ l) => l.startsWith("lander: "));
      expect(lines.length, r.lines.join("\n")).toBeGreaterThan(0);
      const after = readWave("bakery", "crust", hub);
      expect(after.exceptions, lines.join("\n")).toEqual([]);
      expect(after.slices[0].deadRestartAt, lines.join("\n")).not.toBeNull();
      // Not reopened while its wave is the lander's.
      expect(openCalls()).toEqual([]);
      expect(readRecord(sessions, "prd-crust")?.lander).toBe("running");
    },
    scaledWait(180_000),
  );
});
