// The outbox's 7-day expiry with the hub's answer in hand (loops/messaging/outbox.ts drain, RISA-2479):
// a stale unstamped entry an answering hub doesn't hold may have been taken and deleted after a
// lost sync ack, so its notice says unconfirmed; with the hub down it says dropped, unsent. The
// hub here is a function answering `messages.sync`; the sample checkout is fictional.
import { existsSync, mkdirSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { HubDown } from "../store/hub-db.ts";
import { RISA_SENDER, listMessages, sessionMailbox } from "./messages.ts";
import { EXPIRY, KEEP_MS, drain, entries, put, putNew } from "./outbox.ts";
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

it("a message sent again keeps the entry that waits, but not a torn file under its name (RISA-5970)", () => {
  const dir = testTempDir("outbox-again-");
  const entry = (/** @type {string} */ lead) => ({
    id: "c1",
    to: "bakery",
    sentAt: "2027-01-15T12:00:00Z",
    lead,
  });
  writeFileSync(join(dir, "c1.json"), "{ torn");
  putNew(entry("r1"), { dir });
  putNew(entry("r2"), { dir });
  expect(entries({ dir })).toEqual([entry("r1")]);
  expect(readdirSync(dir)).toEqual(["c1.json"]);
});
