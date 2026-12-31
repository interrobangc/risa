// The Claude adapter (`claude.ts`), through the door, against a stub claude (RISA_CLAUDE_BIN) that logs each call
// with the config folder it ran under. The row's pid is a real sleeping process of the test's, so
// `ps` has a start. What needs no claude to ask is claude-words.test.mjs's.
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { adapterFor } from "../door.ts";
import { processProbe, sleep } from "../../shared/processes.ts";
import { standIn } from "../../test-support/stand-in.ts";
import { BASE, scaledWait } from "../../test-support/test-limits.mjs";
import { removeTemp, tempDir } from "../../test-support/test-temp.mjs";

// The door loads an adapter with require(), so its tick is the one Node's own loader has.
/** @type {typeof import("../../shared/tick-memo.ts")} */
const { endRound, sessionsMayHaveChanged, startRound, withTickMemo } = createRequire(import.meta.url)(
  "../../shared/tick-memo.ts",
);

vi.setConfig({ hookTimeout: scaledWait(BASE.hookTimeout) });

// The id the stub's fresh `--bg` picks (fictional).
const CHOSEN = "d4c3b2a1-5e6f-4a7b-8c9d-0e1f2a3b4c5d";

// The stub claude: one row file a config folder; STUB_AGENTS=fail fails `agents --json`.
const STUB = `#!/usr/bin/env node
const fs = require("fs"), path = require("path");
const S = process.env.STUB_STATE, a = process.argv.slice(2), dir = process.env.CLAUDE_CONFIG_DIR ?? "";
fs.appendFileSync(path.join(S, "calls"), JSON.stringify({ args: a, configDir: dir || null }) + "\\n");
const rowFile = path.join(S, "row-" + Buffer.from(dir).toString("hex") + ".json");
const v = (f) => { const i = a.indexOf(f); return i < 0 ? undefined : a[i + 1]; };
if (a[0] === "--bg") {
  const sid = v("--resume") ?? "${CHOSEN}", id = sid.slice(0, 8);
  console.log("backgrounded · " + id + " · " + (v("--name") ?? "woken"));
  fs.writeFileSync(rowFile, JSON.stringify({ pid: Number(process.env.STUB_PID), id, kind: "background",
    sessionId: sid, name: v("--name"), status: "idle", waitingFor: "input" }));
} else if (a[0] === "agents") {
  if (process.env.STUB_AGENTS === "fail") { console.error("daemon unreachable"); process.exit(1); }
  console.log(JSON.stringify(fs.existsSync(rowFile) ? [JSON.parse(fs.readFileSync(rowFile, "utf8"))] : []));
} else if (a[0] === "stop") {
  fs.rmSync(rowFile, { force: true });
  console.log("stopped " + a[1]);
}
`;

let root, state, stub, sleeperPid;
let n = 0;

/** A fresh config folder, so no kept read of another test's serves this one. */
const configDir = () => {
  const dir = join(root, `config-${++n}`);
  mkdirSync(dir, { recursive: true });
  return dir;
};
const calls = () =>
  existsSync(join(state, "calls"))
    ? readFileSync(join(state, "calls"), "utf8")
        .split("\n")
        .filter(Boolean)
        .map((l) => JSON.parse(l))
    : [];
/** The stub's row file for the config folder DIR. */
const rowOf = (/** @type {string} */ dir) => join(state, `row-${Buffer.from(dir).toString("hex")}.json`);
const launchEnv = (dir) => ({ ...process.env, CLAUDE_CONFIG_DIR: dir });
const launchSpec = (dir) => ({
  name: "plan-T",
  display: "plan-T (project)",
  launchId: "11111111-2222-4333-8444-555555555555",
  cwd: root,
  files: root,
  kept: {},
  model: "opus",
  prompt: "a prompt",
  env: launchEnv(dir),
});

beforeAll(() => {
  root = realpathSync(tempDir("runner-test-"));
  state = join(root, "state");
  mkdirSync(state);
  stub = join(root, "claude-stub");
  writeFileSync(stub, STUB);
  chmodSync(stub, 0o755);
  sleeperPid = standIn().pid;
});

afterAll(() => {
  removeTemp(root);
});

