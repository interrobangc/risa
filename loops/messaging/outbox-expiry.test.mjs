// The outbox's 7-day expiry with the hub's answer in hand (loops/messaging/outbox.ts drain, RISA-2479):
// a stale unstamped entry an answering hub doesn't hold may have been taken and deleted after a
// lost sync ack, so its notice says unconfirmed; with the hub down it says dropped, unsent. The
// hub here is a function answering `messages.sync`; the sample checkout is fictional.
import { existsSync, mkdirSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { HubDown } from "../store/hub-db.ts";
import { RISA_SENDER, listMessages, sessionMailbox } from "./messages.ts";
import { EXPIRY, KEEP_MS, drain, entries, put, putAgain } from "./outbox.ts";
import { testTempDir } from "../test-support/test-temp.mjs";

let n = 0;
const stale = (/** @type {Record<string, any>} */ over = {}) => ({
  id: `alpha-${Date.now()}-${(n++).toString(36).padStart(6, "0")}`,
  from: { project: "sample", machine: "alpha", session: "prd-sample" },
  to: "other",
  session: "coordinator",
  text: "the fictional proofer is fixed",
  sentAt: new Date(Date.now() - KEEP_MS - 60_000).toISOString(),
  ...over,
});

/** An outbox whose sender, sample, has its checkout here; HELD: the ids the hub answers it holds. */
function outbox() {
  const dir = realpathSync(testTempDir("outbox-expiry-"));
  const main = join(dir, "sample");
  mkdirSync(main, { recursive: true });
  const box = join(dir, "outbox");
  /** @type {string[]} */
  const lines = [];
  const answers =
    (/** @type {string[]} */ held = []) =>
    (/** @type {string} */ op) => {
      expect(op).toBe("messages.sync");
      return { taken: [], accepted: [], held };
    };
  const down = () => {
    throw new HubDown("the hub at pglite:nowhere doesn't answer");
  };
  const run = (/** @type {any} */ hub) =>
    drain({ dir: box, stateDir: join(dir, "state"), hub, log: (l) => lines.push(l), checkoutOf: () => main });
  const notices = () => listMessages(sessionMailbox(main, "prd-sample", {}));
  return { main, box, lines, answers, down, run, notices };
}

describe("the outbox's expiry of an entry the hub doesn't hold", () => {
  it("files the unconfirmed notice when the hub answered it doesn't hold it", () => {
    const o = outbox();
    const r = stale();
    put(r, { dir: o.box });
    expect(o.run(o.answers())).toEqual({ sent: true });
    const [notice, ...more] = o.notices();
    expect(more).toEqual([]);
    expect(notice).toMatchObject({ from: { session: RISA_SENDER }, inReplyTo: r.id });
    expect(notice.text).toContain(EXPIRY.unconfirmed);
    expect(notice.text).not.toContain(EXPIRY.dropped);
    expect(entries({ dir: o.box })).toEqual([]);
  });

  it("files the dropped notice for the same entry with the hub down", () => {
    const o = outbox();
    const r = stale();
    put(r, { dir: o.box });
    expect(o.run(o.down)).toEqual({ sent: false, down: true });
    const [notice, ...more] = o.notices();
    expect(more).toEqual([]);
    expect(notice).toMatchObject({ inReplyTo: r.id });
    expect(notice.text).toContain(EXPIRY.dropped);
    expect(notice.text).not.toContain(EXPIRY.unconfirmed);
    expect(entries({ dir: o.box })).toEqual([]);
  });

  it("removes a held entry and a stamped one quietly", () => {
    const o = outbox();
    const held = stale();
    const stamped = stale({ syncedAt: new Date().toISOString() });
    put(held, { dir: o.box });
    put(stamped, { dir: o.box });
    expect(o.run(o.answers([held.id]))).toEqual({ sent: true });
    expect(entries({ dir: o.box })).toEqual([]);
    expect(existsSync(join(o.main, ".loops"))).toBe(false);
    expect(o.lines).toEqual([]);
  });
});

describe("a message sent again while it waits (RISA-5970)", () => {
  const entry = (/** @type {string | undefined} */ lead, text = "the kiln is hot") => ({
    ...{ id: "c1", to: "bakery", sentAt: "2027-01-15T12:00:00Z", text },
    ...(lead ? { lead } : {}),
  });
  /** An outbox holding FILE under the message's name, then the message sent again for r2. */
  const again = (/** @type {string} */ file) => {
    const dir = testTempDir("outbox-again-");
    writeFileSync(join(dir, "c1.json"), file);
    putAgain(entry("r2", "again"), { dir });
    expect(readdirSync(dir)).toEqual(["c1.json"]);
    return entries({ dir });
  };

  it("is the new copy, for the lead the first one named, or for none where that named none", () => {
    expect(again(JSON.stringify(entry("r1")))).toEqual([entry("r1", "again")]);
    expect(again(JSON.stringify(entry(undefined)))).toEqual([entry(undefined, "again")]);
    // A torn file is no entry.
    expect(again("{ torn")).toEqual([entry("r2", "again")]);
  });

  it("with the first copy unread throws, and overwrites nothing", () => {
    const dir = testTempDir("outbox-again-");
    // A folder in its place can't be read, whoever runs this.
    mkdirSync(join(dir, "c1.json"));
    expect(() => putAgain(entry("r2"), { dir })).toThrow(/EISDIR/);
    expect(readdirSync(dir)).toEqual(["c1.json"]);
  });

  it("is sent when the first copy had expired unsent, not dropped with it", async () => {
    const { box, run, synced } = expired();
    putAgain({ ...stale({ id: "old-1" }), sentAt: new Date().toISOString() }, { dir: box });
    await run();
    expect(synced()).toEqual(["old-1"]);
  });
});

/** An outbox holding one entry past its week, and the ids its drain sends. */
function expired() {
  const box = join(testTempDir("outbox-again-"), "outbox");
  put(stale({ id: "old-1" }), { dir: box });
  /** @type {string[]} */ const ids = [];
  const hub = (/** @type {string} */ _op, /** @type {any} */ args) => {
    ids.push(...(args.entries ?? []).map((/** @type {any} */ e) => e.id));
    return { accepted: ids, taken: [], held: [] };
  };
  return { box, synced: () => ids, run: async () => drain({ dir: box, hub, log: () => {} }) };
}
