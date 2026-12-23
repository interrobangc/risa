// The dispatcher's tidy (asks-relay-2): each tick, after the due defaults, a report filed
// RISA_ASK_REPORT_DAYS (2) ago expires and an ask answered or dismissed
// RISA_ASK_ARCHIVE_DAYS (1) ago moves to the archive (attention/tidy.ts tidyAsks); a dry run writes
// nothing, and an archived answer to the dispatcher's own ask is still acted on. Report
// retirement (self-healing, RISA-1294): a report on a done topic (a row flagged done, or an
// archived row) expires at once, through tidyAsks, the tick (its rows and the archive file) and
// `asks --tidy` (a fictional registry); an `upstream` one retires by age only, and a question
// is untouched. The throwaway repo is dispatch/dispatch-fixture.mjs's; nothing real is started. All of it
// is fictional.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { changeAsk, createAsk, dismissAsk, getAsk, doneTopicsOf, tidyAsks } from "../attention/door.ts";
import { fromOrchestrator } from "../sessions/session-names.ts";
import {
  T0,
  answer,
  askFile,
  asks,
  deadRecord,
  dstate,
  env,
  main,
  ok,
  scripts,
  sessions,
  setClock,
  setRows,
  useDispatchRepo,
  worktree,
} from "./dispatch-fixture.mjs";
import { tempDir } from "../test-support/test-temp.mjs";
import { isLateCard } from "../planning/door.ts";

useDispatchRepo();

const DAY_S = 86_400;
/** The knobs unset, whatever the machine's environment says. */
const KNOBS = { RISA_ASK_REPORT_DAYS: "", RISA_ASK_ARCHIVE_DAYS: "" };
const tick = (args = ["--once"]) => ok(args, KNOBS);
const archived = (/** @type {string} */ id) =>
  JSON.parse(readFileSync(join(asks, "archive", `${id}.json`), "utf8"));
const files = (/** @type {string} */ dir) =>
  existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith(".json")) : [];
const report = (/** @type {number} */ daysAgo, topic = "x", dir = asks) =>
  createAsk(dir, {
    kind: "report",
    topic,
    text: `Slice 2 landed on prd/${topic}.`,
    session: `prd-${topic}`,
    now: (T0 - daysAgo * DAY_S) * 1000,
  });
/** A question on TOPIC, filed an hour before T0, in DIR. */
const question = (/** @type {string} */ topic, dir = asks) =>
  createAsk(dir, {
    kind: "question",
    topic,
    text: "Split slice 2 in two?",
    options: ["split", "keep"],
    session: `prd-${topic}`,
    now: (T0 - 3600) * 1000,
  });
const HOUR_S = 3600;
/** A registry file's text: a PRD table with ROWS (topic, flags). */
const registry = (/** @type {[string, string][]} */ rows, title = "# Backlog") =>
  [
    title,
    "",
    "## PRDs",
    "",
    "| PRD | Flags | After | Hot files | Doc and notes |",
    "| --- | ----- | ----- | --------- | ------------- |",
    ...rows.map(([t, f]) => `| \`${t}\` | ${f} | — | — | — |`),
    "",
  ].join("\n");

