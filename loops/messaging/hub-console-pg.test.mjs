// Phone chat's mailbox under two callers at once, on a real Postgres: skipped with no RISA_TEST_PG_URL, as
// hub-claims-pg.test.mjs is (a PGlite folder is one connection, so nothing races there).
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { connect } from "../store/hub-db.ts";
import { OPS } from "../store/hub-ops.ts";
import { freshHub } from "../test-support/test-hub.ts";
import { envelope, switchedProject, takeAsk } from "./console-fixture.ts";

const SERVER = process.env.RISA_TEST_PG_URL ?? "";
const ROUNDS = 10;

describe.skipIf(!SERVER)("two callers of the console's mailbox", () => {
  /** @type {any} */
  let a;
  /** @type {any} */
  let b;
  /** @type {() => Promise<void>} */
  let drop = async () => {};
  beforeAll(async () => {
    const hub = await freshHub("", SERVER);
    drop = hub.drop;
    [a, b] = await Promise.all([connect(hub.url), connect(hub.url)]);
  });
  afterAll(async () => {
    await Promise.all([a?.end(), b?.end()]);
    await drop();
  });

  it("two takes: one gets the text, the other nothing", async () => {
    for (let i = 0; i < ROUNDS; i++) {
      const project = await switchedProject(a);
      const e = envelope({ project });
      await OPS["console.send"](a, e);
      const got = await Promise.all([
        OPS["console.take"](a, takeAsk(project)),
        OPS["console.take"](b, takeAsk(project, { machine: "pantry" })),
      ]);
      expect(got.flatMap((g) => g.messages)).toEqual([e]);
    }
  });

  it("one token asked twice at once claims once", async () => {
    for (let i = 0; i < ROUNDS; i++) {
      const project = await switchedProject(a);
      const [e, more] = [envelope({ project }), envelope({ project })];
      await OPS["console.send"](a, e);
      await OPS["console.send"](a, more);
      const ask = takeAsk(project, { room: 60 });
      const got = await Promise.all([OPS["console.take"](a, ask), OPS["console.take"](b, ask)]);
      expect(got.flatMap((g) => g.messages)).toEqual([e]);
      expect((await OPS["console.queued"](a, { projects: [project] })).rows).toHaveLength(1);
    }
  });

  it("two sends of one message: one row, and both are told it is queued", async () => {
    for (let i = 0; i < ROUNDS; i++) {
      const project = await switchedProject(a);
      const e = envelope({ project });
      const told = await Promise.all([OPS["console.send"](a, e), OPS["console.send"](b, e)]);
      expect(told.map((t) => t.state)).toEqual(["queued", "queued"]);
      expect((await OPS["console.queued"](a, { projects: [project] })).rows).toHaveLength(1);
    }
  });

  it("a cancel against a take, and against the send itself: one winner, and both are told the truth", async () => {
    for (let i = 0; i < ROUNDS; i++) {
      const project = await switchedProject(a);
      const [e, unsent] = [envelope({ project }), envelope({ project })];
      await OPS["console.send"](a, e);
      const [cancelled, taken] = await Promise.all([
        OPS["console.cancel"](a, e),
        OPS["console.take"](b, takeAsk(project)),
      ]);
      expect(cancelled.state).toBe(taken.messages.length ? "claimed" : "cancelled");
      const [ended] = await Promise.all([OPS["console.cancel"](a, unsent), OPS["console.send"](b, unsent)]);
      expect(ended.state).toBe("cancelled");
      expect((await OPS["console.lookup"](a, unsent)).state).toBe("cancelled");
    }
  });

  it("a switch to off against a send and a take: no message is left waiting", async () => {
    for (let i = 0; i < ROUNDS; i++) {
      const project = await switchedProject(a);
      const [sent, racing] = [envelope({ project }), envelope({ project })];
      await OPS["console.send"](a, sent);
      const [, taken] = await Promise.all([
        OPS["console.switch"](a, { project, on: false }),
        OPS["console.take"](b, takeAsk(project)),
        OPS["console.send"](b, racing),
      ]);
      const got = new Set(taken.messages.map((/** @type {any} */ m) => m.id));
      for (const e of [sent, racing])
        expect((await OPS["console.lookup"](a, e)).state).toBe(got.has(e.id) ? "claimed" : "refused");
    }
  });

  it("a send that found the project on is ended by the switch to off that waits for it", async () => {
    const project = await switchedProject(a);
    const e = envelope({ project });
    let off = Promise.resolve(/** @type {any} */ (null));
    await b.tx(async (/** @type {any} */ t) => {
      // The send's own transaction, held open once it has written its row.
      await OPS["console.send"]({ query: t.query.bind(t), tx: (/** @type {any} */ f) => f(t) }, e);
      off = OPS["console.switch"](a, { project, on: false });
      await expect
        .poll(async () => (await t.query("select 1 from pg_locks where not granted")).length)
        .toBeGreaterThan(0);
    });
    expect(await off).toEqual({ changed: true, ended: 1 });
    expect((await OPS["console.lookup"](a, e)).state).toBe("refused");
  });

  it("two names binding one conversation: one owner, told to both", async () => {
    for (let i = 0; i < ROUNDS; i++) {
      const conversation = `raced-${i}`;
      const [x, y] = await Promise.all([
        OPS["console.bind"](a, { project: "bakery", name: "scout", conversation }),
        OPS["console.bind"](b, { project: "bakery", name: "baker", conversation }),
      ]);
      expect(x).toEqual(y);
    }
  });
});
