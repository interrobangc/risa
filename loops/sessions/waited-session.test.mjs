// Whether the session a `messages --wait` is for still runs (waited-session.ts): on its own, and as the
// wait asks it. Sessions are fictional.
import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { waitForMessages } from "../messaging/door.ts";
import { createMessage, isShownTo, listMessages } from "../messaging/messages.ts";
import { testTempDir } from "../test-support/test-temp.mjs";
import { heardFile, takePlace } from "./heard.ts";
import { DROPPED_MS, LISTED_MS, steadyState } from "./liveness.ts";
import { HUSK_MS, RECORD_WAIT_MS, waitedSessionLive } from "./waited-session.ts";

// The wait that quit on 2026-12-17 (18:35Z): the coordinator's wait stopped as "ended" while the
// session ran, read live a minute later. Its pid ran; Claude Code's daemon listed no row for it a
// moment, which the shared reader takes for a husk (RISA-3458).
describe("a wait whose session's daemon row flaps (RISA-4352)", () => {
  const started = "2026-12-17T17:10:00.000Z";
  const record = {
    kind: "coordinator",
    pid: 4242,
    started,
    headless: "true",
    bgId: "bg-c1",
    sessionId: "s-c1",
  };
  const running = { state: "running", proc: { pid: 4242, startedMs: Date.parse(started) } };

  it("goes on while the row is gone and the pid runs, and ends once that has held for the grace", () => {
    let rows = /** @type {"gone" | "live"} */ ("gone");
    let clock = Date.parse("2026-12-17T18:35:00.000Z");
    const warned = /** @type {string[]} */ ([]);
    const live = /** @type {() => boolean} */ (
      waitedSessionLive(
        "/nowhere",
        {},
        { session: "coordinator", started },
        {
          read: () => record,
          probe: () => /** @type {any} */ (running),
          daemon: () =>
            /** @type {any} */ (rows === "live" ? { state: "live", pid: 4242 } : { state: "gone" }),
          warn: (l) => void warned.push(l),
          now: () => clock,
          huskMs: 60_000,
        },
      )
    );
    expect(live()).toBe(true);
    clock += 50_000;
    expect(live()).toBe(true);
    rows = "live";
    clock += 10_000;
    expect(live()).toBe(true);
    // Gone again: seen at the next look, where the grace starts over, and ends the wait once spent.
    rows = "gone";
    clock += LISTED_MS;
    expect(live()).toBe(true);
    clock += 60_000;
    expect(live()).toBe(false);
    expect(warned).toHaveLength(1);
  });

  it("asks the daemon of a running session once in a while, not on each pass, and at once when its pid goes (RISA-5646)", () => {
    let clock = Date.parse("2026-12-17T18:35:00.000Z");
    let asked = 0;
    let state = /** @type {any} */ (running);
    const live = /** @type {() => boolean} */ (
      waitedSessionLive(
        "/nowhere",
        {},
        { session: "coordinator", started },
        {
          read: () => record,
          probe: () => state,
          daemon: () => {
            asked++;
            return /** @type {any} */ (state === running ? { state: "live", pid: 4242 } : { state: "gone" });
          },
          now: () => clock,
        },
      )
    );
    for (let pass = 0; pass < 10; pass++) {
      expect(live()).toBe(true);
      clock += 15_000;
    }
    expect(asked).toBe(1);
    clock += LISTED_MS;
    expect(live()).toBe(true);
    expect(asked).toBe(2);
    state = { state: "gone" };
    expect(live()).toBe(false);
    expect(asked).toBeGreaterThan(2);
  });

  /** The passes, 15 s apart over MS, of a wait whose session's service answers ROW: its reads, and what each pass said. */
  const passes = (/** @type {number} */ ms, /** @type {() => any} */ row, probe = () => running) => {
    let clock = Date.parse("2026-12-17T18:35:00.000Z");
    let asked = 0;
    const live = /** @type {() => boolean} */ (
      waitedSessionLive(
        "/nowhere",
        {},
        { session: "coordinator", started },
        {
          ...{ read: () => record, probe: /** @type {any} */ (probe), warn: () => {}, now: () => clock },
          daemon: () => (asked++, row()),
        },
      )
    );
    const said = [];
    for (const end = clock + ms; clock < end; clock += 15_000) said.push(live());
    return { asked: () => asked, said, live };
  };

  it("asks it no more often of one it moved to another process", () => {
    const other = { state: "running", proc: { ...running.proc, startedMs: running.proc.startedMs + 1000 } };
    const probe = /** @type {any} */ (
      (/** @type {number} */ pid) => (pid === 5151 ? other : { state: "gone" })
    );
    const { asked, said } = passes(LISTED_MS, () => ({ state: "live", pid: 5151 }), probe);
    expect(new Set(said)).toEqual(new Set([true]));
    expect(asked()).toBe(1);
  });

  it("nor of one it lists no more while its pid runs, and ends the wait only by what it says then", () => {
    const { asked, said, live } = passes(HUSK_MS, () => ({ state: "gone" }));
    expect(new Set(said)).toEqual(new Set([true]));
    // Two reads a look, as no row must be seen twice.
    expect(asked()).toBeLessThanOrEqual((2 * HUSK_MS) / DROPPED_MS);
    expect(live()).toBe(false);
  });

  it("nor, for a reader that names it by its record, of one it moved and then lists no more", () => {
    let clock = Date.parse("2026-12-17T18:35:00.000Z");
    let asked = 0;
    let row = /** @type {any} */ ({ state: "live", pid: 5151 });
    const other = { state: "running", proc: { ...running.proc, startedMs: running.proc.startedMs + 1000 } };
    const state = steadyState(() => clock);
    const ask = () =>
      state(record, {
        probe: /** @type {any} */ ((/** @type {number} */ pid) => (pid === 5151 ? other : { state: "gone" })),
        daemon: () => (asked++, row),
      }).state;
    expect(ask()).toBe("live");
    clock += LISTED_MS;
    // One read that fails doesn't lose where it runs.
    row = { state: "unknown", cause: "no answer" };
    expect(ask()).toBe("unknown");
    row = { state: "gone" };
    expect(ask()).toBe("dead");
    const before = asked;
    for (const end = clock + DROPPED_MS - 15_000; clock < end;) {
      clock += 15_000;
      expect(ask()).toBe("dead");
    }
    expect(asked).toBe(before);
    clock += DROPPED_MS;
    ask();
    expect(asked).toBeGreaterThan(before);
  });

  it("a row back just as the grace is spent keeps the wait", () => {
    let row = { state: "gone" };
    const { live } = passes(HUSK_MS, () => row);
    row = /** @type {any} */ ({ state: "live", pid: 4242 });
    expect(live()).toBe(true);
  });
});

