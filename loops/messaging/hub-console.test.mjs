// Phone chat's mailbox on the hub (hub-console.ts), one caller at a time, on one freshHub for the file; the
// races are hub-console-pg.test.mjs's. Each test has a project of its own.
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { HubOld, connect } from "../store/hub-db.ts";
import { OPS } from "../store/hub-ops.ts";
import { freshHub } from "../test-support/test-hub.ts";
import { removeTemp, tempDir } from "../test-support/test-temp.mjs";
import { envelope, switchedProject, takeAsk } from "./console-fixture.ts";
import { MAX_CONSOLE_TEXT, consoleSchema } from "./hub-console.ts";

/** @type {any} */
let db;
/** @type {{ url: string, drop: () => Promise<void> }} */
let hub;
/** @type {string} */
let dir;
beforeAll(async () => {
  dir = tempDir("hub-console");
  hub = await freshHub(join(dir, "hub"));
  db = await connect(hub.url);
});
afterAll(async () => {
  await db?.end();
  await hub?.drop();
  removeTemp(dir);
});

const HOUR = 60 * 60_000;
const at = (/** @type {number} */ ms) => new Date(Date.now() + ms).toISOString();
const call = (/** @type {string} */ op, /** @type {any} */ args) => OPS[op](db, args);
const state = async (/** @type {string} */ id) => (await call("console.lookup", { id })).state;
/** Rows sent AGO ms before now. */
const age = (/** @type {string} */ id, /** @type {number} */ ago) =>
  db.query("update console_mail set sent_at = $2 where id = $1", [id, at(-ago)]);
/** MACHINE's beat with runs of PROJECT's scout. */
const beat = (/** @type {string} */ machine, /** @type {string} */ project, /** @type {any[]} */ ...runs) =>
  call("courier.beat", {
    machine,
    runs: runs.map((r) => ({ project, name: "scout", program: "Codex", chat: false, mayTake: true, ...r })),
  });

describe("console.send, cancel and lookup", () => {
  it("answers a repeat with the row it made, and another message under the id with a conflict", async () => {
    const project = await switchedProject(db);
    const e = envelope({ project });
    expect(await call("console.send", e)).toMatchObject({ state: "queued", id: e.id, to: "scout" });
    await call("console.take", takeAsk(project));
    expect(await call("console.send", e)).toMatchObject({ state: "claimed", machine: "galley" });
    const other = envelope({ project, id: e.id, text: "is the oven off?" });
    expect((await call("console.send", other)).state).toBe("conflict");
  });

  it("makes no row for a time over 24 hours old or 5 minutes ahead, and still tells of one that is there", async () => {
    const project = await switchedProject(db);
    for (const sentAt of [at(-24 * HOUR - 60_000), at(6 * 60_000)]) {
      const e = envelope({ project, sentAt });
      expect((await call("console.send", e)).state).toBe("unknown");
      expect((await call("console.cancel", e)).state).toBe("unknown");
      expect(await state(e.id)).toBe("none");
    }
    const e = envelope({ project, sentAt: at(4 * 60_000) });
    expect((await call("console.send", e)).state).toBe("queued");
  });

  it("refuses, in a row that says why, a project not switched on and a text no take could hold", async () => {
    const e = envelope({ project: "never-switched" });
    expect(await call("console.send", e)).toMatchObject({ state: "refused", reason: expect.any(String) });
    expect(await state(e.id)).toBe("refused");
    const project = await switchedProject(db);
    const long = (/** @type {number} */ n) =>
      call("console.send", envelope({ project, text: "x".repeat(n) }));
    expect((await long(MAX_CONSOLE_TEXT + 1)).state).toBe("refused");
    expect((await long(MAX_CONSOLE_TEXT)).state).toBe("queued");
  });

  it("cancels a queued message, one whose send comes later, and never a claimed one", async () => {
    const project = await switchedProject(db);
    const [queued, late, claimed] = [envelope({ project }), envelope({ project }), envelope({ project })];
    await call("console.send", queued);
    expect((await call("console.cancel", queued)).state).toBe("cancelled");
    expect((await call("console.cancel", late)).state).toBe("cancelled");
    expect((await call("console.send", late)).state).toBe("cancelled");
    await call("console.send", claimed);
    const got = await call("console.take", takeAsk(project));
    expect(got.messages.map((/** @type {any} */ m) => m.id)).toEqual([claimed.id]);
    expect((await call("console.cancel", claimed)).state).toBe("claimed");
    expect((await call("console.cancel", { ...claimed, project: "mill" })).state).toBe("conflict");
  });

  it("refuses at once a name with only runs that take no chat, among those that may take", async () => {
    const project = await switchedProject(db);
    const send = async () => await call("console.send", envelope({ project }));
    await beat("pantry", project, {}, { mayTake: false, chat: true });
    expect(await send()).toMatchObject({ state: "refused", reason: "Codex agents can't take chat yet" });
    await beat("cellar", project, { chat: true });
    expect((await send()).state).toBe("queued");
    await beat("cellar", project);
    await beat("pantry", project, {});
    await db.query("update couriers set beat_at = now() - interval '2 minutes' where machine = 'pantry'");
    expect((await send()).state).toBe("queued");
  });
});

