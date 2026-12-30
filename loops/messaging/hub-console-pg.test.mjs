// Phone chat's mailbox under two callers at once, on a real Postgres: skipped with no RISA_TEST_PG_URL, as
// hub-claims-pg.test.mjs is (a PGlite folder is one connection, so nothing races there).
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { connect } from "../store/hub-db.ts";
import { OPS } from "../store/hub-ops.ts";
import { freshHub } from "../test-support/test-hub.ts";
import { appendAsk, envelope, switchedProject, takeAsk } from "./console-fixture.ts";

const SERVER = process.env.RISA_TEST_PG_URL ?? "";
const ROUNDS = 10;

describe.skipIf(!SERVER)("two callers of the console's mailbox", () => {
  /** @type {any} */
  let a;
  /** @type {any} */
  let b;
  /** @type {any} */
  let c;
  /** @type {() => Promise<void>} */
  let drop = async () => {};
  beforeAll(async () => {
    const hub = await freshHub("", SERVER);
    drop = hub.drop;
    [a, b, c] = await Promise.all([connect(hub.url), connect(hub.url), connect(hub.url)]);
  });
  afterAll(async () => {
    await Promise.all([a?.end(), b?.end(), c?.end()]);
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
        OPS["console.send"](c, racing),
      ]);
      const got = new Set(taken.messages.map((/** @type {any} */ m) => m.id));
      for (const e of [sent, racing])
        expect((await OPS["console.lookup"](a, e)).state).toBe(got.has(e.id) ? "claimed" : "refused");
    }
  });

  /** WORK done in a transaction of b's that has read the switch and is still open as a's switch, ON or to off, comes: its answer. */
  async function switchDuring(
    /** @type {string} */ project,
    /** @type {(t: any) => Promise<unknown>} */ work,
    { on = false } = {},
  ) {
    const [{ pid }] = await a.query("select pg_backend_pid() as pid");
    /** @type {Promise<any>} */
    let switching = Promise.resolve();
    await b.tx(async (/** @type {any} */ t) => {
      // As every release reads it, with no lock of its own.
      await t.query("select 1 from console_projects where project = $1", [project]);
      switching = OPS["console.switch"](a, { project, on });
      switching.catch(() => {});
      const waits = "select pg_backend_pid() = any(pg_blocking_pids($1::int)) as yes";
      const waiting = expect
        .poll(async () => (await t.query(waits, [pid]))[0].yes, { timeout: 8_000 })
        .toBe(true);
      // One that failed, or didn't wait, says so itself.
      await Promise.race([waiting, switching.then((r) => expect(r).toBe("still waiting"))]);
      await work({ ...b, query: t.query.bind(t), tx: (/** @type {any} */ f) => f(t) });
    });
    return switching;
  }

  it("a switch to on that waited counts from when it has the table, not from before (RISA-6080)", async () => {
    const project = await switchedProject(a);
    await OPS["console.switch"](a, { project, on: false });
    let said = 0;
    const work = async (/** @type {any} */ t) => {
      const [{ now }] = await t.query("select clock_timestamp() as now");
      said = new Date(now).getTime();
    };
    expect(await switchDuring(project, work, { on: true })).toEqual({ changed: true, ended: 0 });
    const { since } = await OPS["console.switched"](a, { project });
    expect(Date.parse(since)).toBeGreaterThanOrEqual(said);
  });

  it("a switch to off waits for a send that found the project on, and ends its message", async () => {
    const project = await switchedProject(a);
    const e = envelope({ project });
    expect(await switchDuring(project, (t) => OPS["console.send"](t, e))).toEqual({
      changed: true,
      ended: 1,
    });
    expect((await OPS["console.lookup"](a, e)).state).toBe("refused");
  });

  it("a switch to off waits for an append that found the project on, and its conversation isn't caught up after", async () => {
    const project = await switchedProject(a);
    const ask = appendAsk(project, { to: 10, end: true });
    await switchDuring(project, (t) => OPS["run_turns.append"](t, ask));
    const { [ask.conversation]: log } = await OPS["run_turns.positions"](a, {
      conversations: [ask.conversation],
    });
    expect(log).toMatchObject({ position: 10, caughtUp: false });
  });

  it("a turn from before the switch on, stored as the conversation's end is told: it isn't caught up, whichever is first", async () => {
    for (let i = 0; i < ROUNDS; i++) {
      const project = await switchedProject(a);
      const ask = appendAsk(project, { to: 10, end: true, closedAt: new Date().toISOString(), remade: true });
      const at = new Date(Date.now() - 60_000).toISOString();
      const turn = {
        project,
        session: "scout",
        run: ask.conversation,
        n: 0,
        role: "assistant",
        text: "hot",
        at,
      };
      await Promise.all([
        OPS["run_turns.append"](a, ask),
        OPS["turns.append"](b, { machine: "galley", turns: [turn] }),
      ]);
      const read = await OPS["run_turns.positions"](a, { conversations: [ask.conversation] });
      expect(read[ask.conversation]).toMatchObject({ position: 10, caughtUp: false, closed: true });
    }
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
