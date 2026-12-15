// The lander's start and the flag (fix-lander slice 7): `lander.ts start`'s refusals and its
// writes in order, the registry's `lander` flag, and session.sh clearing the mark. All
// fictional: a bakery project, topic `crust`, machines oven-a and oven-b.
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import * as reg from "../../backlog/registry.mjs";
import { FIXTURE_CONFIG } from "../test-support/config-fixture.mjs";
import { HubDown } from "../store/hub-db.ts";
import { newWave } from "./lander-plan.ts";
import { commands } from "./lander-start.ts";
import { readMarker, readWave, writeWave } from "./lander-store.ts";
import { claimPending, processOf, readRecord, writeRecord } from "../sessions/sessions.ts";
import { SESSION_SH, copyLoops } from "../test-support/test-loops-files.mjs";
import { scaledWait } from "../test-support/test-limits.mjs";
import { runGroup, testTempDir } from "../test-support/test-temp.mjs";
import { memoryHub } from "./lander-hub-fixture.ts";

const HERE = new URL(".", import.meta.url).pathname;
const T0 = Date.parse("2026-12-04T09:00:00.000Z");
const PROJECT = "bakery";

/** A command through runGroup (its process group killed when it returns): status, stdout, stderr. */
function run(
  /** @type {string} */ cmd,
  /** @type {string[]} */ args,
  /** @type {{ cwd?: string, env?: NodeJS.ProcessEnv }} */ opts = {},
) {
  const r = runGroup(cmd, args, { ...opts, encoding: "utf8" });
  return { status: r.status, stdout: String(r.stdout ?? ""), stderr: String(r.stderr ?? "") };
}

/** A git command that must succeed; its stdout. */
function gitOk(/** @type {string[]} */ args) {
  const r = run("git", args);
  if (r.status !== 0) throw new Error(`git ${args.join(" ")} exited ${r.status}: ${r.stderr.trim()}`);
  return r.stdout;
}

/**
 * A bakery main checkout (no git needed), prd-crust's record, two slices with final hand-offs,
 * a machine config with headless slice and side, a live dispatcher and fake `risa` commands.
 * @param {{ headless?: string[], auto?: boolean, row?: { status: number, flags?: string[] },
 *   dispatcher?: boolean, hubUrl?: string, hubDown?: boolean, final?: number[], note?: number,
 *   logged?: boolean, agents?: Record<string, unknown>, putFails?: boolean, record?: Record<string, unknown>, tabs?: boolean }} [o]
 */