describe("console.switch", () => {
  it("off refuses what waits and all sent after, leaves a claimed message, and on again takes new ones", async () => {
    const project = await switchedProject(db);
    const other = await switchedProject(db);
    const [claimed, waiting, theirs] = [
      envelope({ project }),
      envelope({ project }),
      envelope({ project: other }),
    ];
    await call("console.send", claimed);
    const ask = takeAsk(project);
    await call("console.take", ask);
    await call("console.send", waiting);
    await call("console.send", theirs);
    expect(await call("console.switched", { project })).toEqual({ since: expect.any(String), waiting: 1 });

    expect(await call("console.switch", { project, on: false })).toEqual({ changed: true, ended: 1 });
    expect(await call("console.switched", { project })).toEqual({ since: null, waiting: 0 });
    expect(await call("console.lookup", waiting)).toMatchObject({
      state: "refused",
      reason: expect.stringContaining("switched off"),
      endedAt: expect.any(String),
    });
    expect(await state(theirs.id)).toBe("queued");
    expect((await call("console.send", envelope({ project }))).state).toBe("refused");
    expect(await call("console.seen", { id: claimed.id, token: ask.token })).toBe(true);
    expect(await state(claimed.id)).toBe("claimed");
    expect(await call("console.switch", { project, on: false })).toEqual({ changed: false, ended: 0 });

    expect(await call("console.switch", { project })).toEqual({ changed: true, ended: 0 });
    expect(await call("console.switch", { project, on: true })).toEqual({ changed: false, ended: 0 });
    // Sent again under its own id it stays ended: the phone sends it anew.
    expect((await call("console.send", waiting)).state).toBe("refused");
    expect((await call("console.send", envelope({ project }))).state).toBe("queued");
  });

  it("tells the couriers, and takes no ON that is neither true nor false", async () => {
    const project = await switchedProject(db);
    /** @type {string[]} */
    const heard = [];
    const stop = await db.listen("console", (/** @type {string} */ p) => heard.push(p));
    await call("console.switch", { project, on: false });
    await expect.poll(() => heard).toContain(project);
    await stop?.();
    await expect(call("console.switch", { project, on: "off" })).rejects.toThrow("neither true nor false");
    await expect(call("console.switch", { project, on: null })).rejects.toThrow("neither true nor false");
  });
});

describe("console.take", () => {
  it("gives the oldest messages that fit whole, as they were signed, and leaves the rest queued", async () => {
    const project = await switchedProject(db);
    const mail = ["a", "b", "c"].map((c) => envelope({ project, text: c.repeat(4_000) }));
    for (const e of mail) await call("console.send", e);
    const got = await call("console.take", takeAsk(project));
    expect(got.messages).toEqual(mail.slice(0, 2));
    expect(await state(mail[2].id)).toBe("queued");
    expect((await call("console.take", takeAsk(project))).messages).toEqual([mail[2]]);
    expect((await call("console.take", takeAsk(project))).messages).toEqual([]);
  });

  it("gives a used token its ids and never a text, and claims nothing more under it", async () => {
    const project = await switchedProject(db);
    const [first, second] = [envelope({ project }), envelope({ project })];
    await call("console.send", first);
    const ask = takeAsk(project);
    await call("console.take", ask);
    await call("console.send", second);
    expect(await call("console.take", ask)).toEqual({ messages: [], used: [first.id] });
    expect(await state(second.id)).toBe("queued");
    const tokens = [ask.token, "never-used"];
    const told = { [ask.token]: [first.id], "never-used": [] };
    expect(await call("console.taken", { tokens, machine: "galley" })).toEqual(told);
    expect(await state(second.id)).toBe("queued");
    await call("console.reject", { id: first.id, token: ask.token });
    expect((await call("console.taken", { tokens, machine: "galley" }))[ask.token]).toEqual([]);
  });

  it("gives only the project's own mail for the name, and none over 24 hours old", async () => {
    const [project, other] = [await switchedProject(db), await switchedProject(db)];
    const [theirs, baker, old] = [
      envelope({ project: other }),
      envelope({ project, to: "baker" }),
      envelope({ project }),
    ];
    for (const e of [theirs, baker, old]) await call("console.send", e);
    await age(old.id, 25 * HOUR);
    expect((await call("console.take", takeAsk(project))).messages).toEqual([]);
  });

  it("refuses a conversation another name bound first, mail or none", async () => {
    const project = await switchedProject(db);
    const conversation = `talk-${project}`;
    const scout = { project, name: "scout" };
    expect(await call("console.bind", { ...scout, conversation })).toEqual(scout);
    expect(await call("console.bind", { project, name: "baker", conversation })).toEqual(scout);
    const e = envelope({ project, to: "baker" });
    await call("console.send", e);
    const ask = takeAsk(project, { name: "baker", conversation });
    expect(await call("console.take", ask)).toEqual({ refused: "conversation", owner: scout });
    expect(await state(e.id)).toBe("queued");
  });
});