beforeEach(() => {
  writeFileSync(join(state, "calls"), "");
  vi.stubEnv("RISA_CLAUDE_BIN", stub);
  vi.stubEnv("STUB_STATE", state);
  vi.stubEnv("STUB_PID", String(sleeperPid));
  vi.stubEnv("STUB_AGENTS", "");
  vi.stubEnv("RISA_HEADLESS_WAIT", "5");
  return () => vi.unstubAllEnvs();
});

const claude = adapterFor("claude");
/** The clock no test stands in for. */
const realNow = Date.now.bind(Date);

describe("the Claude adapter", () => {
  it("launches with --bg and its own settings file under the launch's config folder and returns the daemon row's ids", () => {
    const dir = configDir();
    const fields = claude.launch(launchSpec(dir));
    expect(fields).toMatchObject({
      pid: sleeperPid,
      sessionId: CHOSEN,
      bgId: CHOSEN.slice(0, 8),
      configDir: dir,
    });
    const bg = calls().find((c) => c.args[0] === "--bg");
    expect(bg.configDir).toBe(dir);
    expect(bg.args.slice(0, 3)).toEqual(["--bg", "--settings", fields.settingsFile]);
    expect(existsSync(fields.settingsFile)).toBe(true);
    expect(bg.args[bg.args.indexOf("--name") + 1]).toBe("plan-T (project)");
    expect(bg.args[bg.args.indexOf("--model") + 1]).toBe("opus");
    expect(bg.args.at(-1)).toBe("a prompt");
  });

  it("resumes with --bg --resume <sessionId> and the prompt alone, under the record's config folder", () => {
    const dir = configDir();
    const sessionId = "abcdef01-2345-4678-9abc-def012345678";
    const fields = claude.resume({ name: "plan-T", sessionId, configDir: dir }, "wake up");
    expect(calls().find((c) => c.args[0] === "--bg")).toEqual({
      args: ["--bg", "--resume", sessionId, "wake up"],
      configDir: dir,
    });
    expect(fields).toMatchObject({ pid: sleeperPid, sessionId, bgId: sessionId.slice(0, 8) });
  });

  it("stops with stop <bgId> under the record's config folder", () => {
    const dir = configDir();
    expect(claude.stop({ bgId: "d4c3b2a1", configDir: dir })).toEqual({ ok: true, said: "" });
    expect(calls()).toEqual([{ args: ["stop", "d4c3b2a1"], configDir: dir }]);
  });

  // RISA-4787: a requested session works in the main checkout, as others do.
  it("finds a launch in a shared folder only by a session begun since that no record names", () => {
    const dir = configDir();
    const rowFile = rowOf(dir);
    const row = { pid: sleeperPid, id: "d4c3b2a1", kind: "background", sessionId: CHOSEN, startedAt: 5000 };
    writeFileSync(rowFile, JSON.stringify(row));
    const table = new Map([[sleeperPid, { ppid: 1, args: "/opt/claude/versions/2.1.0" }]]);
    const cwd = realpathSync(process.cwd());
    /** Whose folder can't be read, whatever the host. @type {number | undefined} */
    let shut;
    /** @type {string | null | undefined} */
    let own;
    const find = (/** @type {number} */ since, /** @type {string[]} */ taken = [], ...homes) =>
      claude.find({
        ...{ name: "backlog-ux", cwd, files: root, homes: homes.length ? homes : [dir], table },
        among: { since, taken: new Set(taken), own },
        cwds: (pids) => new Map(pids.map((pid) => [pid, pid === shut ? null : cwd])),
      });
    expect(find(4000)).toMatchObject({ state: "live", pid: sleeperPid, fields: { sessionId: CHOSEN } });
    expect(find(6000)).toEqual({ state: "none" });
    expect(find(4000, [CHOSEN])).toEqual({ state: "none" });
    // The conversation the launch goes on with is its own, whenever its row says it began (RISA-6156).
    own = CHOSEN;
    expect(find(6000)).toMatchObject({ state: "live", pid: sleeperPid });
    // Any other there is never taken for it: one begun since may be a side job whose record is still to come, and one
    // with no row may be the launch's. One surely older, or another record's, is no sign of it.
    for (const none of [null, `e5${CHOSEN.slice(2)}`]) {
      own = none;
      expect(find(4000).state).toBe("unknown");
      expect(find(6000)).toEqual({ state: "none" });
      expect(find(4000, [CHOSEN])).toEqual({ state: "none" });
      writeFileSync(rowFile, "");
      expect(find(4000).state).toBe("unknown");
      writeFileSync(rowFile, JSON.stringify(row));
    }
    own = undefined;
    // Another account's, begun since too: which is the launch's can't be told.
    const [other, second] = [configDir(), standIn()];
    writeFileSync(
      rowOf(other),
      JSON.stringify({ ...row, pid: second.pid, id: "e5d4c3b2", sessionId: `e5${CHOSEN.slice(2)}` }),
    );
    table.set(second.pid, { ppid: 1, args: "/opt/claude/versions/2.1.0" });
    expect(find(4000, [], dir, other).state).toBe("unknown");
    // One whose folder can't be read may be the launch's, unless its row says it is older or another's (RISA-5444).
    shut = second.pid;
    expect(find(4000)).toEqual({
      state: "unknown",
      cause: `the folder of claude pid ${shut} couldn't be read`,
    });
    expect(find(6000).state).toBe("unknown");
    // A row that doesn't say when it began proves nothing.
    const undated = {
      ...row,
      pid: shut,
      id: "e5d4c3b2",
      sessionId: `e5${CHOSEN.slice(2)}`,
      startedAt: undefined,
    };
    writeFileSync(rowOf(other), JSON.stringify(undated));
    expect(find(4000, [], dir, other).state).toBe("unknown");
    writeFileSync(
      rowOf(other),
      JSON.stringify({ ...row, pid: shut, id: "e5d4c3b2", sessionId: `e5${CHOSEN.slice(2)}`, startedAt: 10 }),
    );
    expect(find(4000, [], dir, other)).toMatchObject({ state: "live", pid: sleeperPid });
    table.delete(shut);
    // One found while another account can't be read (its row cut short): that one may hold the launch's.
    const broken = configDir();
    writeFileSync(rowOf(broken), "{");
    expect(find(4000, [], dir, broken).state).toBe("unknown");
    expect(find(4000, [], dir).state).toBe("live");
    vi.stubEnv("STUB_AGENTS", "fail");
    expect(find(4000, [], configDir()).state).toBe("unknown");
  });

  it("answers live with the row's pid and status, gone with no row, unknown when the call fails", () => {
    const dir = configDir();
    const { bgId, sessionId } = claude.launch(launchSpec(dir));
    expect(claude.state({ bgId, sessionId, configDir: dir })).toMatchObject({
      state: "live",
      pid: sleeperPid,
      status: "idle",
      waitingFor: "input",
    });
    expect(claude.state({ bgId, sessionId, configDir: configDir() })).toEqual({ state: "gone" });
    vi.stubEnv("STUB_AGENTS", "fail");
    const failed = claude.state({ bgId, configDir: configDir() });
    expect(failed.state).toBe("unknown");
    expect(failed.cause).toMatch(/daemon unreachable/);
  });

  it("reads a session gone after its stop, whose row was kept from just before", () => {
    const dir = configDir();
    const { bgId, sessionId } = claude.launch(launchSpec(dir));
    const record = { bgId, sessionId, configDir: dir };
    expect(claude.state(record).state).toBe("live");
    expect(claude.stop(record).ok).toBe(true);
    // Its recorded pid is gone with it.
    expect(claude.state({ ...record, pid: 2 ** 30 }, { probe: () => ({ pid: 2 ** 30 }) })).toEqual({
      state: "gone",
    });
  });

  it("reads agents --json once per config folder per pass", () => {
    const [a, b] = [configDir(), configDir()];
    const pass = Date.now();
    for (const dir of [a, a, b, a, b]) claude.state({ bgId: "d4c3b2a1", configDir: dir }, { pass });
    const reads = calls().filter((c) => c.args[0] === "agents");
    expect(reads.map((c) => c.configDir).sort()).toEqual([a, b].sort());
  });

  describe("in a dispatcher's tick (RISA-5272)", () => {
    const reads = () => calls().filter((c) => c.args[0] === "agents").length;
    /** The clock SECS on. */
    const later = (/** @type {number} */ secs) => {
      const at = Date.now() + secs * 1000;
      vi.spyOn(Date, "now").mockImplementation(() => at);
    };
    /** An account with one live session: its record, and how to ask after it, by a pass begun now. */
    const live = (stand = standIn()) => {
      const dir = configDir();
      const row = { pid: stand.pid, id: "d4c3b2a1", kind: "background", sessionId: CHOSEN };
      const write = (over = {}) => writeFileSync(rowOf(dir), JSON.stringify({ ...row, ...over }));
      write();
      const record = { bgId: row.id, sessionId: CHOSEN, configDir: dir, pid: stand.pid };
      const ask = (held = true) => claude.state(record, { pass: Date.now(), held });
      return { stand, write, ask, dir };
    };
    beforeEach(() => () => vi.restoreAllMocks());

    it("one read serves live records however far apart, until the tick acts on a session or ends", () => {
      const { ask } = live();
      const twice = () => {
        const before = reads();
        expect(ask().state).toBe("live");
        later(90);
        expect(ask().state).toBe("live");
        return reads() - before;
      };
      expect(twice()).toBe(2);
      later(30);
      withTickMemo(() => {
        expect(twice()).toBe(1);
        const before = reads();
        sessionsMayHaveChanged();
        expect(ask().state).toBe("live");
        expect(reads()).toBe(before + 1);
      });
      // The next tick doesn't go by the last one's.
      expect(withTickMemo(twice)).toBe(1);
    });

    it("a failed read is asked again as soon as ever", () => {
      const { ask } = live();
      withTickMemo(() => {
        vi.stubEnv("STUB_AGENTS", "fail");
        expect(ask().state).toBe("unknown");
        vi.stubEnv("STUB_AGENTS", "");
        later(3);
        expect(ask().state).toBe("live");
      });
    });

    it("a session started since the kept read is live", () => {
      const { ask, write, dir } = live();
      const other = standIn();
      const row = { id: "e5d4c3b2", sessionId: "33333333-3333-4333-8333-333333333333", pid: other.pid };
      const record = { bgId: row.id, sessionId: row.sessionId, configDir: dir, pid: other.pid };
      withTickMemo(() => {
        expect(ask().state).toBe("live");
        write(row);
        for (const held of [true, false])
          expect(claude.state(record, { pass: Date.now(), held }).state).toBe("live");
      });
    });

    it("a session that ended since isn't live, and one the daemon moved isn't gone", () => {
      const [ended, moved] = [live(), live()];
      const to = standIn();
      withTickMemo(() => {
        expect([ended.ask().state, moved.ask().state]).toEqual(["live", "live"]);
        process.kill(ended.stand.pid, "SIGKILL");
        process.kill(moved.stand.pid, "SIGKILL");
        moved.write({ pid: to.pid });
        rmSync(rowOf(ended.dir));
        const gone = (/** @type {number} */ pid) => processProbe(pid).state === "gone";
        for (const end = realNow() + scaledWait(10_000); !gone(ended.stand.pid) || !gone(moved.stand.pid);) {
          if (realNow() > end) throw new Error("the stand-ins didn't end");
          sleep(20);
        }
        later(30);
        expect(ended.ask(false)).toEqual({ state: "gone" });
        expect(moved.ask(false)).toMatchObject({ state: "live", pid: to.pid });
      });
    });
  });

  describe("in a round of the state tender (RISA-5652)", () => {
    const reads = () => calls().filter((c) => c.args[0] === "agents").length;
    const NOBODY = 2 ** 30;
    /** What the adapter says of a session of DIR that no row names, started SECS ago, its record read now. */
    const ask = (/** @type {string} */ dir, /** @type {number} */ secs, held = false) =>
      claude.state(
        {
          bgId: "0badc0de",
          configDir: dir,
          pid: NOBODY,
          started: new Date(Date.now() - secs * 1000).toISOString(),
        },
        { pass: Date.now(), held },
      ).state;
    beforeEach(() => () => endRound());

    it("one listing an account answers for every record, read after it or not", () => {
      const [a, b] = [configDir(), configDir()];
      startRound();
      for (const dir of [a, b, a, b])
        for (const held of [true, false]) expect(ask(dir, 60, held)).toBe("gone");
      expect(reads()).toBe(2);
    });

    describe("a listing serves the rounds after it (RISA-5647)", () => {
      const list = (/** @type {string} */ dir, /** @type {number} */ pid) =>
        writeFileSync(
          rowOf(dir),
          JSON.stringify({ id: "e5d4c3b2", kind: "background", sessionId: CHOSEN, pid }),
        );
      /** A new round, SECS from now: what is said of DIR's session, begun at second BEGUN as PID, and the listings it took. */
      const zero = realNow();
      const round = (
        /** @type {string} */ dir,
        /** @type {number} */ secs,
        pid = NOBODY,
        held = false,
        begun = -3600,
        /** @type {any} */ probe = undefined,
      ) => {
        const [before, at] = [reads(), zero + secs * 1000];
        vi.spyOn(Date, "now").mockImplementation(() => at);
        startRound();
        const started = new Date(zero + begun * 1000).toISOString();
        const record = { bgId: "e5d4c3b2", sessionId: CHOSEN, configDir: dir, pid, started };
        const { state: is } = claude.state(record, { pass: at, held, probe });
        vi.restoreAllMocks();
        return { is, listings: reads() - before };
      };

      it("for a minute, while the session it lists runs", () => {
        const dir = configDir();
        list(dir, sleeperPid);
        expect(round(dir, 0)).toEqual({ is: "live", listings: 1 });
        for (const held of [true, false])
          expect(round(dir, 50, sleeperPid, held)).toEqual({ is: "live", listings: 0 });
        expect(round(dir, 70)).toEqual({ is: "live", listings: 1 });
      });

      it("but one whose listed process ended is asked about at once: moved, it is live under its new one", () => {
        const dir = configDir();
        const first = standIn();
        list(dir, first.pid);
        expect(round(dir, 0).is).toBe("live");
        list(dir, sleeperPid);
        const gone = (/** @type {number} */ pid) =>
          pid === first.pid ? { state: "gone" } : { state: "running", proc: { startedMs: 0 } };
        startRound();
        const record = { bgId: "e5d4c3b2", sessionId: CHOSEN, configDir: dir, pid: first.pid };
        const started = new Date(realNow() - 3_600_000).toISOString();
        expect(claude.state({ ...record, started }, { pass: Date.now(), probe: gone })).toMatchObject({
          state: "live",
          pid: sleeperPid,
        });
      });

      it("but none older than the session's launch says anything of it, there or missing", () => {
        const dir = configDir();
        /** What the round SECS from now says of a session begun at second 1, its pid running or not. */
        const said = (/** @type {number} */ secs, held = false) =>
          round(dir, secs, held ? sleeperPid : NOBODY, held, 1);
        // Listed before it began, and missing once since: the next round still asks.
        expect(round(dir, 0).is).toBe("gone");
        expect(said(7)).toEqual({ is: "gone", listings: 1 });
        list(dir, sleeperPid);
        expect(said(12)).toEqual({ is: "live", listings: 1 });
        // Resumed since a listing that has its old launch's row, which goes with it.
        const again = configDir();
        list(again, sleeperPid);
        expect(round(again, 0).is).toBe("live");
        rmSync(rowOf(again));
        expect(round(again, 7, sleeperPid, true, 1)).toEqual({ is: "gone", listings: 1 });
      });

      it("nor do two listings of one round make up for the next round's, one that showed it or not", () => {
        for (const shown of [false, true]) {
          const dir = configDir();
          if (shown) {
            expect(round(dir, 0).is).toBe("gone");
            list(dir, sleeperPid);
          }
          expect(round(dir, 20)).toEqual({ is: shown ? "live" : "gone", listings: 1 });
          rmSync(rowOf(dir), { force: true });
          // Another session of the account, only just begun, has it listed again in the same round.
          const before = reads();
          vi.spyOn(Date, "now").mockImplementation(() => zero + 20_000);
          ask(dir, 0);
          vi.restoreAllMocks();
          expect(reads()).toBeGreaterThan(before);
          list(dir, sleeperPid);
          expect(round(dir, 25)).toEqual({ is: "live", listings: 1 });
        }
      });

      it("nor does a row of another process, ended since, while the session's own runs", () => {
        const dir = configDir();
        const first = standIn();
        list(dir, first.pid);
        expect(round(dir, 0).is).toBe("live");
        rmSync(rowOf(dir));
        const gone = (/** @type {number} */ pid) =>
          pid === first.pid ? { state: "gone" } : { state: "running", proc: { startedMs: 0 } };
        const unread = () => ({ state: "unknown", cause: "ps failed" });
        expect(round(dir, 10, sleeperPid, true, -3600, unread)).toEqual({ is: "unknown", listings: 0 });
        expect(round(dir, 20, sleeperPid, true, -3600, gone)).toEqual({ is: "gone", listings: 1 });
      });

      it("and one it doesn't list is asked about once more, in the next round, then taken as gone", () => {
        for (const held of [true, false]) {
          const [moving, over] = [configDir(), configDir()];
          for (const dir of [moving, over]) {
            list(dir, sleeperPid);
            expect(round(dir, 0, sleeperPid, held).is).toBe("live");
            rmSync(rowOf(dir));
            expect(round(dir, 70, sleeperPid, held)).toEqual({ is: "gone", listings: 1 });
          }
          list(moving, sleeperPid);
          expect(round(moving, 75, sleeperPid, held)).toEqual({ is: "live", listings: 1 });
          expect(round(over, 75, sleeperPid, held)).toEqual({ is: "gone", listings: 1 });
          expect(round(over, 80, sleeperPid, held)).toEqual({ is: "gone", listings: 0 });
        }
      });
    });

    it("a session begun as the listing was made, or since, is never gone by it", () => {
      // Its record was read before the listing, or after it.
      for (const read of [-1000, 1000])
        for (const held of [true, false]) {
          const dir = configDir();
          startRound();
          const [at, pass] = [Date.now(), Date.now() + read];
          expect(ask(dir, 60)).toBe("gone");
          // Its row comes by another process's launch: the listing without it is still the round's.
          const row = { id: "e5d4c3b2", kind: "background", sessionId: CHOSEN, pid: standIn().pid };
          writeFileSync(rowOf(dir), JSON.stringify(row));
          const record = { bgId: row.id, sessionId: CHOSEN, configDir: dir, pid: row.pid };
          const said = (/** @type {number} */ startedAt) =>
            claude.state({ ...record, started: new Date(startedAt).toISOString() }, { pass, held }).state;
          // One long begun is judged by it: the guard is the start's.
          expect(said(at - 60_000)).toBe("gone");
          expect(said(at - 1000)).toBe("live");
        }
    });

    it("one no listing names in its first seconds is unknown, by a fresh one too, and gone by a later one", () => {
      for (const held of [true, false]) {
        const dir = configDir();
        startRound();
        const started = new Date().toISOString();
        const said = () =>
          claude.state({ bgId: "0badc0de", configDir: dir, pid: NOBODY, started }, { pass: Date.now(), held })
            .state;
        expect(said()).toBe("unknown");
        const at = Date.now() + 6000;
        vi.spyOn(Date, "now").mockImplementation(() => at);
        startRound();
        expect(said()).toBe("gone");
        vi.restoreAllMocks();
      }
    });

    it("nor is one gone in its first seconds whose row's pid ended, the row kept or dropped since", () => {
      const running = standIn().pid;
      /** What is said of a session SECS old whose row names PID; PROBED: what happens as that pid is looked at. */
      const said = (
        /** @type {number} */ secs,
        /** @type {number} */ pid,
        held = false,
        probed = (/** @type {string} */ _row) => {},
      ) => {
        const dir = configDir();
        const file = rowOf(dir);
        writeFileSync(file, JSON.stringify({ id: "e5d4c3b2", kind: "background", sessionId: CHOSEN, pid }));
        startRound();
        // The round's listing is an earlier record's, so one asked for after the row went is a new one.
        ask(dir, 60);
        const [before, at] = [reads(), Date.now() + 100];
        vi.spyOn(Date, "now").mockImplementation(() => at);
        const is = claude.state(
          {
            ...{ bgId: "e5d4c3b2", sessionId: CHOSEN, configDir: dir, pid: NOBODY },
            started: new Date(Date.now() - secs * 1000).toISOString(),
          },
          { pass: Date.now(), held, probe: () => (probed(file), { state: "gone" }) },
        ).state;
        vi.restoreAllMocks();
        return { is, listings: reads() - before };
      };
      for (const [secs, is] of /** @type {const} */ ([
        [0, "unknown"],
        [60, "gone"],
      ])) {
        // Every listing has the row, its process ended.
        for (const held of [true, false]) expect(said(secs, NOBODY, held).is).toBe(is);
        // The first lists it running, the pid ends, and the next has no row.
        expect(said(secs, running, false, (file) => rmSync(file, { force: true }))).toEqual({
          is,
          listings: 1,
        });
      }
    });

    it("a listing that fails leaves the account's sessions unknown for the round, not asked again", () => {
      const dir = configDir();
      startRound();
      vi.stubEnv("STUB_AGENTS", "fail");
      expect(ask(dir, 60)).toBe("unknown");
      const before = reads();
      const at = Date.now() + 30_000;
      vi.spyOn(Date, "now").mockImplementation(() => at);
      expect([ask(dir, 60), ask(dir, 60, true)]).toEqual(["unknown", "unknown"]);
      expect(reads()).toBe(before);
      vi.restoreAllMocks();
      vi.stubEnv("STUB_AGENTS", "");
      startRound();
      expect(ask(dir, 60)).toBe("gone");
    });
  });

  it("one the daemon drops in a tick, its pid run on by a child, is gone from the next tick on (RISA-3458, RISA-5272)", () => {
    const dir = configDir();
    const { bgId, sessionId } = claude.launch(launchSpec(dir));
    const record = { bgId, sessionId, configDir: dir, pid: sleeperPid };
    const ask = () => claude.state(record, { pass: Date.now(), held: true }).state;
    withTickMemo(() => {
      expect(ask()).toBe("live");
      rmSync(rowOf(dir));
      // Only a new read could tell it from a live one: its reopening waits for the next tick.
      expect(ask()).toBe("live");
      // But an act on a session has the rows read again.
      sessionsMayHaveChanged();
      expect(ask()).toBe("gone");
    });
    expect(withTickMemo(ask)).toBe("gone");
  });

  it("reads each account's rows ahead once for the whole pass, and leaves a read that fails to the asking", async () => {
    const [a, b, broken] = [configDir(), configDir(), configDir()];
    const { bgId, sessionId } = claude.launch(launchSpec(a));
    const of = (/** @type {string} */ dir) => ({ bgId, sessionId, configDir: dir });
    const reads = () => calls().filter((c) => c.args[0] === "agents").length;
    const [pass, before] = [Date.now(), reads()];
    await claude.readAhead?.([of(a), of(b), of(a), { configDir: configDir() }]);
    expect(reads()).toBe(before + 2);
    expect(claude.state(of(a), { pass })).toMatchObject({ state: "live", pid: sleeperPid });
    expect(claude.state(of(b), { pass })).toEqual({ state: "gone" });
    expect(reads()).toBe(before + 2);
    vi.stubEnv("STUB_AGENTS", "fail");
    const said = vi.spyOn(console, "error").mockImplementation(() => {});
    // A's kept rows are just read: a read ahead that fails doesn't leave them to stand in for it.
    await claude.readAhead?.([of(broken), of(a)]);
    expect(said).toHaveBeenCalledTimes(2);
    said.mockRestore();
    expect(claude.state(of(a), { pass })).toMatchObject({ state: "unknown" });
    expect(claude.state(of(broken), { pass })).toMatchObject({ state: "unknown" });
  });

  it("gives the attach line under the record's config folder", () => {
    const dir = configDir();
    expect(claude.attachLine({ bgId: "d4c3b2a1", configDir: dir })).toBe(
      `CLAUDE_CONFIG_DIR=${dir} ${stub} attach d4c3b2a1`,
    );
  });
});
