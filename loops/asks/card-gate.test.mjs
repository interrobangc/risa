// The card gate's quote check (card-gate.ts verifyCard) against a PRD as the save formats it:
// Prettier rewrites `land-*, pr-*` in the quote as `land-_, pr-_` (RISA-3160). stampCard's
// late cards: those listed before its stamp (RISA-2132).
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { formatted } from "../planning/door.ts";
import { AS_CARDED, answerAsk, createAsk, getAsk, isLateCard } from "./asks.ts";
import { hotTopics, runningTopics, stampCard, verifyCard } from "./card-gate.ts";
import { cardFormatPath } from "../landing/plan-finish.ts";
import { cardSection } from "../planning/door.ts";
import { runShort, testTempDir } from "../test-support/test-temp.mjs";

// A hook run once a change to its card id has written it with `planned`: the gap between
// stampCard's stamp and its dismiss loop, made real (RISA-2132).
const gap = vi.hoisted(() => ({ /** @type {{ id: string, run: () => void } | null} */ after: null }));
vi.mock("./asks-store.ts", async (orig) => {
  const real = /** @type {any} */ (await orig());
  return {
    ...real,
    storeFor: (/** @type {any[]} */ ...args) => {
      const store = real.storeFor(...args);
      return {
        ...store,
        change: (/** @type {string} */ id, /** @type {any} */ fn, /** @type {any} */ opts) => {
          const written = store.change(id, fn, opts);
          const hook = gap.after;
          if (hook && hook.id === id && written?.planned) {
            gap.after = null;
            hook.run();
          }
          return written;
        },
      };
    },
  };
});

const T0 = Date.parse("2026-11-20T09:00:00Z");
const TEXT = "**Build:** the sweep skips land-*, pr-* branches.\n\n**Won't do:** a new flag.";
const PRD = "# PRD: demo\n\n## Problem\n\nNo sweep.\n\n";

let root, dir;
beforeEach(() => {
  root = testTempDir("card-gate-test-");
  dir = join(root, "asks");
});

const format = (/** @type {string} */ md) => formatted(root, "plans/demo-prd.md", md);

/** An answered card with TEXT, and a PRD quoting QUOTE, as Prettier formats it. */
function saved(quote = TEXT) {
  const ask = createAsk(dir, { kind: "question", topic: "demo", text: TEXT, card: true, now: T0 });
  answerAsk(dir, ask.id, "Go", { now: T0 + 60_000 });
  const prd = format(PRD + cardSection({ id: ask.id, text: quote, answer: "Go" }));
  expect(prd).not.toBeNull();
  return /** @type {string} */ (prd);
}

describe("verifyCard on a PRD Prettier formatted", () => {
  it("passes a quote whose land-*, pr-* Prettier saved as land-_, pr-_", () => {
    const prd = saved();
    expect(prd).toContain("land-_, pr-_");
    expect(verifyCard(prd, { dir, topic: "demo" }).ok).toBe(false);
    expect(verifyCard(prd, { dir, topic: "demo", format }).ok).toBe(true);
  });

  it("still refuses a quote whose words differ from the ask's", () => {
    const prd = saved(TEXT.replace("skips", "keeps"));
    const v = verifyCard(prd, { dir, topic: "demo", format });
    expect(v.ok).toBe(false);
  });
});

describe("verifyCard's refusals name the --answered route (RISA-2183)", () => {
  it("on a PRD with no card, and on a hand-written section naming no ask, which stays refused", () => {
    const none = verifyCard(PRD, { dir, topic: "demo" });
    expect(none.ok).toBe(false);
    expect(/** @type {any} */ (none).reason).toContain("--answered");
    const hand = verifyCard(PRD + cardSection({ id: "a99", text: TEXT, answer: "Go" }), {
      dir,
      topic: "demo",
    });
    expect(hand.ok).toBe(false);
    expect(/** @type {any} */ (hand).reason).toContain("--answered");
  });
});

