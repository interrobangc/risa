// The agents' conversations on the hub (hub-run-turns.ts), one writer at a time, on one freshHub for the file; the
// race is hub-run-turns-pg.test.mjs's. Each test has a project of its own.
import { copyFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { HubOld, MIGRATIONS_DIR, connect, migrate, migrationFiles } from "../store/hub-db.ts";
import { OPS } from "../store/hub-ops.ts";
import { freshHub } from "../test-support/test-hub.ts";
import { removeTemp, tempDir, testTempDir } from "../test-support/test-temp.mjs";
import { appendAsk, envelope, said, switchedProject, takeAsk } from "./console-fixture.ts";
import { runTurnsSchema } from "./hub-run-turns.ts";

/** @type {any} */
let db;
/** @type {{ url: string, drop: () => Promise<void> }} */
let hub;
/** @type {string} */
let dir;
beforeAll(async () => {
  dir = tempDir("hub-run-turns");
  hub = await freshHub(join(dir, "hub"));
  db = await connect(hub.url);
});
afterAll(async () => {
  await db?.end();
  await hub?.drop();
  removeTemp(dir);
});

const DAY = 24 * 60 * 60_000;
const ago = (/** @type {number} */ ms) => new Date(Date.now() - ms).toISOString();
const call = (/** @type {string} */ op, /** @type {any} */ args) => OPS[op](db, args);
const append = (/** @type {any} */ ask) => call("run_turns.append", ask);
const turnsOf = (/** @type {string} */ project) =>
  db.query("select * from run_turns where project = $1 order by seq", [project]);
const logOf = async (/** @type {string} */ conversation) =>
  (await db.query("select * from run_logs where conversation = $1", [conversation]))[0];

describe("run_turns.append", () => {
  it("made twice stores once, and a writer at a wrong place stores nothing and learns the place", async () => {
    const project = await switchedProject(db);
    const ask = appendAsk(project, { to: 40, entries: [said("e1", "hot"), said("e2", "very")] });
    expect(await append(ask)).toEqual({ position: 40, added: 2 });
    expect(await append(ask)).toEqual({ position: 40 });
    expect(await append({ ...ask, from: 90, to: 99, entries: [said("e3", "lost?")] })).toEqual({
      position: 40,
    });
    expect((await turnsOf(project)).map((/** @type {any} */ r) => r.text)).toEqual(["hot", "very"]);
    expect(await call("run_turns.positions", { conversations: [ask.conversation, "unheard-of"] })).toEqual({
      [ask.conversation]: {
        position: 40,
        run: ask.run,
        caughtUp: false,
        closed: false,
        owner: { project, name: ask.name },
      },
    });
  });

  it("adds nothing for a fork's copied entries, and a row for another text under the same entry and block", async () => {
    const project = await switchedProject(db);
    const entries = [said("e1", "hot"), said("e2", "very")];
    await append(appendAsk(project, { to: 40, entries }));
    const fork = `fork-of-${project}`;
    const forked = appendAsk(project, {
      conversation: fork,
      to: 60,
      entries: [...entries, said("e3", "no")],
    });
    expect(await append(forked)).toEqual({ position: 60, added: 1 });
    const other = { ...said("e1", "cold"), block: 0 };
    expect(await append({ ...forked, from: 60, to: 70, entries: [other] })).toMatchObject({ added: 1 });
    const long = "x".repeat(70_000);
    const two = [said("long", `${long}a`), said("long", `${long}b`)];
    expect(await append({ ...forked, from: 70, to: 80, entries: two })).toMatchObject({ added: 2 });
  });

  it("reads a file that shrank from its start again, adding only what is new", async () => {
    const project = await switchedProject(db);
    await append(appendAsk(project, { to: 40, entries: [said("e1", "hot")] }));
    const again = appendAsk(project, { from: 40, to: 20, entries: [said("e1", "hot"), said("e2", "new")] });
    expect(await append(again)).toEqual({ position: 20, added: 1 });
  });

  it("refuses another name's conversation with its owner, by a take's binding too", async () => {
    const project = await switchedProject(db);
    const ask = appendAsk(project, { to: 10, entries: [said("e1", "hot")] });
    await call("console.bind", { project, name: "baker", conversation: ask.conversation });
    expect(await append(ask)).toEqual({ refused: "conversation", owner: { project, name: "baker" } });
    expect([await turnsOf(project), await logOf(ask.conversation)]).toEqual([[], undefined]);
  });

  it("stores no turn over 30 days old, and drops one that ages out", async () => {
    const project = await switchedProject(db);
    const old = { ...said("old", "last month"), at: ago(31 * DAY) };
    const near = { ...said("near", "this month"), at: ago(29 * DAY) };
    const ask = appendAsk(project, { to: 10, entries: [old, near, said("untimed", "when?", null)] });
    expect(await append(ask)).toMatchObject({ added: 2 });
    await db.query("update run_turns set at = at - interval '2 days' where project = $1", [project]);
    await append({ ...ask, from: 10, to: 20, entries: [] });
    expect((await turnsOf(project)).map((/** @type {any} */ r) => r.entry)).toEqual(["untimed"]);
  });
});

describe("a phone message in the conversation", () => {
  it("is seen once, by the token that claimed it alone, and its text is in no row", async () => {
    const project = await switchedProject(db);
    const [taken, waiting] = [envelope({ project }), envelope({ project, text: "is it still hot?" })];
    await call("console.send", taken);
    const ask = takeAsk(project);
    await call("console.take", ask);
    await call("console.send", waiting);
    const seenAt = async (/** @type {any} */ e) => (await call("console.lookup", { id: e.id })).seenAt;
    const mail = (/** @type {string} */ token) => ({
      ...said(`mail-${token}`, `${taken.id},${waiting.id}`),
      role: "mail",
      token,
    });
    const log = appendAsk(project, { conversation: ask.conversation });
    await append({ ...log, from: 0, to: 10, entries: [mail("a-guess")] });
    expect([await seenAt(taken), await seenAt(waiting)]).toEqual([null, null]);
    await append({ ...log, from: 10, to: 20, entries: [mail(ask.token)] });
    const first = await seenAt(taken);
    expect([first, await seenAt(waiting)]).toEqual([expect.any(String), null]);
    await append({ ...log, from: 20, to: 30, entries: [{ ...mail(ask.token), entry: "again" }] });
    expect(await seenAt(taken)).toBe(first);
    expect(JSON.stringify(await turnsOf(project))).not.toContain("oven");
  });
});

describe("which table serves a conversation", () => {
  // As types/hub-read.d.mts says it for a console.
  const storeOf = async (/** @type {string} */ conversation) =>
    (
      await db.query(
        `select l.caught_up_at is not null and not (l.closed_at is not null and exists (
           select 1 from fleet_read.session_turns s where s.run = l.conversation and s.at > l.closed_at)) as new
         from fleet_read.run_logs l where l.conversation = $1`,
        [conversation],
      )
    )[0]?.new
      ? "run_turns"
      : "session_turns";

  it("is the new one from its first end on, but not while it grows in the old one alone after its close", async () => {
    const project = await switchedProject(db);
    await db.query("update console_projects set switched_at = $2 where project = $1", [project, ago(DAY)]);
    const ask = appendAsk(project);
    const { conversation } = ask;
    const old = (/** @type {number} */ n, /** @type {string} */ at) =>
      call("turns.append", {
        machine: "galley",
        turns: [{ project, session: "scout", run: conversation, n, role: "user", text: "hello", at }],
      });
    await append({ ...ask, to: 10, end: false });
    expect(await storeOf(conversation)).toBe("session_turns");
    await append({ ...ask, from: 10, to: 20, end: true });
    const { caught_up_at: caughtUp } = await logOf(conversation);
    expect(await storeOf(conversation)).toBe("run_turns");
    const closedAt = ago(60_000);
    await old(0, ago(90_000));
    await append({ ...ask, from: 20, to: 30, end: true, closedAt });
    expect(await storeOf(conversation)).toBe("run_turns");
    await old(1, ago(30_000));
    expect(await storeOf(conversation)).toBe("session_turns");
    // A run of Risa's holds it again: on the way to the end it is still the old table's.
    await append({ ...ask, from: 30, to: 40, end: false });
    expect((await logOf(conversation)).closed_at).toEqual(new Date(closedAt));
    expect(await storeOf(conversation)).toBe("session_turns");
    await append({ ...ask, from: 40, to: 50, end: true });
    expect(await logOf(conversation)).toMatchObject({ closed_at: null, caught_up_at: caughtUp });
    expect(await storeOf(conversation)).toBe("run_turns");
  });

  it("is the old one once its project is off, until it is on and at the end of its file again", async () => {
    const project = await switchedProject(db);
    const ask = appendAsk(project, { to: 10, end: true });
    const over = appendAsk(project, { conversation: `over-${project}`, to: 10, end: true, closedAt: ago(0) });
    await append(ask);
    await append(over);
    expect(await storeOf(ask.conversation)).toBe("run_turns");
    await call("console.switch", { project, on: false });
    expect(await append({ ...ask, from: 10, to: 20 })).toEqual({ refused: "off" });
    expect(await storeOf(ask.conversation)).toBe("session_turns");
    expect(await storeOf(over.conversation)).toBe("session_turns");
    await call("console.switch", { project });
    expect(await storeOf(ask.conversation)).toBe("session_turns");
    await append({ ...ask, from: 10, to: 20 });
    expect(await storeOf(ask.conversation)).toBe("run_turns");
  });

  it("is the old one for good where the file may be remade and the conversation began before the last switch on", async () => {
    const project = await switchedProject(db);
    const ask = (/** @type {string} */ name) =>
      appendAsk(project, { name, conversation: `${name}-${project}`, to: 10, end: true, remade: true });
    const told = async (/** @type {string} */ name) => storeOf(`${name}-${project}`);
    await append(ask("bound"));
    expect(await told("bound")).toBe("run_turns");
    await call("console.switch", { project, on: false });
    await call("console.switch", { project });
    await append({ ...ask("bound"), from: 10, to: 20 });
    await append({ ...ask("bound"), from: 20, to: 30, closedAt: ago(0) });
    expect(await told("bound")).toBe("session_turns");
    // Said while no courier read it: only the tender's table knows, once its scan has come.
    await append(ask("spoken"));
    expect(await told("spoken")).toBe("run_turns");
    const turn = {
      project,
      session: "spoken",
      run: `spoken-${project}`,
      n: 0,
      role: "assistant",
      text: "hot",
    };
    await call("turns.append", { machine: "galley", turns: [{ ...turn, at: ago(60_000) }] });
    expect(await told("spoken")).toBe("session_turns");
    // Once known it stays so, though the turns that told it are trimmed.
    await db.query("delete from session_turns where project = $1", [project]);
    await append({ ...ask("spoken"), from: 10, to: 20, closedAt: ago(0) });
    expect(await told("spoken")).toBe("session_turns");
    await append({ ...ask("filed"), entries: [{ ...said("e1", "hot"), at: ago(60_000) }] });
    expect(await told("filed")).toBe("session_turns");
    await db.query("delete from run_turns where project = $1", [project]);
    await append({ ...ask("filed"), from: 10, to: 20 });
    expect(await told("filed")).toBe("session_turns");
    await append(ask("fresh"));
    const now = { ...turn, session: "fresh", run: `fresh-${project}`, at: new Date().toISOString() };
    await call("turns.append", { machine: "galley", turns: [now] });
    await append({ ...ask("fresh"), from: 10, to: 20 });
    expect(await told("fresh")).toBe("run_turns");
  });

  it("moves nowhere for entries that are no list", async () => {
    const project = await switchedProject(db);
    const ask = appendAsk(project, { to: 10, end: true });
    for (const entries of [undefined, null, { e1: said("e1", "a") }])
      await expect(append({ ...ask, entries })).rejects.toThrow("entries is not a list");
    expect(await logOf(ask.conversation)).toBeUndefined();
  });

  it("is told on the channel once for what changed, and not where nothing did", async () => {
    const project = await switchedProject(db);
    /** @type {string[]} */
    const heard = [];
    const stop = await db.listen("run_turns", (/** @type {string} */ p) => p === project && heard.push(p));
    const ask = appendAsk(project);
    await append({ ...ask, to: 10, entries: [said("e1", "a"), said("e2", "b")] });
    await append({ ...ask, from: 10, to: 20 });
    await append({ ...ask, from: 20, to: 30, end: true });
    await append({ ...ask, from: 30, to: 40, end: true });
    await append({ ...ask, from: 40, to: 50, end: true, closedAt: ago(0) });
    await expect.poll(() => heard.length, { timeout: 15_000 }).toBe(3);
    await stop();
  });
});

it("a project not switched on to phone chat stores nothing, whoever asks", async () => {
  const ask = appendAsk(`never-on-${process.pid}`, { to: 10, entries: [said("e1", "hot")] });
  expect(await append(ask)).toEqual({ refused: "off" });
  expect(await logOf(ask.conversation)).toBeUndefined();
  expect(await turnsOf(ask.project)).toEqual([]);
  const bound = await db.query("select 1 from console_conversations where conversation = $1", [
    ask.conversation,
  ]);
  expect(bound).toEqual([]);
});

it("a hub below the migration answers HubOld", async () => {
  const before = testTempDir("hub-run-turns-before");
  for (const f of migrationFiles())
    if (f.n < runTurnsSchema()) copyFileSync(join(MIGRATIONS_DIR, f.file), join(before, f.file));
  const old = await connect("pglite:");
  try {
    await migrate(old, { dir: before });
    await expect(OPS["run_turns.append"](old, appendAsk("bakery"))).rejects.toThrow(HubOld);
    await expect(OPS["run_turns.positions"](old, { conversations: [] })).rejects.toThrow(HubOld);
  } finally {
    await old.end();
  }
});
