// The wake (RISA-1169): a new message in the dispatcher's own mailbox ends its sleep
// between ticks within a second. Unit: on-demand.mjs newMail and dispatch.mjs runLoop
// with an injected sleep and `woken`. Integration: a temp main checkout whose mailbox
// gets one message by the local route (createMessage, as a local `message` send
// writes it) and one by message-pickup.mjs pickup from a temp bare store; the loop is
// driven as the CLI drives it (each tick's `seen` from dispatch.mjs undeliveredIds).
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { storeFor } from "../backlog/inbox-store.mjs";
import { runLoop, undeliveredIds } from "./dispatch.mjs";
import { pickup } from "./message-pickup.mjs";
import { appendQueue, createMessage, mailboxDir, markDelivered, storeFileFor } from "./messages.mjs";
import { newMail } from "./on-demand.mjs";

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

const IDENTITY = {
  GIT_AUTHOR_NAME: "T",
  GIT_AUTHOR_EMAIL: "t@example.com",
  GIT_COMMITTER_NAME: "T",
  GIT_COMMITTER_EMAIL: "t@example.com",
};
const PROJECT = "sample";
const FILE = storeFileFor(PROJECT);
const ENV = { RISA_MESSAGES_DIR: undefined };
const quiet = () => {};

describe("the wake, with a temp main checkout", () => {
  /** @type {string} */ let root;
  /** @type {string} */ let remote;
  /** @type {string} */ let main;
  const saved = { ...process.env };
  const store = (name) => storeFor(remote, { env: { RISA_INBOX_STORE: join(root, `clones-${name}`) } });

  beforeEach(() => {
    Object.assign(process.env, IDENTITY);
    root = realpathSync(mkdtempSync(join(tmpdir(), "dispatch-wake-")));
    remote = join(root, "store.git");
    spawnSync("git", ["init", "-q", "--bare", remote]);
    main = join(root, "main");
    mkdirSync(join(main, ".loops"), { recursive: true });
  });
  afterEach(() => {
    for (const k of Object.keys(IDENTITY)) if (!(k in saved)) delete process.env[k];
    rmSync(root, { recursive: true, force: true });
  });

  /** A local `message` send: straight into the target's mailbox. */
  const sendLocal = (text) =>
    createMessage(mailboxDir(main), {
      from: { project: "other", machine: "mac-a", session: "backlog" },
      to: PROJECT,
      text,
    });
  /** A peer's message through the store, then the home's pickup. */
  const sendByStore = (text) => {
    const message = {
      id: `mac-b-${Date.now()}-000001`,
      from: { project: "other", machine: "mac-b", session: "backlog" },
      to: PROJECT,
      text,
      sentAt: new Date().toISOString(),
    };
    store("peer").write(FILE, (t) => appendQueue(t, message, FILE), `message to ${PROJECT}`, { log: quiet });
    return pickup({ main, store: store("home"), project: PROJECT, out: quiet, env: ENV });
  };

  /**
   * The loop as the CLI runs it: each tick sets `seen` from the mailbox, and the
   * sleep's `woken` is newMail against it. AT[k] runs after the k-th sleep call of
   * the run (numbered from 1). Returns each gap's sleep count and the ids each tick saw.
   */
  async function run(/** @type {Record<number, () => void>} */ at, ticks) {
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
        at[++sleeps]?.();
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

  it("a message picked up from the store wakes the loop once", async () => {
    const { gaps, saw } = await run(
      {
        2: () => {
          const r = sendByStore("from the phone");
          expect(r.delivered.map((m) => m.id)).toEqual(["m1"]);
        },
      },
      3,
    );
    expect(gaps).toEqual([2, 60, 60]);
    expect(saw).toEqual([[], ["m1"], ["m1"]]);
  });

  it("a message the last tick saw doesn't wake it; a delivered one isn't news; a second one is", async () => {
    sendLocal("waiting since before the start");
    const { gaps, saw } = await run(
      {
        5: () => markDelivered(mailboxDir(main), ["m1"]),
        70: () => sendLocal("another"),
      },
      3,
    );
    // The first tick saw m1; its delivery mid-sleep wakes nothing; m2 wakes the second gap.
    expect(gaps).toEqual([60, 10, 60]);
    expect(saw).toEqual([["m1"], [], ["m2"]]);
  });

  it("an unreadable mailbox reads as nothing new", async () => {
    // A file where the mailbox folder should be: listing it fails.
    rmSync(join(main, ".loops"), { recursive: true });
    spawnSync("sh", ["-c", `printf x > "${join(main, ".loops")}"`]);
    expect(undeliveredIds(main, ENV)).toBeNull();
    const { gaps } = await run({}, 1);
    expect(gaps).toEqual([60]);
  });
});
