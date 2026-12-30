// The asks command (asks-front.ts) as the report-review tool, over a throwaway asks folder.
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  answerAsk,
  createAsk,
  dismissAsk,
  formatReview,
  getAsk,
  listAsks,
  reviewGroup,
  movedPastWhy,
} from "../attention/door.ts";
import { fromOrchestrator } from "../sessions/session-names.ts";
import { relayFacts } from "./ask-facts.ts";
import { asks } from "./asks-front.ts";
import { archiveAsks } from "../attention/tidy.ts";
import { toolCmd } from "../config/config.ts";
import { runGroup, testTempDir } from "../test-support/test-temp.mjs";
import { isLateCard } from "../planning/door.ts";
import { lineWith } from "../test-support/line-with.ts";

vi.mock("./ask-facts.ts", async (real) => {
  const m = /** @type {typeof import("./ask-facts.ts")} */ (await real());
  return { ...m, relayFacts: vi.fn(m.relayFacts) };
});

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

describe("asks as the report-review tool (RISA-1703)", () => {
  const ASK_MJS = new URL("./ask-front.ts", import.meta.url).pathname;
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

  it("prints each JSON form with the fields its readers take, by name", () => {
    const at = Date.now();
    // Every ask's fields; what only some asks carry is named where it is read.
    const FIELDS = [
      ...["id", "kind", "session", "topic", "text", "options", "recommended", "defaults", "defaultAt"],
      ...["askedAt", "answer", "answeredAt", "defaulted", "doneAt"],
    ];
    const q = question({ text: "Build wave 5?", card: true, blocks: "soon", now: at - HOUR });
    const said = question({ text: "Drop the old one?", now: at - 10 * 24 * HOUR });
    answerAsk(dir, said.id, "Yes", { now: at - 9 * 24 * HOUR });
    const json = (/** @type {string[]} */ ...args) => JSON.parse(asksCli(...args, "--json"));
    const tidied = json("--tidy");
    expect(Object.keys(tidied)).toEqual(["expired", "archived", "marked"]);
    expect(tidied.archived).toEqual([said.id]);
    const listed = json();
    expect(listed.map((/** @type {any} */ a) => a.id)).toEqual([q.id]);
    expect(Object.keys(listed[0])).toEqual(
      expect.arrayContaining([...FIELDS, "blocks", "card", "relayedAt", "urgency", "reasons"]),
    );
    const archived = json("--archived");
    expect(archived.map((/** @type {any} */ a) => a.id)).toEqual([said.id]);
    expect(Object.keys(archived[0])).toEqual(expect.arrayContaining([...FIELDS, "archived"]));
    const relay = json("--relay", "--reports");
    expect(Object.keys(relay)).toEqual(["questions", "reports"]);
    expect(relay.questions.map((/** @type {any} */ a) => a.id)).toEqual([q.id]);
    expect(Object.keys(relay.questions[0])).toEqual(
      expect.arrayContaining([...FIELDS, "blocks", "card", "urgency", "reasons", "push", "pushLine"]),
    );
  });

  it("--short counts what is open in one line, naming the oldest question", () => {
    const q = question({ now: Date.now() - 2 * HOUR });
    question();
    report();
    dismissAsk(dir, report().id);
    const out = asksCli("--short");
    expect(out.trimEnd()).not.toContain("\n");
    expect(out).toMatch(/\b2 open questions\b.*\b1 report\b/);
    expect(out).toContain(q.id);
  });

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
    expect(all.map((a) => movedPastWhy(a, all, { fromOrchestrator }))).toEqual([
      null,
      expect.stringContaining("supersedes"),
      null,
      null,
      null,
    ]);
    expect(movedPastWhy(q, all, { fromOrchestrator, days: 0 })).toBeNull(); // never a question
  });

  it("--full prints each report whole under its heading, leaves out the superseded one and says so", () => {
    const { q, old, tryIt, forced, routine } = batch();
    const out = asksCli("--full");
    expect(out).toMatch(/^(?=.*\b4 asks\b)(?=.*\b1 report\b)(?=.*left out)/m);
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
    const asked = batch();
    const { tryIt, old } = asked;
    const shown = asksCli("--show", tryIt.id);
    expect(shown).toMatch(new RegExp(`\\b${tryIt.id}\\b`));
    // Its whole text, a line each at one indent, and nothing of the others.
    const lines = shown.split("\n").map((l) => l.trim());
    const text = tryIt.text.split("\n");
    const from = lines.indexOf(text[0]);
    expect(from).toBeGreaterThan(-1);
    expect(lines.slice(from, from + text.length)).toEqual(text);
    for (const other of Object.values(asked).filter((a) => a.id !== tryIt.id))
      expect(shown).not.toMatch(new RegExp(`\\b${other.id}\\b`));
    const out = asksCli("--show", old.id);
    expect(out).toContain(old.id);
    expect(out).not.toContain(old.text);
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
      lineWith(c.id, "question", "demo", "card", "2d ago", '"yes"'),
      lineWith(r.id, "report", "lime", "dismissed", "2d ago"),
      expect.stringContaining(`${toolCmd.prd} asks --show <id>`),
    ]);
    expect(asksCli("--archived", "--cards")).toContain(c.id);
    expect(asksCli("--archived", "--cards")).not.toContain(r.id);
    expect(asksCli("--archived", "--topic", "lime")).not.toContain(c.id);
    expect(asksCli("--archived")).not.toContain(`${open.id} `);
    expect(JSON.parse(asksCli("--archived", "--json")).map((a) => a.id)).toEqual([c.id, r.id]);
    const shown = asksCli("--show", c.id);
    expect(shown).toContain("Card: build the lamp?");
    for (const word of ['"yes"', "2d ago", "archived"]) expect(shown).toContain(word);
  });

  /** What a dismissal says, a line each: the id, and whether it was dismissed. */
  const dismissals = (/** @type {string} */ out) =>
    out
      .trim()
      .split("\n")
      .map((line) => [line.split(" ")[0], /^\S+ dismissed\b/.test(line)])
      .sort();

  it("--done --shown dismisses exactly the batch last shown", () => {
    const { q, old, tryIt, forced, routine } = batch();
    asksCli("--full");
    const late = createAsk(dir, { kind: "report", topic: "demo", text: "Filed after the review." });
    const out = asksCli("--done", "--shown");
    const shown = [q, tryIt, forced, routine].map((a) => a.id);
    expect(dismissals(out)).toEqual(shown.map((id) => [id, true]).sort());
    for (const id of shown) expect(getAsk(dir, id).doneAt).not.toBeNull();
    for (const a of [old, late]) expect(getAsk(dir, a.id).doneAt).toBeNull();
  });

  it("--done a1,a3 dismisses both, and a missing or dismissed id says so without stopping", () => {
    const a1 = report();
    const a2 = report();
    const a3 = report();
    dismissAsk(dir, a2.id);
    const done = asksCli("--done", `${a1.id},a9,${a2.id},${a3.id}`);
    expect(dismissals(done)).toEqual(
      [
        [a1.id, true],
        ["a9", false],
        [a2.id, false],
        [a3.id, true],
      ].sort(),
    );
    for (const a of [a1, a3]) expect(getAsk(dir, a.id).doneAt).not.toBeNull();
  });

  it("formatReview shows what a late card was answered before it offers to dismiss it (RISA-6111)", () => {
    const at = "2026-12-01T09:00:00Z";
    const late = { id: "a1", kind: "question", topic: "demo", text: "The card.", card: true, askedAt: at };
    const answered = { answeredAt: at, answer: "Build it as carded", said: "yes, but smaller" };
    const ask = /** @type {any} */ ({ ...late, ...answered, planned: { at } });
    expect(formatReview([ask], isLateCard, Date.parse(at))).toContain("yes, but smaller");
  });

  it("formatReview with nothing open still says how many it left out", () => {
    expect(formatReview([], isLateCard, Date.now(), { left: 2 })).toMatch(/\b2 reports left out\b/);
  });
});

