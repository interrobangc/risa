// Finishing a plan (landing/plan-finish.ts, commands/plan-finish-front.ts, through land.sh's plan/ path) on land-store's
// fixture: a store topic flagged draft lands only on the plan skeptic's verdict made
// since its draft began (a go, or a send-back on a held row or one an ask used), with or without a
// plan branch, and a branch carrying plan files refuses. The stub backlog's one row
// has $ROW_FLAGS; each `prd set` is logged. Those landings run with the card gate off
// (`planning.card: false`) but one; the gate itself (planning/card-gate.ts's verify and stamp) is
// judged on finishPlan with its rows, PRD text and asks folder (a temp files store) injected.
import { spawnSync } from "node:child_process";
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";

import { storeFor } from "../store/private-store-write.ts";
import { AS_CARDED, isLateCard, cardSection } from "../planning/door.ts";
import { answerAsk, createAsk, getAsk, settleDue } from "../attention/door.ts";
import { archiveAsks } from "../attention/tidy.ts";
import { storeHooks } from "../attention/asks-store.ts";
import { HubDown } from "../store/hub-db.ts";
import { root, repo, config, git, commit, usePreparedLandRepo } from "../test-support/land-fixture.mjs";
import { askPort, askWaitCommand, asksDir } from "../commands/card-facts.ts";
import { REFUSAL_CODE_PREFIX, finishPlan } from "./plan-finish.ts";
import { markPlanStart, questionHash, recordVerdict, useRecord } from "../review/door.ts";
import { runGroup, testTempDir } from "../test-support/test-temp.mjs";

const REAL_BACKLOG = new URL("../commands/backlog-front.ts", import.meta.url).pathname;
const IDENTITY = {
  GIT_AUTHOR_NAME: "T",
  GIT_AUTHOR_EMAIL: "t@example.com",
  GIT_COMMITTER_NAME: "T",
  GIT_COMMITTER_EMAIL: "t@example.com",
};
const STUB = `import { appendFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
const a = process.argv.slice(2);
if (a[0] === "plans") process.exit(spawnSync("node", [${JSON.stringify(REAL_BACKLOG)}, ...a], { stdio: "inherit" }).status ?? 1);
else if (a[0] === "prd" && a[1] === "list") console.log(JSON.stringify([{ topic: "throwaway-x", flags: JSON.parse(process.env.ROW_FLAGS), hot: [] }]));
else if (a[0] === "prd" && a[1] === "set") appendFileSync(process.env.PRD_SET_LOG, a.slice(2).join(" ") + "\\n");
else console.log("[]");
`;
const PLAN =
  "# Plan: The store's plan\n\n## Status\n\n| Slice | Wave | State | Merge |\n| ----- | ---- | ----- | ----- |\n| 1 | 1 | not started | |\n";
const MIN = 60_000;

let env, skeptics;
const log = () => join(root, "prd-set.log");
const set = () => (existsSync(log()) ? readFileSync(log(), "utf8") : "");
const land = (flags, ...args) => landAs("throwaway-x", flags, ...args);
const landAs = (topic, flags, ...args) =>
  spawnSync("bash", ["loops/landing/land.sh", `plan/${topic}`, "-m", `docs(${topic}): t`, ...args], {
    cwd: repo,
    encoding: "utf8",
    env: { ...env, PRD_SET_LOG: log(), ROW_FLAGS: JSON.stringify(flags) },
  });
/** The refusal code plan-finish.ts named on a refused landing's stderr, or null. */
const codeOf = (r) =>
  r.stderr
    .split("\n")
    .find((l) => l.startsWith(REFUSAL_CODE_PREFIX))
    ?.slice(REFUSAL_CODE_PREFIX.length) ?? null;
const backlog = (cwd, ...args) => spawnSync("node", [REAL_BACKLOG, ...args], { cwd, encoding: "utf8", env });
/** The planner's checkout at .loops/plan-throwaway-x: detached at dev, or on BRANCH with FILES committed. */
const checkout = (branch, files = {}) => {
  const wt = join(repo, ".loops", "plan-throwaway-x");
  git("worktree", "add", "-q", ...(branch ? ["-b", branch] : ["--detach"]), wt, "dev");
  expect(backlog(wt, "plans", "pull", "throwaway-x").status).toBe(0);
  if (Object.keys(files).length) {
    for (const [path, text] of Object.entries(files)) writeFileSync(join(wt, path), text);
    git("-C", wt, "add", ...Object.keys(files));
    git("-C", wt, "commit", "-qm", "work");
  }
  return wt;
};
const verdict = (v, ago) =>
  recordVerdict(skeptics, {
    kind: "plan",
    verdict: v,
    why: "read it",
    topic: "throwaway-x",
    now: Date.now() - ago,
  });

