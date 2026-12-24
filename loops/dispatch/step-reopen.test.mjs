// The sessions an account swap ended (step-reopen.ts), on temp session records and a real slot claim, the
// restart a stand-in. Every session, folder and account is fictional.
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { SWAP_REOPEN_MS as REOPEN_MS } from "../scheduling/door.ts";
import { scaledWait } from "../test-support/test-limits.mjs";
import { removeTemp, tempDir } from "../test-support/test-temp.mjs";
import { readState } from "./state.ts";
import { swapReopenStep } from "./step-calls-fixture.ts";
import { markSwapEnded, swapDeps } from "./swap-reopen.ts";

const NOW = Date.parse("2026-11-22T12:00:00Z");
const MIN = 60_000;
const iso = (ms) => new Date(ms).toISOString();

describe("the sessions an account swap ended (RISA-4609)", () => {
  const NEW = "/acct/backup";
  let dir, p, env, told, restarts, lines;
  beforeEach(() => {
    dir = realpathSync(tempDir("risa-swap-reopen-"));
    const loops = join(dir, ".loops");
    p = { main: dir, loops, state: join(loops, "state.json"), sessions: join(loops, ".sessions") };
    mkdirSync(p.sessions, { recursive: true });
    env = {
      ...process.env,
      RISA_MACHINE_CONFIG: "",
      RISA_SLICE_QUEUE: join(dir, "queue"),
      RISA_MAX_SLICES: "1",
      RISA_LOAD_GATE: "",
      RISA_LEASES: "",
    };
    told = [];
    restarts = [];
    lines = [];
  });
  afterEach(() => removeTemp(dir));

  const record = (name, fields) => writeFileSync(join(p.sessions, `${name}.json`), JSON.stringify(fields));
  const dead = { pid: 999_999, configDir: "/acct/main", ended: iso(NOW) };
  const livePrd = { name: "prd-a", live: true, record: { pid: 7, configDir: NEW } };
  const marks = () => readState(p.state).swapEnded ?? {};
  const end = (name) => {
    record(name, dead);
    markSwapEnded(p, name, { at: NOW, pid: dead.pid, from: "/acct/main", to: "backup" });
  };
  /** One step at NOW + MS: the slot claim is the real one, the restart RESTART. */
  const step = (names, { ms = MIN, restart = () => null, done = () => null, ...facts } = {}) =>
    swapReopenStep(
      p,
      {
        now: NOW + ms,
        records: [livePrd, ...names.map((name) => ({ name, live: false, record: dead }))],
        rows: [],
        paused: false,
        drain: { state: "normal", why: "" },
        current: NEW,
        ...facts,
      },
      {
        dryRun: false,
        env,
        out: (l) => void lines.push(l),
        tell: (text, to) => void told.push(to),
        deps: {
          claim: swapDeps(p, env).claim,
          restart: (topic, n) => (restarts.push(`${topic}-${n}`), restart(`slice-${topic}-${n}`)),
          done,
        },
      },
    );
  const comesUp = (name) => {
    record(name, { pid: process.pid, started: new Date().toISOString(), configDir: NEW });
    return null;
  };

  it("a slice is restarted with a slot free, and settled only once its session is live", () => {
    end("slice-a-1");
    // Started, its session not up yet: still marked, nothing said.
    step(["slice-a-1"]);
    expect(restarts).toEqual(["a-1"]);
    expect(Object.keys(marks())).toEqual(["slice-a-1"]);
    expect(lines).toEqual([]);
    step(["slice-a-1"], { restart: comesUp });
    expect(marks()).toEqual({});
    expect(lines).toHaveLength(1);
    expect(told).toEqual([]);
  });

  it(
    "with no slot free it stays marked, is never started, and its orchestrator is told once",
    () => {
      end("slice-a-1");
      expect(swapDeps(p, env).claim(join(p.loops, "b-9"))).toBeNull();
      for (const ms of [REOPEN_MS, REOPEN_MS + MIN]) step(["slice-a-1"], { ms });
      expect(restarts).toEqual([]);
      expect(Object.keys(marks())).toEqual(["slice-a-1"]);
      expect(told).toEqual(["prd-a"]);
      expect(lines).toHaveLength(1);
    },
    scaledWait(40_000),
  );

  it("waits for its orchestrator to be live on the new account, and for the drain", () => {
    end("slice-a-1");
    const slice = { name: "slice-a-1", live: false, record: dead };
    const onOld = { ...livePrd, record: { pid: 7, configDir: "/acct/main" } };
    for (const prd of [{ ...livePrd, live: false }, onOld]) step([], { records: [prd, slice] });
    step(["slice-a-1"], { drain: { state: "draining", why: "another still hands off" } });
    expect(restarts).toEqual([]);
    expect(Object.keys(marks())).toEqual(["slice-a-1"]);
  });

  it("a merged slice is dropped unstarted; another session is never started here, only settled", () => {
    end("slice-a-1");
    end("prd-b");
    step(["slice-a-1", "prd-b"], { done: () => "it is merged" });
    expect(Object.keys(marks())).toEqual(["prd-b"]);
    const back = { name: "prd-b", live: true, record: { pid: 8, configDir: NEW } };
    step([], { records: [back] });
    expect(marks()).toEqual({});
    expect(restarts).toEqual([]);
  });
});
