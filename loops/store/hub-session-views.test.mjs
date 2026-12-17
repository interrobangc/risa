// RC's session views and their change notices (split from hub-read-views.test.mjs): the
// console_sends and published-tail views read back through the reader, the 022 trigger's
// `console` notice and publishFacts's `sessions` notice, on one freshHub for the file.
// Projects, machines and sessions are fictional.
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { connect } from "./hub-db.ts";
import { OPS } from "./hub-ops.ts";
import { publishFacts } from "../fleet/state-facts.ts";
import { freshHub } from "../test-support/test-hub.ts";
import { removeTemp, tempDir } from "../test-support/test-temp.mjs";

const T0 = "2026-12-01T09:00:00.000Z";
const T1 = "2026-12-01T09:05:00.000Z";
const LONG_AGO = "2020-01-01T00:00:00.000Z";

const iso = (v) => (v == null ? null : new Date(v).toISOString());

describe("the session views and their notices", () => {
  /** @type {any} */
  let db;
  /** @type {{ url: string, drop: () => Promise<void> }} */
  let hub;
  /** @type {string} */
  let folder;
  beforeAll(async () => {
    folder = tempDir("hub-session-views-");
    hub = await freshHub(join(folder, "hub"));
    db = await connect(hub.url);
  });
  afterAll(async () => {
    await db?.end();
    await hub?.drop();
    removeTemp(folder);
  });

  it("console_sends reads a console message filed, shown and done, and no other, through the reader", async () => {
    const signed = { id: "c-7", to: "pantry", sentAt: T0, sig: "ab" };
    const from = { project: "console", machine: "deck", session: "console" };
    const msg = (id, to, extra = {}) => ({ id, from, to, text: `about ${id}`, sentAt: T0, ...extra });
    const via = { via: "console", console: signed };
    await OPS["messages.sync"](db, {
      entries: [
        msg("cs-done", "pantry", via),
        msg("cs-unfiled", "pantry", via),
        msg("cs-session", "pantry", { session: "pantry-baker" }),
        msg("cs-console", "console", via),
      ],
    });
    const box = (id) => ({ id, box: "pantry-baker", verified: true });
    await OPS["mailbox.file"](db, {
      project: "pantry",
      machine: "galley",
      entries: [box("cs-done"), box("cs-session")],
    });
    await OPS["mailbox.file"](db, {
      project: "console",
      machine: "galley",
      entries: [{ id: "cs-console", box: "", verified: true }],
    });
    await OPS["mailbox.shown"](db, {
      project: "pantry",
      machine: "galley",
      box: "pantry-baker",
      entries: [{ num: 1 }],
      who: { session: "pantry-baker", started: T0 },
      now: T0,
    });
    await OPS["mailbox.done"](db, {
      project: "pantry",
      machine: "galley",
      box: "pantry-baker",
      num: 1,
      now: T1,
    });
    const { createReader } = await import("../../types/hub-read.mjs");
    const got = await createReader((text) => db.query(text)).console_sends();
    expect(got.map((r) => r.id)).toEqual(["cs-done"]);
    expect(got[0]).toMatchObject({
      project: "pantry",
      box: "pantry-baker",
      num: 1,
      console_id: "c-7",
      console_to: "pantry",
      console_sent_at: T0,
      text: "about cs-done",
      dropped_at: null,
    });
    expect(iso(got[0].sent_at)).toBe(T0);
    expect(iso(got[0].shown_at)).toBeTruthy();
    expect(iso(got[0].done_at)).toBe(T1);
  });

  it("a published tail reads back through the reader; an expired one does not, and wrong-typed fields read empty", async () => {
    const turns = [
      { role: "user", text: "is the dough proved", at: T0 },
      { role: "assistant", text: "yes, shaping it now", at: T1 },
    ];
    const fact = { project: "bakery", session: "bakery-baker", turns };
    await publishFacts(db, {
      machine: "oven",
      facts: [
        { kind: "tail", key: "bakery/bakery-baker", fact },
        { kind: "tail", key: "bakery/bakery-odd", fact: { project: 7, session: [], turns: "lots" } },
      ],
      ttlSec: 3600,
    });
    await db.query(
      `insert into machine_facts (machine, kind, key, fact, seen_at, expires_at)
       values ('attic', 'tail', 'bakery/bakery-gone', $1::text::jsonb, $2, $2)`,
      [JSON.stringify(fact), LONG_AGO],
    );
    const { createReader } = await import("../../types/hub-read.mjs");
    const got = await createReader((text) => db.query(text)).session_tails();
    expect(got.map((r) => ({ ...r, seen_at: undefined }))).toEqual([
      { machine: "oven", key: "bakery/bakery-baker", project: "bakery", session: "bakery-baker", turns },
      { machine: "oven", key: "bakery/bakery-odd", project: null, session: null, turns: [] },
    ]);
  });

  /** Listen on CHANNEL; the payloads heard so far, and the stop. */
  const hear = async (channel) => {
    /** @type {string[]} */
    const heard = [];
    let ready;
    const up = new Promise((r) => (ready = r));
    const stop = await db.listen(
      channel,
      (p) => heard.push(p),
      () => ready(),
    );
    await up;
    return { heard, stop };
  };
  const settle = () => new Promise((r) => setTimeout(r, 300));

  it("the console notice names the project when a console send's taken, shown, read or dropped time changes, and only then", async () => {
    const from = { project: "console", machine: "deck", session: "console" };
    const via = { via: "console", console: { id: "c-n", to: "larder", sentAt: T0, sig: "ab" } };
    const msg = (id, to, extra = {}) => ({ id, from, to, text: `about ${id}`, sentAt: T0, ...extra });
    await OPS["messages.sync"](db, {
      entries: [
        msg("nt-send", "larder", via),
        msg("nt-plain", "larder"),
        msg("nt-to-console", "console", via),
      ],
    });
    const { heard, stop } = await hear("console");
    try {
      const set = (id, sql) => db.query(`update messages set ${sql} where id = $1`, [id]);
      for (const col of ["taken_at", "shown_at", "read_at", "dropped_at"]) {
        heard.length = 0;
        await set("nt-send", `${col} = '${T1}'`);
        await settle();
        expect(heard, col).toEqual(["larder"]);
      }
      heard.length = 0;
      await set("nt-send", `record = record || '{"extra": 1}'::jsonb`);
      await set(
        "nt-plain",
        `taken_at = '${T1}', shown_at = '${T1}', read_at = '${T1}', dropped_at = '${T1}'`,
      );
      await set("nt-to-console", `taken_at = '${T1}', read_at = '${T1}'`);
      await settle();
      expect(heard).toEqual([]);
    } finally {
      await stop();
    }
  });

  it("the sessions notice names the machine when a presence row is added, changed or removed, and not when the same rows are republished", async () => {
    const presence = (key, n) => ({ kind: "presence", key, fact: { n } });
    const publish = (facts) => publishFacts(db, { machine: "pier", facts, ttlSec: 3600 });
    const { heard, stop } = await hear("sessions");
    try {
      const expectHeard = async (want, label) => {
        await settle();
        expect(heard, label).toEqual(want);
        heard.length = 0;
      };
      await publish([presence("a", 1)]);
      await expectHeard(["pier"], "added");
      await publish([presence("a", 1)]);
      await expectHeard([], "same rows");
      await publish([presence("a", 2)]);
      await expectHeard(["pier"], "changed");
      await publish([{ kind: "tail", key: "x/y", fact: { n: 1 } }, presence("a", 2)]);
      await expectHeard([], "another kind");
      await publish([{ kind: "tail", key: "x/y", fact: { n: 1 } }]);
      await expectHeard(["pier"], "removed");
    } finally {
      await stop();
    }
  });
});