describe("verifyCard's formatter (RISA-3168) and land's format path (RISA-3167)", () => {
  it("names Prettier when the quote differs and it couldn't run; else the old reason; passes on a match", () => {
    const prd = saved();
    const none = verifyCard(prd, { dir, topic: "demo", format: () => null });
    expect(none.ok).toBe(false);
    expect(/** @type {any} */ (none).reason).toContain("Prettier");
    const other = verifyCard(prd, { dir, topic: "demo", format: (md) => md.replace("skips", "keeps") });
    expect(other.ok).toBe(false);
    expect(/** @type {any} */ (other).reason).not.toContain("Prettier");
    expect(verifyCard(prd, { dir, topic: "demo", format }).ok).toBe(true);
  });

  it("passes a quote formatted at the worktree copy's path when the project ignores the store-less fallback's", () => {
    // The project ignores root Markdown, where land formatted before (`demo-prd.md`).
    writeFileSync(join(root, ".prettierignore"), "/*.md\n");
    mkdirSync(join(root, "plans"));
    const prd = saved();
    const config = { paths: { plans: "plans" } };
    writeFileSync(join(root, "plans/demo-prd.md"), prd);
    const at = (/** @type {string} */ path) => (/** @type {string} */ md) => formatted(root, path, md);
    expect(verifyCard(prd, { dir, topic: "demo", format: at("demo-prd.md") }).ok).toBe(false);
    const path = cardFormatPath(config, root, "demo");
    expect(verifyCard(prd, { dir, topic: "demo", format: at(path) }).ok).toBe(true);
  });
});

describe("stampCard", () => {
  /** An unwaited card of TOPIC, unanswered. */
  const card = (topic = "demo", now = T0) =>
    createAsk(dir, { kind: "question", topic, text: TEXT, card: true, unwaited: true, now });
  /** A late card of TOPIC: stamped, then answered with a steer. */
  const lateCard = (topic = "demo") => {
    const c = card(topic, T0 - 3_600_000);
    expect(stampCard(dir, c, { topic, now: T0 - 3_000_000 }).ok).toBe(true);
    answerAsk(dir, c.id, "Steer: smaller", { now: T0 - 2_000_000 });
    expect(isLateCard(getAsk(dir, c.id))).toBe(true);
    return c.id;
  };

  it("keeps a card answered between its stamp and the dismiss loop as a late card", () => {
    const stale = lateCard();
    const c = card();
    gap.after = { id: c.id, run: () => answerAsk(dir, c.id, "Stop here", { now: T0 + 1_000 }) };
    const r = stampCard(dir, c, { topic: "demo", now: T0 });
    expect(gap.after).toBeNull();
    expect(r).toEqual({ ok: true, stamped: true, dismissed: [stale] });
    const after = getAsk(dir, c.id);
    expect(after.doneAt).toBeFalsy();
    expect(isLateCard(after)).toBe(true);
  });

  it("refuses a card answered before the stamp, leaves an AS_CARDED one, dismisses only the topic's late cards", () => {
    const stale = lateCard();
    const other = lateCard("other");
    const steered = card();
    answerAsk(dir, steered.id, "Steer: smaller", { now: T0 });
    expect(stampCard(dir, steered, { topic: "demo", now: T0 }).ok).toBe(false);
    expect(getAsk(dir, stale).doneAt).toBeFalsy();
    const carded = card();
    answerAsk(dir, carded.id, AS_CARDED, { now: T0 });
    const r = stampCard(dir, carded, { topic: "demo", now: T0 });
    expect(r).toEqual({ ok: true, stamped: false, dismissed: [stale] });
    expect(getAsk(dir, carded.id).planned).toBeFalsy();
    expect(getAsk(dir, stale).doneAt).toBeTruthy();
    expect(isLateCard(getAsk(dir, other))).toBe(true);
  });
});