/** What each landing starts from, made once: the stub backlog committed, and store.git holding the plan. */
const prepare = () => {
  Object.assign(process.env, IDENTITY);
  commit(
    { ".gitignore": ".loops/\nto-test/\n", "loops/commands/backlog-front.ts": STUB },
    "the stub backlog",
  );
  const store = join(root, "store.git");
  const clones = join(root, "clones-seed");
  spawnSync("git", ["init", "-q", "--bare", "--template=", store]);
  storeFor(store, { env: { RISA_INBOX_STORE: clones } }).writeFiles(
    ["fixture/throwaway-x-prd.md", "fixture/throwaway-x-plan.md"],
    () => ({
      "fixture/throwaway-x-prd.md": "# PRD: The store's title\n",
      "fixture/throwaway-x-plan.md": PLAN,
    }),
    "seed",
    { log: () => {} },
  );
  rmSync(clones, { recursive: true, force: true });
};
const startLanding = () => {
  skeptics = join(root, "skeptic");
  env = {
    ...process.env,
    ...IDENTITY,
    BACKLOG_PICKUP: "off",
    RISA_INBOX_STORE: join(root, "clones"),
    RISA_SKEPTIC_DIR: skeptics,
  };
  const store = join(root, "store.git");
  const cfg = JSON.parse(readFileSync(config, "utf8"));
  writeFileSync(
    config,
    JSON.stringify({ ...cfg, inbox: { repo: store, planning: true }, planning: { card: false } }, null, 2),
  );
  markPlanStart(skeptics, "throwaway-x", Date.now() - 120 * MIN);
};

