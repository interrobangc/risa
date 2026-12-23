// The tidy (tidy.ts) over a throwaway asks folder, handed every fact as a value: no backlog, no git
// and no session record there. Fictional topics and commits.
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { answerAsk, createAsk, dismissAsk, getAsk, listAsks, markRelayed, settleAsk } from "./door.ts";
import {
  archiveAsks,
  expireReports,
  isArchivable,
  isExpired,
  isLandedReport,
  isLandingReport,
  landingCommitOf,
  tidyAsks,
} from "./tidy.ts";
import { testTempDir } from "../test-support/test-temp.mjs";

/** Who filed as an orchestrator, and an answered ask still owed a look, by the caller's word. */
const fromOrchestrator = (/** @type {string | null} */ session) => session === "prd-demo";
const isLateCard = (/** @type {any} */ a) => a.card === true;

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
    expect(expireReports(dir, { fromOrchestrator, now: T, days: 2 }).map((a) => a.id)).toEqual([old.id]);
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
    expect(isArchivable(getAsk(dir, decided.id), isLateCard, T)).toBe(false);
    expect(archiveAsks(dir, { owed: isLateCard, now: T, days: 1 }).map((a) => a.id)).toEqual([
      answered.id,
      dismissed.id,
    ]);
    expect(inArchive()).toEqual([`${answered.id}.json`, `${dismissed.id}.json`]);
    expect(existsSync(join(dir, `${answered.id}.json`))).toBe(false);
    expect(getAsk(dir, recent.id).archived).toBeUndefined();
    expect(getAsk(dir, decided.id).archived).toBeUndefined();
  });

  it("finds an archived ask by id, never reuses its id, and refuses to write it", () => {
    question({ now: T - 3 * day });
    const last = question({ now: T - 3 * day });
    answerAsk(dir, last.id, "1", { now: T - 2 * day });
    archiveAsks(dir, { owed: isLateCard, now: T });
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
    archiveAsks(dir, { owed: isLateCard, now: T });
    expect(listAsks(dir, { owed: isLateCard }).map((a) => a.id)).toEqual([kept.id]);
    expect(listAsks(dir, { all: true }).map((a) => [a.id, a.archived === true])).toEqual([
      [gone.id, true],
      [kept.id, false],
    ]);
  });

  it("tidyAsks expires, then archives, returns both lists, and a second run does nothing", () => {
    const old = rep(T - 5 * day);
    const answered = question({ now: T - 3 * day });
    answerAsk(dir, answered.id, "1", { now: T - 2 * day });
    const first = tidyAsks(dir, {
      owed: isLateCard,
      fromOrchestrator,
      now: T,
      reportDays: 2,
      archiveDays: 1,
    });
    expect(first.expired.map((a) => a.id)).toEqual([old.id]);
    expect(first.archived.map((a) => a.id)).toEqual([answered.id]);
    expect(
      tidyAsks(dir, { owed: isLateCard, fromOrchestrator, now: T, reportDays: 2, archiveDays: 1 }),
    ).toEqual({
      expired: [],
      archived: [],
      marked: [],
    });
    // The expired report moves a day after it expired.
    expect(
      tidyAsks(dir, { owed: isLateCard, fromOrchestrator, now: T + day + hour }).archived.map((a) => a.id),
    ).toEqual([old.id]);
  });

  it("skips an ask whose lock is held, and takes it the next time", () => {
    const old = rep(T - 5 * day);
    writeFileSync(join(dir, `.${old.id}.lock`), `${process.pid} held`);
    expect(tidyAsks(dir, { owed: isLateCard, fromOrchestrator, now: T, lockWaitMs: 50 })).toEqual({
      expired: [],
      archived: [],
      marked: [],
    });
    expect(getAsk(dir, old.id).doneAt).toBeNull();
    rmSync(join(dir, `.${old.id}.lock`));
    expect(tidyAsks(dir, { owed: isLateCard, fromOrchestrator, now: T }).expired.map((a) => a.id)).toEqual([
      old.id,
    ]);
  });
});

