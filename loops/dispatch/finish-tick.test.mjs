// The dispatcher's finish of a landed topic: finish.ts's pure finishPick, and
// finishStep through dispatch.mjs on a throwaway main checkout (test-support/finish-fixture.ts).
import { cpSync, existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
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
import { firstThatStands, stillFinishes, sureEnd } from "./step-finish.ts";
import { ROOT } from "../test-support/test-backlog-files.mjs";
import { freshHub, linkHubClients } from "../test-support/test-hub.ts";
import { copyLoops } from "../test-support/test-loops-files.mjs";
import { BASE, scaledWait } from "../test-support/test-limits.mjs";
import { copyFixture, removeTemp, spawnGroup, tempDir } from "../test-support/test-temp.mjs";

const act = (topic, pid = 1) => ({
  ...{ kind: "act", topic, why: "idle", rm: true },
  ...{ end: [`prd-${topic}`], judged: [`prd-${topic}:${pid}.${pid}:${pid}`] },
});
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

describe("stillFinishes", () => {
  const picked = cand("a", act("a"), { name: "a" });
  /** What is left to finish when AGAIN is what the facts say now, and the lines said. */
  const still = (again, was = picked) => {
    const lines = [];
    return {
      left: stillFinishes(
        was,
        () => again,
        (l) => lines.push(l),
      ),
      lines,
    };
  };

  it("goes on to the next topic where the first no longer stands, but not with the store unread (RISA-5585)", () => {
    const both = ["a", "b"].map((t) => cand(t, act(t), { name: t }));
    const first = (/** @type {(topic: string) => any} */ again) => {
      const asked = [];
      const look = (topic) => (asked.push(topic), again(topic));
      return [firstThatStands(both, { reported: [] }, look, () => {})?.topic ?? null, asked];
    };
    const now = (topic) => both.find((c) => c.topic === topic);
    expect(first(now)).toEqual(["a", ["a"]]);
    expect(first((t) => (t === "a" ? { ...now(t), decision: wait(t) } : now(t)))).toEqual(["b", ["a", "b"]]);
    expect(first((t) => ({ ...now(t), decision: wait(t) }))).toEqual([null, ["a", "b"]]);
    expect(first(() => null)).toEqual([null, ["a"]]);
  });

  it("ends no session that can't be judged: the act waits, saying why (RISA-5272)", () => {
    const d = { ...act("a"), end: ["prd-a", "extra"] };
    const live = { state: "live", pid: 1, startedMs: 1 };
    expect(sureEnd(d, () => /** @type {any} */ (live))).toBe(d);
    const told = sureEnd(
      d,
      (name) => /** @type {any} */ (name === "extra" ? { state: "unknown", cause: "ps failed" } : live),
    );
    const { left, lines } = still({ ...picked, decision: told });
    expect(left).toBeNull();
    expect(lines.join()).toMatch(/whether extra is live can't be told: ps failed/);
  });

  it("keeps the act that is still the same, and a report as it was", () => {
    expect(still({ ...picked })).toEqual({ left: picked, lines: [] });
    const told = cand("a", report("a"), { name: "a" });
    expect(still(null, told)).toEqual({ left: told, lines: [] });
  });

  it.each([
    [
      "a topic standing now",
      { decision: { kind: "running", topic: "a", why: "a is standing" } },
      /is standing/,
    ],
    ["a worktree moved", { name: "a-2" }, /left as it is/],
    ["another process to end, under the same name", { decision: act("a", 2) }, /left as it is/],
    ["a store not fetched", null, /couldn't be fetched/],
  ])("drops it, said in one line: %s", (_what, change, line) => {
    const { left, lines } = still(change && { ...picked, ...change });
    expect(left).toBeNull();
    expect(lines).toEqual([expect.stringMatching(line)]);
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
    sessions: env.RISA_SESSIONS_DIR,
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

/**
 * A node hook for a dispatcher whose plans are in a store: once the finish has read doc's facts (the
 * look at its worktree's files comes after its plan), the plan in $GAINED is pushed there as doc's, as another
 * machine's session would; with none, no fetch of the store works from then on.
 */
const GAINS = `import { createRequire, syncBuiltinESMExports } from "node:module";
const cp = createRequire(import.meta.url)("node:child_process");
const real = cp.execFileSync;
let gained = false;
cp.execFileSync = (file, args, ...rest) => {
  if (gained && !process.env.GAINED && args?.includes("fetch")) throw new Error("no route to the store");
  if (!gained && args?.[0] === "--no-optional-locks" && args[2]?.endsWith("/.loops/doc") && args[3] === "status") {
    gained = true;
    if (!process.env.GAINED) return real(file, args, ...rest);
    const git = (...a) => real("git", ["-C", process.env.WRITER, ...a], { stdio: "pipe" });
    // The dispatcher has written to the store since.
    git("pull", "-q", "--rebase", "origin", "main");
    real("cp", [process.env.GAINED, process.env.WRITER + "/sample/doc-plan.md"]);
    git("commit", "-q", "-am", "a slice more");
    git("push", "-q", "origin", "main");
  }
  return real(file, args, ...rest);
};
syncBuiltinESMExports();
`;

/**
 * A node hook that puts $RECORD in place of the record $SESSION as the finish looks at doc's worktree for the
 * second time, just before its act.
 */
const TURNS = `import { createRequire, syncBuiltinESMExports } from "node:module";
import { copyFileSync } from "node:fs";
const cp = createRequire(import.meta.url)("node:child_process");
const real = cp.execFileSync;
let looks = 0;
cp.execFileSync = (file, args, ...rest) => {
  if (args?.[0] === "--no-optional-locks" && args[2]?.endsWith("/.loops/doc") && args[3] === "status" && ++looks === 2)
    copyFileSync(process.env.RECORD, process.env.SESSION);
  return real(file, args, ...rest);
};
syncBuiltinESMExports();
`;

/** A node hook under which git's first reading of doc's branch line runs out of its time: the tick's facts make it. */
const UNREAD = `import { createRequire, syncBuiltinESMExports } from "node:module";
const cp = createRequire(import.meta.url)("node:child_process");
const real = cp.execFileSync;
let hung = 0;
cp.execFileSync = (file, args, ...rest) => {
  if (file === "git" && args?.includes("rev-list") && args.includes("prd/doc") && !hung++)
    throw Object.assign(new Error("spawnSync git ETIMEDOUT"), { code: "ETIMEDOUT" });
  return real(file, args, ...rest);
};
syncBuiltinESMExports();
`;

/** A node hook under which the finish's look at doc's worktree runs out of its time. */
const UNREAD_TREE = UNREAD.replace(
  /if \(file.*/,
  'if (args?.[0] === "--no-optional-locks" && args[2]?.endsWith("/.loops/doc") && args[3] === "status")',
);

describe.concurrent("finishStep (dispatch.mjs)", () => {
  it(
    "a topic git gives no answer on is left as it is, and the one behind it is finished (RISA-5617)",
    TICKS,
    async (context) => {
      const { expect } = context;
      const c = await docLanded(context);
      c.landedTopic("code", { "docs/more.md": "# More\n" });
      const hook = join(c.root, "unread.mjs");
      writeFileSync(hook, UNREAD);
      const r = await c.dispatch(["--once"], { NODE_OPTIONS: `--import=${hook}` });
      expect(r.stdout, r.stderr).toMatch(/finish: doc waits \(it can't be read: git rev-list gave no answer/);
      expect(["doc", "code"].map((t) => existsSync(join(c.loops, t)))).toEqual([true, false]);
      expect(Object.keys(c.dstate().landedUnread)).toEqual(["doc"]);
    },
  );

  it(
    "a topic only the finish can't read is unread to the pick of that tick (RISA-5617)",
    TICKS,
    async (context) => {
      const { expect } = context;
      const c = await docLanded(context, { session: false });
      const hook = join(c.root, "unread.mjs");
      // The facts' two reads of doc go well: only the finish's look at its worktree fails.
      writeFileSync(hook, UNREAD_TREE);
      const r = await c.dispatch(["--once"], { NODE_OPTIONS: `--import=${hook}` });
      const waits = r.stdout.indexOf("finish: doc waits");
      expect(waits, r.stdout + r.stderr).toBeGreaterThan(-1);
      expect(r.stdout.slice(waits)).toMatch(/doc.*landed can't be read/);
      expect(existsSync(join(c.loops, "doc"))).toBe(true);
    },
  );

  it(
    "one the finish can't read again just before its act is left for the next tick, landed all the same (RISA-5617)",
    TICKS,
    async (context) => {
      const { expect } = context;
      const c = await docLanded(context);
      const hook = join(c.root, "unread.mjs");
      writeFileSync(hook, UNREAD_TREE.replace('"status")', '"status" && ++hung === 2)'));
      const r = await c.dispatch(["--once"], { NODE_OPTIONS: `--import=${hook}` });
      expect(r.stdout, r.stderr).toMatch(/finish: doc left as it is/);
      expect(existsSync(join(c.loops, "doc"))).toBe(true);
      expect(c.dstate().landedUnread).toBeUndefined();
      await c.dispatch(["--once"]);
      expect(existsSync(join(c.loops, "doc"))).toBe(false);
    },
  );

  it(
    "a session that can't be judged is not ended, and the topic behind it is finished in the same tick (RISA-5272)",
    TICKS,
    async (context) => {
      const { expect } = context;
      const c = await docLanded(context);
      c.landedTopic("code", { "docs/more.md": "# More\n" });
      const session = join(c.sessions, "prd-doc.json");
      const known = readFileSync(session, "utf8");
      // A program this release doesn't know.
      const record = join(c.root, "unjudged.json");
      writeFileSync(record, JSON.stringify({ ...JSON.parse(known), cli: "quill" }));
      const kept = (/** @type {string} */ topic) => existsSync(join(c.loops, topic));

      const hook = join(c.root, "turns.mjs");
      writeFileSync(hook, TURNS);
      const turns = { RECORD: record, SESSION: session, NODE_OPTIONS: `--import=${hook}` };
      const late = await c.dispatch(["--once"], turns);
      expect(late.stdout).toMatch(/finish: doc left as it is.*whether prd-doc is live can't be told/);
      expect([kept("doc"), kept("code")], late.stdout + late.stderr).toEqual([true, false]);
    },
  );

  it(
    "a plan that gains a slice in the store after the gather keeps its topic; one that doesn't is finished (RISA-5272)",
    TICKS,
    async (context) => {
      const { expect } = context;
      const c = await docLanded(context);
      const store = join(c.root, "store.git");
      const writer = join(c.root, "writer");
      git(c.root, "init", "-q", "--bare", "-b", "main", store);
      git(c.root, "init", "-q", "-b", "main", writer);
      for (const [k, v] of Object.entries({ "user.email": "test@example.com", "user.name": "Test" }))
        git(writer, "config", k, v);
      mkdirSync(join(writer, "sample"));
      writeFileSync(join(writer, "sample/doc-plan.md"), PLAN);
      // The backlog lives with the plans.
      writeFileSync(
        join(writer, "sample/backlog.md"),
        readFileSync(join(c.main, "plans/backlog.md"), "utf8"),
      );
      git(writer, "add", "-A");
      git(writer, "commit", "-q", "-m", "plans");
      git(writer, "remote", "add", "origin", store);
      git(writer, "push", "-q", "origin", "main");
      const config = join(c.main, "risa.json");
      const inbox = { repo: store, planning: true };
      writeFileSync(
        config,
        JSON.stringify({ ...JSON.parse(readFileSync(config, "utf8")), name: "sample", inbox }),
      );
      const hook = join(c.root, "gains.mjs");
      writeFileSync(hook, GAINS);
      const gained = join(c.root, "gained.md");
      writeFileSync(gained, `${PLAN}| 2 | 2 | todo | |\n`);
      // Its lead and its claims are on the hub.
      const hub = await freshHub(join(c.root, "hub"));
      context.onTestFinished(hub.drop);
      linkHubClients(c.root);
      copyLoops(c.main, { roots: ["loops/store/hub-ops.ts"], shell: false });
      cpSync(join(ROOT, "db", "migrations"), join(c.main, "db", "migrations"), { recursive: true });
      const env = {
        RISA_INBOX_STORE: join(c.root, "clones"),
        RISA_MACHINE_NAME: "galley",
        RISA_HUB_URL: hub.url,
        HOME: join(c.root, "home"),
      };
      const watched = { ...env, WRITER: writer, GAINED: gained, NODE_OPTIONS: `--import=${hook}` };

      const first = await c.dispatch(["--once"], watched);
      expect(first.status, first.stderr).toBe(0);
      expect(first.stdout).toMatch(/finish: doc left as it is.*left to run/);
      const kept = () => existsSync(join(c.loops, "doc")) && !existsSync(join(c.state, "term-prd-doc"));
      expect(kept()).toBe(true);
      expect(c.filedFor("doc")).toEqual([]);

      // The slice dropped again: the topic is done, and the next tick finishes it.
      git(writer, "pull", "-q", "--rebase", "origin", "main");
      writeFileSync(join(writer, "sample/doc-plan.md"), PLAN);
      git(writer, "commit", "-q", "-am", "dropped");
      git(writer, "push", "-q", "origin", "main");

      // A store that can't be fetched just before the act may hold a new slice: nothing is ended.
      const cut = await c.dispatch(["--once"], { ...watched, GAINED: "" });
      expect(cut.stdout).toMatch(/finish: doc left as it is.*couldn't be fetched/);
      expect(kept()).toBe(true);

      const second = await c.dispatch(["--once"], env);
      expect(second.status, second.stderr).toBe(0);
      expect(second.stdout).toMatch(/finish: .*ended prd-doc; removed doc/);
      expect(existsSync(join(c.loops, "doc"))).toBe(false);
    },
  );

  it(
    "a tick reads a landed and an idle standing topic's items with no backlog process, the facts from outside with one (RISA-5272)",
    TICKS,
    async (context) => {
      const { expect } = context;
      const c = await docLanded(context, { session: false });
      git(c.main, "worktree", "add", "-q", "-b", "prd/fixes", join(c.loops, "fixes"), "dev");
      await c.idleSession("fixes");
      const recordOf = (/** @type {string} */ topic) => join(c.loops, `.sessions/prd-${topic}.json`);
      const live = JSON.parse(readFileSync(recordOf("fixes"), "utf8"));
      writeFileSync(recordOf("fixes"), JSON.stringify({ ...live, managed: true }));
      // Doc's session died: a pid no process has.
      writeFileSync(recordOf("doc"), JSON.stringify({ ...live, pid: 2 ** 30, managed: true }));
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
        const lines = r.stdout.split("\n");
        return { picked: lines[0], said: lines.filter((l) => /^(finish|land-idle): would/.test(l)) };
      };
      const lists = () =>
        readFileSync(started, "utf8")
          .split("\n")
          .filter((l) => /backlog-front\.ts/.test(l));

      writeFileSync(file, text + item("doc", "landed") + item("fixes", "in-progress", "hotfix/lamp"));
      expect((await tick()).said.sort()).toEqual([
        expect.stringMatching(/^finish: would end no session, rm doc/),
        expect.stringMatching(/^land-idle: would report fixes/),
      ]);
      // Work left in the one, which is opened again, a claim in the other: each stays.
      writeFileSync(file, text + item("doc", "inbox") + item("fixes", "in-progress", "prd/fixes"));
      expect(await tick()).toEqual({ picked: expect.stringMatching(/reopen.*doc/), said: [] });
      expect(lists()).toEqual([]);

      const outside = `const { gatherHere } = await import(${JSON.stringify(join(c.main, "loops/dispatch/door.ts"))}); gatherHere(${JSON.stringify(c.main)}, { sendNotices: () => {}, orderItems: () => ({ items: new Map(), unread: [] }) });`;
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