describe("what becomes of a claimed message", () => {
  it("is seen, unanswered or rejected only by the take that holds it, and each once", async () => {
    const project = await switchedProject(db);
    const [a, b, waiting] = [envelope({ project }), envelope({ project }), envelope({ project })];
    await call("console.send", a);
    await call("console.send", b);
    const { token } = await (async () => {
      const ask = takeAsk(project);
      await call("console.take", ask);
      return ask;
    })();
    await call("console.send", waiting);
    expect(await call("console.seen", { id: a.id, token: "another" })).toBe(false);
    expect(await call("console.seen", { id: a.id, token })).toBe(true);
    expect(await call("console.seen", { id: a.id, token })).toBe(false);
    const ids = [a.id, waiting.id];
    expect(await call("console.unanswered", { ids, machine: "pantry" })).toEqual([]);
    expect(await call("console.unanswered", { ids, machine: "galley" })).toEqual([a.id]);
    const { unansweredAt } = await call("console.lookup", { id: a.id });
    expect(await call("console.unanswered", { ids, machine: "galley" })).toEqual([]);
    expect(await call("console.lookup", { id: a.id })).toMatchObject({ state: "claimed", unansweredAt });
    expect(await call("console.reject", { id: b.id, token: "another" })).toBe(false);
    expect(await call("console.reject", { id: b.id, token })).toBe(true);
    expect(await state(b.id)).toBe("rejected");
    expect(await state(waiting.id)).toBe("queued");
  });

  it("is refused while queued, unless a machine elsewhere has a run that takes chat", async () => {
    const project = await switchedProject(db);
    const e = envelope({ project });
    await call("console.send", e);
    const refuse = () => call("console.refuse", { id: e.id, machine: "galley", reason: "no chat" });
    await beat("attic", project, { chat: true });
    expect(await refuse()).toBe(false);
    // Two machines with only such runs must not wait for each other.
    await beat("attic", project);
    expect(await refuse()).toBe(true);
    expect(await call("console.lookup", { id: e.id })).toMatchObject({ state: "refused", reason: "no chat" });
    expect(await refuse()).toBe(false);
  });

  it("ends unclaimed after 24 hours, and its row goes after 90 days, never to be made again", async () => {
    const project = await switchedProject(db);
    const [old, gone] = [envelope({ project }), envelope({ project })];
    await call("console.send", old);
    await call("console.send", gone);
    expect(
      (await call("console.queued", { projects: [project] })).rows.map((/** @type {any} */ r) => r.id),
    ).toEqual([old.id, gone.id]);
    await age(old.id, 25 * HOUR);
    await age(gone.id, 91 * 24 * HOUR);
    await call("console.expire", null);
    expect([await state(old.id), await state(gone.id)]).toEqual(["expired", "none"]);
    const again = envelope({ project, id: gone.id, sentAt: at(-91 * 24 * HOUR) });
    expect((await call("console.send", again)).state).toBe("unknown");
    expect(await call("console.queued", { projects: [project, "unswitched"] })).toMatchObject({
      on: [project],
      rows: [],
    });
  });
});

it("answers HubOld on a hub below its migration", async () => {
  await db.query("delete from schema_migrations where n >= $1", [consoleSchema()]);
  await expect(call("console.queued", { projects: [] })).rejects.toThrow(HubOld);
});
