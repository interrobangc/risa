// An ask's life on files (asks.ts, ask-record.ts, ask-text.ts): filed, answered, settled, dismissed,
// each under its lock, and its words.
import { existsSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import {
  AskError,
  answerAsk,
  awaitsAnswer,
  clock,
  createAsk,
  dismissAsk,
  endReport,
  formatAsks,
  formatAsksShort,
  getAsk,
  isListed,
  listAsks,
  settleAsk,
  settleDue,
  shorten,
} from "./door.ts";
import { withAskLock } from "./asks-store.ts";
import { archiveAsks, expireReports } from "./tidy.ts";
import { markAskerPush, markPushed, markRelayed } from "./reach-marks.ts";
import { relayPlan } from "./reach.ts";
import { age } from "../shared/age.ts";
import { spawnGroup, testTempDir } from "../test-support/test-temp.mjs";
import { isLateCard } from "../planning/door.ts";
import { whoIsLive } from "../sessions/coordinator-live.ts";

/** SESSIONS as facts are handed in. */
const withLive = (/** @type {any} */ facts) => ({ ...facts, live: whoIsLive(facts.sessions ?? []) });

const ASKS = new URL("../attention/door.ts", import.meta.url).href;
let dir;
beforeEach(() => (dir = join(testTempDir("asks-test-"), "asks")));

const question = (extra = {}) =>
  createAsk(dir, {
    kind: "question",
    topic: "demo",
    text: "Land now?",
    session: "prd-demo",
    options: ["yes", "wait for the check"],
    recommended: "yes",
    ...extra,
  });
const report = () => createAsk(dir, { kind: "report", topic: "demo", text: "Wave 1 landed." });

describe("createAsk", () => {
  it("numbers ids a1, a2, … and stores the fields", () => {
    const a = question({ now: Date.parse("2026-11-21T10:00:00Z") });
    expect(a).toEqual({
      id: "a1",
      kind: "question",
      session: "prd-demo",
      topic: "demo",
      text: "Land now?",
      options: ["yes", "wait for the check"],
      recommended: "yes",
      defaults: false,
      defaultAt: null,
      askedAt: "2026-11-21T10:00:00.000Z",
      blocks: "now",
      relayedAt: null,
      needsUser: true,
      needsUserAt: "2026-11-21T10:00:00.000Z",
      answer: null,
      answeredAt: null,
      defaulted: false,
      doneAt: null,
    });
    expect(report().id).toBe("a2");
    expect(getAsk(dir, "a1")).toEqual(a);
    expect(readdirSync(dir).sort()).toEqual(["a1.json", "a2.json"]);
  });

  it("takes the next id after the highest, and skips one another create took", () => {
    question();
    writeFileSync(join(dir, "a7.json"), JSON.stringify({ id: "a7", kind: "report", options: [] }));
    expect(report().id).toBe("a8");
  });

  it("gives creates at once different ids", async () => {
    const script = `import { createAsk } from ${JSON.stringify(ASKS)};
      console.log(createAsk(process.argv[1], { kind: "report", topic: "t", text: "r" }).id);`;
    const runs = Array.from(
      { length: 8 },
      () =>
        new Promise((resolve, reject) => {
          const c = spawnGroup(process.execPath, ["--input-type=module", "-e", script, dir]);
          let out = "";
          c.stdout.on("data", (d) => (out += d));
          c.on("exit", (code) => (code === 0 ? resolve(out.trim()) : reject(new Error(`exit ${code}`))));
        }),
    );
    const ids = await Promise.all(runs);
    expect(new Set(ids).size).toBe(8);
    expect(listAsks(dir, { owed: isLateCard })).toHaveLength(8);
    expect(readdirSync(dir).filter((n) => n.startsWith(".tmp"))).toEqual([]);
  });

  it("takes a recommendation by number, and refuses a bad one", () => {
    expect(question({ recommended: "2" }).recommended).toBe("wait for the check");
    expect(() => question({ recommended: "no" })).toThrow(AskError);
    expect(() => question({ recommended: "3" })).toThrow(/isn't one of the options/);
  });

  it("refuses a report with options, no text, no topic, an unknown kind", () => {
    expect(() => createAsk(dir, { kind: "report", topic: "t", text: "r", options: ["a"] })).toThrow(
      /no options/,
    );
    expect(() => createAsk(dir, { kind: "question", topic: "t", text: " " })).toThrow(/needs its text/);
    expect(() => createAsk(dir, { kind: "question", topic: "", text: "q" })).toThrow(/topic/);
    expect(() => createAsk(dir, { kind: "note", topic: "t", text: "q" })).toThrow(/unknown kind/);
  });
});

describe("answerAsk and dismissAsk", () => {
  it("answers by an option's number", () => {
    question();
    const a = answerAsk(dir, "a1", "2", { now: Date.parse("2026-11-21T11:00:00Z") });
    expect(a.answer).toBe("wait for the check");
    expect(a.answeredAt).toBe("2026-11-21T11:00:00.000Z");
    expect(getAsk(dir, "a1").answer).toBe("wait for the check");
  });

  it("answers in words, and a number past the options is words too", () => {
    question();
    expect(answerAsk(dir, "a1", "  yes, but after lunch ").answer).toBe("yes, but after lunch");
    question();
    expect(answerAsk(dir, "a2", "5").answer).toBe("5");
  });

  it("refuses an unknown id, a second answer, a report, a dismissed question, an empty answer", () => {
    expect(() => answerAsk(dir, "a9", "1")).toThrow(/no ask a9/);
    expect(() => answerAsk(dir, "../x", "1")).toThrow(/no ask/);
    question();
    expect(() => answerAsk(dir, "a1", " ")).toThrow(/needs a number or some text/);
    answerAsk(dir, "a1", "1");
    expect(() => answerAsk(dir, "a1", "2")).toThrow(/already answered: yes/);
    expect(getAsk(dir, "a1").answer).toBe("yes");
    report();
    expect(() => answerAsk(dir, "a2", "ok")).toThrow(/is a report/);
    question();
    dismissAsk(dir, "a3");
    expect(() => answerAsk(dir, "a3", "1")).toThrow(/dismissed/);
  });

  it("lists only open asks: an answered question and a dismissed report leave", () => {
    question();
    report();
    question();
    expect(listAsks(dir, { owed: isLateCard }).map((a) => a.id)).toEqual(["a1", "a2", "a3"]);
    answerAsk(dir, "a1", "1");
    dismissAsk(dir, "a2");
    expect(listAsks(dir, { owed: isLateCard }).map((a) => a.id)).toEqual(["a3"]);
    expect(listAsks(dir, { all: true }).map((a) => a.id)).toEqual(["a1", "a2", "a3"]);
    expect(() => dismissAsk(dir, "a2")).toThrow(/already dismissed/);
    expect(() => dismissAsk(dir, "a4")).toThrow(/no ask a4/);
  });

  it("lists nothing when the directory doesn't exist yet", () => {
    expect(listAsks(dir, { owed: isLateCard })).toEqual([]);
  });
});

describe("formatting", () => {
  it("prints each ask with its topic, age, numbered options and the recommendation", () => {
    const now = Date.parse("2026-11-21T10:00:00Z");
    question({ now: now - 12 * 60_000 });
    createAsk(dir, {
      kind: "report",
      topic: "other",
      text: "Landed.\nTry the list.",
      now: now - 3 * 3600_000,
    });
    expect(formatAsks(listAsks(dir, { owed: isLateCard }), isLateCard, now)).toBe(
      [
        "a1  question  demo  12m ago, prd-demo",
        "    Land now?",
        "    1. yes  (recommended)",
        "    2. wait for the check",
        "",
        "a2  report  other  3h ago",
        "    Landed.",
        "    Try the list.",
      ].join("\n"),
    );
    expect(formatAsks([], isLateCard)).toBe("No open asks.");
    expect(formatAsksShort([])).toBe("No open asks.");
    const q = (id, mins) => ({
      id,
      kind: "question",
      topic: "t",
      askedAt: new Date(now - mins * 60000).toISOString(),
    });
    expect(
      formatAsksShort(
        [q("a2", 5), q("a1", 60), { ...q("a3", 9), kind: "report" }, { ...q("a4", 9), defaulted: true }],
        now,
      ),
    ).toBe(
      `2 open questions (a1 t ${age(new Date(now - 3600000).toISOString(), now)}, a2 t ${age(new Date(now - 300000).toISOString(), now)}), 1 report, 1 decided for you.`,
    );
  });

  describe("the skeptic's decided line", () => {
    const now = Date.parse("2026-11-21T10:00:00Z");
    const decided = (skeptic) =>
      question({ recommended: null, skeptic, chose: "yes", now: now - 5 * 60_000 });
    const line = () =>
      formatAsks(listAsks(dir, { owed: isLateCard }), isLateCard, now)
        .split("\n")
        .find((l) => l.includes("→"));
    const at = clock(new Date(now - 5 * 60_000).toISOString());

    it("names Fable, the trigger and the id for a hard record", () => {
      decided({ id: "s7", kind: "hard", trigger: "running", verdict: "decide", why: "the cap is spent" });
      expect(line()).toBe(`    → Fable chose "yes" at ${at}, 5m ago (HARD running, s7): the cap is spent`);
    });

    it("keeps a skeptic chose for an ask record", () => {
      decided({ id: "s2", kind: "ask", verdict: "decide", why: "reversible" });
      expect(line()).toBe(`    → a skeptic chose "yes" at ${at}, 5m ago: reversible`);
    });

    it("keeps a skeptic chose for an ask filed before kinds were kept", () => {
      decided({ id: "s1", verdict: "decide", why: "reversible" });
      expect(line()).toBe(`    → a skeptic chose "yes" at ${at}, 5m ago: reversible`);
    });
  });

  it("ages and shortens", () => {
    const t = "2026-11-21T10:00:00Z";
    expect(age(t, Date.parse(t) + 45_000)).toBe("45s");
    expect(age(t, Date.parse(t) + 2 * 86400_000)).toBe("2d");
    expect(shorten("a\n  b")).toBe("a b");
    expect(shorten("x".repeat(20), 10)).toBe("xxxxxxxxx…");
  });
});

describe("defaults", () => {
  const T = Date.parse("2026-11-21T10:00:00Z");
  const MIN = 60_000;
  const defaulting = (extra = {}) => question({ defaults: true, now: T, ...extra });

  it("records whether it may default and when: askedAt plus the wait", () => {
    expect(defaulting()).toMatchObject({ defaults: true, defaultAt: "2026-11-21T10:30:00.000Z" });
    expect(defaulting({ waitMin: 5 }).defaultAt).toBe("2026-11-21T10:05:00.000Z");
    expect(question()).toMatchObject({ defaults: false, defaultAt: null });
  });

  it("needs a recommendation, and a report never defaults", () => {
    expect(() => question({ defaults: true, recommended: null })).toThrow(/needs a recommendation/);
    expect(() => createAsk(dir, { kind: "report", topic: "t", text: "r", defaults: true })).toThrow(/report/);
    expect(listAsks(dir, { owed: isLateCard })).toEqual([]);
  });

  it("settles to its recommendation once due, and not before", () => {
    defaulting();
    const early = settleAsk(dir, "a1", { now: T + 29 * MIN });
    expect(early).toMatchObject({ settled: false });
    expect(early.why).toMatch(/^not due until /);
    expect(getAsk(dir, "a1").answeredAt).toBe(null);
    const due = settleAsk(dir, "a1", { now: T + 30 * MIN });
    expect(due.settled).toBe(true);
    expect(getAsk(dir, "a1")).toMatchObject({
      answer: "yes",
      answeredAt: "2026-11-21T10:30:00.000Z",
      defaulted: true,
    });
    // A second settle changes nothing.
    expect(settleAsk(dir, "a1", { now: T + 60 * MIN })).toMatchObject({
      settled: false,
      why: "already defaulted",
    });
    expect(getAsk(dir, "a1").answeredAt).toBe("2026-11-21T10:30:00.000Z");
  });

  it("settling an answered or dismissed ask changes nothing", () => {
    defaulting();
    answerAsk(dir, "a1", "2", { now: T + MIN });
    expect(settleAsk(dir, "a1", { now: T + 31 * MIN })).toMatchObject({ settled: false, why: "answered" });
    expect(getAsk(dir, "a1")).toMatchObject({ answer: "wait for the check", defaulted: false });
    defaulting();
    dismissAsk(dir, "a2", { now: T + MIN });
    expect(settleAsk(dir, "a2", { now: T + 31 * MIN })).toMatchObject({ settled: false, why: "dismissed" });
    expect(getAsk(dir, "a2")).toMatchObject({ answer: null, defaulted: false });
  });

  describe("first told after filing (RISA-3479)", () => {
    const routed = (extra = {}) => defaulting({ push: "go-between", blocks: "soon", ...extra });
    const dueFrom = (id, min) => {
      expect(settleAsk(dir, id, { now: T + min * MIN - 1 }).settled).toBe(false);
      expect(settleAsk(dir, id, { now: T + min * MIN }).settled).toBe(true);
    };

    it("pushed by its asker, relayed, or pushed by the dispatcher: the full wait from then", () => {
      const asker = markAskerPush(dir, routed().id, { now: T + 10 * MIN });
      expect(asker.pushed).toBe(true);
      dueFrom("a1", 40);
      markRelayed(dir, routed().id, { now: T + 10 * MIN });
      dueFrom("a2", 40);
      markPushed(dir, routed({ push: "dispatcher" }).id, T + 10 * MIN);
      dueFrom("a3", 40);
    });

    it("a second telling doesn't move it again", () => {
      const { id } = routed();
      markRelayed(dir, id, { now: T + 10 * MIN });
      markPushed(dir, id, T + 20 * MIN);
      markRelayed(dir, id, { now: T + 25 * MIN });
      dueFrom(id, 40);
    });

    it("one nobody is told of, or its asker pushed at filing (no push field), keeps its filed time", () => {
      dueFrom(routed().id, 30);
      const { id } = defaulting();
      markRelayed(dir, id, { now: T + 10 * MIN });
      dueFrom(id, 30);
    });

    it("a waiting or an already defaulted question is untouched", () => {
      const waits = question({ now: T, push: "go-between" });
      expect(markRelayed(dir, waits.id, { now: T + 10 * MIN }).defaultAt).toBe(null);
      const { id, defaultAt } = routed();
      settleAsk(dir, id, { now: T + 30 * MIN });
      expect(markRelayed(dir, id, { now: T + 35 * MIN })).toMatchObject({ defaultAt, defaulted: true });
    });

    it("the go-between's push line names the time the push will set", () => {
      routed({ blocks: "now" });
      const [q] = relayPlan(listAsks(dir, { owed: isLateCard }), withLive({}), T + 5 * MIN).questions;
      expect(q.pushLine).toContain(`at ${clock(new Date(T + 35 * MIN).toISOString())} unless answered`);
    });

    it("relayPlan gives the deadline markRelayed then stores: moved on a first telling, kept once told, none for one that waits", () => {
      const at = T + 5 * MIN;
      const first = routed();
      const told = routed();
      markPushed(dir, told.id, T + 2 * MIN);
      const waits = question({ now: T, push: "go-between" });
      const plan = relayPlan(listAsks(dir, { owed: isLateCard }), withLive({}), at);
      const planned = Object.fromEntries(plan.questions.map((q) => [q.id, q.defaultAt]));
      expect(planned).toEqual({
        [first.id]: new Date(T + 35 * MIN).toISOString(),
        [told.id]: new Date(T + 32 * MIN).toISOString(),
        [waits.id]: null,
      });
      for (const id of Object.keys(planned))
        expect(markRelayed(dir, id, { now: at }).defaultAt).toBe(planned[id]);
    });
  });

  it("a waiting ask never settles", () => {
    question({ now: T });
    expect(settleAsk(dir, "a1", { now: T + 1000 * MIN })).toMatchObject({
      settled: false,
      why: "waits for an answer",
    });
    expect(settleDue(dir, { now: T + 1000 * MIN })).toEqual([]);
    expect(awaitsAnswer(getAsk(dir, "a1"))).toBe(true);
  });

  it("settleDue settles only the due ones", () => {
    defaulting();
    defaulting({ waitMin: 60 });
    question({ now: T });
    expect(settleDue(dir, { now: T + 45 * MIN }).map((a) => a.id)).toEqual(["a1"]);
    expect(
      listAsks(dir, { owed: isLateCard })
        .filter(awaitsAnswer)
        .map((a) => a.id),
    ).toEqual(["a2", "a3"]);
  });

  it("a defaulted ask stays listed until dismissed, and doesn't await an answer", () => {
    defaulting();
    settleAsk(dir, "a1", { now: T + 30 * MIN });
    const a = getAsk(dir, "a1");
    expect(awaitsAnswer(a)).toBe(false);
    expect(isListed(a, isLateCard)).toBe(true);
    expect(listAsks(dir, { owed: isLateCard }).map((x) => x.id)).toEqual(["a1"]);
    dismissAsk(dir, "a1");
    expect(listAsks(dir, { owed: isLateCard })).toEqual([]);
  });

  it("a defaulted ask can't be answered, and says why", () => {
    defaulting();
    settleAsk(dir, "a1", { now: T + 30 * MIN });
    expect(() => answerAsk(dir, "a1", "2")).toThrow(
      /was decided for you: it took "yes" at .* can't be answered/,
    );
    expect(getAsk(dir, "a1").answer).toBe("yes");
  });

  it("the lock: a held one makes the others wait, then give up; a dead holder's is taken over", () => {
    defaulting();
    withAskLock(dir, "a1", () => {
      expect(() => answerAsk(dir, "a1", "2", { lockWaitMs: 100 })).toThrow(/a1 is busy/);
      expect(() => settleAsk(dir, "a1", { now: T + 31 * MIN, lockWaitMs: 100 })).toThrow(/a1 is busy/);
    });
    expect(getAsk(dir, "a1").answeredAt).toBe(null);
    // A holder that died leaves its lock behind: the next one takes it over.
    writeFileSync(join(dir, ".a1.lock"), "999999 gone");
    expect(answerAsk(dir, "a1", "1", { lockWaitMs: 100 }).answer).toBe("yes");
    expect(readdirSync(dir).filter((n) => n.endsWith(".lock"))).toEqual([]);
  });

  // Spin (blocking, as withAskLock's hook runs synchronously) until a file appears.
  const waitFile = (path) => {
    const end = Date.now() + 10_000;
    while (!existsSync(path)) {
      if (Date.now() > end) throw new Error(`timed out waiting for ${path}`);
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
    }
  };
  const leftovers = () => readdirSync(dir).filter((n) => n.endsWith(".lock") || n.endsWith(".takeover"));

  it("a lock taken fresh after the stale check is never removed by the taker that saw it stale", () => {
    defaulting();
    const lock = join(dir, ".a1.lock");
    writeFileSync(lock, "999999 gone");
    let ran = false;
    let hooked = 0;
    expect(() =>
      withAskLock(dir, "a1", () => (ran = true), {
        waitMs: 100,
        afterStaleCheck: () => {
          if (hooked++) return;
          // Another taker removes the stale lock and takes it fresh in between.
          rmSync(lock);
          writeFileSync(lock, `${process.pid} fresh`, { flag: "wx" });
        },
      }),
    ).toThrow(/a1 is busy/);
    expect(ran).toBe(false);
    expect(readFileSync(lock, "utf8")).toBe(`${process.pid} fresh`);
    expect(leftovers()).toEqual([".a1.lock"]);
  });

  it("two takers racing over one stale lock end with exactly one holder", async () => {
    defaulting();
    const lock = join(dir, ".a1.lock");
    writeFileSync(lock, "999999 gone");
    const f = (name) => join(dir, name);
    // The other taker: judges the lock stale, waits until this one has too, then
    // takes it over and holds it until told to go.
    const child = spawnGroup(process.execPath, [
      "--input-type=module",
      "-e",
      `import { existsSync, writeFileSync } from "node:fs";
      import { withAskLock } from ${JSON.stringify(new URL("./asks-store.ts", import.meta.url).pathname)};
      const dir = process.argv[1];
      const wait = (n) => { while (!existsSync(dir + "/" + n)) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10); };
      let hooked = false;
      withAskLock(dir, "a1", () => { writeFileSync(dir + "/held", ""); wait("go"); }, {
        afterStaleCheck: () => { if (hooked) return; hooked = true; writeFileSync(dir + "/child-stale", ""); wait("parent-stale"); },
      });
      console.log("held");`,
      dir,
    ]);
    let out = "";
    let err = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (err += d));
    const exited = new Promise((resolve) => child.on("exit", resolve));
    let ran = false;
    let hooked = false;
    let whileHeld;
    try {
      expect(() =>
        withAskLock(dir, "a1", () => (ran = true), {
          waitMs: 200,
          afterStaleCheck: () => {
            if (hooked) return;
            hooked = true;
            // Both have judged the same lock stale; the child takes it over first.
            writeFileSync(f("parent-stale"), "");
            waitFile(f("child-stale"));
            waitFile(f("held"));
          },
        }),
      ).toThrow(/a1 is busy/);
      whileHeld = readFileSync(lock, "utf8");
    } finally {
      writeFileSync(f("go"), "");
    }
    expect(await exited, err).toBe(0);
    expect(out.trim()).toBe("held");
    expect(ran).toBe(false);
    expect(whileHeld.split(" ")[0]).toBe(String(child.pid));
    expect(leftovers()).toEqual([]);
  });

  it("a takeover mutex makes other takers wait; one left by a dead taker is cleared once old", () => {
    defaulting();
    const lock = join(dir, ".a1.lock");
    const mutex = join(dir, ".a1.takeover");
    writeFileSync(lock, "999999 gone");
    writeFileSync(mutex, "999998");
    // Another taker is inside the mutex: this one leaves the lock alone and gives up.
    expect(() => answerAsk(dir, "a1", "1", { lockWaitMs: 100 })).toThrow(/a1 is busy/);
    expect(readFileSync(lock, "utf8")).toBe("999999 gone");
    // That taker died inside it: once old, the mutex is cleared and the lock taken over.
    const old = new Date(Date.now() - 60_000);
    utimesSync(mutex, old, old);
    expect(answerAsk(dir, "a1", "1", { lockWaitMs: 100 }).answer).toBe("yes");
    expect(leftovers()).toEqual([]);
  });

  it("an answer and a settle racing for one ask leave exactly one, and the loser reports it", async () => {
    defaulting();
    // Hold the exclusive step while both start, then let go: they race for it.
    const lock = join(dir, ".a1.lock");
    writeFileSync(lock, `${process.pid} the-test`);
    const due = T + 31 * MIN;
    const node = (script) =>
      new Promise((resolve) => {
        const c = spawnGroup(process.execPath, ["--input-type=module", "-e", script, dir]);
        let out = "";
        let err = "";
        c.stdout.on("data", (d) => (out += d));
        c.stderr.on("data", (d) => (err += d));
        c.on("exit", (code) => resolve({ code, out: out.trim(), err }));
      });
    const answering = node(`import { answerAsk } from ${JSON.stringify(ASKS)};
      try { answerAsk(process.argv[1], "a1", "2"); console.log("answered"); }
      catch (e) { console.log("lost: " + e.message); }`);
    const settling = node(`import { settleAsk } from ${JSON.stringify(ASKS)};
      const r = settleAsk(process.argv[1], "a1", { now: ${due} });
      console.log(r.settled ? "settled" : "lost: " + r.why);`);
    await new Promise((r) => setTimeout(r, 400));
    // Neither wrote while the step was held.
    expect(getAsk(dir, "a1").answeredAt).toBe(null);
    rmSync(lock);
    const [a, b] = await Promise.all([answering, settling]);
    expect(a.code, a.err).toBe(0);
    expect(b.code, b.err).toBe(0);
    const final = getAsk(dir, "a1");
    if (a.out === "answered") {
      expect(b.out).toBe("lost: answered");
      expect(final).toMatchObject({ answer: "wait for the check", defaulted: false });
    } else {
      expect(a.out).toMatch(/^lost: a1 was decided for you/);
      expect(b.out).toBe("settled");
      expect(final).toMatchObject({ answer: "yes", defaulted: true });
    }
    expect(readdirSync(dir).filter((n) => n.endsWith(".lock"))).toEqual([]);
  });

  it("the listing shows the countdown, due once past, and the decided part", () => {
    defaulting();
    defaulting();
    settleAsk(dir, "a2", { now: T + 30 * MIN });
    const at = clock("2026-11-21T10:30:00Z");
    expect(formatAsks(listAsks(dir, { owed: isLateCard }), isLateCard, T + 12 * MIN)).toContain(
      `a1  question  demo  12m ago, prd-demo, takes "yes" in 18m (at ${at}) unless answered`,
    );
    const later = formatAsks(listAsks(dir, { owed: isLateCard }), isLateCard, T + 40 * MIN);
    expect(later).toContain(`a1  question  demo  40m ago, prd-demo, takes "yes": due (still answerable)`);
    const [open, decided] = later.split("\n\nDECIDED FOR YOU");
    expect(open).not.toContain("a2 ");
    expect(decided).toContain("a2  question  demo  40m ago, prd-demo");
    expect(decided).toContain(`    → took "yes" at ${at}, 10m ago, unanswered`);
  });
});

describe("endReport", () => {
  const T0 = Date.parse("2026-11-21T10:00:00Z");
  const at = (/** @type {number} */ days) => new Date(T0 + days * 86_400_000).toISOString();
  const end = (/** @type {string} */ id) => endReport(dir, id, { now: T0 + 86_400_000 });

  it("marks an open report done and ended, and a dismissed one ended as of its dismissal", () => {
    const [open, dismissed] = [report().id, report().id];
    dismissAsk(dir, dismissed, { now: T0 });
    expect([end(open), end(dismissed)]).toEqual([true, true]);
    expect(getAsk(dir, open)).toMatchObject({ ended: true, doneAt: at(1) });
    expect(getAsk(dir, dismissed)).toMatchObject({ ended: true, doneAt: at(0) });
  });

  it("leaves a dismissed one as it is when only an open one is to end", () => {
    const [open, dismissed] = [report().id, report().id];
    dismissAsk(dir, dismissed, { now: T0 });
    const only = (/** @type {string} */ id) => endReport(dir, id, { now: T0, openOnly: true });
    expect([only(open), only(dismissed)]).toEqual([true, false]);
    expect(getAsk(dir, dismissed)).not.toHaveProperty("ended");
  });

  it("leaves one expired, ended already, archived or gone as it is, and refuses a question", () => {
    const [expired, ended, archived] = [report(), report(), report()].map((r) => r.id);
    endReport(dir, ended, { now: T0 });
    dismissAsk(dir, archived, { now: T0 });
    archiveAsks(dir, { owed: isLateCard, now: T0 + 5 * 86_400_000 });
    expireReports(dir, { now: Date.now() + 9 * 86_400_000, fromOrchestrator: () => false });
    for (const id of [expired, ended, archived]) {
      const before = getAsk(dir, id);
      expect([end(id), getAsk(dir, id)]).toEqual([false, before]);
    }
    expect(getAsk(dir, expired)).not.toHaveProperty("ended");
    expect(end("a99")).toBe(false);
    expect(() => end(question().id)).toThrow(AskError);
  });
});
