// The dispatcher's finish of a landed topic: finish.ts's pure finishPick, and
// finishStep through dispatch.mjs on a throwaway main checkout (test-support/finish-fixture.ts).
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { useCompileCache } from "../test-support/compile-cache.ts";
import {
  PLAN,
  buildFinishRepo,
  filedFor as filedIn,
  finishEnv,
  git,
  landedTopic as landIn,
  recordSession,
} from "../test-support/finish-fixture.ts";
import { failedKey, finishPick } from "./finish.ts";
import { BASE, scaledWait } from "../test-support/test-limits.mjs";
import { copyFixture, removeTemp, spawnGroup, tempDir } from "../test-support/test-temp.mjs";

const act = (topic) => ({ kind: "act", topic, why: "idle", end: [`prd-${topic}`], rm: true });
const report = (topic, key = `${topic}\tcode\ttip`) => ({
  kind: "report",
  topic,
  why: "a code tail",
  reasons: [{ reason: "code", why: "a code tail" }],
  key,
});
const wait = (topic) => ({ kind: "wait", topic, why: "busy", waits: ["busy"] });
const cand = (topic, decision, extra = {}) => ({ topic, tip: "tip", decision, ...extra });

describe("finishPick", () => {
  it("picks the first in row order of two landed topics with leftovers", () => {
    expect(finishPick([cand("a", act("a")), cand("b", act("b"))])?.topic).toBe("a");
  });

  it("skips a clean one", () => {
    const clean = { kind: "clean", topic: "a", why: "landed, and nothing is left" };
    expect(finishPick([cand("a", clean), cand("b", act("b"))])?.topic).toBe("b");
  });

  it("picks a code-tail topic once, then passes over it once its report is filed", () => {
    const d = report("a");
    expect(finishPick([cand("a", d)])?.topic).toBe("a");
    expect(finishPick([cand("a", d)], { reported: [d.key] })).toBeNull();
    // finishDecision's own null for a filed key: passed over too.
    expect(finishPick([cand("a", null), cand("b", act("b"))])?.topic).toBe("b");
  });

  it("passes over a first that waits for a second that acts", () => {
    expect(finishPick([cand("a", wait("a")), cand("b", act("b"))])?.topic).toBe("b");
  });

  it("never takes a standing topic", () => {
    expect(finishPick([cand("a", act("a"), { standing: true })])).toBeNull();
  });

  it("passes over an act that failed at this tip", () => {
    expect(finishPick([cand("a", act("a"))], { reported: [failedKey("a", "tip")] })).toBeNull();
    expect(
      finishPick([cand("a", act("a"), { tip: "new" })], { reported: [failedKey("a", "tip")] })?.topic,
    ).toBe("a");
  });

  it("picks none while paused or draining", () => {
    expect(finishPick([cand("a", act("a"))], { paused: true })).toBeNull();
    expect(finishPick([cand("a", act("a"))], { draining: true })).toBeNull();
  });
});

const TOPICS = ["doc", "code"];
// The dispatcher's starts share one compile cache: each compiles its whole import graph without it.
const compileCache = useCompileCache();
// The checkout every case starts from, made once per file; each case copies it.
let prepared;

beforeAll(() => {
  prepared = realpathSync(tempDir("finish-tick-prepared-"));
  buildFinishRepo(prepared, TOPICS);
}, scaledWait(BASE.hookTimeout));

afterAll(() => removeTemp(prepared));

/**
 * A case's own copy of the prepared checkout, its env, and its helpers; its sessions and
 * runs are ended and the copy removed when the case finishes.
 * @param {import("vitest").TestContext} context
 */
function finishCase(context) {
  const root = copyFixture(prepared, "finish-tick-", ["repo"]);
  const main = join(root, "repo");
  const loops = join(main, ".loops");
  /** @type {(() => void)[]} */
  const stops = [];
  context.onTestFinished(() => {
    for (const stop of stops) stop();
    removeTemp(root);
  });
  const onFinished = (/** @type {() => void} */ fn) => stops.push(fn);
  const env = finishEnv(root, compileCache(root));

  /** node with ARGS, async, in a process group of its own. */
  const node = (args, extra = {}) =>
    new Promise((resolve, reject) => {
      const child = spawnGroup(process.execPath, args, {
        cwd: main,
        env: { ...env, ...extra },
        stdio: ["ignore", "pipe", "pipe"],
        onFinished,
      });
      let stdout = "";
      let stderr = "";
      child.stdout?.setEncoding("utf8").on("data", (d) => (stdout += d));
      child.stderr?.setEncoding("utf8").on("data", (d) => (stderr += d));
      child.on("error", reject);
      child.on("close", (status) => {
        child.stopGroup();
        resolve({ status, stdout, stderr });
      });
    });
  const dispatch = (args, extra = {}) => node([join(main, "loops/dispatch.mjs"), ...args], extra);
  const filedFor = (topic) => filedIn(root, topic);
  const dstate = () => JSON.parse(readFileSync(join(loops, ".dispatch.json"), "utf8"));
  const landedTopic = (topic, tail) => landIn(root, topic, tail, String(TOPICS.indexOf(topic) + 1));
  // No case here ends a session, so its record is written, not session.sh's.
  const idleSession = (topic) => recordSession(root, topic, env, onFinished);

  return {
    root,
    main,
    loops,
    state: join(root, "state"),
    node,
    dispatch,
    filedFor,
    dstate,
    landedTopic,
    idleSession,
  };
}

