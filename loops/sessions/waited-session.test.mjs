// Whether the session a `messages --wait` is for still runs (waited-session.ts): on its own, and as the
// wait asks it. Sessions are fictional.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { waitForMessages } from "../messaging/door.ts";
import { createMessage, isShownTo, listMessages } from "../messaging/messages.ts";
import { testTempDir } from "../test-support/test-temp.mjs";
import { LISTED_MS } from "./liveness.ts";
import { RECORD_WAIT_MS, waitedSessionLive } from "./waited-session.ts";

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
});

const fresh = () => testTempDir("waited-session-");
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
