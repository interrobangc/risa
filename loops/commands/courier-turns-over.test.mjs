// The publisher of the courier (`courier.ts`; messaging's run-publish.ts) where a conversation is more than one live run's: another name's
// too, over, out of reach, or ended by an answer that never came. As courier-turns.test.mjs, on its fixtures.
import { appendFileSync, chmodSync, mkdirSync, renameSync, utimesSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import { saidAtStop } from "../providers/door.ts";
import { noteStop } from "../sessions/chat-logs.ts";
import * as chat from "../sessions/chat-run.ts";
import { writeRecord } from "../sessions/door.ts";
import { HubDown } from "../store/hub-db.ts";
import { call, db, machine, soon, stateOf, useCourierHub } from "../test-support/courier-fixture.ts";
import {
  typed,
  answer,
  jsonl,
  talker,
  rowsOf,
  textsOf,
  logOf,
  gate,
  noise,
  promptly,
} from "../test-support/talk-fixture.ts";

useCourierHub();

const DAY = 24 * 60 * 60_000;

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

  it("is read in its owner's own file, though the newer run's can't be reached", async () => {
    const m = await machine();
    const scout = await talker(m, "scout", [typed("one")]);
    const shut = join(m.home, "shut");
    mkdirSync(shut);
    await m.start();
    await soon(() => textsOf(m)).toEqual(["one"]);
    chmodSync(shut, 0o000);
    onTestFinished(() => chmodSync(shut, 0o700));
    const transcript = join(shut, "talk.jsonl");
    const cook = await m.session("cook", { conversation: scout.conversation, transcript });
    await soon(() => cook.file().owner).toMatchObject({ name: "scout" });
    scout.add(answer("two"));
    await promptly(() => textsOf(m)).toEqual(["one", "two"]);
  });

  it("keeps its owner's run file while the hub hasn't said whose it is", async () => {
    const m = await machine();
    const scout = await talker(m, "scout", [typed("one"), noise(1_100_000), answer("two")]);
    const { conversation, talk: transcript } = scout;
    await call(db, "console.bind", { project: m.project, name: "scout", conversation });
    scout.end();
    await m.session("cook", { conversation, transcript });
    const { held, open } = gate();
    const { called } = await m.start({
      seam: async (on, op, args) => {
        if (op === "run_turns.positions") await held;
        return call(on, op, args);
      },
    });
    const passes = () => called.filter((op) => op === "console.queued").length;
    await soon(passes).toBeGreaterThan(3);
    expect(scout.file()).not.toBeNull();
    open();
    await soon(() => textsOf(m)).toEqual(["one", "two"]);
  });

  it("is read from its start when its owner's next run has it in another file, whatever place the hub has", async () => {
    for (const restarted of [false, true]) {
      const m = await machine();
      const first = typed("one");
      const scout = await talker(m, "scout", [first, noise(5_000)]);
      const { stop } = await m.start();
      await soon(async () => (await logOf(scout.conversation))?.caught_up_at).toBeTruthy();
      expect(Number((await logOf(scout.conversation)).position)).toBeGreaterThan(5_000);
      if (restarted) await stop();
      const other = join(m.home, "other.jsonl");
      writeFileSync(other, jsonl([first, answer("two"), noise(9_000)]));
      const again = { conversation: scout.conversation, transcript: other, launch: "launch-again" };
      await m.session("scout", again);
      if (restarted) await m.start();
      await soon(() => textsOf(m)).toEqual(["one", "two"]);
    }
  });

  it("is read from no later than the hub has it, where the first file was read on with no turn in it", async () => {
    const m = await machine();
    const first = typed("one");
    const scout = await talker(m, "scout", [first]);
    const { called } = await m.start();
    await soon(async () => (await logOf(scout.conversation))?.caught_up_at).toBeTruthy();
    // Read past, with no turn in it for the hub.
    scout.add(noise(5_000));
    const passes = () => called.filter((op) => op === "console.queued").length;
    const before = passes();
    await soon(passes).toBeGreaterThan(before + 4);
    const other = join(m.home, "other.jsonl");
    writeFileSync(other, jsonl([first, answer("two"), noise(9_000)]));
    const again = { conversation: scout.conversation, transcript: other, launch: "launch-again" };
    await m.session("scout", again);
    await soon(() => textsOf(m)).toEqual(["one", "two"]);
  });

  it("is read from its start when the same launch wakes with it in another file, and the old file's end comes too", async () => {
    for (const left of ["held", "left and done with", "left, gone back to and over"]) {
      const m = await machine();
      const first = typed("one");
      const scout = await talker(m, "scout", [first, noise(5_000)]);
      const { conversation, run, socket } = scout;
      const { stop } = await m.start();
      await soon(async () => (await logOf(conversation))?.caught_up_at).toBeTruthy();
      const bind = (/** @type {string} */ to, /** @type {string} */ transcript, on = socket) =>
        chat.bindRun(run, { conversation: to, transcript, socket: on }, "", {});
      if (left !== "held") {
        const next = join(m.home, "next.jsonl");
        writeFileSync(next, "");
        scout.rest();
        bind(`next-${m.project}`, next);
        await soon(async () => (await logOf(conversation)).closed_at).toBeTruthy();
        await soon(() => scout.file().earlier).toBeUndefined();
      }
      await stop();
      const held = left === "held";
      if (held) scout.add(answer("said while the courier was down"));
      const other = join(m.home, "other.jsonl");
      writeFileSync(other, jsonl([first, answer("two"), noise(9_000)]));
      // Woken as another process of the same launch, or gone back to in the same one.
      bind(conversation, other, held ? `${socket}-woken` : socket);
      if (left.endsWith("over")) scout.end();
      await m.start();
      const all = ["one", "two", ...(held ? ["said while the courier was down"] : [])];
      await soon(async () => (await textsOf(m)).sort()).toEqual(all.sort());
    }
  });

  it("comes from its new file though much is left to read of the old one", async () => {
    const m = await machine();
    const first = typed("one");
    const scout = await talker(m, "scout", [first]);
    await m.start();
    await soon(async () => (await logOf(scout.conversation))?.caught_up_at).toBeTruthy();
    scout.add(noise(900_000), noise(900_000), noise(900_000), answer("the old one's end"));
    const other = join(m.home, "other.jsonl");
    writeFileSync(other, jsonl([first, answer("two")]));
    await m.session("scout", { conversation: scout.conversation, transcript: other, launch: "launch-again" });
    await soon(async () => (await textsOf(m)).sort()).toEqual(["one", "the old one's end", "two"]);
  });

  it("has an older run's answer its next one's file lacks, and only then the older's run file goes", async () => {
    const m = await machine();
    const first = typed("one", "t1");
    const scout = await talker(m, "scout", [first]);
    const { stop } = await m.start();
    await soon(() => textsOf(m)).toEqual(["one"]);
    await stop();
    scout.add(answer("the older's own"));
    scout.stop("the older's own", "t1", 60_000);
    scout.rest();
    const other = join(m.home, "other.jsonl");
    writeFileSync(other, jsonl([first, answer("two")]));
    await m.session("scout", { conversation: scout.conversation, transcript: other, launch: "launch-again" });
    const path = join(dirname(m.sessions), chat.CHAT_FOLDER, "scout", `${scout.run.launch}.json`);
    writeFileSync(path, JSON.stringify({ ...scout.file(), made: Date.now() - DAY }));
    await m.start();
    await soon(async () => (await textsOf(m)).sort()).toEqual(["one", "the older's own", "two"]);
    const again = { ...scout.run, launch: "launch-again" };
    appendFileSync(other, jsonl([typed("three", "t2"), answer("yes")]));
    const yes = saidAtStop(JSON.stringify({ last_assistant_message: "yes" }));
    noteStop(again, scout.conversation, { turn: "t2", said: yes }, Date.now() - 20_000);
    await soon(() => scout.file()).toBeNull();
    expect((await textsOf(m)).sort()).toEqual(["one", "the older's own", "three", "two", "yes"]);
  });

  it("keeps its place as its newer run's while the older's file is read on, also over a restart", async () => {
    const m = await machine();
    const first = typed("one");
    const scout = await talker(m, "scout", [first]);
    const other = join(m.home, "other.jsonl");
    writeFileSync(other, jsonl([first, answer("two")]));
    await m.session("scout", { conversation: scout.conversation, transcript: other, launch: "launch-again" });
    await m.start();
    await soon(async () => (await logOf(scout.conversation))?.caught_up_at).toBeTruthy();
    const { position } = await logOf(scout.conversation);
    scout.add(answer("the older's end"));
    await soon(() => textsOf(m)).toContain("the older's end");
    expect(await logOf(scout.conversation)).toMatchObject({ position, run: "launch-again" });
  });

  it("has a line its older live run is still writing only once that is whole", async () => {
    const m = await machine();
    const first = typed("one");
    const scout = await talker(m, "scout", [first]);
    const whole = jsonl([answer("said slowly")]);
    appendFileSync(scout.talk, whole.slice(0, 40));
    scout.rest();
    const other = join(m.home, "other.jsonl");
    writeFileSync(other, jsonl([first, answer("two")]));
    // Another session of the same name holds it too: its record is its own, so the older one still runs.
    const again = { ...scout.run, launch: "launch-again" };
    chat.reserveRun(again);
    const { conversation } = scout;
    chat.bindRun(again, { conversation, transcript: other, socket: `${scout.socket}-again` }, "", {});
    const { called } = await m.start();
    await soon(() => textsOf(m)).toEqual(["one", "two"]);
    const passes = () => called.filter((op) => op === "console.queued").length;
    const before = passes();
    await soon(passes).toBeGreaterThan(before + 4);
    appendFileSync(scout.talk, whole.slice(40));
    await soon(() => textsOf(m)).toEqual(["one", "two", "said slowly"]);
  });

  it("has an answer told as missing only once its older file could be looked in", async () => {
    for (const read of [false, true]) {
      const m = await machine();
      const first = typed("one", "t1");
      const scout = await talker(m, "scout", [first, answer("the older's own")]);
      const other = join(m.home, "other.jsonl");
      writeFileSync(other, jsonl([first, typed("two", "t2"), answer("yes")]));
      const { conversation } = scout;
      const again = await m.session("scout", { conversation, transcript: other, launch: "launch-again" });
      onTestFinished(() => chmodSync(scout.talk, 0o600));
      const shut = () => chmodSync(scout.talk, 0o000);
      if (!read) shut();
      const { called, lines } = await m.start();
      await soon(() => textsOf(m)).toContain("yes");
      if (read) await soon(() => textsOf(m)).toContain("the older's own");
      // Read to its end before, it isn't opened again but for the answer.
      shut();
      scout.stop("the older's own", "t1", 60_000);
      const yes = saidAtStop(JSON.stringify({ last_assistant_message: "yes" }));
      noteStop(again.run, conversation, { turn: "t2", said: yes }, Date.now() - 50_000);
      await soon(() => again.file().stops?.map((s) => typeof s.entry)).toEqual(["string"]);
      await soon(() => lines.join("\n")).toMatch(/file from before.*EACCES/);
      const appends = () => called.filter((op) => op === "console.queued").length;
      const before = appends();
      await soon(appends).toBeGreaterThan(before + 3);
      expect(await textsOf(m)).not.toContain("uncaptured");
      chmodSync(scout.talk, 0o600);
      await soon(() => scout.file()?.stops?.every((s) => s.entry !== undefined) ?? true).toBe(true);
      expect((await textsOf(m)).sort()).toEqual(["one", "the older's own", "two", "yes"]);
    }
  });

  it("has an answer of a turn used once, though a later turn is settled while the older file is out of reach", async () => {
    const m = await machine();
    const first = typed("one", "t1");
    const scout = await talker(m, "scout", [first]);
    const other = join(m.home, "other.jsonl");
    // The turn ended twice with the same word: the second is in no file.
    writeFileSync(other, jsonl([first, answer("OK"), typed("two", "t2"), answer("yes")]));
    const { conversation } = scout;
    const again = await m.session("scout", { conversation, transcript: other, launch: "launch-again" });
    const ends = { OK: ["t1", 60_000], "OK ": ["t1", 50_000], yes: ["t2", 40_000] };
    for (const [text, [turn, ago]] of Object.entries(ends)) {
      const said = saidAtStop(JSON.stringify({ last_assistant_message: text.trim() }));
      noteStop(again.run, conversation, { turn: String(turn), said }, Date.now() - Number(ago));
    }
    chmodSync(scout.talk, 0o000);
    onTestFinished(() => chmodSync(scout.talk, 0o600));
    const { called } = await m.start();
    const entries = () => again.file().stops?.map((s) => typeof s.entry);
    await soon(entries).toEqual(["string", "undefined", "string"]);
    const passes = () => called.filter((op) => op === "console.queued").length;
    const before = passes();
    await soon(passes).toBeGreaterThan(before + 3);
    expect(entries()).toEqual(["string", "undefined", "string"]);
    chmodSync(scout.talk, 0o600);
    await soon(() => textsOf(m)).toEqual(["one", "OK", "two", "yes", "uncaptured"]);
  });

  it("has no missing answer of that run's, bound before or by the publisher", async () => {
    for (const bound of [true, false]) {
      const m = await machine();
      const conversation = `talk-${m.project}-scout`;
      const transcript = join(m.home, `${conversation}.jsonl`);
      const cook = await m.session("cook", { conversation, transcript });
      noteStop(cook.run, conversation, { turn: "t1", said: "cook's" }, Date.now() - 60_000);
      writeRecord(m.sessions, "cook", { ended: new Date().toISOString() });
      const scout = await talker(m, "scout", [typed("one")]);
      if (bound) await call(db, "console.bind", { project: m.project, name: "scout", conversation });
      scout.stop("lost", "t1", 50_000);
      await m.start();
      await soon(() => textsOf(m)).toEqual(["one", "uncaptured"]);
      await soon(() => cook.file()).toBeNull();
      expect(await textsOf(m)).toEqual(["one", "uncaptured"]);
    }
  });
});