/**
 * A case with topic doc landed (a docs tail) and, unless SESSION is false, its session
 * prd-doc idle: the start each case had when they ran in turn on one checkout.
 * @param {import("vitest").TestContext} context
 */
async function docLanded(context, { session = true } = {}) {
  const c = finishCase(context);
  c.landedTopic("doc", { "docs/notes.md": "# Notes\n" });
  if (session) await c.idleSession("doc");
  return c;
}

// Each case is a dispatcher tick or two (3-8 s alone), with its own copy of the checkout,
// so they run concurrently (RISA-3567); a case gets twice the default, scaled for the load.
const TICKS = { timeout: scaledWait(2 * BASE.testTimeout) };

/** A node hook that writes each program a dispatcher starts, with its arguments, to $STARTED. */
const STARTS = `import { appendFileSync } from "node:fs";
import { createRequire, syncBuiltinESMExports } from "node:module";
const cp = createRequire(import.meta.url)("node:child_process");
for (const name of ["execFileSync", "spawnSync", "spawn", "execFile"]) {
  const real = cp[name];
  cp[name] = (file, args, ...rest) => {
    appendFileSync(process.env.STARTED, [file, ...(Array.isArray(args) ? args : [])].join(" ") + "\\n");
    return real(file, args, ...rest);
  };
}
syncBuiltinESMExports();
`;