describe("the tick tidies the asks", () => {
  it("a report filed 4 days ago expires, with the line", () => {
    report(4);
    const out = tick();
    expect(out).toContain("asks: 1 reports expired, 0 archived");
    expect(askFile("a1")).toMatchObject({ expired: true, doneAt: new Date(T0 * 1000).toISOString() });
  });

  it("a landing report a later one supersedes expires at once, an orchestrator's alone", () => {
    const landed = (/** @type {string} */ session, /** @type {number} */ hoursAgo) =>
      createAsk(asks, {
        kind: "report",
        topic: "x",
        text: `x wave ${5 - hoursAgo} landed in main through PR #${20 - hoursAgo}.`,
        session,
        now: (T0 - hoursAgo * 3600) * 1000,
      }).id;
    const [first, slices, last] = [landed("prd-x", 3), landed("slice-x-1", 2), landed("prd-x", 1)];
    expect(tick()).toContain("asks: 1 reports expired, 0 archived");
    expect(askFile(first)).toMatchObject({ expired: true, doneAt: new Date(T0 * 1000).toISOString() });
    expect([askFile(slices).doneAt, askFile(last).doneAt]).toEqual([null, null]);
  });

  it("a late card stays out of the archive, while an ask answered as long ago goes", () => {
    const old = { kind: "question", topic: "x", options: ["Go", "Steer"], now: (T0 - 3 * DAY_S) * 1000 };
    const card = createAsk(asks, { ...old, text: "**Build:** a lamp.", card: true, unwaited: true });
    const plain = createAsk(asks, { ...old, text: "Split slice 2 in two?" });
    changeAsk(asks, card.id, (a) => ({ ...a, planned: { at: new Date(old.now).toISOString() } }));
    setClock(T0 - 2 * DAY_S);
    answer(card.id, "Steer");
    answer(plain.id, "Go");
    setClock(T0);
    expect(tick()).toContain("asks: 0 reports expired, 1 archived");
    expect(files(asks)).toEqual([`${card.id}.json`]);
    expect(archived(plain.id)).toMatchObject({ answer: "Go" });
  });

  it("an answered ask 2 days old moves to the archive", () => {
    const q = createAsk(asks, {
      kind: "question",
      topic: "x",
      text: "Split slice 2 in two?",
      options: ["split", "keep"],
      session: "prd-x",
      now: (T0 - 3 * DAY_S) * 1000,
    });
    setClock(T0 - 2 * DAY_S);
    answer(q.id, "keep");
    setClock(T0);
    expect(tick()).toContain("asks: 0 reports expired, 1 archived");
    expect(files(asks)).toEqual([]);
    expect(archived("a1")).toMatchObject({ answer: "keep" });
  });

  it("a dry run changes no file", () => {
    report(4);
    const q = createAsk(asks, { kind: "question", topic: "x", text: "Keep?", options: ["yes", "no"] });
    dismissAsk(asks, q.id, { now: (T0 - 2 * DAY_S) * 1000 });
    const before = files(asks).map((f) => readFileSync(join(asks, f), "utf8"));
    const out = tick(["--dry-run"]);
    expect(out).not.toContain("asks:");
    expect(files(asks).map((f) => readFileSync(join(asks, f), "utf8"))).toEqual(before);
    expect(existsSync(join(asks, "archive"))).toBe(false);
  });

  it("nothing to tidy prints no asks line", () => {
    report(1);
    expect(tick()).not.toContain("asks:");
    expect(askFile("a1").doneAt).toBeNull();
  });

  it("the dispatcher's own ask, archived, is still read by id: acted on, not asked again", () => {
    worktree("a", "prd/a");
    deadRecord("prd-a");
    setRows([{ topic: "a", state: "running" }]);
    tick();
    tick();
    expect(tick()).toContain("filed ask a1");
    expect(dstate().asked).toEqual({ "prd-a": { id: "a1", topic: "a" } });
    answer("a1", "hold the topic");
    setClock(T0 + 2 * DAY_S);
    const out = tick();
    expect(out).toContain("asks: 0 reports expired, 1 archived");
    expect(out).toContain('ask a1 answered "hold the topic": a flagged hold');
    expect(out).not.toContain("asking again");
    expect(out).not.toContain("filed ask");
    expect(archived("a1")).toMatchObject({ answer: "hold the topic" });
    expect(dstate().asked).toEqual({});
  });
});

describe("the tick's needs-you mark runs on the fallback's relay clock (RISA-3086)", () => {
  /** A record live by isLive: this test's own pid, started when it did. */
  const live = (/** @type {string} */ name, /** @type {string} */ kind) => {
    mkdirSync(sessions, { recursive: true });
    writeFileSync(
      join(sessions, `${name}.json`),
      JSON.stringify({
        kind,
        topic: kind === "backlog" ? "backlog" : "x",
        pid: process.pid,
        started: new Date(Date.now() - process.uptime() * 1000).toISOString(),
      }),
    );
  };
  /** A defaulting go-between question from a live tab asker (never handed over), filed 4 minutes before T0. */
  const fourMinutesOld = () => {
    live("backlog", "backlog");
    live("prd-x", "prd");
    return createAsk(asks, {
      kind: "question",
      topic: "x",
      text: "Split slice 2 in two?",
      options: ["split", "keep"],
      recommended: "keep",
      defaults: true,
      session: "prd-x",
      push: "go-between",
      now: (T0 - 4 * 60) * 1000,
    });
  };

  it("RISA_ASK_RELAY_MIN=3: a 4-minute-old question is marked at the tick", () => {
    const q = fourMinutesOld();
    expect(askFile(q.id).needsUser).not.toBe(true);
    ok(["--once"], { ...KNOBS, RISA_ASK_RELAY_MIN: "3" });
    expect(askFile(q.id)).toMatchObject({ needsUser: true, needsUserAt: new Date(T0 * 1000).toISOString() });
  });

  it("unset: the default 10 minutes, so not yet at 4", () => {
    const q = fourMinutesOld();
    ok(["--once"], { ...KNOBS, RISA_ASK_RELAY_MIN: "" });
    expect(askFile(q.id).needsUser).not.toBe(true);
  });
});

