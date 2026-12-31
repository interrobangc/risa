// The move's command and the dispatcher's side of it (fleet-state-3 slice 7): `risa asks
// --move` as a child process, the tick's still-in-files and stray notices (lines and
// reports), a down hub in the tick, and the move's and the ownership checks' fixes
// (RISA-1798, RISA-1805, RISA-1806, RISA-1807). One hub (freshHub: a test Postgres database
// or a `pglite:` folder), migrated and closed in beforeAll, reached over one held connection
// (hub-worker.ts; storeHooks.hub), not a Node a call: a tick makes a dozen. The tick runs in this
// process over dispatch/dispatch-fixture.mjs's repo, whose copy of the store is handed the same.
// The command's own process reaches the hub by RISA_HUB_URL. Projects, machines and asks are fictional.
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { moveAsks, strayAsks } from "./asks-import.ts";
import { ON_HUB, storeHooks } from "./asks-store.ts";
import { createAsk, dismissAsk, listAsks, REPORT_DAYS } from "./door.ts";
import { readMarker } from "./asks-store.ts";
import { openAsksOf } from "../commands/bye-facts.ts";
import { toolCmd } from "../config/config.ts";
import { MAX_REOPENS } from "../scheduling/pick-facts.ts";
import { pick } from "../scheduling/pick.ts";
import { DISPATCH_SESSION } from "../shared/dispatch-names.ts";
import {
  T0,
  asks,
  env,
  killProcs,
  liveSession,
  loops,
  main,
  scripts,
  setClock,
  useDispatchRepo,
} from "../dispatch/dispatch-fixture.mjs";
import { heldHub } from "../store/hub-worker.ts";
import { SAMPLE_CONFIG } from "../sample-project/repo.mjs";
import { outageFile } from "../store/hub-outage.ts";
import { freshHub } from "../test-support/test-hub.ts";
import { ledBy, leadDoor } from "../test-support/test-lead.ts";
import { removeTemp, runGroup, tempDir } from "../test-support/test-temp.mjs";
import { scaledWait } from "../test-support/test-limits.mjs";
import { isLateCard } from "../planning/door.ts";
import { lineWith } from "../test-support/line-with.ts";

// Nothing listens on port 1.
const DEAD = "postgres://fleet:secret@127.0.0.1:1/fleet";
const DAY = 86_400_000;
// With no test Postgres each hub call opens the PGlite folder (about a second, more under load).
// Its slowest case took 15.5 s beside nine such files at a load near 8 (RISA-3982).
const CASE_MS = scaledWait(60_000);
const ASK_MJS = new URL("../commands/ask-front.ts", import.meta.url).pathname;

const root = realpathSync(tempDir("asks-move-tick-"));
const sample = JSON.parse(readFileSync(SAMPLE_CONFIG, "utf8"));
let hub = "";
let dropHub = async () => {};

beforeAll(async () => {
  ({ url: hub, drop: dropHub } = await freshHub(join(root, "hub")));
  mkdirSync(join(root, "home"));
  storeHooks.hub = call;
}, scaledWait(120_000));
afterAll(() => {
  storeHooks.hub = undefined;
  held.drop();
  return dropHub();
});
afterAll(() => removeTemp(root));

/** The environment every case runs in: the test's hub, machine and home, never the real ones. */
const caseEnv = (/** @type {Record<string, string>} */ extra = {}) => ({
  HOME: join(root, "home"),
  RISA_MACHINE_CONFIG: join(root, "home", "machine.json"),
  RISA_HUB_URL: hub,
  RISA_MACHINE_NAME: "galley",
  RISA_MESSAGES_WATCH: "off",
  ...extra,
});
const held = heldHub();
/** A hub call of the test's own, and of the store in this process. */
const call = (/** @type {string} */ op, /** @type {any} */ args) =>
  held.call(op, args, { env: { ...process.env, RISA_HUB_URL: hub } });
const noJob = () => null;