describe("the tidy retires landed waves' reports (RISA-1320)", () => {
  const T = Date.parse("2026-12-01T10:00:00Z");
  const hour = 3_600_000;
  const file = (extra) =>
    createAsk(dir, { kind: "report", topic: "demo", session: "prd-demo", text: "Wave 1 landed.", ...extra });
  const landedIn = (shas) => (sha) => shas.includes(sha);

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
    expect([named, paren, none].map((a) => isLandingReport(a, fromOrchestrator))).toEqual([true, true, true]);
    expect([planned, tidy, question()].map((a) => isLandingReport(a, fromOrchestrator))).toEqual([
      false,
      false,
      false,
    ]);
    expect([named, paren, none, planned].map((a) => landingCommitOf(a, fromOrchestrator))).toEqual([
      "0b9c35d0",
      "3fd99be",
      null,
      null,
    ]);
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
    const facts = {
      fromOrchestrator,
      landed: landedIn(["1a2b3c4d"]),
      settledTopics: new Set(["demo", "tidy"]),
    };
    expect(isLandedReport(landed, T, facts)).toBe(true);
    expect(isLandedReport(unlanded, T, facts)).toBe(false);
    const { expired } = tidyAsks(dir, { owed: isLateCard, now: T, ...facts });
    expect(expired.map((a) => a.id)).toEqual([landed.id]);
    expect(getAsk(dir, landed.id)).toMatchObject({
      doneAt: new Date(T).toISOString(),
      expired: true,
      landed: true,
    });
    for (const kept of [unlanded, q, other, plan]) expect(getAsk(dir, kept.id).doneAt).toBeNull();
    // Its commit reaches the trunk later: the next tidy takes it.
    const later = tidyAsks(dir, {
      owed: isLateCard,
      fromOrchestrator,
      now: T + hour,
      landed: landedIn(["1a2b3c4d", "5e6f7a8b"]),
    });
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
    expect(
      tidyAsks(dir, { owed: isLateCard, fromOrchestrator, now: T, settledTopics }).expired.map((a) => a.id),
    ).toEqual([old.id]);
    expect(getAsk(dir, young.id).doneAt).toBeNull();
    expect(getAsk(dir, busy.id).doneAt).toBeNull();
    // With no facts at all (the default), only the age rule of REPORT_DAYS applies.
    expect(tidyAsks(dir, { owed: isLateCard, fromOrchestrator, now: T }).expired).toEqual([]);
  });
});

describe("the tidy, all its rules in one pass", () => {
  const T = Date.parse("2026-12-05T10:00:00Z");
  const hour = 3_600_000;
  const file = (/** @type {any} */ extra) =>
    createAsk(dir, { kind: "report", topic: "demo", session: "prd-demo", now: T - hour, ...extra });

  it("retires an old report, a done topic's, a landed wave's and a superseded one; keeps a late card; marks an overdue question", () => {
    const old = file({ session: "plan-rye", topic: "rye", text: "Rye is planned.", now: T - 72 * hour });
    const done = file({ session: "plan-oat", topic: "oat", text: "Oat is planned." });
    const landed = file({ text: "demo wave 1 landed in main as 1a2b3c4d." });
    const superseded = file({ text: "demo wave 2 landed in main through PR #2.", now: T - 3 * hour });
    const latest = file({ text: "demo wave 3 landed in main through PR #3." });
    const card = question({ card: true, now: T - 96 * hour });
    answerAsk(dir, card.id, "1", { now: T - 72 * hour });
    const waiting = question({ defaults: true, push: "go-between", waitMin: 600, now: T - hour });
    const { expired, archived, marked } = tidyAsks(dir, {
      owed: isLateCard,
      fromOrchestrator,
      now: T,
      doneTopics: new Set(["oat"]),
      landed: (sha) => sha === "1a2b3c4d",
    });
    expect(expired.map((a) => a.id)).toEqual([old.id, done.id, landed.id, superseded.id]);
    expect(archived).toEqual([]);
    expect(marked).toEqual([waiting.id]);
    expect(getAsk(dir, latest.id).doneAt).toBeNull();
    expect(getAsk(dir, card.id).archived).toBeUndefined();
  });

  it("no session is an orchestrator's by the caller's word: no landing report is retired as one", () => {
    file({ text: "demo wave 1 landed in main as 1a2b3c4d." });
    const nobody = () => false;
    const r = tidyAsks(dir, { owed: isLateCard, fromOrchestrator: nobody, now: T, landed: () => true });
    expect(r.expired).toEqual([]);
  });
});