describe("finishing a store topic's plan", () => {
  // Here alone: the two describes below judge finishPlan in this process, with no repo.
  usePreparedLandRepo(prepare);
  beforeEach(startLanding);

  // A landing under way when the front came still starts the old path: the same words and exits.
  it("plan-finish.ts as a program answers as its front does: a refusal, a go and a usage error", () => {
    checkout(null);
    const run = (program, ...args) => {
      const path = join(repo, "loops", program);
      const r = runGroup("node", [path, ...args], {
        cwd: repo,
        encoding: "utf8",
        env: { ...env, PRD_SET_LOG: log(), ROW_FLAGS: JSON.stringify(["draft"]) },
      });
      return { status: r.status, out: r.stdout, err: r.stderr };
    };
    const both = (...args) => {
      const old = run("landing/plan-finish.ts", ...args);
      expect(old).toEqual(run("commands/plan-finish-front.ts", ...args));
      return old;
    };
    const check = ["throwaway-x", "--repo", repo, "--trunk", "dev", "--skeptic-dir", skeptics, "--check"];
    const refused = both(...check);
    expect(refused.status, refused.err).toBe(1);
    expect(refused.err).toContain(REFUSAL_CODE_PREFIX);
    verdict("go", 90 * MIN);
    expect(both(...check)).toMatchObject({ status: 0, err: "" });
    expect(both("--skeptic-dir", skeptics).status).toBe(2);
  });

  it("lands a draft with no plan branch on a go older than an hour, clearing draft", () => {
    checkout(null);
    verdict("go", 90 * MIN);
    const r = land(["draft"]);
    expect(r.status, r.stderr + r.stdout).toBe(0);
    expect(r.stdout).toContain("throwaway-x: plan finished in the store");
    expect(set()).toBe("throwaway-x flags-=draft\n");
  });

  it("refuses a go from before the draft began, and lands a used go made since", () => {
    checkout(null);
    verdict("go", 150 * MIN);
    let r = land(["draft"]);
    expect(r.status).toBe(1);
    expect(codeOf(r), r.stderr).toBe("draft-no-verdict");
    expect(set()).toBe("");

    const { id } = verdict("go", 5 * MIN);
    closeSync(openSync(join(skeptics, `${id}.used`), "wx"));
    r = land(["draft"]);
    expect(r.status, r.stderr + r.stdout).toBe(0);
    expect(set()).toBe("throwaway-x flags-=draft\n");
  });

  it("refuses with no verdict or a newest send-back, and lands a send-back an ask used on a held row", () => {
    checkout(null);
    let r = land(["draft"]);
    expect(r.status).toBe(1);
    expect(codeOf(r), r.stderr).toBe("draft-no-verdict");

    verdict("go", 20 * MIN);
    const { id } = verdict("send-back", 5 * MIN);
    r = land(["draft"]);
    expect(r.status).toBe(1);
    expect(codeOf(r), r.stderr).toBe("draft-no-verdict");
    expect(set()).toBe("");

    // The planner's second send-back: an ask --waits uses the record, and the row is held.
    const question = "The plan was sent back twice: which way?";
    useRecord(skeptics, id, {
      use: "ask",
      topic: "throwaway-x",
      questionHash: questionHash(question),
      askerClass: "waits",
      question,
    });
    r = land(["draft", "hold"]);
    expect(r.status, r.stderr + r.stdout).toBe(0);
    expect(set()).toBe("throwaway-x flags-=draft\n");
  });

  it("lands a send-back an ask used once its hold is lifted, judging only the newest record (RISA-2196)", () => {
    checkout(null);
    const used = (id) =>
      useRecord(skeptics, id, {
        use: "ask",
        topic: "throwaway-x",
        questionHash: questionHash(`which way for ${id}?`),
        askerClass: "waits",
        question: `which way for ${id}?`,
      });
    // A used send-back with a newer unused send-back: the newest is judged, and refuses unheld.
    used(verdict("send-back", 30 * MIN).id);
    verdict("send-back", 20 * MIN);
    let r = land(["draft"]);
    expect(codeOf(r), r.stderr).toBe("draft-no-verdict");
    expect(set()).toBe("");

    // The newest a send-back an ask used, the hold lifted: it lands with no hold.
    used(verdict("send-back", 5 * MIN).id);
    r = land(["draft"]);
    expect(r.status, r.stderr + r.stdout).toBe(0);
    expect(set()).toBe("throwaway-x flags-=draft\n");
  });

  it("refuses a draft whose PRD carries no card with the gate on, under the cause card", () => {
    const cfg = JSON.parse(readFileSync(config, "utf8"));
    delete cfg.planning;
    writeFileSync(config, JSON.stringify(cfg, null, 2));
    checkout(null);
    verdict("go", 5 * MIN);
    const r = land(["draft"]);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("card throwaway-x");
    expect(set()).toBe("");
    const ends = readFileSync(join(root, "run-log.jsonl"), "utf8")
      .split("\n")
      .filter(Boolean)
      .map((l) => JSON.parse(l))
      .filter((e) => e.kind === "land-end");
    expect(ends.at(-1)?.cause).toBe("card");
  });

  // RISA-3465: land.sh's early check runs in its own shell, so its refusal keeps its cause.
  it("refuses a plan branch's draft with no verdict at the early check, under the cause skeptic", () => {
    checkout("plan/throwaway-x", { "docs-area.md": "# Area\n" });
    const r = land(["draft"]);
    expect(r.status).toBe(1);
    expect(codeOf(r), r.stderr).toBe("draft-no-verdict");
    const ends = readFileSync(join(root, "run-log.jsonl"), "utf8")
      .split("\n")
      .filter(Boolean)
      .map((l) => JSON.parse(l))
      .filter((e) => e.kind === "land-end");
    expect(ends.at(-1)?.cause).toBe("skeptic");
  });

  it("lands a plan branch of area docs, and refuses one carrying plan files", () => {
    verdict("go", 5 * MIN);
    const wt = checkout("plan/throwaway-x", { "docs-area.md": "# Area\n" });
    let r = land(["draft"]);
    expect(r.status, r.stderr + r.stdout).toBe(0);
    expect(git("log", "-1", "--format=%s", "dev")).toBe("docs(throwaway-x): t");
    expect(set()).toBe("throwaway-x flags-=draft\n");

    writeFileSync(join(wt, "plans", "other-plan.md"), "# Plan: another\n");
    git("-C", wt, "add", "-f", "plans/other-plan.md");
    git("-C", wt, "commit", "-qm", "leak");
    r = land(["draft"]);
    expect(r.status).toBe(1);
    expect(codeOf(r), r.stderr).toBe("plans-leak");
    expect(r.stderr).toContain("plans/other-plan.md");
    expect(set()).toBe("throwaway-x flags-=draft\n");
  });

  it("lands a repo-home topic's plan branch that adds its plan file", () => {
    const wt = join(repo, ".loops", "plan-throwaway-y");
    git("worktree", "add", "-q", "-b", "plan/throwaway-y", wt, "dev");
    mkdirSync(join(wt, "plans"), { recursive: true });
    writeFileSync(join(wt, "plans", "throwaway-y-plan.md"), PLAN);
    git("-C", wt, "add", "-f", "plans/throwaway-y-plan.md");
    git("-C", wt, "commit", "-qm", "the plan");
    const r = landAs("throwaway-y", []);
    expect(r.status, r.stderr + r.stdout).toBe(0);
    expect(git("log", "-1", "--format=%s", "dev")).toBe("docs(throwaway-y): t");
  });
});