let projects = 0;
/** A fresh project name, so cases on the one hub never share asks. */
const project = () => `orchard${++projects}`;
/** A checkout at root/NAME whose config is named PROJECT; its asks folder (not made). */
function checkout(/** @type {string} */ name, /** @type {string} */ proj) {
  const dir = join(root, name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "risa.json"), `${JSON.stringify({ ...sample, name: proj }, null, 2)}\n`);
  return join(dir, ".loops", ".asks");
}
const question = (/** @type {string} */ dir, /** @type {string} */ text, extra = {}) =>
  createAsk(dir, {
    kind: "question",
    topic: "move",
    session: "prd-move",
    text,
    options: ["yes", "no"],
    ...extra,
  });

describe("the tick's notices and a down hub", () => {
  useDispatchRepo();

  /** @type {NodeJS.ProcessEnv} */
  let saved = {};
  let cwd = "";
  let name = "";
  beforeEach(async () => {
    (await import(scripts("attention/asks-store.ts"))).storeHooks.hub = call;
    saved = { ...process.env };
    Object.assign(process.env, env, caseEnv());
    // The fixture's copy has no hub child, so the tick's outage probe always fails: each case
    // starts from no outage record, never an earlier case's in the shared home.
    rmSync(outageFile(caseEnv()), { force: true });
    cwd = process.cwd();
    process.chdir(main);
    name = project();
    writeFileSync(join(main, "risa.json"), `${JSON.stringify({ ...sample, name }, null, 2)}\n`);
  });
  afterEach(async () => {
    killProcs();
    (await import(scripts("attention/asks-store.ts"))).storeHooks.hub = undefined;
    process.chdir(cwd);
    for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
    Object.assign(process.env, saved);
  });

  /** One tick in this process; its result. EXTRA: the tick's environment's additions. */
  const tick = async (/** @type {any} */ opts = {}, /** @type {Record<string, string>} */ extra = {}) => {
    const { pathsOf, tick: run } = await import(scripts("dispatch.mjs"));
    const e = { ...env, ...caseEnv(extra), RISA_CONFIG: process.env.RISA_CONFIG };
    return run(pathsOf(main, e), { env: e, say: () => {}, releases: () => [], ...opts });
  };
  const MOVE = `${toolCmd.prd} asks --move`;
  const STILL = lineWith(/^asks: (?!.*\ba7\b)/, MOVE);
  const said = (/** @type {{ lines: string[] }} */ r, /** @type {ReturnType<typeof lineWith>} */ line) =>
    r.lines.filter((l) => line.asymmetricMatch(l)).length;
  /** The dispatcher's reports in DIR (listed ones). */
  const reports = (dir = asks) =>
    listAsks(dir, { owed: isLateCard }).filter((a) => a.kind === "report" && a.topic === "dispatch");
  /** The marked fixture folder: its asks moved to the hub from galley. */
  const markFixture = () => {
    const r = moveAsks(asks, { env: { ...process.env }, home: true, jobRelease: noJob });
    expect(r).toMatchObject({ moved: true });
  };

  it(
    "an unmarked folder with a hub: the line and one report once, nothing moved; no hub, nothing; dismissed, the report comes again only after REPORT_DAYS, and never once the folder is marked",
    async () => {
      // The standing sessions are live, so every report counted here is the move's.
      for (const kind of ["backlog", "tender", "coordinator"]) liveSession(kind, { kind });
      const first = await tick();
      expect(said(first, STILL)).toBe(1);
      expect(existsSync(join(asks, ON_HUB))).toBe(false);
      const [r] = reports();
      expect(reports()).toHaveLength(1);
      expect(r.text).toContain(main);
      expect(r.text).toContain(`${toolCmd.prd} asks --move`);
      const second = await tick();
      expect(said(second, STILL)).toBe(0);
      expect(reports()).toHaveLength(1);
      // As a first tick, so the line isn't left out as said before.
      const state = readFileSync(join(loops, ".dispatch.json"), "utf8");
      writeFileSync(join(loops, ".dispatch.json"), "{}");
      const none = await tick({}, { RISA_HUB_URL: "" });
      expect(none.lines.filter((l) => l.startsWith("asks: still"))).toEqual([]);
      expect(reports()).toHaveLength(1);
      writeFileSync(join(loops, ".dispatch.json"), state);

      dismissAsk(asks, r.id);
      setClock(T0 + DAY / 1000);
      await tick();
      expect(reports()).toHaveLength(0);
      setClock(T0 + (REPORT_DAYS * DAY) / 1000 + 1);
      const again = await tick();
      expect(said(again, STILL)).toBe(0);
      expect(reports()).toHaveLength(1);
      markFixture();
      const before = listAsks(asks, { all: true }).length;
      setClock(T0 + (3 * REPORT_DAYS * DAY) / 1000);
      const marked = await tick();
      expect(marked.lines.filter((l) => /^asks: (still in files|.* filed as files)/.test(l))).toEqual([]);
      expect(listAsks(asks, { all: true })).toHaveLength(before);
    },
    CASE_MS,
  );

  it(
    "on a machine that isn't the lead: the line once, nothing in the folder; on the hub only after the lead's move, once",
    async () => {
      const away = leadDoor(
        {
          INBOX_LEAD: "inbox",
          targetOf: () => ({ store: { read: () => null, write: () => null }, project: name }),
          inboxKeeper: () => null,
        },
        { [name]: ledBy("galley") },
        "range",
      );
      const hubFn = (/** @type {string} */ op, /** @type {any} */ args) => call(op, args);
      const opts = { home: away, hub: hubFn };
      const extra = { RISA_MACHINE_NAME: "range" };
      const first = await tick(opts, extra);
      expect(said(first, STILL)).toBe(1);
      const files = () => (existsSync(asks) ? readdirSync(asks).filter((f) => /^a\d+\.json$/.test(f)) : []);
      expect(files()).toEqual([]);
      expect(call("asks.list", { project: name })).toEqual([]);

      const homeDir = checkout(`home-${name}`, name);
      question(homeDir, "Home's own?");
      expect(moveAsks(homeDir, { env: { ...process.env }, home: true, jobRelease: noJob })).toMatchObject({
        moved: true,
      });
      // With old asks of its own it waits for the command, and says so on the hub.
      mkdirSync(asks, { recursive: true });
      const old = join(asks, "a1.json");
      writeFileSync(old, JSON.stringify({ id: "a1", kind: "question", topic: "move", text: "Old?" }));
      const second = await tick(opts, extra);
      expect(said(second, STILL)).toBe(0);
      const filed = reports(homeDir);
      expect(filed).toHaveLength(1);
      expect(filed[0]).toMatchObject({ machine: "range", session: DISPATCH_SESSION });
      expect(filed[0].text).toContain(main);
      await tick(opts, extra);
      expect(reports(homeDir)).toHaveLength(1);
      expect(files()).toEqual(["a1.json"]);
      // With none it uses the hub from the next tick on, by itself (RISA-5641).
      rmSync(old);
      await tick(opts, extra);
      expect(existsSync(join(asks, ON_HUB))).toBe(true);
      expect(reports(homeDir)).toHaveLength(1);
    },
    CASE_MS,
  );

  it(
    "a marked folder's stray file: named once, one report on the hub",
    async () => {
      markFixture();
      const stray = { id: "a7", kind: "question", topic: "move", session: "prd-old", text: "Old release's?" };
      writeFileSync(join(asks, "a7.json"), JSON.stringify(stray));
      const line = lineWith(/^asks: .*\ba7\b/, MOVE);
      expect(said(await tick(), line)).toBe(1);
      const filed = reports();
      expect(filed).toHaveLength(1);
      expect(filed[0].text).toContain("a7");
      expect(said(await tick(), line)).toBe(0);
      expect(reports()).toHaveLength(1);
    },
    CASE_MS,
  );

  it(
    "--dry-run prints the line, records nothing and files nothing",
    async () => {
      const r = await tick({ dryRun: true });
      expect(said(r, STILL)).toBe(1);
      expect(existsSync(join(loops, ".dispatch.json"))).toBe(false);
      expect(reports()).toEqual([]);
    },
    CASE_MS,
  );

  for (const [where, state] of [
    ["the loop over the dispatcher's own asks", { asked: { "prd-x": { id: "a1", topic: "x" } } }],
    ["settleKeepAnswers", { keepAlive: { tender: { asked: { id: "a1" } } } }],
  ])
    it(
      `a hub lost after the gather, before ${where}: the tick returns with one line`,
      async () => {
        markFixture();
        writeFileSync(join(loops, ".dispatch.json"), JSON.stringify(state));
        const store = await import(scripts("attention/asks-store.ts"));
        store.storeHooks.hub = (/** @type {string} */ op, /** @type {any} */ args) => {
          if (op === "asks.get") throw Object.assign(new Error("the hub went away"), { name: "HubDown" });
          return call(op, args);
        };
        const r = await tick();
        expect(r.lines.filter((l) => /^asks: .*\bmid-tick\b/.test(l))).toHaveLength(1);
        expect(r.lines.filter((l) => /couldn't|hub/.test(l))).toHaveLength(1);
        expect(r.action).toBe("none");
      },
      CASE_MS,
    );
});

describe("risa asks --move", () => {
  const run = (/** @type {string} */ dir, /** @type {string} */ url) =>
    runGroup("node", [ASK_MJS, "asks", "--move"], {
      encoding: "utf8",
      env: { ...process.env, ...caseEnv({ RISA_HUB_URL: url }), RISA_ASKS_DIR: dir },
    });
  const listed = (/** @type {string} */ dir) => listAsks(dir, { owed: isLateCard }).map((a) => a.text);

  it(
    "in a second checkout sends nothing, and says where its own asks went, on a rerun too",
    () => {
      const proj = project();
      const old = checkout(`cli-old-${proj}`, proj);
      createAsk(old, { kind: "report", topic: "move", text: "Old." });
      const home = checkout(`cli-home-${proj}`, proj);
      question(home, "Ours?");
      expect(run(home, hub).status).toBe(0);
      for (const r of [run(old, hub), run(old, hub)]) {
        expect(r.stdout).toEqual(lineWith(/\b1\b/, join(old, "aside")));
        expect(r.status).toBe(0);
      }
      expect(listed(old)).toEqual(["Ours?"]);
    },
    CASE_MS,
  );

  it(
    "moves, then is already on the hub; a dead hub refuses with exit 1",
    () => {
      const dir = checkout("cli", project());
      question(dir, "Moved by the command?");
      const fresh = checkout("cli-dead", project());
      question(fresh, "Not moved?");
      const moved = run(dir, hub);
      const dead = run(fresh, DEAD);
      expect(moved.stdout).toEqual(lineWith(/^asks: .*\b1\b/));
      expect(moved.status).toBe(0);
      expect(existsSync(join(dir, ON_HUB))).toBe(true);
      expect(listed(dir)).toEqual(["Moved by the command?"]);
      expect(dead.stdout).toMatch(/^asks: not moved: /);
      expect(dead.status).toBe(1);
      expect(existsSync(join(fresh, ON_HUB))).toBe(false);
      const again = run(dir, hub);
      expect(again.stdout).not.toEqual(lineWith(/\d/));
      expect(again.status).toBe(0);
      // Moved once: the second run adds none.
      expect(listed(dir)).toEqual(["Moved by the command?"]);
    },
    CASE_MS,
  );
});

describe("the move's fixes", () => {
  /** @type {NodeJS.ProcessEnv} */
  let saved = {};
  beforeEach(() => {
    saved = { ...process.env };
    Object.assign(process.env, caseEnv());
  });
  afterEach(() => {
    for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
    Object.assign(process.env, saved);
  });

  it(
    "a checkout with no asks folder yet moves, the folder made (RISA-1807)",
    () => {
      const dir = checkout("no-folder", project());
      expect(existsSync(dir)).toBe(false);
      expect(moveAsks(dir, { home: true, jobRelease: noJob })).toMatchObject({ moved: true, imported: 0 });
      expect(existsSync(join(dir, ON_HUB))).toBe(true);
    },
    CASE_MS,
  );

  it(
    "a retried move away from home recovers the renumbering an earlier import made (RISA-1805)",
    () => {
      const proj = project();
      const home = checkout(`home-${proj}`, proj);
      question(home, "Home's a1?");
      const away = checkout(`away-${proj}`, proj);
      const mine = question(away, "Away's a1?", { now: Date.parse("2026-12-01T07:00:00Z") });
      moveAsks(home, { home: true, jobRelease: noJob });
      // The first move's import landed, its answer lost: the folder unmarked.
      const first = call("asks.import", {
        project: proj,
        machine: "range",
        home: false,
        asks: [mine],
        highest: 1,
      });
      expect(first.renumbered).toEqual([{ from: "a1", to: "a2" }]);
      const env = { ...process.env, RISA_MACHINE_NAME: "range" };
      const r = moveAsks(away, { env, home: false, jobRelease: noJob });
      expect(r).toMatchObject({ moved: true, imported: 0, renumbered: [{ from: "a1", to: "a2" }] });
      expect(readMarker(away).renumbered).toEqual([{ from: "a1", to: "a2" }]);
    },
    CASE_MS,
  );

  it(
    "a file an interrupted move left unsent is a stray, whenever it was written (RISA-1806)",
    () => {
      const dir = checkout("interrupted", project());
      question(dir, "Sent?");
      const left = question(dir, "Left?");
      moveAsks(dir, { home: true, jobRelease: noJob });
      // As if the second listing's import failed: the marker never named a2, sent before `at`.
      writeFileSync(
        join(dir, ON_HUB),
        JSON.stringify({ ...readMarker(dir), at: new Date(Date.now() + DAY).toISOString(), sent: ["a1"] }),
      );
      expect(strayAsks(dir)).toEqual([left.id]);
    },
    CASE_MS,
  );
});

describe("ownership checks read only this machine's asks (RISA-1798)", () => {
  it(
    "two machines' asks under one session name: each counts only its own",
    () => {
      const proj = project();
      const dir = checkout(`own-${proj}`, proj);
      moveAsks(dir, { env: { ...process.env, ...caseEnv() }, home: true, jobRelease: noJob });
      const ask = (/** @type {string} */ machine, /** @type {string} */ text) =>
        call("asks.create", {
          project: proj,
          machine,
          ask: {
            kind: "question",
            topic: "a",
            session: DISPATCH_SESSION,
            text,
            options: ["yes"],
            doneAt: null,
          },
        });
      const ours = ask("galley", "Galley's?");
      const theirs = ask("range", "Range's?");
      const saved = { ...process.env };
      Object.assign(process.env, caseEnv());
      try {
        expect(openAsksOf(dir, DISPATCH_SESSION, "galley").map((a) => a.id)).toEqual([ours.id]);
        expect(openAsksOf(dir, DISPATCH_SESSION, "range").map((a) => a.id)).toEqual([theirs.id]);
      } finally {
        for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
        Object.assign(process.env, saved);
      }
      // The pick: a dead orchestrator past its reopens waits only on this machine's ask.
      const facts = {
        now: Date.parse("2026-11-21T12:00:00Z"),
        rows: [{ topic: "a", state: "running", flags: [], after: [], hot: [], waiting: 0 }],
        worktrees: [{ name: "a", branch: "prd/a" }],
        sessions: [{ name: "prd-a", live: false, managed: true }],
        reopens: { "prd-a": MAX_REOPENS },
      };
      const remote = { id: "a9", kind: "question", topic: "a", session: DISPATCH_SESSION, machine: "range" };
      expect(pick({ ...facts, machine: "galley", asks: [remote] }).action).toBe("ask");
      expect(pick({ ...facts, machine: "range", asks: [remote] }).action).not.toBe("ask");
    },
    CASE_MS,
  );
});
