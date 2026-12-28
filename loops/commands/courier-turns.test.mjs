// The courier's publisher (messaging's run-publish.ts) with its real facts, run files and hub: what an agent's
// conversation file holds, put on the hub. The test writes the file as Claude Code does, and plays the session's hook.
import {
  appendFileSync,
  chmodSync,
  existsSync,
  mkdirSync,
  renameSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import { publishTurns, takeMark } from "../messaging/door.ts";
import { saidAtStop } from "../providers/door.ts";
import { ANSWER_MS } from "../sessions/chat-hand.ts";
import { logsOf, noteStop } from "../sessions/chat-logs.ts";
import * as chat from "../sessions/chat-run.ts";
import { writeRecord } from "../sessions/door.ts";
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
import { scaledWait } from "../test-support/test-limits.mjs";

useCourierHub();

const DAY = 24 * 60 * 60_000;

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
    down = true;
    scout.add(answer("two"));
    await soon(() => first.lines.join()).toContain("publishing failed: nobody answers");
    lose = true;
    down = false;
    await soon(() => textsOf(m)).toEqual(["one", "two"]);
    scout.add(answer("three"));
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

describe("a conversation two names are on", () => {
  it("is published as its owner's, whatever newer run of another name is on it too", async () => {
    const m = await machine();
    const scout = await talker(m, "scout", [typed("one")]);
    await m.start();
    await soon(() => textsOf(m)).toEqual(["one"]);
    const cook = await m.session("cook", { conversation: scout.conversation, transcript: scout.talk });
    await soon(() => cook.file().owner).toMatchObject({ name: "scout" });
    scout.add(answer("two"));
    await promptly(() => textsOf(m)).toEqual(["one", "two"]);
    writeRecord(m.sessions, "cook", { ended: new Date().toISOString() });
    await soon(() => cook.file()).toBeNull();
    scout.add(answer("three"));
    await promptly(() => textsOf(m)).toEqual(["one", "two", "three"]);
    expect(new Set((await rowsOf(m)).map((/** @type {any} */ r) => r.session))).toEqual(new Set(["scout"]));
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
    expect(await scout.take({}, scaledWait(ANSWER_MS))).toEqual(["hello"]);
    await soon(behind).toBeTruthy();
    expect(Date.parse(await behind())).toBeGreaterThanOrEqual(since);
    expect(await textsOf(m)).toEqual(["one"]);
    open();
    await soon(() => textsOf(m)).toEqual(["one", "two"]);
    await soon(behind).toBeUndefined();
  });
});

describe("a conversation that is over", () => {
  it("arrives to its last answer though the courier was down, closed, and only then its run file goes", async () => {
    const m = await machine();
    const scout = await talker(m, "scout", [typed("one")]);
    const cleared = join(m.home, "after-clear.jsonl");
    scout.add(answer("before the clear"));
    scout.rest();
    writeFileSync(cleared, jsonl([typed("new"), answer("the last word")]));
    const next = `next-${m.project}`;
    chat.bindRun(scout.run, { conversation: next, transcript: cleared, socket: scout.socket }, "", {});
    utimesSync(cleared, new Date(), new Date(Date.now() - 60_000));
    scout.end();
    const { held, open } = gate();
    const { called } = await m.start({
      seam: async (on, op, args) => {
        if (op === "run_turns.append") await held;
        return call(on, op, args);
      },
    });
    const passes = () => called.filter((op) => op === "console.queued").length;
    await soon(passes).toBeGreaterThan(3);
    expect(scout.file()).not.toBeNull();
    open();
    await soon(() => scout.file()).toBeNull();
    expect((await textsOf(m)).sort()).toEqual(["before the clear", "new", "one", "the last word"]);
    for (const c of [scout.conversation, next])
      expect(await logOf(c)).toMatchObject({ closed_at: expect.any(Date), caught_up_at: expect.any(Date) });
  });

  it("has a last line with no newline read before it is closed: an answer as that, a torn one as unreadable", async () => {
    for (const [last, row] of [
      [JSON.stringify(answer("two")), "two"],
      ['{"type":"assistant","mess', "unreadable"],
    ]) {
      const m = await machine();
      const scout = await talker(m, "scout", [typed("one")]);
      appendFileSync(scout.talk, String(last));
      scout.stop("two", "t1", 60_000);
      scout.rest();
      scout.end();
      await m.start();
      await soon(() => scout.file()).toBeNull();
      const lost = row === "two" ? [] : ["uncaptured"];
      expect(await textsOf(m)).toEqual(["one", row, ...lost]);
      expect((await logOf(scout.conversation)).closed_at).toBeTruthy();
    }
  });

  it("isn't dropped where the run went back to it and left it again while its closing append was out", async () => {
    const m = await machine();
    const scout = await talker(m, "scout", [typed("one")]);
    scout.rest();
    const other = join(m.home, "other.jsonl");
    writeFileSync(other, "");
    const on = (/** @type {string} */ conversation, /** @type {string} */ transcript) =>
      chat.bindRun(scout.run, { conversation, transcript, socket: scout.socket }, "", {});
    on(`other-${m.project}`, other);
    const { held, open } = gate();
    let closing = false;
    await m.start({
      seam: async (hubDb, op, args) => {
        if (op === "run_turns.append" && args.closedAt && !closing) {
          closing = true;
          await held;
        }
        return call(hubDb, op, args);
      },
    });
    await soon(() => closing).toBe(true);
    on(scout.conversation, scout.talk);
    scout.add(answer("two"));
    scout.stop("three");
    on(`other-${m.project}`, other);
    open();
    await promptly(() => textsOf(m)).toEqual(["one", "two"]);
    expect(scout.file().stops).toHaveLength(1);
    expect(scout.file().earlier).toHaveLength(1);
  });

  it("in a folder that can't be entered holds up no other conversation, nor the pass", async () => {
    const m = await machine();
    const shut = join(m.home, "shut");
    mkdirSync(shut);
    const file = join(shut, "talk.jsonl");
    writeFileSync(file, jsonl([typed("lost")]));
    const gone = await m.session("baker", { conversation: `shut-${m.project}`, transcript: file });
    writeRecord(m.sessions, "baker", { ended: new Date().toISOString() });
    const alive = await m.session("cook", { conversation: `shut-too-${m.project}`, transcript: file });
    chmodSync(shut, 0o000);
    onTestFinished(() => chmodSync(shut, 0o700));
    const scout = await talker(m, "scout", [typed("one")]);
    const { lines } = await m.start();
    await soon(() => textsOf(m)).toEqual(["one"]);
    scout.add(answer("two"));
    await promptly(() => textsOf(m)).toEqual(["one", "two"]);
    // The live one's too is told as what it is, never taken for a file not made yet.
    for (const name of ["baker", "cook"])
      await soon(() => lines.join("\n")).toMatch(
        new RegExp(`${name}'s conversation .* isn't published now: EACCES`),
      );
    expect(lines.join("\n")).not.toContain("part of the pass failed");
    expect([gone.file(), alive.file()]).not.toContain(null);
  });

  it("is open again once a run of Risa's holds it, and its claimed message is told in the first pass", async () => {
    const m = await machine();
    const scout = await talker(m, "scout", [typed("one")]);
    await m.start();
    const id = await m.send();
    await scout.take();
    scout.end();
    await soon(async () => (await stateOf(id)).unansweredAt).toBeTruthy();
    scout.rest();
    await soon(async () => (await logOf(scout.conversation)).closed_at).toBeTruthy();
    await soon(() => scout.file()).toBeNull();
    writeRecord(m.sessions, "scout", { ended: null, launchId: "launch-again" });
    chat.reserveRun({ ...scout.run, launch: "launch-again" });
    chat.bindRun(
      { ...scout.run, launch: "launch-again" },
      { conversation: scout.conversation, transcript: scout.talk, socket: scout.socket },
      "",
      {},
    );
    await soon(async () => (await logOf(scout.conversation)).closed_at).toBeNull();
  });

  it("whose file can't be read is kept for, 30 days and no longer; readable again on day 20, all of it comes", async () => {
    for (const how of ["missing", "locked"]) {
      const m = await machine();
      const scout = await talker(m, "scout", [typed("one"), answer("two")]);
      const [aside, back] =
        how === "missing"
          ? [
              () => renameSync(scout.talk, `${scout.talk}.away`),
              () => renameSync(`${scout.talk}.away`, scout.talk),
            ]
          : [() => chmodSync(scout.talk, 0o000), () => chmodSync(scout.talk, 0o600)];
      aside();
      scout.end();
      let at = Date.now();
      const { called, lines } = await m.start({ now: () => at });
      await soon(() => lines.join()).toContain("isn't published now");
      const passes = () => called.filter((op) => op === "console.queued").length;
      at += 20 * DAY;
      const before = passes();
      await soon(passes).toBeGreaterThan(before + 2);
      expect(scout.file()).not.toBeNull();
      if (how === "missing") {
        back();
        at += 60_000;
        await soon(() => textsOf(m)).toEqual(["one", "two"]);
      } else {
        at += 11 * DAY;
        await soon(() => scout.file()).toBeNull();
        expect(lines.join()).toContain("given up");
      }
    }
  });
});

describe("a finished turn's answer", () => {
  it("in the file leaves no row; one that never came leaves one, also over a restart", async () => {
    const m = await machine();
    // Both turns end in "OK", the second's never reached the file.
    const scout = await talker(m, "scout", [typed("one", "t1"), answer("OK"), typed("two", "t2")]);
    scout.stop("OK", "t1", 9_000);
    scout.stop("OK", "t2", 8_000);
    let at = Date.now();
    const lossy = async (/** @type {any} */ on, /** @type {string} */ op, /** @type {any} */ args) => {
      const got = await call(on, op, args);
      if (op === "run_turns.append" && args.entries.some((/** @type {any} */ e) => e.role === "uncaptured"))
        throw new HubDown("the line was cut");
      return got;
    };
    const first = await m.start({ now: () => at, seam: lossy });
    await soon(() => textsOf(m)).toEqual(["one", "OK", "two"]);
    expect(scout.file().stops?.every((s) => s.entry === undefined)).toBe(true);
    at += 10_000;
    await soon(() => textsOf(m)).toEqual(["one", "OK", "two", "uncaptured"]);
    await first.stop();
    expect(scout.file().stops?.map((s) => typeof s.entry)).toEqual(["string", "undefined"]);
    at += 60_000;
    await m.start({ now: () => at });
    // The later turn's settling lets the earlier one's go.
    await soon(() => scout.file().stops?.map((s) => s.entry)).toEqual([null]);
    expect(await textsOf(m)).toEqual(["one", "OK", "two", "uncaptured"]);
  });
});

it("a message that was one launch's answer is no answer of the next one's in the same turn", async () => {
  const m = await machine();
  const scout = await talker(m, "scout", [typed("one", "t1"), answer("OK")]);
  scout.stop("OK", "t1", 60_000);
  const first = await m.start();
  await soon(() => scout.file().stops?.map((s) => typeof s.entry)).toEqual(["string"]);
  const again = await m.session("scout", {
    conversation: scout.conversation,
    transcript: scout.talk,
    launch: "launch-again",
  });
  // Made too long ago to be a launch that is just starting: it is over.
  const path = join(dirname(m.sessions), chat.CHAT_FOLDER, "scout", `${scout.run.launch}.json`);
  writeFileSync(path, JSON.stringify({ ...scout.file(), made: Date.now() - DAY }));
  const passes = first.called.length;
  await soon(() => first.called.slice(passes).filter((op) => op === "console.queued").length).toBeGreaterThan(
    3,
  );
  await first.stop();
  const said = saidAtStop(JSON.stringify({ last_assistant_message: "OK" }));
  noteStop(again.run, scout.conversation, { turn: "t1", said }, Date.now() - 30_000);
  await m.start();
  await soon(() => textsOf(m)).toEqual(["one", "OK", "uncaptured"]);
  // A later turn's settling frees the earlier launch's file.
  scout.add(typed("two", "t2"), answer("yes"));
  const yes = saidAtStop(JSON.stringify({ last_assistant_message: "yes" }));
  noteStop(again.run, scout.conversation, { turn: "t2", said: yes }, Date.now() - 20_000);
  await soon(() => scout.file()).toBeNull();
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

  it("told to stop during an append makes it, then exits 0", async () => {
    const m = await machine();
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
    open();
    await holding;
    await other.end();
    expect(await code).toBe(0);
    expect(out()).toContain("stopped");
    expect(await textsOf(m)).toEqual(["one", "two"]);
    expect(existsSync(join(m.home, ".risa", "courier.lock"))).toBe(false);
    expect(logsOf(m.sessions).logs).toHaveLength(1);
  });
});