function fixture(o = {}) {
  const root = testTempDir("lander-start-");
  const main = join(root, "bakery");
  mkdirSync(main);
  const sessions = join(root, "sessions");
  const machineFile = join(root, "machine.json");
  writeFileSync(
    machineFile,
    JSON.stringify({
      repos: [],
      headless: o.headless ?? ["prd", "slice", "side"],
      ...(o.agents ? { agents: o.agents } : {}),
    }),
  );
  const env = {
    ...process.env,
    RISA_HUB_URL: o.hubUrl ?? "pglite:/nowhere",
    RISA_MACHINE_CONFIG: machineFile,
    RISA_MACHINE_NAME: "oven-a",
    RISA_LANDER_DIR: join(root, "lander"),
    RISA_SESSIONS_DIR: sessions,
    RISA_RUN_LOG: join(root, "run-log.jsonl"),
  };
  if (o.logged)
    writeFileSync(env.RISA_RUN_LOG, `${JSON.stringify({ kind: "lander", topic: "rye", wave: 1 })}\n`);
  writeRecord(sessions, "prd-crust", { kind: "prd", topic: "crust", auto: o.auto ?? true, ...o.record });
  for (const n of o.final ?? [1, 2]) {
    const dir = join(main, ".loops", ".handoffs", "crust");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, `${n}.json`), JSON.stringify({ at: new Date(T0).toISOString(), final: true }));
  }
  /** @type {string[]} */
  const order = [];
  const at = { env };
  const put = () => {
    if (o.putFails) throw new HubDown("the hub can't serve the lander");
    order.push(
      `wave marker=${Boolean(readMarker("crust", at))} mark=${readRecord(sessions, "prd-crust")?.lander}`,
    );
  };
  const call = memoryHub({ before: put });
  const hub = {
    env,
    dir: join(root, "hub-cache"),
    log: () => {},
    hub: o.hubDown
      ? () => {
          throw new HubDown("down");
        }
      : call,
  };
  /** @type {string[]} */
  const lines = [];
  const row = o.row ?? { status: 0, flags: ["standing", "lander"] };
  const deps = /** @type {any} */ ({
    env,
    now: () => T0,
    log: (/** @type {string} */ l) => lines.push(l),
    mainDir: main,
    project: PROJECT,
    machine: "oven-a",
    hub: o.hubUrl === "" ? { env, dir: hub.dir, log: () => {} } : hub,
    dispatcher: () =>
      o.dispatcher === false
        ? { running: false, why: "no dispatcher is running here (no lock)" }
        : { running: true, why: "the dispatcher runs (pid 1)" },
    sliceSession: () => ({ live: false, headless: false }),
    tabs: () =>
      o.tabs === false
        ? { kind: null, where: "/Applications/iTerm.app, and no tmux on the PATH" }
        : { kind: "tmux", where: "/Applications/iTerm.app" },
    run: (/** @type {string[]} */ args) => {
      if (args[0] === "backlog" && args[1] === "prd")
        return {
          status: row.status,
          stdout: JSON.stringify({ topic: "crust", flags: row.flags ?? [] }),
          stderr: "",
        };
      if (args[0] === "backlog" && args[1] === "list")
        return {
          status: 0,
          stdout: JSON.stringify([{ id: "BAKE-7", title: "the crust browns" }]),
          stderr: "",
        };
      order.push(args.slice(0, 2).join(" "));
      if (args[0] === "coordinator") return { status: o.note ?? 0, stdout: "", stderr: "no coordinator\n" };
      return { status: 0, stdout: "", stderr: "" };
    },
  });
  // Read with a cache of its own: a refused write leaves the hub's quiet state as down.
  const wave = () => readWave(PROJECT, "crust", { ...hub, hub: call, dir: join(root, "read-cache") });
  const rec = () => readRecord(sessions, "prd-crust");
  const start = (/** @type {string[]} */ extra = []) =>
    commands.start(["crust", "--wave", "3", "--slices", "1:BAKE-7,2", ...extra], deps);
  return { root, main, env, sessions, deps, lines, order, hub, call, wave, rec, start, at };
}