describe("each option or pair asks refuses, changing nothing", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it.each([
    ["a loose word", ["now"], "now"],
    ["an unknown option", ["--open"], "--open"],
    ["an option with no value", ["--relayed"], "--relayed"],
    ["--cards without --archived", ["--cards"], "go with --archived"],
    ["--topic without --archived", ["--topic", "demo"], "go with --archived"],
    ["--move with a flag", ["--move", "--json"], ["--move", "no other"]],
    ["--move with a valued option", ["--move", "--show", "a1"], ["--move", "no other"]],
    ["--pushed without --relayed", ["--pushed"], ["--pushed", "--relayed"]],
    ["--reports without --relay", ["--reports"], ["--reports", /--relay\b/]],
    ["--shown without --done", ["--shown"], ["--shown", "--done"]],
    ["--shown with --done and an id", ["--done", "a1", "--shown"], ["--shown", "--done"]],
    ["--done alone", ["--done"], ["--done", /\bid\b/]],
    ["--done --shown with no batch shown", ["--done", "--shown"], "no batch shown"],
    ["--show of no ask", ["--show", "a9"], "no ask a9"],
    ["--to-coordinator with none live", ["--to-coordinator", "a1"], "no coordinator"],
  ])("%s", async (_, args, why) => {
    vi.stubEnv("RISA_ASKS_DIR", dir);
    vi.stubEnv("RISA_SESSIONS_DIR", join(dir, "..", "sessions"));
    const before = question();
    const exit = vi.spyOn(process, "exit").mockImplementation((code) => {
      throw new Error(`exit ${code}`);
    });
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(asks(args)).rejects.toThrow("exit 1");
    expect(exit).toHaveBeenCalledTimes(1);
    expect(err.mock.calls[0]?.[0]).toEqual(lineWith(...[why].flat()));
    expect(getAsk(dir, before.id)).toEqual(before);
  });
});

describe("asks --relay's order (RISA-5016)", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it("lists the asks once the facts are in, so one answered meanwhile is not relayed", async () => {
    vi.stubEnv("RISA_ASKS_DIR", dir);
    vi.stubEnv("RISA_SESSIONS_DIR", join(dir, "..", "sessions"));
    const at = Date.now() - 3_600_000;
    const [answered, waiting] = [question({ now: at }), question({ text: "Drop it?", now: at })];
    const facts = await relayFacts(dir);
    vi.mocked(relayFacts).mockImplementationOnce(async () => {
      answerAsk(dir, answered.id, "yes");
      return facts;
    });
    const said = vi.spyOn(console, "log").mockImplementation(() => {});
    await asks(["--relay", "--json"]);
    const plan = JSON.parse(String(said.mock.calls[0]?.[0]));
    expect(plan.questions.map((/** @type {any} */ a) => a.id)).toEqual([waiting.id]);
  });
});