it("a conversation the hub gives no owner holds up no other, and is asked for again", async () => {
  const m = await machine();
  const scout = await talker(m, "scout", [typed("one")]);
  await talker(m, "cook", [typed("two")]);
  let refuses = true;
  const { lines } = await m.start({
    // Given, the start isn't waited for: a pass is clean only once the hub gives it.
    connectTo: async () => ({ ...db, end: async () => {}, abort: undefined }),
    seam: async (on, op, args) => {
      if (op === "console.bind" && args.conversation === scout.conversation && refuses)
        throw new Error("no such conversation");
      return call(on, op, args);
    },
  });
  await soon(() => textsOf(m)).toEqual(["two"]);
  await soon(() => lines.join()).toContain("has no owner: no such conversation");
  refuses = false;
  await soon(async () => (await textsOf(m)).sort()).toEqual(["one", "two"]);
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

  it("keeps its run file while its folder can't be entered after the close, and is told as that", async () => {
    const m = await machine();
    const shut = join(m.home, "shut");
    mkdirSync(shut);
    const transcript = join(shut, "talk.jsonl");
    writeFileSync(transcript, jsonl([typed("one")]));
    utimesSync(transcript, new Date(), new Date(Date.now() - 60_000));
    const scout = await m.session("scout", { conversation: `shut-${m.project}`, transcript });
    writeRecord(m.sessions, "scout", { ended: new Date().toISOString() });
    onTestFinished(() => chmodSync(shut, 0o700));
    const { called, lines } = await m.start({
      seam: async (on, op, args) => {
        const got = await call(on, op, args);
        if (op === "run_turns.append" && args.closedAt) chmodSync(shut, 0o000);
        return got;
      },
    });
    await soon(() => lines.join("\n")).toContain("isn't published now: EACCES");
    const passes = () => called.filter((op) => op === "console.queued").length;
    const before = passes();
    await soon(passes).toBeGreaterThan(before + 3);
    expect(scout.file()).not.toBeNull();
    chmodSync(shut, 0o700);
    await soon(() => scout.file()).toBeNull();
  });

  it("whose file goes missing as it is closed is kept for, and what it says once it is back comes", async () => {
    const m = await machine();
    const scout = await talker(m, "scout", [typed("one")]);
    scout.rest();
    scout.end();
    const away = `${scout.talk}.away`;
    let gone = false;
    const { called, lines } = await m.start({
      seam: async (on, op, args) => {
        const got = await call(on, op, args);
        if (op === "run_turns.append" && args.closedAt && !gone) {
          gone = true;
          renameSync(scout.talk, away);
        }
        return got;
      },
    });
    await soon(() => lines.join("\n")).toContain("can't be checked: ENOENT");
    const passes = () => called.filter((op) => op === "console.queued").length;
    const before = passes();
    await soon(passes).toBeGreaterThan(before + 3);
    expect(scout.file()).not.toBeNull();
    appendFileSync(away, jsonl([answer("two")]));
    renameSync(away, scout.talk);
    await soon(() => textsOf(m)).toEqual(["one", "two"]);
  });

  it("in a folder that can't be entered for 30 days is given up, and why is told", async () => {
    const m = await machine();
    const shut = join(m.home, "shut");
    mkdirSync(shut, { mode: 0o000 });
    onTestFinished(() => chmodSync(shut, 0o700));
    const transcript = join(shut, "talk.jsonl");
    const scout = await m.session("scout", { conversation: `shut-${m.project}`, transcript });
    writeRecord(m.sessions, "scout", { ended: new Date().toISOString() });
    const { lines } = await m.start({ now: () => Date.now() + 31 * DAY });
    await soon(() => scout.file()).toBeNull();
    expect(lines.join("\n")).toMatch(/can't be checked: EACCES.*shut\/talk\.jsonl/);
    expect(lines.join("\n")).toContain("given up");
  });

  it("is kept while any file its launch had it in is young, though the one it was in last is over 30 days old", async () => {
    const m = await machine();
    const old = join(m.home, "old.jsonl");
    writeFileSync(old, jsonl([typed("one")]));
    utimesSync(old, new Date(), new Date(Date.now() - 31 * DAY));
    const scout = await talker(m, "scout", [typed("two"), answer("unread till now")]);
    const { conversation, run, socket } = scout;
    chat.bindRun(run, { conversation, transcript: old, socket: `${socket}-woken` }, "", {});
    scout.rest();
    scout.end();
    const { held, open } = gate();
    const { called } = await m.start({
      seam: async (on, op, args) => {
        if (op === "run_turns.positions") await held;
        return call(on, op, args);
      },
    });
    const passes = () => called.filter((op) => op === "console.queued").length;
    await soon(passes).toBeGreaterThan(3);
    expect(scout.file()).not.toBeNull();
    open();
    await soon(async () => (await textsOf(m)).sort()).toEqual(["one", "two", "unread till now"]);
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

it("a connection still opening at the stop is waited for no longer than its time, and closed if it comes", async () => {
  const m = await machine();
  await talker(m, "scout", [typed("one")]);
  const { held, open } = gate();
  let connects = 0;
  let closed = 0;
  const { stop, called } = await m.start({
    // The sent files' (told by its longer limit) is there at once; of the others the courier's own is first, then the
    // publisher's.
    connectTo: /** @type {any} */ (
      async (/** @type {any[]} */ ...[, { env }]) => {
        if (env.RISA_HUB_QUERY_SECS === "120") return { ...db, end: async () => {}, abort: undefined };
        const late = ++connects > 1;
        if (late) await held;
        return { ...db, end: async () => void (closed += late ? 1 : 0), abort: undefined };
      }
    ),
  });
  await soon(() => connects).toBe(2);
  await stop();
  open();
  await soon(() => closed).toBe(1);
  expect(called.filter((op) => op.startsWith("run_turns."))).toEqual([]);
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