// RISA-2502: a topic's row reads `running` until `risa rm` drops its worktree, so one whose
// last wave has landed held its hot files against every other topic's gate.
describe("the hot-file gate skips a running topic whose last wave has landed", () => {
  /** @param {string} topic @param {string} hot @param {string[]} [flags] */
  const row = (topic, hot, flags = []) => ({ topic, state: "running", hot: [hot], flags });
  const beta = row("beta", "loops/");
  const gamma = row("gamma", "ci/");

  it("hotTopics drops a landed topic, never a standing one", () => {
    const topics = (/** @type {any[]} */ rs) => rs.map((x) => x.topic);
    expect(topics(hotTopics([beta, gamma], "own", { beta: { sha: "abc" } }))).toEqual(["gamma"]);
    expect(topics(hotTopics([beta, gamma], "own", {}))).toEqual(["beta", "gamma"]);
    expect(topics(hotTopics([beta, gamma], "own"))).toEqual(["beta", "gamma"]);
    const standing = row("beta", "loops/", ["standing"]);
    expect(topics(hotTopics([standing, gamma], "own", { beta: { sha: "abc" } }))).toEqual(["beta", "gamma"]);
  });

  it("runningTopics reads the landings in the repo: landed and finished out, a code tail in", () => {
    // The tests' config (fixture-project/risa.json) names `dev` the trunk.
    const repo = join(testTempDir("card-gate-landed-"), "repo");
    runShort("git", ["init", "-q", "-b", "dev", repo]);
    const git = (/** @type {string[]} */ ...a) => {
      const r = runShort("git", ["-C", repo, ...a], { encoding: "utf8" });
      if (r.status !== 0) throw new Error(`git ${a.join(" ")}: ${r.stderr}`);
    };
    for (const [k, v] of [
      ["user.email", "t@example.com"],
      ["user.name", "T"],
      ["commit.gpgsign", "false"],
      ["core.hooksPath", "/dev/null"],
    ])
      git("config", k, v);
    const commit = (/** @type {Record<string, string>} */ files, /** @type {string} */ msg) => {
      for (const [f, text] of Object.entries(files)) {
        mkdirSync(dirname(join(repo, f)), { recursive: true });
        writeFileSync(join(repo, f), text);
      }
      git("add", "-A");
      git("commit", "-qm", msg);
    };
    const plan =
      "# Plan: T\n\n## Status\n\n| Slice | Wave | State | Merge |\n| ----- | ---- | ----- | ----- |\n| 1 | 1 | merged | abc |\n";
    commit({ "README.md": "r\n" }, "chore: init");
    for (const topic of ["beta", "gamma"]) {
      git("checkout", "-qb", `prd/${topic}`, "dev");
      commit({ [`${topic}.ts`]: "1", [`plans/${topic}-plan.md`]: plan }, `feat(${topic}): work`);
      git("checkout", "-q", "dev");
      git("merge", "-q", "--no-ff", "-m", `feat(${topic}): land`, `prd/${topic}`);
    }
    git("checkout", "-q", "prd/gamma");
    commit({ "gamma.ts": "2" }, "fix(gamma): more");
    git("checkout", "-q", "dev");
    const rows = () => [beta, gamma];
    expect(runningTopics(repo, "own", { rows })).toEqual({ ok: true, running: [gamma] });
  });

  it("an unreadable repo leaves the list as prdRows gave it (the gate fails closed)", () => {
    const nowhere = join(testTempDir("card-gate-nowhere-"), "nowhere");
    expect(runningTopics(nowhere, "own", { rows: () => [beta, gamma] })).toEqual({
      ok: true,
      running: [beta, gamma],
    });
  });
});

describe("hotTopics", () => {
  it("skips a running topic the plan's own row is After (RISA-1376)", () => {
    const row = (
      /** @type {string} */ topic,
      /** @type {string} */ state,
      /** @type {string[]} */ hot,
      after = [],
    ) => ({
      topic,
      state,
      hot,
      after,
    });
    const own = row("own", "running", [], ["beta"]);
    const others = [
      row("beta", "running", ["loops/"]),
      row("gamma", "running", ["ci/"]),
      row("delta", "idle", ["bin/"]),
    ];
    expect(hotTopics([own, ...others], "own").map((r) => r.topic)).toEqual(["gamma"]);
    expect(hotTopics(others, "own").map((r) => r.topic)).toEqual(["beta", "gamma"]);
    // A standing topic never closes: After it hides nothing (RISA-1737).
    const standing = [{ ...row("beta", "running", ["loops/"]), flags: ["standing"] }, ...others.slice(1)];
    expect(hotTopics([own, ...standing], "own").map((r) => r.topic)).toEqual(["beta", "gamma"]);
  });
});