describe("the card gate at a plan's finish", () => {
  const T0 = Date.parse("2026-11-20T09:00:00Z");
  const DAY = 86_400_000;
  const TEXT = "**Build:** the gate.\n\n1. Mark the card.\n\n**Won't do:** a fourth plan file.";
  const PRD = "# PRD: demo\n\n## Problem\n\nNo gate.\n";
  const CONFIG = { branches: { trunk: "main" }, paths: { plans: "plans" } };
  let asks, sk, sets;

  beforeEach(() => {
    const tmp = testTempDir("card-gate-finish-");
    asks = join(tmp, "asks");
    sk = join(tmp, "skeptic");
    sets = [];
    markPlanStart(sk, "demo", T0 - 60 * MIN);
    recordVerdict(sk, { kind: "plan", verdict: "go", why: "read it", topic: "demo", now: T0 - 5 * MIN });
  });

  const card = (extra = {}, at = T0) =>
    createAsk(asks, { kind: "question", topic: "demo", text: TEXT, card: true, now: at, ...extra });
  const withSection = (ask, opts) => `${PRD}\n${cardSection(ask, opts)}`;
  /** finishPlan on DEMO's row with FLAGS and PRD text TEXT; seams overridable. */
  const finish = (flags, text, extra = {}) =>
    finishPlan({
      topic: "demo",
      config: CONFIG,
      skepticDir: sk,
      rows: () => [{ topic: "demo", flags }],
      prdSet: (t, change) => sets.push(`${t} ${change}`),
      planText: () => text,
      asks: () => askPort(asks),
      waitLine: askWaitCommand,
      now: T0 + 30 * MIN,
      ...extra,
    });
  const refusedCard = (r, words) => {
    expect(r.ok).toBe(false);
    expect(r.cause).toBe("card");
    expect(r.reason).toContain(words);
    expect(sets).toEqual([]);
  };
  const fileOf = (id, archived = false) => join(asks, ...(archived ? ["archive"] : []), `${id}.json`);

  it("refuses a draft with no card, naming risa card, after the skeptic's verdict passes", () => {
    refusedCard(finish(["draft"], PRD), "card demo");
  });

  it("refuses a section whose ask is missing, differs in text, is unanswered, or was answered Steer or by default", () => {
    const missing = cardSection({ id: "a99", text: TEXT, answer: AS_CARDED });
    refusedCard(finish(["draft"], `${PRD}\n${missing}`), "a99");

    const other = card();
    answerAsk(asks, other.id, AS_CARDED, { now: T0 + MIN });
    const differs = cardSection({ ...getAsk(asks, other.id), text: `${TEXT} And more.` });
    refusedCard(finish(["draft"], `${PRD}\n${differs}`), "text");

    const open = card();
    refusedCard(finish(["draft"], withSection(open)), "unanswered");

    const steered = card();
    answerAsk(asks, steered.id, "Steer: smaller", { now: T0 + MIN });
    refusedCard(finish(["draft"], withSection(getAsk(asks, steered.id))), "no go");

    // A card never defaults: a question named by id (`risa card --ask`) may.
    const defaulted = card({
      card: false,
      options: [AS_CARDED, "Steer"],
      recommended: AS_CARDED,
      defaults: true,
      waitMin: 1,
    });
    settleDue(asks, { now: T0 + 5 * MIN });
    expect(getAsk(asks, defaulted.id).defaulted).toBe(true);
    refusedCard(finish(["draft"], withSection(getAsk(asks, defaulted.id))), "defaulted");
  });

  it("passes an answered go, leaving its file untouched, archived or not", () => {
    const go = card();
    answerAsk(asks, go.id, AS_CARDED, { now: T0 + MIN });
    const text = withSection(getAsk(asks, go.id));
    const before = readFileSync(fileOf(go.id), "utf8");
    expect(finish(["draft"], text)).toMatchObject({ ok: true, cleared: true });
    expect(readFileSync(fileOf(go.id), "utf8")).toBe(before);
    expect(sets).toEqual(["demo flags-=draft"]);

    archiveAsks(asks, { owed: isLateCard, now: T0 + 3 * DAY });
    const archived = readFileSync(fileOf(go.id, true), "utf8");
    expect(finish(["draft"], text).ok).toBe(true);
    expect(readFileSync(fileOf(go.id, true), "utf8")).toBe(archived);
  });

  it("on a no-card-wait row passes an unwaited card and stamps it, and refuses one without the flag or the mark", () => {
    const flagged = ["draft", "no-card-wait"];
    const plain = card();
    refusedCard(finish(flagged, withSection(plain, { unwaited: true })), "unwaited");

    const open = card({ unwaited: true });
    const text = withSection(open, { unwaited: true });
    refusedCard(finish(["draft"], text), "no-card-wait");
    expect(getAsk(asks, open.id).planned).toBeUndefined();

    expect(finish(flagged, text)).toMatchObject({ ok: true, cleared: true });
    expect(getAsk(asks, open.id).planned).toEqual({ at: new Date(T0 + 30 * MIN).toISOString() });
  });

  it("passes an unwaited card answered exactly as carded since, and refuses one answered Steer or a part kept out", () => {
    const flagged = ["draft", "no-card-wait"];
    const kept = card({ unwaited: true });
    const text = withSection(kept, { unwaited: true });
    answerAsk(asks, kept.id, AS_CARDED, { now: T0 + MIN });
    expect(finish(flagged, text).ok).toBe(true);

    for (const answer of ["Steer: smaller", "Build it without the added parts"]) {
      sets = [];
      const later = card({ unwaited: true });
      answerAsk(asks, later.id, answer, { now: T0 + MIN });
      refusedCard(finish(flagged, withSection(later, { unwaited: true })), "card demo");
    }
  });

  it("refuses with draft still set when the card is answered Steer between the verify and the stamp", () => {
    const open = card({ unwaited: true });
    storeHooks.changeChecked = () => {
      delete storeHooks.changeChecked;
      answerAsk(asks, open.id, "Steer: smaller", { now: T0 + MIN });
    };
    try {
      refusedCard(finish(["draft", "no-card-wait"], withSection(open, { unwaited: true })), "card demo");
    } finally {
      delete storeHooks.changeChecked;
    }
    expect(getAsk(asks, open.id).planned).toBeUndefined();
  });

  it("dismisses a late card when its own answer is attached again as answered, and a replan's section is verified", () => {
    const flagged = ["draft", "no-card-wait"];
    const open = card({ unwaited: true });
    expect(finish(flagged, withSection(open, { unwaited: true })).ok).toBe(true);
    answerAsk(asks, open.id, "Build it without the added parts", { now: T0 + 40 * MIN });
    expect(isLateCard(getAsk(asks, open.id))).toBe(true);

    // check verifies only: the late card stays.
    const again = withSection(getAsk(asks, open.id));
    expect(finish(flagged, again, { check: true })).toMatchObject({ ok: true, cleared: false });
    expect(isLateCard(getAsk(asks, open.id))).toBe(true);

    // A replan row (not a draft) is verified: a bad section is refused, a good one dismisses.
    sets = [];
    refusedCard(
      finish(["replan"], `${PRD}\n${cardSection({ id: "a99", text: TEXT, answer: AS_CARDED })}`),
      "a99",
    );
    expect(finish(["replan"], again)).toMatchObject({ ok: true, cleared: false });
    expect(getAsk(asks, open.id).doneAt).toBeTruthy();
    expect(isLateCard(getAsk(asks, open.id))).toBe(false);
  });

  it("reads the RISA_ASKS_DIR folder, as its command hands it in", () => {
    const go = card();
    answerAsk(asks, go.id, AS_CARDED, { now: T0 + MIN });
    const was = process.env.RISA_ASKS_DIR;
    process.env.RISA_ASKS_DIR = asks;
    try {
      expect(finish(["draft"], withSection(getAsk(asks, go.id)), { asks: () => askPort(asksDir()) }).ok).toBe(
        true,
      );
    } finally {
      if (was === undefined) delete process.env.RISA_ASKS_DIR;
      else process.env.RISA_ASKS_DIR = was;
    }
  });

  it("passes standing, replan and non-draft rows and a project with the gate off, with no section", () => {
    const off = { ...CONFIG, planning: { card: false } };
    for (const [flags, extra] of [
      [["draft", "standing"], {}],
      [["draft", "replan"], {}],
      [[], {}],
      [["draft"], { config: off }],
    ])
      expect(finish(flags, PRD, extra).ok, flags.join(",")).toBe(true);
  });

  it("refuses with a rerun when the hub can't be reached", () => {
    const down = () => {
      throw new HubDown("no answer");
    };
    const go = card();
    answerAsk(asks, go.id, AS_CARDED, { now: T0 + MIN });
    refusedCard(finish(["draft"], withSection(getAsk(asks, go.id)), { asks: down }), "rerun");
    refusedCard(finish(["draft"], null, { planText: down }), "rerun");
  });

  it("stamps nothing on check, and a finish stopped before the clear stamps again and clears", () => {
    const flagged = ["draft", "no-card-wait"];
    const open = card({ unwaited: true });
    const text = withSection(open, { unwaited: true });
    expect(finish(flagged, text, { check: true }).ok).toBe(true);
    expect(getAsk(asks, open.id).planned).toBeUndefined();
    expect(sets).toEqual([]);

    const stop = () => {
      throw new Error("stopped");
    };
    expect(() => finish(flagged, text, { prdSet: stop })).toThrow("stopped");
    expect(getAsk(asks, open.id).planned).toEqual({ at: new Date(T0 + 30 * MIN).toISOString() });

    expect(finish(flagged, text, { now: T0 + 50 * MIN })).toMatchObject({ ok: true, cleared: true });
    expect(getAsk(asks, open.id).planned).toEqual({ at: new Date(T0 + 50 * MIN).toISOString() });
  });

  it("refuses a failed skeptic verdict first, with no card cause", () => {
    recordVerdict(sk, { kind: "plan", verdict: "send-back", why: "no", topic: "demo", now: T0 });
    const r = finish(["draft"], PRD);
    expect(r).toMatchObject({ ok: false, code: "draft-no-verdict" });
    expect(r.cause).toBeUndefined();
    expect(sets).toEqual([]);
  });
});