describe.concurrent("finishStep (dispatch.mjs)", () => {
  it(
    "a tick reads a landed and an idle standing topic's items with no backlog process, the facts from outside with one (RISA-5272)",
    TICKS,
    async (context) => {
      const { expect } = context;
      const c = await docLanded(context, { session: false });
      git(c.main, "worktree", "add", "-q", "-b", "prd/fixes", join(c.loops, "fixes"), "dev");
      await c.idleSession("fixes");
      const record = join(c.loops, ".sessions/prd-fixes.json");
      writeFileSync(record, JSON.stringify({ ...JSON.parse(readFileSync(record, "utf8")), managed: true }));
      const file = join(c.main, "plans/backlog.md");
      const text = readFileSync(file, "utf8").replace(
        "| `code` | — |",
        "| `fixes` | standing | — | — | small |\n| `code` | — |",
      );
      const item = (/** @type {string} */ topic, /** @type {string} */ status, owner = "") =>
        `\n### B-${topic.length} · bug · In ${topic}\n\n- status: ${status}\n- prd: ${topic}\n- owner: ${owner}\n- commit:\n`;
      const hook = join(c.root, "starts.mjs");
      writeFileSync(hook, STARTS);
      const started = join(c.root, "started");
      const watched = { STARTED: started, NODE_OPTIONS: `--import=${hook}`, RISA_LANE_IDLE: "off" };
      const tick = async () => {
        const r = await c.dispatch(["--dry-run"], watched);
        expect(r.status, r.stderr).toBe(0);
        return r.stdout.split("\n").filter((l) => /^(finish|land-idle): would/.test(l));
      };
      const lists = () =>
        readFileSync(started, "utf8")
          .split("\n")
          .filter((l) => /backlog-front\.ts/.test(l));

      writeFileSync(file, text + item("doc", "landed") + item("fixes", "in-progress", "hotfix/lamp"));
      expect((await tick()).sort()).toEqual([
        expect.stringMatching(/^finish: would end no session, rm doc/),
        expect.stringMatching(/^land-idle: would report fixes/),
      ]);
      // Work left in the one, a claim in the other: each stays.
      writeFileSync(file, text + item("doc", "inbox") + item("fixes", "in-progress", "prd/fixes"));
      expect(await tick()).toEqual([]);
      expect(lists()).toEqual([]);

      const outside = `const { gatherHere } = await import(${JSON.stringify(join(c.main, "loops/dispatch/door.ts"))}); gatherHere(${JSON.stringify(c.main)}, () => {});`;
      await c.node(["--input-type=module", "-e", outside], watched);
      expect(lists()).toEqual([expect.stringContaining("list --all --prd doc --json")]);
    },
  );

  it("--dry-run prints one `finish: would end …, rm …` line and changes nothing", TICKS, async (context) => {
    const { expect } = context;
    const { loops, state, dispatch, filedFor } = await docLanded(context);
    const r = await dispatch(["--dry-run"]);
    expect(r.status, r.stderr).toBe(0);
    const lines = r.stdout.split("\n").filter((l) => l.startsWith("finish: would"));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/^finish: would end prd-doc, rm doc \(/);
    expect(existsSync(join(loops, "doc"))).toBe(true);
    expect(existsSync(join(state, "term-prd-doc"))).toBe(false);
    expect(filedFor("doc")).toEqual([]);
  });

  it(
    "files one report for a topic landed with a code commit past it on the first tick, none on the second, and keeps its worktree",
    TICKS,
    async (context) => {
      const { expect } = context;
      const { main, loops, state, dispatch, filedFor, dstate, landedTopic } = await docLanded(context);
      landedTopic("code", { "tail.mjs": "export {};\n" });
      // prd-doc stays busy for this test, so the tick's one topic is code.
      const busy = { RISA_FINISH_IDLE_MIN: "1000" };
      const first = await dispatch(["--once"], busy);
      expect(first.status, `${first.stdout}\n${first.stderr}`).toBe(0);
      expect(first.stdout).toMatch(/finish: .*finish code: kept it, nothing ended/);
      expect(filedFor("code")).toHaveLength(1);
      expect(JSON.stringify(filedFor("code")[0])).toMatch(/aren't Markdown only/);
      const keys = dstate().finish.reported;
      expect(keys).toHaveLength(1);
      expect(keys[0]).toMatch(/^code\tcode\t[0-9a-f]{40}$/);

      const second = await dispatch(["--once"], busy);
      expect(second.status, `${second.stdout}\n${second.stderr}`).toBe(0);
      expect(second.stdout).not.toMatch(/finish: /);
      expect(filedFor("code")).toHaveLength(1);
      expect(dstate().finish.reported).toEqual(keys);
      expect(existsSync(join(loops, "code"))).toBe(true);
      expect(git(main, "branch", "--list", "prd/code")).not.toBe("");
      // prd-doc was never ended.
      expect(existsSync(join(state, "term-prd-doc"))).toBe(false);
    },
  );

  it(
    "with TRUNK set to a branch other than the configured trunk, a topic landed only into it is a candidate",
    TICKS,
    async (context) => {
      const { expect } = context;
      // doc's session isn't read: no tick here ends a session, and doc isn't in alt.
      const { root, main, loops, dispatch, landedTopic } = await docLanded(context, { session: false });
      landedTopic("code", { "tail.mjs": "export {};\n" });
      // alt: a trunk from the first commit, so doc and code (landed in dev) aren't in it.
      const init = git(main, "rev-list", "--max-parents=0", "dev");
      const alt = join(root, "alt");
      git(main, "worktree", "add", "-q", "-b", "alt", alt, init);
      const dir = join(loops, "other");
      git(main, "worktree", "add", "-q", "-b", "prd/other", dir, init);
      writeFileSync(join(dir, "other.txt"), "work\n");
      writeFileSync(join(dir, "plans/other-plan.md"), PLAN);
      git(dir, "add", "-A");
      git(dir, "commit", "-q", "-m", "feat(other): work");
      git(alt, "merge", "-q", "--no-ff", "-m", "feat(other): land", "prd/other");
      mkdirSync(join(dir, "docs"), { recursive: true });
      writeFileSync(join(dir, "docs/notes.md"), "# Notes\n");
      git(dir, "add", "-A");
      git(dir, "commit", "-q", "-m", "docs(other): landed");

      const would = async (extra) =>
        (await dispatch(["--dry-run"], { RISA_FINISH_IDLE_MIN: "1000", ...extra })).stdout
          .split("\n")
          .filter((l) => l.startsWith("finish: would"));
      expect(await would({ TRUNK: "alt" })).toEqual([
        expect.stringMatching(/^finish: would end no session, rm other \(/),
      ]);
      // In dev (the configured trunk) other never landed.
      expect((await would({})).join("\n")).not.toMatch(/rm other/);
      expect(existsSync(dir)).toBe(true);
    },
  );
});