const fresh = () => testTempDir("waited-session-");

it("a one wait whose place can't be read keeps it, and says so once (RISA-5646)", () => {
  const main = fresh();
  const taken = takePlace(main, "prd-demo", "whose");
  const dir = dirname(heardFile(main, "prd-demo"));
  const place = join(dir, readdirSync(dir)[0]);
  rmSync(place);
  mkdirSync(place);
  const said = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    expect([taken(), taken()]).toEqual([false, false]);
    expect(said.mock.calls).toEqual([[expect.stringContaining(place)]]);
  } finally {
    said.mockRestore();
  }
});
/** Nothing held from the wait. */
const none = (shown) => ({ shown, held: [], until: null });
const mail = (text) => ({
  from: { project: "fixture", machine: "laptop", session: "backlog" },
  to: "sample",
  text,
});

describe("a wait whose session has ended", () => {
  const STARTED = new Date(Date.now() - Math.round(process.uptime() * 1000)).toISOString();
  const who = { session: "slice-sample-7", started: STARTED };
  const setup = (record) => {
    const main = fresh();
    const sessions = join(main, ".loops", ".sessions");
    mkdirSync(sessions, { recursive: true });
    writeFileSync(join(sessions, `${who.session}.json`), JSON.stringify(record));
    const env = { RISA_MESSAGES_POLL_MS: "20", RISA_SESSIONS_DIR: sessions };
    return { main, env, sessions, box: join(main, "box") };
  };
  const wait = ({ main, env, box }) =>
    waitForMessages({ dir: box, env, held: none, who, live: waitedSessionLive(main, env, who) });

  it("exits, taking nothing, when its record is marked ended", async () => {
    const t = setup({ pid: process.pid, started: STARTED, ended: new Date().toISOString() });
    createMessage(t.box, { ...mail("for the ended slice"), now: Date.now() });
    expect(await wait(t)).toBe("ended");
    expect(listMessages(t.box).map((m) => m.deliveredAt)).toEqual([null]);
  });

  it("exits when its pid is gone or its record is gone or replaced", async () => {
    expect(await wait(setup({ pid: 999999, started: STARTED }))).toBe("ended");
    const t = setup({ pid: process.pid, started: new Date(Date.now() + 1000).toISOString() });
    expect(await wait(t)).toBe("ended");
    expect(waitedSessionLive(fresh(), {}, null)).toBeNull();
  });

  it("a live one keeps waiting, then takes a message and ends its wait once its record ends", async () => {
    const t = setup({ pid: process.pid, started: STARTED });
    let settled = null;
    const first = wait(t).then((how) => (settled = how));
    await new Promise((r) => setTimeout(r, 200));
    expect(settled).toBeNull();
    createMessage(t.box, { ...mail("for the slice"), now: Date.now() });
    expect(await first).toBe("taken");
    const second = wait(t);
    writeFileSync(
      join(t.sessions, `${who.session}.json`),
      JSON.stringify({ pid: process.pid, started: STARTED, ended: new Date().toISOString() }),
    );
    expect(await second).toBe("ended");
    expect(listMessages(t.box).filter((m) => !isShownTo(m, who))).toEqual([]);
  });

  // RISA-2788: a name with no `started` had no live check, so its wait never stopped.
  it("a named caller whose record lacks started stops once that record is marked ended", async () => {
    const t = setup({ pid: process.pid });
    const named = { session: who.session };
    let settled = null;
    const w = waitForMessages({
      dir: t.box,
      env: t.env,
      held: none,
      live: waitedSessionLive(t.main, t.env, named),
    });
    w.then((how) => (settled = how));
    await new Promise((r) => setTimeout(r, 200));
    expect(settled).toBeNull();
    writeFileSync(
      join(t.sessions, `${who.session}.json`),
      JSON.stringify({ pid: process.pid, ended: new Date().toISOString() }),
    );
    expect(await w).toBe("ended");
  });

  // RISA-3063: session.sh writes a headless session's record only once its agents row shows, so
  // the session's own first wait, started before that, was refused as if it had no session.
  describe("a headless session's first wait, before its record", () => {
    const LAUNCH = "6a1f0c2e-4b3d-4e5f-8a7b-9c0d1e2f3a4b";
    const unrecorded = () => {
      const t = setup({});
      rmSync(join(t.sessions, `${who.session}.json`));
      const env = { ...t.env, RISA_SESSION_ID: LAUNCH };
      const live = waitedSessionLive(t.main, env, { session: who.session });
      const landed = (launchId) => {
        writeFileSync(
          join(t.sessions, `${who.session}.json`),
          JSON.stringify({ pid: process.pid, started: STARTED, launchId }),
        );
        createMessage(t.box, { ...mail("your first task"), now: Date.now() });
      };
      return {
        ...t,
        env,
        landed,
        wait: () => waitForMessages({ dir: t.box, env, held: none, live }),
      };
    };

    it("waits with no record yet, then takes its mail once the record shows", async () => {
      const t = unrecorded();
      let settled = null;
      const w = t.wait().then((how) => (settled = how));
      await new Promise((r) => setTimeout(r, 150));
      expect(settled).toBeNull();
      t.landed(LAUNCH);
      expect(await w).toBe("taken");
      expect(listMessages(t.box).map((m) => !!m.deliveredAt)).toEqual([true]);
    });

    // RISA-3073: each mailbox change ran a pass, and 40 passes ended the wait in seconds.
    it("bounds the wait by time, not passes: many passes go on, the deadline ends it, a record is adopted", () => {
      const t = unrecorded();
      let clock = 1_000;
      const now = () => clock;
      const live = waitedSessionLive(t.main, t.env, { session: who.session }, { now });
      for (let i = 0; i < 200; i++) expect(live()).toBe(true);
      clock += RECORD_WAIT_MS;
      expect(live()).toBe(false);

      clock = 1_000;
      const adopts = waitedSessionLive(t.main, t.env, { session: who.session }, { now });
      for (let i = 0; i < 200; i++) expect(adopts()).toBe(true);
      t.landed(LAUNCH);
      clock += RECORD_WAIT_MS;
      expect(adopts()).toBe(true);
    });

    it("never adopts a record another launch wrote", async () => {
      const t = unrecorded();
      const w = t.wait();
      await new Promise((r) => setTimeout(r, 150));
      t.landed("0b9e8d7c-6f5a-4b3c-9d2e-1f0a9b8c7d6e");
      expect(await w).toBe("ended");
      expect(listMessages(t.box).map((m) => m.deliveredAt)).toEqual([null]);
    });
  });

  // RISA-2803: a failed record read or ps call read as "ended" and stopped a live session's wait.
  it("a record read that throws and a failed process read keep the wait going, each said once", async () => {
    const t = setup({ pid: process.pid, started: STARTED });
    /** @type {string[]} */
    const lines = [];
    let fault = "read";
    const read = (dir, name) => {
      if (fault === "read") throw new Error("EIO: the disk hiccupped");
      return JSON.parse(readFileSync(join(dir, `${name}.json`), "utf8"));
    };
    const probe = () =>
      fault === "ps" ? { state: "unknown", cause: "ps failed (EAGAIN)" } : { state: "gone" };
    const live = waitedSessionLive(t.main, t.env, who, { read, probe, warn: (l) => lines.push(l) });
    let settled = null;
    const w = waitForMessages({ dir: t.box, env: t.env, held: none, who, live });
    w.then((how) => (settled = how));
    await new Promise((r) => setTimeout(r, 150));
    fault = "ps";
    await new Promise((r) => setTimeout(r, 150));
    expect(settled).toBeNull();
    expect(lines).toHaveLength(2);
    expect(lines[0]).toContain("EIO");
    expect(lines[1]).toContain("EAGAIN");
    fault = "none";
    expect(await w).toBe("ended");
  });
});