describe("the plan pass at a plan's finish", () => {
  const T0 = Date.parse("2026-11-20T09:00:00Z");
  const CONFIG = { branches: { trunk: "main" }, paths: { plans: "plans" }, planning: { card: false } };
  let sk, sets;

  beforeEach(() => {
    sk = join(testTempDir("plan-pass-finish-"), "skeptic");
    sets = [];
    markPlanStart(sk, "demo", T0 - 60 * MIN);
  });

  const record = (v, extra = {}, ago = 5) =>
    recordVerdict(sk, {
      kind: "plan",
      verdict: v,
      why: "read it",
      topic: "demo",
      now: T0 - ago * MIN,
      ...extra,
    });
  const finish = (flags = ["draft"]) =>
    finishPlan({
      topic: "demo",
      config: CONFIG,
      skepticDir: sk,
      rows: () => [{ topic: "demo", flags }],
      prdSet: (t, change) => sets.push(`${t} ${change}`),
      planText: () => null,
      asks: () => askPort("/nowhere"),
      waitLine: askWaitCommand,
    });

  it("finishes on a pass-1 go or findings", () => {
    for (const v of ["go", "findings"]) {
      sets = [];
      record(v);
      expect(finish(), v).toMatchObject({ ok: true, cleared: true });
      expect(sets).toEqual(["demo flags-=draft"]);
    }
  });

  it("refuses with no verdict as draft-no-verdict", () => {
    expect(finish()).toMatchObject({ ok: false, code: "draft-no-verdict" });
    expect(sets).toEqual([]);
  });

  it("refuses a pass-1 redesign, and finishes on the pass-2 redesign after it", () => {
    record("redesign", {}, 10);
    const r = finish();
    expect(r).toMatchObject({ ok: false, code: "draft-redesign" });
    expect(r.cause).toBeUndefined();
    expect(sets).toEqual([]);

    record("redesign", { pass: 2 });
    expect(finish()).toMatchObject({ ok: true, cleared: true });
    expect(sets).toEqual(["demo flags-=draft"]);
  });
});
