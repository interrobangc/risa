// The asks store (asks.ts) against a throwaway directory.
import { spawn } from "node:child_process";
import { existsSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import {
  AskError,
  answerAsk,
  archiveAsks,
  awaitsAnswer,
  blocksOf,
  clock,
  createAsk,
  dismissAsk,
  expireReports,
  factsPaths,
  formatAsks,
  formatAsksShort,
  formatReview,
  formatRelay,
  getAsk,
  goBetweenLive,
  isArchivable,
  isExpired,
  isLandedReport,
  isLandingReport,
  isListed,
  landingCommitOf,
  listAsks,
  markAskerPush,
  markPushed,
  markRelayed,
  movedPastWhy,
  rankAsks,
  relayOverdue,
  relayPlan,
  reviewGroup,
  settleAsk,
  settleDue,
  shorten,
  tidyAsks,
  withAskLock,
} from "./asks.ts";
import { age } from "../shared/age.ts";
import { toolCmd } from "../config/config.ts";
import { runGroup, testTempDir } from "../test-support/test-temp.mjs";

const ASKS = new URL("./asks.ts", import.meta.url).href;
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
          const c = spawn(process.execPath, ["--input-type=module", "-e", script, dir]);
          let out = "";
          c.stdout.on("data", (d) => (out += d));
          c.on("exit", (code) => (code === 0 ? resolve(out.trim()) : reject(new Error(`exit ${code}`))));
        }),
    );
    const ids = await Promise.all(runs);
    expect(new Set(ids).size).toBe(8);
    expect(listAsks(dir)).toHaveLength(8);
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
    expect(listAsks(dir).map((a) => a.id)).toEqual(["a1", "a2", "a3"]);
    answerAsk(dir, "a1", "1");
    dismissAsk(dir, "a2");
    expect(listAsks(dir).map((a) => a.id)).toEqual(["a3"]);
    expect(listAsks(dir, { all: true }).map((a) => a.id)).toEqual(["a1", "a2", "a3"]);
    expect(() => dismissAsk(dir, "a2")).toThrow(/already dismissed/);
    expect(() => dismissAsk(dir, "a4")).toThrow(/no ask a4/);
  });

  it("lists nothing when the directory doesn't exist yet", () => {
    expect(listAsks(dir)).toEqual([]);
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
    expect(formatAsks(listAsks(dir), now)).toBe(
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
    expect(formatAsks([])).toBe("No open asks.");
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
      formatAsks(listAsks(dir), now)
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
    expect(listAsks(dir)).toEqual([]);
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
      const [q] = relayPlan(listAsks(dir), {}, T + 5 * MIN).questions;
      expect(q.pushLine).toContain(`at ${clock(new Date(T + 35 * MIN).toISOString())} unless answered`);
    });

    it("relayPlan gives the deadline markRelayed then stores: moved on a first telling, kept once told, none for one that waits", () => {
      const at = T + 5 * MIN;
      const first = routed();
      const told = routed();
      markPushed(dir, told.id, T + 2 * MIN);
      const waits = question({ now: T, push: "go-between" });
      const plan = relayPlan(listAsks(dir), {}, at);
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
      listAsks(dir)
        .filter(awaitsAnswer)
        .map((a) => a.id),
    ).toEqual(["a2", "a3"]);
  });

  it("a defaulted ask stays listed until dismissed, and doesn't await an answer", () => {
    defaulting();
    settleAsk(dir, "a1", { now: T + 30 * MIN });
    const a = getAsk(dir, "a1");
    expect(awaitsAnswer(a)).toBe(false);
    expect(isListed(a)).toBe(true);
    expect(listAsks(dir).map((x) => x.id)).toEqual(["a1"]);
    dismissAsk(dir, "a1");
    expect(listAsks(dir)).toEqual([]);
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
    const child = spawn(process.execPath, [
      "--input-type=module",
      "-e",
      `import { existsSync, writeFileSync } from "node:fs";
      import { withAskLock } from ${JSON.stringify(ASKS)};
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
        const c = spawn(process.execPath, ["--input-type=module", "-e", script, dir]);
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
    expect(formatAsks(listAsks(dir), T + 12 * MIN)).toContain(
      `a1  question  demo  12m ago, prd-demo, takes "yes" in 18m (at ${at}) unless answered`,
    );
    const later = formatAsks(listAsks(dir), T + 40 * MIN);
    expect(later).toContain(`a1  question  demo  40m ago, prd-demo, takes "yes": due (still answerable)`);
    const [open, decided] = later.split("\n\nDECIDED FOR YOU");
    expect(open).not.toContain("a2 ");
    expect(decided).toContain("a2  question  demo  40m ago, prd-demo");
    expect(decided).toContain(`    → took "yes" at ${at}, 10m ago, unanswered`);
  });
});

describe("blocks and ranking", () => {
  const T0 = Date.parse("2026-11-21T10:00:00Z");
  const q = (blocks, extra = {}) => question({ blocks, now: T0, ...extra });
  const ranks = (facts) => rankAsks(listAsks(dir), facts).map((a) => [a.id, a.urgency, a.reasons]);

  it("createAsk stores blocks (default now), refuses it on a report and refuses later", () => {
    expect(question().blocks).toBe("now");
    expect(q("soon")).toMatchObject({ blocks: "soon", relayedAt: null });
    expect(() => createAsk(dir, { kind: "report", topic: "t", text: "r", blocks: "no" })).toThrow(
      /report blocks nothing/,
    );
    expect(() => q("later")).toThrow(/blocks is one of now, soon, no, not later/);
    expect(report()).not.toHaveProperty("blocks");
  });

  it("an ask file without the field reads now", () => {
    question(); // makes the folder
    writeFileSync(
      join(dir, "a9.json"),
      JSON.stringify({ id: "a9", kind: "question", topic: "t", text: "old?", options: [] }),
    );
    expect(blocksOf(getAsk(dir, "a9"))).toBe("now");
    expect(blocksOf({ kind: "report" })).toBeNull();
  });

  it("orders a no, a soon and a now question by urgency", () => {
    q("no");
    q("soon");
    q("now");
    expect(ranks({})).toEqual([
      ["a3", "now", []],
      ["a2", "soon", []],
      ["a1", "no", []],
    ]);
  });

  it("raises a soon question from a live prd session: holds a slot", () => {
    q("soon", { session: "prd-x", topic: "x" });
    expect(ranks({ sessions: [{ name: "prd-x", kind: "prd", topic: "x", live: true }] })).toEqual([
      ["a1", "now", ["holds a slot"]],
    ]);
  });

  it("keeps a no question from a live prd session at no, raised only by its own wait (RISA-1730)", () => {
    q("no", { session: "prd-x", topic: "x" });
    q("soon", { session: "prd-x", topic: "x" });
    const sessions = [{ name: "prd-x", kind: "prd", topic: "x", live: true, pid: 100 }];
    expect(ranks({ sessions })).toEqual([
      ["a2", "now", ["holds a slot"]],
      ["a1", "no", ["holds a slot"]],
    ]);
    const table = new Map([[200, { ppid: 100, args: "node ask.mjs ask --wait a1" }]]);
    expect(ranks({ sessions, table })).toEqual([
      ["a1", "now", ["its session waits on it", "holds a slot"]],
      ["a2", "now", ["holds a slot"]],
    ]);
  });

  it("raises a no question whose topic a row is after: <topic> waits on it", () => {
    q("no", { topic: "t", session: null });
    expect(
      ranks({
        rows: [
          { topic: "t2", after: ["t"] },
          { topic: "t3", after: [] },
        ],
      }),
    ).toEqual([["a1", "now", ["t2 waits on it"]]]);
  });

  it("raises a soon question its asker waits on: its session waits on it", () => {
    q("soon", { session: "plan-y" });
    q("soon", { session: "plan-y" });
    const table = new Map([
      [100, { ppid: 1, args: "claude" }],
      [200, { ppid: 100, args: "/bin/zsh -c risa ask --wait a1" }],
      [201, { ppid: 200, args: "node /x/loops/ask.mjs ask --wait a1" }],
      [300, { ppid: 1, args: "node ask.mjs ask --wait a2" }],
    ]);
    const sessions = [{ name: "plan-y", kind: "plan", live: true, pid: 100 }];
    expect(ranks({ sessions, table })).toEqual([
      ["a1", "now", ["its session waits on it"]],
      ["a2", "soon", []],
    ]);
  });

  it("names an asker whose record is dead, but not the dispatcher's", () => {
    q("soon", { session: "plan-gone" });
    createAsk(dir, {
      kind: "question",
      topic: "demo",
      text: "Q?",
      session: "dispatch",
      blocks: "soon",
      now: T0,
    });
    const sessions = [
      { name: "plan-gone", kind: "plan", live: false },
      { name: "dispatch", kind: "dispatch", live: false },
    ];
    expect(ranks({ sessions })).toEqual([
      ["a1", "soon", ["its session has ended"]],
      ["a2", "soon", []],
    ]);
  });

  it("factsPaths finds the folders from the asks folder", () => {
    const tmp = join(dir, "..");
    expect(factsPaths(join(tmp, ".loops", ".asks"), {})).toEqual({
      sessionsDir: join(tmp, ".loops", ".sessions"),
      heartbeatDir: join(tmp, ".loops", ".heartbeat"),
      main: tmp,
    });
    expect(factsPaths(join(tmp, ".loops", ".asks"), { RISA_SESSIONS_DIR: "/s/.sessions" })).toMatchObject({
      sessionsDir: "/s/.sessions",
      heartbeatDir: "/s/.heartbeat",
    });
  });

  it("breaks ties by reasons, then oldest first; reports after questions, decided ones last", () => {
    question({ blocks: "soon", defaults: true, waitMin: 0, now: T0 }); // a1: will default
    q("soon", { now: T0 + 3000, topic: "late" }); // a2
    q("soon", { now: T0 + 2000 }); // a3
    report(); // a4
    q("soon", { now: T0 + 4000, topic: "both", session: "prd-both" }); // a5
    q("soon", { now: T0 + 1000, topic: "late", session: "prd-one" }); // a6
    settleAsk(dir, "a1", { now: T0 + 60_000 });
    const facts = {
      sessions: [
        { name: "prd-both", kind: "prd", live: true },
        { name: "prd-one", kind: "plan", live: true },
      ],
      rows: [{ topic: "r", after: ["both", "late"] }],
    };
    expect(ranks(facts)).toEqual([
      ["a5", "now", ["holds a slot", "r waits on it"]],
      ["a6", "now", ["r waits on it"]],
      ["a2", "now", ["r waits on it"]],
      ["a3", "soon", []],
      ["a4", null, []],
      ["a1", null, []],
    ]);
  });

  it("formatAsks prints each question's urgency and reasons on its first line", () => {
    q("soon", { session: "prd-x", topic: "x" });
    q("no");
    const out = formatAsks(
      rankAsks(listAsks(dir), { sessions: [{ name: "prd-x", kind: "prd", live: true }] }),
      T0 + 5 * 60_000,
    );
    const firsts = out.split("\n").filter((l) => /^a\d/.test(l));
    expect(firsts).toEqual([
      "a1  question  x  5m ago, prd-x, blocks now (holds a slot)",
      "a2  question  demo  5m ago, prd-demo, blocks no",
    ]);
  });
});

describe("the go-between's relay (asks-relay)", () => {
  const T = Date.parse("2026-11-29T10:00:00Z");
  const min = 60_000;

  it("goBetweenLive: only a live record named backlog of kind backlog", () => {
    expect(goBetweenLive({ sessions: [{ name: "backlog", kind: "backlog", live: true }] })).toBe(true);
    expect(goBetweenLive({ sessions: [{ name: "backlog", kind: "backlog", live: false }] })).toBe(false);
    expect(goBetweenLive({ sessions: [{ name: "backlog-triage", kind: "backlog", live: true }] })).toBe(
      false,
    );
    expect(goBetweenLive({})).toBe(false);
  });

  it("relayOverdue: a go-between's question, unrelayed and unpushed, relayMin past filing", () => {
    const a = question({ push: "go-between", now: T });
    expect(relayOverdue(a, T + 9 * min, 10)).toBe(false);
    expect(relayOverdue(a, T + 10 * min, 10)).toBe(true);
    expect(relayOverdue({ ...a, relayedAt: "x" }, T + 20 * min, 10)).toBe(false);
    expect(relayOverdue({ ...a, pushedAt: "x" }, T + 20 * min, 10)).toBe(false);
    expect(relayOverdue({ ...a, push: undefined }, T + 20 * min, 10)).toBe(false);
    expect(relayOverdue({ ...a, answeredAt: "x" }, T + 20 * min, 10)).toBe(false);
  });

  it("relayPlan: unrelayed questions ranked, push for blocked-now go-between ones while the user is away; reports after", () => {
    const now = question({ push: "go-between", now: T });
    const soon = question({ push: "go-between", blocks: "soon", now: T });
    const pushed = question({ push: "go-between", now: T });
    markRelayed(dir, question({ push: "go-between", now: T }).id, { now: T });
    const asker = question({ now: T });
    report();
    const all = listAsks(dir).map((a) => (a.id === pushed.id ? { ...a, pushedAt: "x" } : a));
    const plan = relayPlan(all, {}, T + min, { label: () => "Captain Sisko · " });
    expect(plan.questions.map((q) => [q.id, q.push])).toEqual([
      [now.id, true],
      [pushed.id, false],
      [asker.id, false],
      [soon.id, false],
    ]);
    expect(plan.questions[0].pushLine).toBe("Now send a PushNotification: Captain Sisko · demo: Land now?");
    expect(plan.reports.map((r) => r.kind)).toEqual(["report"]);
    const active = relayPlan(all, { promptAt: new Date(T).toISOString() }, T + min, { idleMin: 10 });
    expect(active.questions.every((q) => !q.push)).toBe(true);
    const idle = relayPlan(all, { promptAt: new Date(T).toISOString() }, T + 11 * min, { idleMin: 10 });
    expect(idle.questions[0].push).toBe(true);
  });

  it("markRelayed sets relayedAt (and pushedAt), refuses a report; markAskerPush only while overdue", () => {
    const a = question({ push: "go-between", now: T });
    expect(markAskerPush(dir, a.id, { now: T + min, relayMin: 10 }).pushed).toBe(false);
    const mine = markAskerPush(dir, a.id, { now: T + 10 * min, relayMin: 10 });
    expect(mine.pushed).toBe(true);
    expect(mine.ask).toMatchObject({ push: "asker", pushedAt: new Date(T + 10 * min).toISOString() });
    expect(markAskerPush(dir, a.id, { now: T + 20 * min, relayMin: 10 }).pushed).toBe(false);
    const b = question({ push: "go-between", now: T });
    expect(markRelayed(dir, b.id, { pushed: true, now: T })).toMatchObject({
      relayedAt: new Date(T).toISOString(),
      pushedAt: new Date(T).toISOString(),
    });
    expect(() => markRelayed(dir, report().id)).toThrow(AskError);
  });
});

describe("the tidy: expiry and the archive (asks-relay-2)", () => {
  const T = Date.parse("2026-11-29T10:00:00Z");
  const hour = 3_600_000;
  const day = 24 * hour;
  const rep = (now) => createAsk(dir, { kind: "report", topic: "demo", text: "Wave 1 landed.", now });
  const inArchive = () => readdirSync(join(dir, "archive")).sort();

  it("expires a report 2 days and a minute old, not one a day old, and never a question", () => {
    const old = rep(T - 2 * day - 60_000);
    const fresh = rep(T - day);
    const q = question({ now: T - 10 * day });
    expect(isExpired(old, T)).toBe(true);
    expect(isExpired(fresh, T)).toBe(false);
    expect(isExpired(q, T)).toBe(false);
    expect(expireReports(dir, { now: T, days: 2 }).map((a) => a.id)).toEqual([old.id]);
    expect(getAsk(dir, old.id)).toMatchObject({ doneAt: new Date(T).toISOString(), expired: true });
    expect(getAsk(dir, fresh.id).doneAt).toBeNull();
    expect(getAsk(dir, q.id).doneAt).toBeNull();
  });

  it("archives an answered question 2 days after, a dismissed report a day after; not the recent or the decided", () => {
    const answered = question({ now: T - 3 * day });
    answerAsk(dir, answered.id, "1", { now: T - 2 * day });
    const recent = question({ now: T - 3 * day });
    answerAsk(dir, recent.id, "1", { now: T - hour });
    const dismissed = rep(T - 3 * day);
    dismissAsk(dir, dismissed.id, { now: T - day - hour });
    const decided = question({ defaults: true, waitMin: 0, now: T - 5 * day });
    expect(settleAsk(dir, decided.id, { now: T - 4 * day }).settled).toBe(true);
    expect(isArchivable(getAsk(dir, decided.id), T)).toBe(false);
    expect(archiveAsks(dir, { now: T, days: 1 }).map((a) => a.id)).toEqual([answered.id, dismissed.id]);
    expect(inArchive()).toEqual([`${answered.id}.json`, `${dismissed.id}.json`]);
    expect(existsSync(join(dir, `${answered.id}.json`))).toBe(false);
    expect(getAsk(dir, recent.id).archived).toBeUndefined();
    expect(getAsk(dir, decided.id).archived).toBeUndefined();
  });

  it("finds an archived ask by id, never reuses its id, and refuses to write it", () => {
    question({ now: T - 3 * day });
    const last = question({ now: T - 3 * day });
    answerAsk(dir, last.id, "1", { now: T - 2 * day });
    archiveAsks(dir, { now: T });
    expect(getAsk(dir, last.id)).toMatchObject({ id: last.id, answer: "yes", archived: true });
    expect(
      JSON.parse(readFileSync(join(dir, "archive", `${last.id}.json`), "utf8")).archived,
    ).toBeUndefined();
    expect(report().id).toBe("a3");
    for (const write of [
      () => answerAsk(dir, last.id, "1"),
      () => dismissAsk(dir, last.id),
      () => markRelayed(dir, last.id),
    ])
      expect(write).toThrow(`${last.id} is archived (answered or dismissed): read-only`);
    expect(() => dismissAsk(dir, "a99")).toThrow("no ask a99");
  });

  it("listAsks leaves the archive out; with all it includes it", () => {
    const gone = rep(T - 3 * day);
    dismissAsk(dir, gone.id, { now: T - 2 * day });
    const kept = rep(T);
    archiveAsks(dir, { now: T });
    expect(listAsks(dir).map((a) => a.id)).toEqual([kept.id]);
    expect(listAsks(dir, { all: true }).map((a) => [a.id, a.archived === true])).toEqual([
      [gone.id, true],
      [kept.id, false],
    ]);
  });

  it("tidyAsks expires, then archives, returns both lists, and a second run does nothing", () => {
    const old = rep(T - 5 * day);
    const answered = question({ now: T - 3 * day });
    answerAsk(dir, answered.id, "1", { now: T - 2 * day });
    const first = tidyAsks(dir, { now: T, reportDays: 2, archiveDays: 1 });
    expect(first.expired.map((a) => a.id)).toEqual([old.id]);
    expect(first.archived.map((a) => a.id)).toEqual([answered.id]);
    expect(tidyAsks(dir, { now: T, reportDays: 2, archiveDays: 1 })).toEqual({
      expired: [],
      archived: [],
      marked: [],
    });
    // The expired report moves a day after it expired.
    expect(tidyAsks(dir, { now: T + day + hour }).archived.map((a) => a.id)).toEqual([old.id]);
  });

  it("skips an ask whose lock is held, and takes it the next time", () => {
    const old = rep(T - 5 * day);
    writeFileSync(join(dir, `.${old.id}.lock`), `${process.pid} held`);
    expect(tidyAsks(dir, { now: T, lockWaitMs: 50 })).toEqual({ expired: [], archived: [], marked: [] });
    expect(getAsk(dir, old.id).doneAt).toBeNull();
    rmSync(join(dir, `.${old.id}.lock`));
    expect(tidyAsks(dir, { now: T }).expired.map((a) => a.id)).toEqual([old.id]);
  });

  it("relayPlan marks a report over a day old stale, and formatRelay says so", () => {
    const old = rep(T - 2 * day);
    const fresh = rep(T - hour);
    const plan = relayPlan(listAsks(dir), {}, T);
    expect(plan.reports.map((r) => [r.id, r.stale === true])).toEqual([
      [old.id, true],
      [fresh.id, false],
    ]);
    const lines = formatRelay(plan, T, { reports: true }).split("\n");
    expect(lines.find((l) => l.startsWith(`${old.id} `))).toBe(
      `${old.id}  demo  2d ago, stale: re-check before passing on: Wave 1 landed.`,
    );
    expect(lines.find((l) => l.startsWith(`${fresh.id} `))).toBe(`${fresh.id}  demo  1h ago: Wave 1 landed.`);
  });
});

describe("asks --relay counts the reports; the tidy retires landed waves' reports (RISA-1320)", () => {
  const T = Date.parse("2026-12-01T10:00:00Z");
  const hour = 3_600_000;
  const file = (extra) =>
    createAsk(dir, { kind: "report", topic: "demo", session: "prd-demo", text: "Wave 1 landed.", ...extra });
  const landedIn = (shas) => (sha) => shas.includes(sha);

  it("--relay text gives the questions in full and one line counting the reports; --reports gives the digest", () => {
    question({ now: T - hour });
    file({ now: T - 30 * hour });
    file({ now: T - hour });
    const plan = relayPlan(listAsks(dir), {}, T);
    const text = formatRelay(plan, T);
    expect(text).toContain("    Land now?\n    1. yes  (recommended)");
    expect(text.split("\n").at(-1)).toBe(
      `reports: 2 (1 stale): ${toolCmd.prd} asks --relay --reports to read them`,
    );
    expect(text).not.toContain("Wave 1 landed.");
    const digest = formatRelay(plan, T, { reports: true });
    expect(digest).toContain("REPORTS (2; a digest, never pushed)");
    expect(digest).toContain("a3  demo  1h ago: Wave 1 landed.");
    expect(digest).not.toContain("reports: 2");
    // Reports alone still count; nothing at all is nothing to relay.
    expect(formatRelay({ questions: [], reports: plan.reports }, T)).toBe(
      `reports: 2 (1 stale): ${toolCmd.prd} asks --relay --reports to read them`,
    );
    expect(formatRelay({ questions: [], reports: [] }, T)).toBe("Nothing to relay.");
  });

  it("knows a landing report and the commit it names, never a run or PR number", () => {
    const named = file({
      text: "demo wave 4 landed in main as 0b9c35d0 through PR #161 (CI run 46320740514 green).",
    });
    const paren = file({
      text: "demo wave 5 landed in main through PR #197 (3fd99be, tier unit, run 46389647668).",
    });
    const none = file({ text: "demo wave 6 landed in main through PR #164 (tier unit, run 46323910127)." });
    const planned = file({ session: "plan-demo", text: "demo planned; nothing landed yet as abc1234." });
    const tidy = file({ session: "tidy", text: "Tidy: worktree deadbee landed nowhere." });
    expect([named, paren, none].map(isLandingReport)).toEqual([true, true, true]);
    expect([planned, tidy, question()].map(isLandingReport)).toEqual([false, false, false]);
    expect([named, paren, none, planned].map(landingCommitOf)).toEqual(["0b9c35d0", "3fd99be", null, null]);
  });

  it("the tidy dismisses a landed wave's report, keeps an unlanded one, every question and other reports", () => {
    const landed = file({ text: "demo wave 1 landed in main as 1a2b3c4d through PR #1.", now: T - hour });
    const unlanded = file({ text: "demo wave 2 landed in main as 5e6f7a8b through PR #2.", now: T - hour });
    const q = question({ text: "Land wave 3 as 1a2b3c4d now?", now: T - hour });
    const other = file({
      session: "tidy",
      topic: "tidy",
      text: "Tidy landed 1a2b3c4d's worktree.",
      now: T - hour,
    });
    const plan = file({ session: "plan-demo", text: "demo planned, after 1a2b3c4d landed.", now: T - hour });
    const facts = { landed: landedIn(["1a2b3c4d"]), settledTopics: new Set(["demo", "tidy"]) };
    expect(isLandedReport(landed, T, facts)).toBe(true);
    expect(isLandedReport(unlanded, T, facts)).toBe(false);
    const { expired } = tidyAsks(dir, { now: T, ...facts });
    expect(expired.map((a) => a.id)).toEqual([landed.id]);
    expect(getAsk(dir, landed.id)).toMatchObject({
      doneAt: new Date(T).toISOString(),
      expired: true,
      landed: true,
    });
    for (const kept of [unlanded, q, other, plan]) expect(getAsk(dir, kept.id).doneAt).toBeNull();
    // Its commit reaches the trunk later: the next tidy takes it.
    const later = tidyAsks(dir, { now: T + hour, landed: landedIn(["1a2b3c4d", "5e6f7a8b"]) });
    expect(later.expired.map((a) => a.id)).toEqual([unlanded.id]);
    expect(getAsk(dir, q.id).doneAt).toBeNull();
  });

  it("a landing report naming no commit goes once over a day old on a done or idle topic", () => {
    const old = file({ text: "demo wave 1 landed in main through PR #1.", now: T - 25 * hour });
    const young = file({ text: "demo wave 2 landed in main through PR #2.", now: T - hour });
    const busy = file({
      topic: "busy",
      text: "busy wave 1 landed in main through PR #3.",
      now: T - 25 * hour,
    });
    const settledTopics = new Set(["demo"]);
    expect(tidyAsks(dir, { now: T, settledTopics }).expired.map((a) => a.id)).toEqual([old.id]);
    expect(getAsk(dir, young.id).doneAt).toBeNull();
    expect(getAsk(dir, busy.id).doneAt).toBeNull();
    // With no facts at all (the default), only the age rule of REPORT_DAYS applies.
    expect(tidyAsks(dir, { now: T }).expired).toEqual([]);
  });
});

describe("asks as the report-review tool (RISA-1703)", () => {
  const ASK_MJS = new URL("./ask.ts", import.meta.url).pathname;
  const HOUR = 3_600_000;
  /** `asks <args>` run directly against the temp asks dir, with an empty sessions folder. */
  const asksCli = (/** @type {string[]} */ ...args) => asksCliWith({}, ...args);
  const asksCliWith = (/** @type {Record<string, string>} */ env, /** @type {string[]} */ ...args) => {
    const r = runGroup(process.execPath, [ASK_MJS, "asks", ...args], {
      encoding: "utf8",
      limit: 60,
      env: {
        ...process.env,
        RISA_ASKS_DIR: dir,
        RISA_SESSIONS_DIR: join(dir, "..", "sessions"),
        RISA_CLOCK_FILE: "",
        RISA_ASK_REPORT_DAYS: "",
        ...env,
      },
    });
    expect(r.stderr).toBe("");
    expect(r.status).toBe(0);
    return String(r.stdout);
  };
  const LONG =
    "demo wave 4 landed in main through PR #13; the digest was green, tier unit, and every slice merged clean on its first try.";
  /** One of each group, and a landing report the later one supersedes. */
  const batch = () => {
    const at = Date.now();
    const q = question({ text: "Land wave 5 now?\nIts check is still running.", now: at - HOUR });
    const old = createAsk(dir, {
      kind: "report",
      topic: "demo",
      session: "prd-demo",
      text: "demo wave 3 landed in main through PR #12.",
      now: at - 3 * HOUR,
    });
    const tryIt = createAsk(dir, {
      kind: "report",
      topic: "demo",
      session: "prd-demo",
      text: "Slice 2 needs a hand check.\nTry plans/demo-to-test.md step 3 in the browser.",
      now: at - 2 * HOUR,
    });
    const forced = createAsk(dir, {
      kind: "report",
      topic: "lime",
      session: "backlog",
      text: "Forced landing of lime wave 2: CI was red on an unrelated flake.",
      now: at - 2 * HOUR,
    });
    const routine = createAsk(dir, {
      kind: "report",
      topic: "demo",
      session: "prd-demo",
      text: LONG,
      now: at - HOUR,
    });
    return { q, old, tryIt, forced, routine };
  };

  it("RISA_ASK_REPORT_DAYS sets the report expiry over the default", () => {
    const old = createAsk(dir, {
      kind: "report",
      topic: "demo",
      text: "Wave 1 is ready.",
      now: Date.now() - 72 * HOUR,
    });
    const tidy = (/** @type {Record<string, string>} */ env) =>
      JSON.parse(asksCliWith(env, "--tidy", "--json")).expired;
    expect(tidy({ RISA_ASK_REPORT_DAYS: "5" })).toEqual([]);
    expect(tidy({})).toEqual([old.id]);
  });

  it("groups each ask and knows the superseded landing report, by the tidy's own rules", () => {
    const { q, tryIt, forced, routine } = batch();
    expect([q, tryIt, forced, routine].map(reviewGroup)).toEqual(["needs", "try", "risks", "routine"]);
    expect(reviewGroup({ kind: "report", text: "Merged; the review was skipped." })).toBe("risks");
    const all = listAsks(dir);
    expect(all.map((a) => movedPastWhy(a, all))).toEqual([
      null,
      "a later landing report on its topic supersedes it",
      null,
      null,
      null,
    ]);
    expect(movedPastWhy(q, all, { days: 0 })).toBeNull(); // never a question
  });

  it("--full prints each report whole under its heading, leaves out the superseded one and says so", () => {
    const { q, old, tryIt, forced, routine } = batch();
    const out = asksCli("--full");
    expect(out).toContain("4 asks to review. 1 report left out: the state has moved past it.");
    const at = (/** @type {string} */ s) => out.indexOf(s);
    const heads = ["NEEDS YOU (1)", "TO TRY BY HAND (1)", "RISKS (1)", "ROUTINE (1)"].map(at);
    expect(heads.every((i) => i > 0)).toBe(true);
    expect([...heads].sort((x, y) => x - y)).toEqual(heads);
    expect(at(`${q.id}  question  demo`)).toBeGreaterThan(heads[0]);
    expect(out).toContain(
      "    Land wave 5 now?\n    Its check is still running.\n    1. yes  (recommended)\n    2. wait for the check",
    );
    expect(
      at("    Slice 2 needs a hand check.\n    Try plans/demo-to-test.md step 3 in the browser."),
    ).toBeGreaterThan(heads[1]);
    expect(at(`${tryIt.id}  report`)).toBeGreaterThan(heads[1]);
    expect(at(`${forced.id}  report  lime`)).toBeGreaterThan(heads[2]);
    expect(at(`${routine.id}  demo  1h ago: ${LONG}`)).toBeGreaterThan(heads[3]);
    expect(out).not.toContain(old.text);
    expect(out).toContain("asks --done --shown");
    // Nothing is written to the asks themselves.
    expect(getAsk(dir, old.id).doneAt).toBeNull();
  });

  it("--show <id> prints one ask in full; a moved-past one is left out, saying so", () => {
    const { tryIt, old } = batch();
    expect(asksCli("--show", tryIt.id)).toBe(
      `${tryIt.id}  report  demo  2h ago, prd-demo\n    Slice 2 needs a hand check.\n    Try plans/demo-to-test.md step 3 in the browser.\n`,
    );
    expect(asksCli("--show", old.id)).toBe(
      `${old.id} left out (1 left out): the state has moved past it (a later landing report on its topic supersedes it).\n`,
    );
  });

  it("--archived lists archived asks with their answers, --cards and --topic narrow it, --show reads one (RISA-2333)", () => {
    const at = Date.now();
    const c = question({ text: "Card: build the lamp?", card: true, now: at - 3 * 24 * HOUR });
    answerAsk(dir, c.id, "1", { now: at - 2 * 24 * HOUR });
    const r = createAsk(dir, {
      kind: "report",
      topic: "lime",
      text: "Wave 1 landed.",
      now: at - 3 * 24 * HOUR,
    });
    dismissAsk(dir, r.id, { now: at - 2 * 24 * HOUR });
    const open = question({ now: at });
    archiveAsks(dir, { now: at, days: 1 });
    expect(asksCli("--archived").trimEnd().split("\n")).toEqual([
      `${c.id}  question  demo  card  answered 2d ago: "yes"`,
      `${r.id}  report  lime  dismissed 2d ago`,
      `(${toolCmd.prd} asks --show <id> prints one in full)`,
    ]);
    expect(asksCli("--archived", "--cards")).toContain(c.id);
    expect(asksCli("--archived", "--cards")).not.toContain(r.id);
    expect(asksCli("--archived", "--topic", "lime")).not.toContain(c.id);
    expect(asksCli("--archived")).not.toContain(`${open.id} `);
    expect(JSON.parse(asksCli("--archived", "--json")).map((a) => a.id)).toEqual([c.id, r.id]);
    const shown = asksCli("--show", c.id);
    expect(shown).toContain("Card: build the lamp?");
    expect(shown).toMatch(/→ answered "yes" at .*, 2d ago\n {4}\(archived\)/);
  });

  it("--done --shown dismisses exactly the batch last shown", () => {
    const { q, old, tryIt, forced, routine } = batch();
    asksCli("--full");
    const late = createAsk(dir, { kind: "report", topic: "demo", text: "Filed after the review." });
    const out = asksCli("--done", "--shown");
    const shown = [q, tryIt, forced, routine].map((a) => a.id);
    expect(out.trim().split("\n").sort()).toEqual(shown.map((id) => `${id} dismissed`).sort());
    for (const id of shown) expect(getAsk(dir, id).doneAt).not.toBeNull();
    for (const a of [old, late]) expect(getAsk(dir, a.id).doneAt).toBeNull();
  });

  it("--done a1,a3 dismisses both, and a missing or dismissed id says so without stopping", () => {
    const a1 = report();
    const a2 = report();
    const a3 = report();
    dismissAsk(dir, a2.id);
    expect(asksCli("--done", `${a1.id},a9,${a2.id},${a3.id}`)).toBe(
      [
        `${a1.id} dismissed`,
        "a9 not dismissed: no ask a9",
        `${a2.id} not dismissed: ${a2.id} was already dismissed`,
        `${a3.id} dismissed`,
        "",
      ].join("\n"),
    );
    for (const a of [a1, a3]) expect(getAsk(dir, a.id).doneAt).not.toBeNull();
  });

  it("formatReview with nothing open still says how many it left out", () => {
    expect(formatReview([], Date.now(), { left: 2 })).toBe(
      "No open asks. 2 reports left out: the state has moved past them.",
    );
  });
});