describe("risa lander start's refusals", () => {
  /** @type {[string, Parameters<typeof fixture>[0], RegExp, ((f: any) => void)?][]} */
  const cases = [
    ["a row that can't be read", { row: { status: 69 } }, /row can't be read/],
    ["a row without the flag", { row: { status: 0, flags: ["standing"] } }, /flags\+=lander/],
    ["an attended orchestrator", { auto: false }, /run-through/],
    ["no dispatcher running here", { dispatcher: false }, /dispatcher/],
    ["no hub configured", { hubUrl: "" }, /no hub/],
    ["a down hub", { hubDown: true }, /hub is down/],
    ["headless without side", { headless: ["slice"] }, /headless lacks side/],
    [
      "headless without slice and no Codex slice agent",
      { headless: ["side", "prd"] },
      /headless lacks slice/,
    ],
    [
      "a Codex slice agent but headless without side",
      { headless: ["prd"], agents: { slice: { cli: "codex", model: "gpt-5" } } },
      /headless lacks side/,
    ],
    [
      "a machine where no terminal tab can open (RISA-2065)",
      { tabs: false },
      /no terminal tab can open here/,
    ],
    ["a slice with neither a live headless session nor a final hand-off", { final: [1] }, /slice 2 /],
    [
      "a wave running here",
      {},
      /wave 2 is running here/,
      (f) =>
        writeWave(
          newWave({ project: PROJECT, topic: "crust", wave: 2, slices: [1], machine: "oven-a", now: T0 }),
          { ...f.hub, hub: f.call },
        ),
    ],
    [
      "a wave running under another machine's name",
      {},
      /on oven-b/,
      (f) =>
        writeWave(
          newWave({ project: PROJECT, topic: "crust", wave: 2, slices: [1], machine: "oven-b", now: T0 }),
          { ...f.hub, hub: f.call },
        ),
    ],
  ];
  for (const [what, o, line, before] of cases)
    it(`refuses ${what} alone, in one line, changing nothing`, async () => {
      const f = fixture(o);
      before?.(f);
      f.order.length = 0;
      const wave = o?.hubDown || o?.hubUrl === "" ? null : f.wave();
      const rec = f.rec();
      expect(await f.start()).toBe(1);
      expect(f.lines).toHaveLength(1);
      expect(f.lines[0]).toMatch(line);
      expect(readMarker("crust", f.at)).toBeNull();
      expect(f.rec()).toEqual(rec);
      if (!o?.hubDown && o?.hubUrl !== "") expect(f.wave()).toEqual(wave);
      expect(f.order).toEqual([]);
    });

  it("rereads the wave under the lock: one a racing start wrote after the first read refuses, changing nothing (RISA-2071)", async () => {
    const f = fixture();
    const run = f.deps.run;
    f.deps.run = (/** @type {string[]} */ args) => {
      // Between the first read and the lock, another start writes its wave.
      if (args[0] === "backlog" && args[1] === "list" && !f.wave())
        writeWave(
          newWave({ project: PROJECT, topic: "crust", wave: 2, slices: [1], machine: "oven-b", now: T0 }),
          { ...f.hub, hub: f.call },
        );
      return run(args);
    };
    f.order.length = 0;
    const rec = f.rec();
    expect(await f.start()).toBe(1);
    expect(f.lines.at(-1)).toMatch(/wave 2 is running on oven-b/);
    expect(f.wave()).toMatchObject({ wave: 2, machine: "oven-b" });
    expect(readMarker("crust", f.at)).toBeNull();
    expect(f.rec()).toEqual(rec);
    // Only the racer's own write: none of this start's, no note, no end.
    expect(f.order).toEqual(["wave marker=false mark=undefined"]);
  });

  it("takes a live headless session for a slice with no hand-off", async () => {
    const f = fixture({ final: [1] });
    f.deps.sliceSession = (/** @type {string} */ _t, /** @type {number} */ n) => ({
      live: n === 2,
      headless: true,
    });
    expect(await f.start()).toBe(0);
  });
});

describe("a good start", () => {
  it("accepts a machine whose slices run on Codex though headless lacks slice (RISA-4015)", async () => {
    const f = fixture({
      headless: ["side", "prd"],
      agents: { slice: { cli: "codex", model: "gpt-5" } },
      record: { landerBack: 2 },
    });
    expect(await f.start()).toBe(0);
    expect(f.lines.join("\n")).not.toMatch(/headless lacks/);
  });

  it("writes the marker, marks the record, writes the wave, notes the coordinator and ends, in that order", async () => {
    const f = fixture({ record: { landerBack: 2 } });
    expect(await f.start()).toBe(0);
    expect(f.order).toEqual(["wave marker=true mark=running", "coordinator note", "end prd-crust"]);
    expect(readMarker("crust", f.at)).toMatchObject({ wave: 3 });
    expect(f.rec()).toMatchObject({ lander: "running", auto: true });
    expect(f.rec()).not.toHaveProperty("landerBack");
    const w = f.wave();
    expect(w).toMatchObject({
      wave: 3,
      state: "running",
      machine: "oven-a",
      subject: "fix(crust): wave 3 (BAKE-7)",
    });
    expect(w.slices.map((/** @type {any} */ s) => [s.n, s.id, s.title])).toEqual([
      [1, "BAKE-7", "the crust browns"],
      [2, null, null],
    ]);
  });

  it("takes -m as the subject", async () => {
    const f = fixture();
    expect(await f.start(["-m", "fix(crust): golden"])).toBe(0);
    expect(f.wave().subject).toBe("fix(crust): golden");
  });

  it("files no note with a lander event in the run log, and a failing note doesn't stop the start", async () => {
    const logged = fixture({ logged: true });
    expect(await logged.start()).toBe(0);
    expect(logged.order).toEqual(["wave marker=true mark=running", "end prd-crust"]);
    const failing = fixture({ note: 1 });
    expect(await failing.start()).toBe(0);
    expect(failing.order).toEqual(["wave marker=true mark=running", "coordinator note", "end prd-crust"]);
    expect(failing.wave().state).toBe("running");
  });

  it("a hub that fails on the write: refused, and neither marker nor mark is left", async () => {
    const f = fixture({ putFails: true, record: { landerBack: 2 } });
    const rec = f.rec();
    expect(await f.start()).toBe(1);
    expect(f.lines.at(-1)).toMatch(/refused/);
    expect(readMarker("crust", f.at)).toBeNull();
    expect(f.rec()).toEqual(rec);
    expect(f.wave()).toBeNull();
    expect(f.order).toEqual([]);
  });

  it("a crash after the mark and before the write leaves both and no wave", async () => {
    const f = fixture();
    f.deps.markSession = (/** @type {any} */ fields) => {
      writeRecord(f.sessions, "prd-crust", fields);
      throw new Error("killed");
    };
    await expect(f.start()).rejects.toThrow("killed");
    expect(readMarker("crust", f.at)).toMatchObject({ wave: 3 });
    expect(f.rec().lander).toBe("running");
    expect(f.wave()).toBeNull();
  });
});

describe("the lander flag", () => {
  const row = (/** @type {string[]} */ flags) => ({ topic: "crust", flags, after: [], hot: [], notes: "" });

  it("is refused on a row without standing, and standing can't go while it is there", () => {
    expect(() => reg.setRow(row([]), ["flags+=lander"])).toThrow(reg.LANDER_STANDING);
    expect(reg.setRow(row(["standing"]), ["flags+=lander"]).flags).toEqual(["standing", "lander"]);
    expect(() => reg.setRow(row(["standing", "lander"]), ["flags-=standing"])).toThrow(reg.LANDER_STANDING);
  });

  it("a row with lander and standing parses back to the same text", () => {
    const text = [
      "# Backlog",
      "",
      "## PRDs",
      "",
      "| PRD | Flags | After | Hot files | Doc and notes |",
      "| --- | ----- | ----- | --------- | ------------- |",
      "| `x` | — | — | — | — |",
      "",
    ].join("\n");
    const once = reg.withRows(text, [{ ...row(["standing", "lander"]), notes: "fixes" }]);
    expect(reg.withRows(once, reg.rowsOf(once))).toBe(once);
    expect(reg.rowsOf(once)[0].flags).toEqual(["standing", "lander"]);
  });

  it(
    "prd set keeps it on a standing row, prd list shows it, and doctor finds nothing",
    () => {
      const root = realpathSync(testTempDir("lander-flag-"));
      const git = (/** @type {string[]} */ a) => gitOk(["-C", root, ...a]);
      git(["init", "-q", "-b", "dev"]);
      git(["config", "user.email", "baker@example.test"]);
      git(["config", "user.name", "Baker"]);
      git(["config", "commit.gpgsign", "false"]);
      mkdirSync(join(root, "plans"));
      writeFileSync(
        join(root, "plans/backlog.md"),
        [
          "# Backlog tracker",
          "",
          "## PRDs",
          "",
          "| PRD | Flags | After | Hot files | Doc and notes |",
          "| --- | ----- | ----- | --------- | ------------- |",
          "| `crust` | standing | — | — | standing fixes |",
          "| `rye` | — | — | — | a design |",
          "",
          "## Items",
          "",
          "### B-1 · bug · The crust burns",
          "",
          "- status: triaged",
          "- prd: crust",
          "",
        ].join("\n"),
      );
      git(["add", "."]);
      git(["commit", "-q", "-m", "init"]);
      const cli = (/** @type {string[]} */ a) =>
        run(process.execPath, [join(HERE, "../../backlog/backlog.mjs"), ...a], {
          cwd: root,
          env: { ...process.env, BACKLOG_BY: "", GIT_AUTHOR_NAME: "Baker", GIT_COMMITTER_NAME: "Baker" },
        });
      const refused = cli(["prd", "set", "rye", "flags+=lander"]);
      expect(refused.status).not.toBe(0);
      expect(refused.stderr + refused.stdout).toContain(reg.LANDER_STANDING);
      expect(cli(["prd", "set", "crust", "flags+=lander"]).status).toBe(0);
      const rows = JSON.parse(cli(["prd", "list", "--json"]).stdout);
      expect(rows.find((/** @type {any} */ r) => r.topic === "crust").flags).toEqual(["standing", "lander"]);
      expect(cli(["prd", "list"]).stdout).toMatch(/^crust\s+\S+\s+standing,\s?lander\s/m);
      expect(cli(["doctor"]).stdout.trim()).toBe("backlog ok");
    },
    scaledWait(60_000),
  );
});

describe("session.sh and the mark", () => {
  it(
    "a session started over a marked record has no lander field; one that fails to start leaves it",
    () => {
      const root = realpathSync(testTempDir("lander-session-"));
      const tool = join(root, "tool");
      const project = join(root, "bakery");
      for (const [dir, name] of [
        [tool, "tool"],
        [project, "bakery"],
      ]) {
        mkdirSync(dir, { recursive: true });
        gitOk(["init", "-q", "-b", "dev", dir]);
        const config = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));
        writeFileSync(join(dir, "risa.json"), JSON.stringify({ ...config, name }, null, 2));
      }
      mkdirSync(join(tool, "loops"));
      copyLoops(tool, SESSION_SH);
      cpSync(join(HERE, "..", "prompts"), join(tool, "loops/prompts"), { recursive: true });
      const stub = join(root, "claude-stub");
      writeFileSync(stub, "#!/usr/bin/env bash\nexit 0\n");
      chmodSync(stub, 0o755);
      const machine = join(root, "machine.json");
      writeFileSync(machine, JSON.stringify({ repos: [{ path: tool }, { path: project }] }));
      const env = { ...process.env, RISA_MACHINE_CONFIG: machine, RISA_CLAUDE_BIN: stub };
      for (const k of [
        "RISA_CONFIG",
        "RISA_CONFIG_FOUND",
        "RISA_MAIN",
        "RISA_SESSIONS_DIR",
        "CLAUDE_CONFIG_DIR",
      ])
        delete env[k];
      const sessions = join(project, ".loops/.sessions");
      const start = () =>
        run("bash", [join(tool, "loops/sessions/session.sh"), "prd-crust", "--", "a prompt"], {
          cwd: project,
          env,
        });
      writeRecord(sessions, "prd-crust", { kind: "prd", topic: "crust", lander: "running", landerBack: 2 });
      // Another live wrapper holds the start claim (this test's own process): the start exits.
      expect(claimPending(sessions, "prd-crust", process.pid, processOf, Date.now())).toEqual({ ok: true });
      expect(start().status).not.toBe(0);
      expect(readRecord(sessions, "prd-crust")?.lander).toBe("running");
      expect(existsSync(join(sessions, "prd-crust.pending"))).toBe(true);
      rmSync(join(sessions, "prd-crust.pending"));
      const r = start();
      expect(r.status, r.stderr).toBe(0);
      const rec = readRecord(sessions, "prd-crust");
      expect(rec).not.toHaveProperty("lander");
      expect(rec?.landerBack).toBe(2);
    },
    scaledWait(60_000),
  );
});
