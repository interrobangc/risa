// The courier's own process, stopped and killed in a take, on a real Postgres (one freshHub for the file), and the
// longest request its socket takes.
import { existsSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { png } from "../messaging/console-fixture.ts";
import { askCourier } from "../messaging/door.ts";
import { MAX_CONSOLE_TEXT } from "../messaging/hub-console.ts";
import { MAX_PICTURE_BYTES } from "../messaging/hub-pictures.ts";
import * as chat from "../sessions/chat-run.ts";
import { connect } from "../store/hub-db.ts";
import { OPS } from "../store/hub-ops.ts";
import { db, hub, machine, soon, stateOf, useCourierHub } from "../test-support/courier-fixture.ts";

useCourierHub();

it("takes a request with four pictures of the largest size at its socket, and cuts off a longer line", async () => {
  const m = await machine();
  await m.start();
  const largest = [1, 2, 3, 4].map((n) => png(`loaf ${n}`, MAX_PICTURE_BYTES));
  const id = await m.sendPictures(largest, { text: "\u0001".repeat(MAX_CONSOLE_TEXT) });
  const kept = "select octet_length(data) as size from console_pictures where message = $1";
  expect(await db.query(kept, [id])).toEqual(Array(4).fill({ size: MAX_PICTURE_BYTES }));
  // A good request but for its length, in bytes: its characters alone are under the limit.
  const long = { ask: "lookup", id, more: "é".repeat(6.5 * 1024 * 1024) };
  await expect(askCourier(/** @type {any} */ (long), { timeoutMs: 20_000, env: m.env })).rejects.toThrow();
  expect((await askCourier({ ask: "lookup", id }, { timeoutMs: 20_000, env: m.env })).state).toBe("queued");
});

describe.runIf(process.env.RISA_TEST_PG_URL)("risa courier project", () => {
  it("switches one project on and off and says whether that changed anything; a name nobody knows stays off", async () => {
    const m = await machine({ on: false });
    const run = async (/** @type {string[]} */ ...args) => {
      const p = m.spawnCourier([join(import.meta.dirname, "courier.ts"), "project", ...args]);
      return { code: await p.code, out: p.out() };
    };
    const isOn = async (project = m.project) =>
      (await OPS["console.switched"](db, { project })).since !== null;
    expect(await run(m.project, "on")).toMatchObject({
      code: 0,
      out: expect.stringContaining("switched on"),
    });
    expect(await isOn()).toBe(true);
    expect((await run(m.project, "on")).out).toContain("nothing changed");
    const id = await m.send();
    expect((await run(m.project, "status")).out).toContain("1 message waiting");
    const off = await run(m.project, "off");
    expect(off).toMatchObject({ code: 0, out: expect.stringContaining("1 message nobody had picked up") });
    expect([await isOn(), (await stateOf(id)).state]).toEqual([false, "refused"]);
    const typo = `${m.project}-typo`;
    expect((await run(typo, "on")).code).toBe(1);
    expect(await isOn(typo)).toBe(false);
    // Known by another machine's config alone, and on already.
    const elsewhere = `${m.project}-elsewhere`;
    await OPS["console.switch"](db, { project: elsewhere });
    expect(await run(elsewhere, "on")).toMatchObject({
      code: 0,
      out: expect.stringContaining("was on already"),
    });
    expect((await run(m.project, "sideways")).code).toBe(2);
  });
});

describe.runIf(process.env.RISA_TEST_PG_URL)("the process", () => {
  it("stopped during a take settles it first and exits 0; a second one leaves the first alone", async () => {
    const m = await machine();
    const scout = await m.session();
    const first = m.spawnCourier();
    await soon(first.out).toContain("serving");
    const second = m.spawnCourier();
    expect(await second.code).toBe(0);
    expect(second.out()).toContain("another courier runs");
    const id = await m.send();
    /** @type {() => void} */
    let release = () => {};
    const released = new Promise((done) => (release = () => done(null)));
    const other = await connect(hub.url);
    /** @type {Promise<void>} */
    let held = Promise.resolve();
    const holder = await new Promise((locked) => {
      held = other.tx(async (t) => {
        const [{ pid }] = await t.query(
          "select pg_backend_pid() as pid from console_mail where id = $1 for update",
          [id],
        );
        locked(pid);
        await released;
      });
    });
    const took = scout.take();
    // This message's own lock, whatever else waits on the server.
    await soon(async () =>
      Number(
        (
          await db.query(
            "select count(*) as n from pg_stat_activity where $1::int = any(pg_blocking_pids(pid))",
            [holder],
          )
        )[0].n,
      ),
    ).toBeGreaterThan(0);
    first.child.kill("SIGTERM");
    release();
    await held;
    await other.end();
    expect(await took).toEqual(["is the oven hot?"]);
    expect(await first.code).toBe(0);
    expect(first.out()).toContain("stopped");
    expect(existsSync(join(m.home, ".risa", "courier.lock"))).toBe(false);
  });

  /** A courier that kills itself at WHEN in its first take: `before` the hub's call, once `committed`, once `settled`. */
  const DYING = `
    const [when, ...modules] = process.argv.slice(1);
    const [{ runCourier }, { courierFacts }, { OPS }] = await Promise.all(modules.map((m) => import(m)));
    const die = (now) => now === when && process.kill(process.pid, "SIGKILL");
    const log = (line) => console.log(line);
    const facts = courierFacts({ log });
    await runCourier({ ...facts, settleTake: async (t, ids) => { await facts.settleTake(t, ids); die("settled"); } }, {
      signal: new AbortController().signal,
      log,
      call: async (db, op, args) => {
        if (op !== "console.take") return OPS[op](db, args);
        die("before");
        const answer = await OPS[op](db, args);
        die("committed");
        return answer;
      },
    });`;

  it.each(/** @type {const} */ (["before", "committed", "settled", "answered"]))(
    "killed in a take (%s) leaves the message queued or told as unanswered, never given twice, and a new one goes on",
    async (when) => {
      const m = await machine();
      const scout = await m.session();
      const modules = ["../messaging/courier.ts", "./courier-facts.ts", "../store/hub-ops.ts"];
      const first = m.spawnCourier([
        "--input-type=module",
        "-e",
        DYING,
        when,
        ...modules.map((f) => new URL(f, import.meta.url).href),
      ]);
      await soon(first.out).toContain("serving");
      const id = await m.send();
      const token = `cut-off-${m.name}`;
      expect(chat.beginTake(scout.run, token)).toBe("ok");
      const { sessions: folder, name, launch } = scout.run;
      const conversation = String(scout.file().conversation);
      const ask = { ask: "take", folder, name, launch, conversation, token, room: 9_000 };
      const got = await askCourier(ask, { timeoutMs: 20_000, env: m.env }).catch(() => null);
      if (when === "answered") {
        expect(got).toMatchObject({ messages: [{ text: "is the oven hot?" }] });
        first.child.kill("SIGKILL");
      } else expect(got).toBeNull();
      await first.code;
      const settled = when === "settled" || when === "answered";
      expect((await stateOf(id)).state).toBe(when === "before" ? "queued" : "claimed");
      expect(scout.file().claimed).toMatchObject(settled ? [{ id, token }] : []);
      expect(Object.keys(scout.file().takes)).toEqual(settled ? [] : [token]);
      // A minute on.
      scout.age(61_000);
      const next = m.spawnCourier();
      if (when !== "before") await soon(async () => (await stateOf(id)).unansweredAt).toBeTruthy();
      await soon(() => [scout.file().takes, scout.file().claimed, scout.file().left]).toEqual([{}, [], []]);
      await m.send("later");
      await soon(scout.flag).toBe(true);
      expect(await scout.take()).toEqual(when === "before" ? ["is the oven hot?", "later"] : ["later"]);
      next.child.kill("SIGTERM");
      expect(await next.code).toBe(0);
    },
  );
});
