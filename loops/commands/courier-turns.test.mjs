// The courier's publisher (messaging's run-publish.ts) with its real facts, run files and hub: what an agent's
// conversation file holds, put on the hub. The test writes the file as Claude Code does, and plays the session's hook.
import { existsSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { publishTurns, takeMark } from "../messaging/door.ts";
import { ANSWER_MS } from "../sessions/chat-take.ts";
import { logsOf } from "../sessions/chat-logs.ts";
import * as chat from "../sessions/chat-run.ts";
import { HubDown, connect } from "../store/hub-db.ts";
import {
  beatOf,
  call,
  db,
  hub,
  machine,
  soon,
  stateOf,
  useCourierHub,
} from "../test-support/courier-fixture.ts";
import {
  typed,
  answer,
  noise,
  jsonl,
  talker,
  rowsOf,
  textsOf,
  line,
  logOf,
  promptly,
  gate,
} from "../test-support/talk-fixture.ts";

useCourierHub();

describe("an answer in the file", () => {
  it("is on the hub at once, and once, while the tender's own scan is held in the middle", async () => {
    const m = await machine();
    const scout = await talker(m, "scout", [typed("is it hot?")]);
    await m.start();
    await soon(() => textsOf(m)).toEqual(["is it hot?"]);
    const { held, open } = gate();
    const scan = publishTurns({
      scanned: [[m.project, [{ name: "scout", transcript: scout.talk }]]],
      dirs: new Map([[m.project, m.sessions]]),
      machine: m.name,
      cursors: new Map(),
      call: async (op, args) => {
        await held;
        return call(db, op, args);
      },
    });
    scout.add(answer("very"));
    await promptly(() => textsOf(m)).toEqual(["is it hot?", "very"]);
    open();
    expect((await scan).failed).toBe(0);
    const old = await db.query("select text from session_turns where project = $1 and role = 'assistant'", [
      m.project,
    ]);
    expect(old).toEqual([{ text: "very" }]);
    expect((await rowsOf(m))[1]).toMatchObject({
      session: "scout",
      conversation: scout.conversation,
      machine: m.name,
      run: scout.run.launch,
      role: "assistant",
    });
  });

  it("is there once after the hub was down, after an append whose answer was lost, and after a restart", async () => {
    const m = await machine();
    const scout = await talker(m, "scout", [typed("one")]);
    let down = false;
    let lose = false;
    const seam = async (/** @type {any} */ on, /** @type {string} */ op, /** @type {any} */ args) => {
      if (down && op.startsWith("run_turns.")) throw new HubDown("nobody answers");
      const got = await call(on, op, args);
      if (!lose || op !== "run_turns.append") return got;
      lose = false;
      throw new HubDown("the line was cut");
    };
    const first = await m.start({ seam });
    await soon(() => textsOf(m)).toEqual(["one"]);
    lose = true;
    scout.add(answer("two"));
    await soon(() => first.lines.join()).toContain("publishing failed: the line was cut");
    expect(await textsOf(m)).toEqual(["one", "two"]);
    // Between two losses it is served, so each has the first, short wait.
    const appends = () => first.called.filter((op) => op === "run_turns.append").length;
    const before = appends();
    await soon(appends).toBeGreaterThan(before);
    down = true;
    scout.add(answer("three"));
    await soon(() => first.lines.join()).toContain("publishing failed: nobody answers");
    down = false;
    await soon(() => textsOf(m)).toEqual(["one", "two", "three"]);
    await first.stop();
    scout.add(answer("four"));
    await m.start();
    await soon(() => textsOf(m)).toEqual(["one", "two", "three", "four"]);
  });

  it("is there once after a relaunch into the same conversation, and in a copy of it", async () => {
    const m = await machine();
    const lines = [typed("one"), answer("two")];
    const scout = await talker(m, "scout", lines);
    await m.start();
    await soon(() => textsOf(m)).toEqual(["one", "two"]);
    const again = await talker(m, "scout", lines, { launch: "launch-again" });
    again.add(answer("three"));
    await soon(() => textsOf(m)).toEqual(["one", "two", "three"]);
    expect((await rowsOf(m)).at(-1).run).toBe("launch-again");
    const copy = join(m.home, "copy.jsonl");
    writeFileSync(copy, jsonl([...lines, answer("four")]));
    chat.bindRun(
      again.run,
      { conversation: `copy-${m.project}`, transcript: copy, socket: again.socket },
      "",
      {},
    );
    await soon(() => textsOf(m)).toEqual(["one", "two", "three", "four"]);
    expect(scout.conversation).toBe(again.conversation);
  });

  it("behind much else, or beside a long conversation catching up, comes as soon; caught up is only the end", async () => {
    const m = await machine();
    const scout = await talker(m, "scout", [typed("one")]);
    const { held, open } = gate();
    let holding = false;
    await m.start({
      seam: async (on, op, args) => {
        if (holding && op === "run_turns.append" && args.name === "baker" && args.from > 0) await held;
        return call(on, op, args);
      },
    });
    await soon(() => textsOf(m)).toEqual(["one"]);
    scout.add(...Array.from({ length: 50 }, () => noise(100_000)), answer("two"));
    await promptly(() => textsOf(m)).toEqual(["one", "two"]);
    const long = Array.from({ length: 12 }, (_, i) => [noise(500_000), answer(`baker ${i}`)]).flat();
    holding = true;
    const baker = await talker(m, "baker", long);
    await soon(async () => (await logOf(baker.conversation))?.position).toBeTruthy();
    const log = await logOf(baker.conversation);
    expect(Number(log.position)).toBeLessThan(statSync(baker.talk).size);
    expect(log.caught_up_at).toBeNull();
    scout.add(answer("three"));
    open();
    await promptly(() => textsOf(m)).toContain("three");
    await soon(async () => (await logOf(baker.conversation)).caught_up_at).toBeTruthy();
    const order = await textsOf(m);
    expect(order.filter((/** @type {string} */ t) => t.startsWith("baker"))).toHaveLength(12);
    expect(order.indexOf("three")).toBeLessThan(order.indexOf("baker 11"));
  });

  it("in a file made only after the session's first event comes as soon, and the wait for the file is no fault", async () => {
    const m = await machine();
    const scout = await talker(m, "scout");
    const late = join(m.home, "late.jsonl");
    const conversation = `late-${m.project}`;
    chat.bindRun(scout.run, { conversation, transcript: late, socket: scout.socket }, "", {});
    const { called, lines } = await m.start({ beatMs: 100 });
    const passes = () => called.filter((op) => op === "console.queued").length;
    await soon(passes).toBeGreaterThan(10);
    await soon(async () => (await beatOf(m.name)).runs.map((/** @type {any} */ r) => r.behindSince)).toEqual([
      undefined,
    ]);
    writeFileSync(late, jsonl([typed("one"), answer("two")]));
    await promptly(() => textsOf(m)).toEqual(["one", "two"]);
    expect(lines.join()).not.toContain("isn't published");
  });

  it("that can't be read as a line is told as that, and the turns after it come", async () => {
    const m = await machine();
    await talker(m, "scout", ['{"type":"user","mess', answer("still here")]);
    await m.start();
    await soon(() => textsOf(m)).toEqual(["unreadable", "still here"]);
  });
});

describe("a phone message", () => {
  it("is seen once it is in the file, its text in no row; another hook's words are none of the conversation", async () => {
    const m = await machine();
    const scout = await talker(m, "scout", [typed("one")]);
    await m.start();
    const id = await m.send("is the oven hot?");
    expect(await scout.take()).toEqual(["is the oven hot?"]);
    expect((await stateOf(id)).seenAt).toBeNull();
    const hook = (/** @type {string} */ text) =>
      line({
        type: "attachment",
        attachment: { type: "hook_additional_context", hookEvent: "PostToolUse", content: [text] },
      });
    scout.add(
      hook("the context is half full"),
      hook(`${takeMark(scout.token(), [id])} The user sent this.\n[c:${id}] is the oven hot?`),
    );
    await soon(async () => (await stateOf(id)).seenAt).toBeTruthy();
    expect((await rowsOf(m)).map((/** @type {any} */ r) => [r.role, r.text])).toEqual([
      ["user", "one"],
      ["mail", id],
    ]);
  });

  it("is taken while every publishing call is held, and the beat says since when the session is behind", async () => {
    const m = await machine();
    const scout = await talker(m, "scout", [typed("one")]);
    let { held, open } = gate();
    open();
    const { called } = await m.start({
      beatMs: 100,
      seam: async (on, op, args) => {
        if (op.startsWith("run_turns.")) await held;
        return call(on, op, args);
      },
    });
    const behind = async () => (await beatOf(m.name)).runs[0]?.behindSince;
    await soon(() => textsOf(m)).toEqual(["one"]);
    await soon(behind).toBeUndefined();
    ({ held, open } = gate());
    const before = called.length;
    const since = Date.now();
    scout.add(answer("two"));
    await soon(() => called.slice(before)).toContain("run_turns.append");
    await m.send("hello");
    // In the time the real hand waits.
    expect(await scout.take({}, ANSWER_MS)).toEqual(["hello"]);
    await soon(behind).toBeTruthy();
    expect(Date.parse(await behind())).toBeGreaterThanOrEqual(since);
    expect(await textsOf(m)).toEqual(["one"]);
    open();
    await soon(() => textsOf(m)).toEqual(["one", "two"]);
    await soon(behind).toBeUndefined();
  });
});

it("a project not switched on has no row in either table, and its run files keep nothing to be read", async () => {
  const m = await machine({ on: false });
  const scout = await talker(m, "scout", [typed("one"), answer("two")]);
  const gone = await talker(m, "baker", [typed("three")]);
  scout.stop("two");
  chat.bindRun(
    scout.run,
    { conversation: `next-${m.project}`, transcript: scout.talk, socket: scout.socket },
    "",
    {},
  );
  gone.end();
  const { called } = await m.start();
  await soon(() => [scout.file().stops, scout.file().earlier, gone.file()]).toEqual([
    undefined,
    undefined,
    null,
  ]);
  expect(called.some((op) => op.startsWith("run_turns."))).toBe(false);
  expect([await rowsOf(m), await logOf(scout.conversation)]).toEqual([[], undefined]);
});

it("switched off in mid-run it ends with no fault told, and on again all said meanwhile comes", async () => {
  const m = await machine();
  const scout = await talker(m, "scout", [typed("one")]);
  const { held, open } = gate();
  let holds = false;
  let waiting = 0;
  const { lines, called } = await m.start({
    seam: async (on, op, args) => {
      if (holds && op === "run_turns.append" && ++waiting) await held;
      return call(on, op, args);
    },
  });
  await soon(() => textsOf(m)).toEqual(["one"]);
  holds = true;
  scout.add(answer("two"));
  await soon(() => waiting).toBeGreaterThan(0);
  // The append is under way as the switch goes off.
  await call(db, "console.switch", { project: m.project, on: false });
  open();
  const passes = () => called.filter((op) => op === "console.queued").length;
  const before = passes();
  await soon(passes).toBeGreaterThan(before + 2);
  const appends = called.filter((op) => op === "run_turns.append").length;
  await soon(passes).toBeGreaterThan(before + 8);
  expect(called.filter((op) => op === "run_turns.append")).toHaveLength(appends);
  expect(await textsOf(m)).toEqual(["one"]);
  expect(lines.filter((l) => /isn't published|publishing failed|pass failed/.test(l))).toEqual([]);
  expect((await logOf(scout.conversation)).caught_up_at).toBeNull();
  await call(db, "console.switch", { project: m.project });
  await soon(() => textsOf(m)).toEqual(["one", "two"]);
  await soon(async () => (await logOf(scout.conversation)).caught_up_at).not.toBeNull();
});

it("off and on again before the courier looks, an idle conversation is caught up again", async () => {
  const m = await machine();
  const scout = await talker(m, "scout", [typed("one")]);
  await m.start();
  const caughtUp = async () => (await logOf(scout.conversation))?.caught_up_at;
  await soon(caughtUp).toBeTruthy();
  await db.tx(async (/** @type {any} */ t) => {
    // In one transaction: no pass sees it off.
    const on = { ...db, query: t.query, tx: (/** @type {any} */ f) => f(t) };
    await call(on, "console.switch", { project: m.project, on: false });
    await t.query("select pg_sleep(0.01)");
    await call(on, "console.switch", { project: m.project });
    await t.query("update console_projects set switched_at = clock_timestamp() where project = $1", [
      m.project,
    ]);
  });
  await soon(caughtUp).toBeTruthy();
  expect(await textsOf(m)).toEqual(["one"]);
});

describe.runIf(process.env.RISA_TEST_PG_URL)("the process", () => {
  /** A courier that kills itself once its first append with an answer in it is on the hub, before it hears so. */
  const DYING = `
    const [{ runCourier }, { courierFacts }, { OPS }] = await Promise.all(process.argv.slice(1).map((m) => import(m)));
    const log = (line) => console.log(line);
    await runCourier(courierFacts({ log }), {
      signal: new AbortController().signal,
      log,
      call: async (db, op, args) => {
        const got = await OPS[op](db, args);
        if (op === "run_turns.append" && args.entries.length) process.kill(process.pid, "SIGKILL");
        return got;
      },
    });`;

  it("killed after the hub took an answer and before it heard: a new one has it once", async () => {
    const m = await machine();
    const scout = await talker(m, "scout", [typed("one"), answer("two")]);
    const modules = ["../messaging/courier.ts", "./courier-facts.ts", "../store/hub-ops.ts"];
    const first = m.spawnCourier([
      "--input-type=module",
      "-e",
      DYING,
      ...modules.map((f) => new URL(f, import.meta.url).href),
    ]);
    await first.code;
    expect(await textsOf(m)).toEqual(["one", "two"]);
    scout.add(answer("three"));
    await m.start();
    await soon(() => textsOf(m)).toEqual(["one", "two", "three"]);
  });

  it.each([true, false])(
    "told to stop during an append makes it (%s) or leaves it to the next one, then exits 0",
    async (made) => {
      const m = await machine();
      // A hub call's own limit is no end to it here.
      m.env.RISA_HUB_QUERY_SECS = "600";
      const scout = await talker(m, "scout", [typed("one")]);
      const { child, code, out } = m.spawnCourier();
      await soon(() => textsOf(m)).toEqual(["one"]);
      const other = await connect(hub.url);
      const { held, open } = gate();
      /** @type {Promise<void>} */
      let holding = Promise.resolve();
      const holder = await new Promise((locked) => {
        holding = other.tx(async (t) => {
          const [{ pid }] = await t.query(
            "select pg_backend_pid() as pid from run_logs where conversation = $1 for update",
            [scout.conversation],
          );
          locked(pid);
          await held;
        });
      });
      scout.add(answer("two"));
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
      child.kill("SIGTERM");
      if (made) open();
      expect(await code).toBe(0);
      open();
      await holding;
      await other.end();
      expect(out()).toContain("stopped");
      if (!made) await m.start();
      await soon(() => textsOf(m)).toEqual(["one", "two"]);
      expect(existsSync(join(m.home, ".risa", "courier.lock"))).toBe(false);
      expect(logsOf(m.sessions).logs).toHaveLength(1);
    },
  );
});
