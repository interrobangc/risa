// `risa answer <id> <option> --settled` (asks-needs-user slice 4, RISA-2610): `ask-front.ts answer`
// run as a child on a temp asks folder, and answerAsk's settle guard for asks filed before the
// needs-you mark (a card, a question that won't default). And the user's word a session gives with an answer of
// theirs, `--said` or `--order` (RISA-5747), by the same command in bakery, a fictional project.
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { AskError, answerAsk, createAsk, decidedForYou, getAsk, markRelayed } from "../attention/door.ts";
import { storeFor } from "../attention/asks-store.ts";
import { isGo } from "../planning/door.ts";
import { awayEnv } from "../test-support/away-env.ts";
import { ORDERS, ledgerStore } from "../test-support/ledger-store.ts";
import { runAsync } from "../test-support/run-async.ts";
import { runGroup, runShort, testTempDir } from "../test-support/test-temp.mjs";

const ASK = new URL("./ask-front.ts", import.meta.url).pathname;
const T0 = Date.parse("2026-01-05T10:00:00Z");

const question = (/** @type {string} */ dir, extra = {}) =>
  createAsk(dir, {
    kind: "question",
    topic: "orchard",
    text: "Which row first?",
    options: ["north", "south"],
    recommended: "north",
    defaults: true,
    push: "go-between",
    now: T0,
    ...extra,
  });

/** Strip the needs-you mark, as on an ask filed before the mark existed. */
const unmark = (/** @type {string} */ dir, /** @type {string} */ id) =>
  storeFor(dir).change(id, (/** @type {any} */ a) => {
    const { needsUser: _n, needsUserAt: _at, ...rest } = a;
    return rest;
  });

const answer = (/** @type {string} */ dir, /** @type {string[]} */ args) => {
  const env = { ...process.env, RISA_ASKS_DIR: dir };
  for (const k of [
    "RISA_SESSION",
    "RISA_SESSION_NAME",
    "RISA_SESSIONS_DIR",
    "RISA_ASK_NOTIFY",
    "RISA_CLOCK_FILE",
  ])
    delete env[k];
  return runGroup(process.execPath, [ASK, "answer", ...args], { cwd: dir, env, encoding: "utf8", limit: 60 });
};

describe("answer --settled", () => {
  it("settles an unmarked question with the option picked", () => {
    const dir = testTempDir("answer-settled-");
    const a = question(dir);
    const r = answer(dir, [a.id, "1", "--settled"]);
    expect(r.status).toBe(0);
    const after = getAsk(dir, a.id);
    expect(after.settled).toBe(true);
    expect(after.answer).toBe("north");
  });

  it("refuses a marked question and leaves it unchanged", () => {
    const dir = testTempDir("answer-settled-");
    const a = question(dir);
    markRelayed(dir, a.id, { now: T0 });
    const before = getAsk(dir, a.id);
    const r = answer(dir, [a.id, "1", "--settled"]);
    expect(r.status).toBe(1);
    expect(getAsk(dir, a.id)).toEqual(before);
  });

  it("writes no settled without the flag", () => {
    const dir = testTempDir("answer-settled-");
    const a = question(dir);
    const r = answer(dir, [a.id, "1"]);
    expect(r.status).toBe(0);
    const after = getAsk(dir, a.id);
    expect(after.answer).toBe("north");
    expect("settled" in after).toBe(false);
  });
});

describe("the settle guard", () => {
  it("refuses an unmarked card and an unmarked question that won't default, writing nothing", () => {
    const dir = testTempDir("answer-settled-");
    const card = question(dir, { defaults: false, card: true });
    const waits = question(dir, { defaults: false });
    for (const a of [card, waits]) {
      unmark(dir, a.id);
      const before = getAsk(dir, a.id);
      expect(before.needsUser).toBeUndefined();
      expect(() => answerAsk(dir, a.id, "1", { now: T0, settled: true })).toThrow(AskError);
      expect(getAsk(dir, a.id)).toEqual(before);
    }
  });

  it("never counts a settled card as the user's go", () => {
    const answered = {
      kind: "question",
      card: true,
      answer: "Build it as carded",
      answeredAt: "2026-01-05T10:00:00.000Z",
    };
    expect(isGo(answered)).toBe(true);
    expect(isGo({ ...answered, settled: true })).toBe(false);
  });
});

