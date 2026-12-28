// The wake: a new message in the dispatcher's own mailbox ends its sleep
// between ticks within a second. Unit: dispatch.mjs newMail and dispatch.mjs runLoop
// with an injected sleep and `woken`. Integration: a temp main checkout whose mailbox
// is on the file's one hub (test-support/hub-mailbox-fixture.ts): a message is a row
// sent there and filed by this machine's pickup, in this process (deliverHere), which
// writes the note undeliveredIds reads; the loop is driven as the CLI drives it (each
// tick's `seen` from dispatch.mjs undeliveredIds).
import { spawnSync } from "node:child_process";
import { mkdirSync, realpathSync, rmSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { newMail, runLoop, undeliveredIds } from "../dispatch.mjs";
import { endWaits } from "../sessions/chat-close.ts";
import * as chat from "../sessions/chat-run.ts";
import { writeRecord } from "../sessions/record.ts";
import { sleepWake } from "./loop.ts";
import { mailboxDir, markDelivered } from "../messaging/messages.ts";
import {
  deliverHere,
  hereCall,
  hubMailbox,
  listHere,
  mailboxHub,
  pickupHere,
} from "../test-support/hub-mailbox-fixture.ts";
import { tempDir, removeTemp, testTempDir } from "../test-support/test-temp.mjs";

const STOP = new Error("stop");

describe("newMail", () => {
  it("is false for an empty mailbox and for one whose ids were all seen", () => {
    expect(newMail([], [])).toBe(false);
    expect(newMail(["m1"], [])).toBe(false);
    expect(newMail(["m1", "m2"], ["m1", "m2"])).toBe(false);
    expect(newMail(["m1", "m2"], ["m2"])).toBe(false);
  });

  it("is true for one id not seen", () => {
    expect(newMail([], ["m1"])).toBe(true);
    expect(newMail(["m1"], ["m1", "m2"])).toBe(true);
  });
});

/**
 * Runs the loop for TICKS ticks; WOKEN(sleepCall) says whether the mailbox has news
 * after that sleep call (numbered from 1 since the last tick). Returns, for each gap
 * between ticks, the sleeps it took (their ms).
 */
async function drive({ every = 60, ticks = 2, woken = undefined, once = false }) {
  /** @type {number[][]} */
  const gaps = [];
  let steps = 0;
  let inGap = 0;
  const end = await runLoop({
    every,
    once,
    started: "aaa",
    current: () => "aaa",
    step: () => {
      if (steps++ >= ticks) throw STOP;
      gaps.push([]);
      inGap = 0;
    },
    sleep: async (ms) => {
      gaps[gaps.length - 1].push(ms);
      inGap++;
    },
    woken: woken && (() => woken(inGap)),
  }).catch((e) => (e === STOP ? "ran on" : Promise.reject(e)));
  return { end, gaps: gaps.slice(0, ticks), steps };
}

describe("runLoop's woken", () => {
  it("woken during the second step of a 60-second sleep, the next tick runs after two steps", async () => {
    const { end, gaps } = await drive({ ticks: 2, woken: (n) => n === 2 });
    expect(end).toBe("ran on");
    expect(gaps[0]).toEqual([1000, 1000]);
  });

  it("never woken, it sleeps the whole interval in one-second steps", async () => {
    const asked = [];
    const { gaps } = await drive({ ticks: 1, woken: (n) => (asked.push(n), false) });
    expect(gaps[0]).toHaveLength(60);
    expect(gaps[0].every((ms) => ms === 1000)).toBe(true);
    expect(gaps[0].reduce((a, b) => a + b, 0)).toBe(60_000);
    // The last step ends the sleep anyway: it isn't asked.
    expect(asked).toHaveLength(59);
  });

  it("a part second is the last step", async () => {
    const { gaps } = await drive({ every: 2.5, ticks: 1, woken: () => false });
    expect(gaps[0]).toEqual([1000, 1000, 500]);
  });

  it("without woken the sleep is one call, as before", async () => {
    const { gaps } = await drive({ ticks: 1 });
    expect(gaps[0]).toEqual([60_000]);
  });

  it("once ignores it", async () => {
    let asked = 0;
    const { end, gaps, steps } = await drive({ once: true, woken: () => (asked++, true) });
    expect({ end, gaps, steps, asked }).toEqual({ end: { stale: false }, gaps: [[]], steps: 1, asked: 0 });
  });
});

describe("a session left running until its turn is over", () => {
  /** The sleeps of each gap at 10 minutes a tick, a session's end put off in the first one; AT[k] runs in its k-th sleep. */
  async function run(
    /** @type {Record<number, (run: chat.Run) => void>} */ at,
    during = (/** @type {chat.Run} */ _run) => {},
  ) {
    const main = testTempDir("dispatch-wake-chat-");
    const sessions = join(main, ".loops", ".sessions");
    writeRecord(sessions, "prd-x", { kind: "prd", pid: process.pid, started: new Date().toISOString() });
    const scout = { sessions, name: "prd-x", launch: String(process.pid) };
    chat.reserveRun(scout);
    chat.bindRun(scout, { conversation: "talk-1", socket: "/s/1.sock" }, {}, {});
    chat.openTurn(scout, "t1");
    chat.beginTake(scout, "k");
    chat.settleTake(scout, "k", ["m1"]);
    chat.gaveTake(scout, "k");
    const wake = sleepWake({ main, sessions }, { RISA_MESSAGES_DIR: undefined });
    /** @type {number[]} */ const gaps = [];
    await runLoop({
      every: 600,
      started: null,
      current: () => null,
      step: () => {
        if (gaps.length === 2) throw STOP;
        wake.ticking();
        if (!gaps.length) expect(endWaits(sessions, "prd-x")).toBe(true);
        if (!gaps.length) during(scout);
        wake.ticked([]);
        gaps.push(0);
      },
      sleep: async () => {
        gaps[gaps.length - 1]++;
        if (gaps.length === 1) at[gaps[0]]?.(scout);
      },
      woken: wake.woken,
    }).catch((e) => (e === STOP ? null : Promise.reject(e)));
    return gaps;
  }

  it("wakes the loop once, at the turn's own end or at the limit", async () => {
    expect(await run({ 3: chat.endTurn })).toEqual([3, 600]);
    try {
      expect(await run({ 5: () => void vi.stubEnv("RISA_TEST_CHAT_CLOSE_MS", "1") })).toEqual([5, 600]);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("wakes the loop once for a turn that ended during that very tick", async () => {
    expect(await run({}, chat.endTurn)).toEqual([1, 600]);
  });
});

const PROJECT = "sample";
const ENV = { RISA_MESSAGES_DIR: undefined };

describe("the wake, with a temp main checkout", () => {
  /** @type {import("../test-support/hub-mailbox-fixture.ts").MailboxHub} */ let hub;
  /** @type {string} */ let root;
  /** @type {string} */ let main;
  /** @type {NodeJS.ProcessEnv} */ let env;

  beforeAll(async () => {
    hub = await mailboxHub("dispatch-wake-hub-");
  });
  afterAll(async () => {
    await hub?.drop();
  });
  beforeEach(() => {
    root = realpathSync(tempDir("dispatch-wake-"));
    main = join(root, "main");
    mkdirSync(join(main, ".loops"), { recursive: true });
    env = { ...process.env, ...hubMailbox(main, hub).env, HOME: join(root, "home") };
  });
  afterEach(() => {
    removeTemp(root);
  });

  /** A send from MACHINE into the main checkout's mailbox, filed by that machine's pickup. */
  const deliver = (/** @type {string} */ machine, /** @type {any} */ message) =>
    deliverHere(
      main,
      mailboxDir(main),
      { from: { project: "other", machine, session: "backlog" }, to: PROJECT, ...message },
      { ...env, RISA_MACHINE_NAME: machine },
    );
  /** A local `message` send: into the target's mailbox. */
  const sendLocal = (/** @type {string} */ text) => deliver("mac-a", { text });
  /** A peer's message as the hub's pickup files it: its hub id kept. */
  const pickedUp = (/** @type {string} */ text) =>
    deliver("mac-b", { text, sentAt: new Date().toISOString(), storeId: `mac-b-${Date.now()}-000001` });

  /**
   * The loop as the CLI runs it: each tick sets `seen` from the mailbox, and the
   * sleep's `woken` is newMail against it. AT[k] runs after the k-th sleep call of
   * the run (numbered from 1). Returns each gap's sleep count and the ids each tick saw.
   */
  async function run(/** @type {Record<number, () => Promise<unknown>>} */ at, ticks) {
    /** @type {string[]} */
    let seen = [];
    /** @type {string[][]} */
    const saw = [];
    /** @type {number[]} */
    const gaps = [];
    let sleeps = 0;
    let steps = 0;
    const end = await runLoop({
      every: 60,
      started: null,
      current: () => null,
      step: () => {
        if (steps++ >= ticks) throw STOP;
        seen = undeliveredIds(main, ENV) ?? [];
        saw.push(seen);
        gaps.push(0);
      },
      sleep: async () => {
        gaps[gaps.length - 1]++;
        await at[++sleeps]?.();
      },
      woken: () => newMail(seen, undeliveredIds(main, ENV) ?? []),
    }).catch((e) => (e === STOP ? "ran on" : Promise.reject(e)));
    expect(end).toBe("ran on");
    return { gaps: gaps.slice(0, ticks), saw };
  }

  it("a local send wakes the loop once", async () => {
    const { gaps, saw } = await run({ 3: () => sendLocal("are you there?") }, 3);
    // Woken after the third step; the next gap sees it and sleeps the whole minute.
    expect(gaps).toEqual([3, 60, 60]);
    expect(saw).toEqual([[], ["m1"], ["m1"]]);
  });

  it("a message picked up from the hub wakes the loop once", async () => {
    const { gaps, saw } = await run(
      {
        2: async () => {
          await pickedUp("from the phone");
          expect((await listHere(mailboxDir(main))).map((m) => m.id)).toEqual(["m1"]);
        },
      },
      3,
    );
    expect(gaps).toEqual([2, 60, 60]);
    expect(saw).toEqual([[], ["m1"], ["m1"]]);
  });

  it("a message the last tick saw doesn't wake it; a delivered one isn't news; a second one is", async () => {
    await sendLocal("waiting since before the start");
    const { gaps, saw } = await run(
      {
        5: async () => {
          await markDelivered(mailboxDir(main), ["m1"], undefined, { hub: hereCall() });
          // The next pickup's note says so, as the watcher's does.
          await pickupHere(main, { ...env, RISA_MACHINE_NAME: "mac-a" });
        },
        70: () => sendLocal("another"),
      },
      3,
    );
    // The first tick saw m1; its delivery mid-sleep wakes nothing; m2 wakes the second gap.
    expect(gaps).toEqual([60, 10, 60]);
    expect(saw).toEqual([["m1"], [], ["m2"]]);
  });

  // file form: goes with direct-messaging-5 (a file where the mailbox folder is; a moved
  // checkout's own read is its note's, no folder listed)
  it("an unreadable mailbox reads as nothing new", async () => {
    // A file where the mailbox folder should be: listing it fails.
    rmSync(join(main, ".loops"), { recursive: true });
    spawnSync("sh", ["-c", `printf x > "${join(main, ".loops")}"`]);
    expect(undeliveredIds(main, ENV)).toBeNull();
    const { gaps } = await run({}, 1);
    expect(gaps).toEqual([60]);
  });
});