describe("reports retire with their topic", () => {
  it("doneTopicsOf: rows flagged or listed done and every archived row, never upstream", () => {
    const set = doneTopicsOf(
      [
        { topic: "d", flags: ["done"] },
        { topic: "l", state: "done", flags: [] },
        { topic: "r", state: "running", flags: [] },
        { topic: "upstream", flags: ["done"] },
      ],
      [{ topic: "old" }, { topic: "upstream" }],
    );
    expect([...set].sort()).toEqual(["d", "l", "old"]);
  });

  it("tidyAsks: an hour-old report on a done topic expires, a running topic's stays, upstream waits for its age, a question is untouched", () => {
    const dir = tempDir("asks-retire-");
    try {
      const at = (/** @type {number} */ s) => s * 1000;
      const done = createAsk(dir, { kind: "report", topic: "d", text: "Landed.", now: at(T0 - HOUR_S) });
      const running = createAsk(dir, { kind: "report", topic: "r", text: "Landed.", now: at(T0 - HOUR_S) });
      const up = createAsk(dir, {
        kind: "report",
        topic: "upstream",
        text: "A fault.",
        now: at(T0 - HOUR_S),
      });
      const q = question("d", dir);
      const doneTopics = doneTopicsOf([
        { topic: "d", flags: ["done"] },
        { topic: "upstream", flags: ["done"] },
      ]);
      // upstream is never in the set, even passed in by hand: it retires by age only.
      const { expired } = tidyAsks(dir, {
        owed: isLateCard,
        fromOrchestrator,
        now: at(T0),
        doneTopics: new Set([...doneTopics, "upstream"]),
      });
      expect(expired.map((a) => a.id)).toEqual([done.id]);
      expect(getAsk(dir, done.id)).toMatchObject({ expired: true, doneAt: new Date(at(T0)).toISOString() });
      expect(getAsk(dir, running.id).doneAt).toBeNull();
      expect(getAsk(dir, up.id).doneAt).toBeNull();
      expect(getAsk(dir, q.id)).toMatchObject({ doneAt: null });
      expect(getAsk(dir, q.id).expired).toBeUndefined();
      // Past its age, the upstream report expires as any report does.
      const later = tidyAsks(dir, {
        owed: isLateCard,
        fromOrchestrator,
        now: at(T0 + 4 * DAY_S),
        doneTopics,
      });
      expect(later.expired.map((a) => a.id)).toEqual([running.id, up.id]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  describe("through the tick and asks --tidy", () => {
    const plans = () => join(main, "plans");
    afterEach(() => rmSync(plans(), { recursive: true, force: true }));
    const archive = (/** @type {[string, string][]} */ rows) => {
      mkdirSync(plans(), { recursive: true });
      writeFileSync(join(plans(), "backlog-archive.md"), registry(rows, "# Backlog archive"));
    };

    it("the tick passes the done rows and the archived ones: those reports expire, the rest stay", () => {
      setRows([
        { topic: "d", state: "done", flags: ["done"] },
        { topic: "h", state: "hold", flags: ["hold"] },
      ]);
      archive([["old", "done"]]);
      report(1 / 24, "d");
      report(1 / 24, "h");
      report(1 / 24, "old");
      report(1 / 24, "upstream");
      question("d");
      expect(tick()).toContain("asks: 2 reports expired, 0 archived");
      expect(askFile("a1")).toMatchObject({ expired: true, doneAt: new Date(T0 * 1000).toISOString() });
      expect(askFile("a2").doneAt).toBeNull();
      expect(askFile("a3")).toMatchObject({ expired: true });
      expect(askFile("a4").doneAt).toBeNull();
      expect(askFile("a5").doneAt).toBeNull();
    });

    it("asks --tidy reads the registry's done rows and its archive, as the tick does", () => {
      mkdirSync(plans(), { recursive: true });
      writeFileSync(
        join(plans(), "backlog.md"),
        registry([
          ["d", "done"],
          ["r", "—"],
        ]),
      );
      archive([["old", "done"]]);
      report(1 / 24, "d");
      report(1 / 24, "r");
      report(1 / 24, "old");
      report(1 / 24, "upstream");
      question("d");
      const out = execFileSync("node", [scripts("commands/ask-front.ts"), "asks", "--tidy", "--json"], {
        env: { ...env, ...KNOBS, RISA_ASKS_DIR: asks },
        encoding: "utf8",
      });
      expect(JSON.parse(out)).toEqual({ expired: ["a1", "a3"], archived: [], marked: [] });
      expect(askFile("a2").doneAt).toBeNull();
      expect(askFile("a4").doneAt).toBeNull();
      expect(askFile("a5").doneAt).toBeNull();
    });
  });
});