describe("the user's word on a session's answer (RISA-5747)", () => {
  /** bakery, with the asks folder DIR and the env of SESSION there (null: the user's own terminal), away mode off. */
  const bakery = (
    /** @type {string | null} */ session,
    /** @type {{ ledger?: boolean }} */ { ledger = true } = {},
  ) => {
    const root = testTempDir("answer-word-");
    const env = { ...process.env, ...awayEnv(root, session, null, false) };
    const store = ledger ? ledgerStore(root, "bakery") : null;
    Object.assign(env, store?.env);
    const dir = /** @type {string} */ (env.RISA_ASKS_DIR);
    const give = (/** @type {string} */ id, /** @type {string[]} */ ...args) =>
      runAsync(process.execPath, [ASK, "answer", id, ...args], { cwd: root, env, limit: 60 });
    /** What the ledger's store and its clones hold, for a failure: it was once read as having no ledger (RISA-6048). */
    const stores = () => {
      if (!store) return "no ledger";
      const { remote, clones } = store;
      const made = existsSync(clones) ? readdirSync(clones).map((name) => join(clones, name)) : [];
      return [remote, ...made]
        .map((at) => {
          const git = (/** @type {string[]} */ ...args) => {
            const r = runShort("git", ["-C", at, ...args], { encoding: "utf8" });
            return `${args[0]} exit ${r.status}: ${r.stdout}${r.stderr}`;
          };
          return [at, git("for-each-ref"), git("ls-tree", "main"), git("ls-tree", "origin/main")].join("\n");
        })
        .join("\n");
    };
    return { dir, give, stores, read: (/** @type {string} */ id) => getAsk(dir, id) };
  };
  /** The three that are the user's: a marked question, a card and one that won't default. */
  const users = (/** @type {string} */ dir) => {
    const marked = question(dir);
    markRelayed(dir, marked.id, { now: T0 });
    return [marked, question(dir, { defaults: false, card: true }), question(dir, { defaults: false })];
  };

  it("refuses a session that gives none, changing nothing, and keeps the words it gives", async () => {
    const b = bakery("backlog", { ledger: false });
    const asks = users(b.dir);
    const before = asks.map((a) => b.read(a.id));
    const none = await Promise.all(asks.map((a) => b.give(a.id, "1")));
    expect(none.map((r) => r.status)).toEqual([1, 1, 1]);
    for (const r of none) expect(r.stderr).toContain("--said");
    expect(asks.map((a) => b.read(a.id))).toEqual(before);
    const said = await Promise.all(asks.map((a) => b.give(a.id, "1", "--said", "north, please")));
    expect(said.map((r) => r.status)).toEqual([0, 0, 0]);
    for (const a of asks) expect(b.read(a.id)).toMatchObject({ answer: "north", said: "north, please" });
  });

  it("takes a standing order that holds here, marked for landings or not, and lists it as decided for the user", async () => {
    const b = bakery("backlog");
    const [marked, card] = users(b.dir);
    const { live, dropped, elsewhere, unknown } = ORDERS;
    const no = await Promise.all([
      ...[dropped, elsewhere, unknown].map((p) => b.give(marked.id, "1", "--order", p)),
      b.give(card.id, "1", "--order", live),
    ]);
    expect(no.map((r) => r.status)).toEqual([1, 1, 1, 1]);
    expect([marked, card].map((a) => b.read(a.id)?.answeredAt)).toEqual([null, null]);
    const { stderr } = await b.give(marked.id, "1", "--order", live);
    expect(stderr, stderr && `${stderr}\n${b.stores()}`).toBe("");
    const after = b.read(marked.id);
    expect(after).toMatchObject({ answer: "north", onOrder: live, settled: true });
    expect([decidedForYou(after), isGo(/** @type {any} */ (after))]).toEqual([true, false]);
  });

  it("refuses an order where the ledger can't be read, one the user gives on a card, and an empty or a double word", async () => {
    const b = bakery("backlog", { ledger: false });
    const [marked, card] = users(b.dir);
    const own = bakery(null, { ledger: false });
    const [, ownCard] = users(own.dir);
    const tried = await Promise.all([
      b.give(marked.id, "1", "--order", "p1"),
      own.give(ownCard.id, "1", "--order", "p1"),
      b.give(card.id, "1", "--said", " "),
      b.give(card.id, "1", "--said", "go", "--order", "p1"),
      b.give(marked.id, "1", "--settled", "--said", "go"),
    ]);
    expect(tried.map((r) => r.status)).toEqual([1, 1, 1, 1, 1]);
    expect([b.read(marked.id), b.read(card.id)].map((a) => a?.answeredAt)).toEqual([null, null]);
  });

  it("asks nothing of the user's own terminal, nor of a session on a question that isn't the user's", async () => {
    const own = bakery(null, { ledger: false });
    const asks = users(own.dir);
    const given = await Promise.all(asks.map((a) => own.give(a.id, "1")));
    expect(given.map((r) => r.status)).toEqual([0, 0, 0]);
    const b = bakery("backlog", { ledger: false });
    expect((await b.give(question(b.dir).id, "1")).status).toBe(0);
  });

  it("leaves the tender its close-out of an idle lane and the coordinator its settling, and no other session either", async () => {
    const stuck = (/** @type {string} */ dir, extra = {}) =>
      question(dir, {
        session: "dispatch-stuck",
        options: ["close it out", "leave it"],
        recommended: null,
        defaults: false,
        ...extra,
      }).id;
    const [tender, coordinator, other] = ["tender", "coordinator", "backlog"].map((s) =>
      bakery(s, { ledger: false }),
    );
    const got = await Promise.all([
      tender.give(stuck(tender.dir), "close it out"),
      coordinator.give(stuck(coordinator.dir), "1", "--settled"),
      other.give(stuck(other.dir), "close it out"),
      tender.give(stuck(tender.dir), "leave it"),
      tender.give(stuck(tender.dir, { session: "prd-orchard" }), "close it out"),
    ]);
    expect(got.map((r) => r.status)).toEqual([0, 0, 1, 1, 1]);
  });
});
