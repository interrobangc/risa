// The asks store (asks.ts) against a throwaway directory.
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import {
  AskError,
  answerAsk,
  createAsk,
  dismissAsk,
  formatReview,
  getAsk,
  listAsks,
  reviewGroup,
  settleAsk,
} from "../attention/door.ts";
import {
  archiveAsks,
  expireReports,
  formatRelay,
  goBetweenLive,
  isArchivable,
  isExpired,
  isLandedReport,
  isLandingReport,
  landingCommitOf,
  markAskerPush,
  markRelayed,
  movedPastWhy,
  relayOverdue,
  relayPlan,
  tidyAsks,
} from "./asks.ts";
import { toolCmd } from "../config/config.ts";
import { runGroup, testTempDir } from "../test-support/test-temp.mjs";
import { isLateCard } from "../planning/door.ts";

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
    const all = listAsks(dir, { owed: isLateCard }).map((a) =>
      a.id === pushed.id ? { ...a, pushedAt: "x" } : a,
    );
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
    const first = tidyAsks(dir, { owed: isLateCard, now: T, reportDays: 2, archiveDays: 1 });
    expect(first.expired.map((a) => a.id)).toEqual([old.id]);
    expect(first.archived.map((a) => a.id)).toEqual([answered.id]);
    expect(tidyAsks(dir, { owed: isLateCard, now: T, reportDays: 2, archiveDays: 1 })).toEqual({
      expired: [],
      archived: [],
      marked: [],
    });
    // The expired report moves a day after it expired.
    expect(tidyAsks(dir, { owed: isLateCard, now: T + day + hour }).archived.map((a) => a.id)).toEqual([
      old.id,
    ]);
  });

  it("skips an ask whose lock is held, and takes it the next time", () => {
    const old = rep(T - 5 * day);
    writeFileSync(join(dir, `.${old.id}.lock`), `${process.pid} held`);
    expect(tidyAsks(dir, { owed: isLateCard, now: T, lockWaitMs: 50 })).toEqual({
      expired: [],
      archived: [],
      marked: [],
    });
    expect(getAsk(dir, old.id).doneAt).toBeNull();
    rmSync(join(dir, `.${old.id}.lock`));
    expect(tidyAsks(dir, { owed: isLateCard, now: T }).expired.map((a) => a.id)).toEqual([old.id]);
  });

  it("relayPlan marks a report over a day old stale, and formatRelay says so", () => {
    const old = rep(T - 2 * day);
    const fresh = rep(T - hour);
    const plan = relayPlan(listAsks(dir, { owed: isLateCard }), {}, T);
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
    const plan = relayPlan(listAsks(dir, { owed: isLateCard }), {}, T);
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
    expect(tidyAsks(dir, { owed: isLateCard, now: T, settledTopics }).expired.map((a) => a.id)).toEqual([
      old.id,
    ]);
    expect(getAsk(dir, young.id).doneAt).toBeNull();
    expect(getAsk(dir, busy.id).doneAt).toBeNull();
    // With no facts at all (the default), only the age rule of REPORT_DAYS applies.
    expect(tidyAsks(dir, { owed: isLateCard, now: T }).expired).toEqual([]);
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
    const all = listAsks(dir, { owed: isLateCard });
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
    archiveAsks(dir, { owed: isLateCard, now: at, days: 1 });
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
    expect(formatReview([], isLateCard, Date.now(), { left: 2 })).toBe(
      "No open asks. 2 reports left out: the state has moved past them.",
    );
  });
});
