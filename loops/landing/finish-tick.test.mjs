// The dispatcher's finish of a landed topic: finish.ts's pure finishPick, and
// finishStep through dispatch.mjs on a throwaway main checkout with these scripts
// and the backlog tool copied in, a stub claude run under session.sh, fake
// osascript and iTerm2, and the sessions, heartbeat, landing journals and asks in
// the throwaway folder: nothing here touches a real session, the asks queue or GitHub.
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { join, relative } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fixtureTierData, stubHookConfig } from "../test-support/config-fixture.mjs";
import { failedKey, finishPick } from "./finish.ts";
import { BASE, scaledWait } from "../test-support/test-limits.mjs";
import { copyLoopsFolders, loopsCopyFilter } from "../test-support/test-loops-files.mjs";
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

// The stub claude: says it's ready, records a TERM (its end) and exits on it.
const STUB = `#!/usr/bin/env bash
trap 'touch "$STUB_STATE/term-$STUB_NAME"; exit 143' TERM
touch "$STUB_STATE/ready-$STUB_NAME"
for i in $(seq 1200); do sleep 0.1; done
`;
const PLAN = `# Plan: T

## Status

| Slice | Wave | State | Merge |
| ----- | ---- | ----- | ----- |
| 1 | 1 | merged | abc |
`;
const TOPICS = ["doc", "code"];
const REGISTRY = `# Backlog tracker

Intro.

## PRDs

The registry.

| PRD | Flags | After | Hot files | Doc and notes |
| --- | ----- | ----- | --------- | ------------- |
${TOPICS.map((t) => `| \`${t}\` | — | — | — | landed |`).join("\n")}

## Items
`;

const git = (cwd, ...a) => execFileSync("git", ["-C", cwd, ...a], { encoding: "utf8", stdio: "pipe" }).trim();
const HERE = new URL("..", import.meta.url).pathname;
// The checkout every case starts from, made once per file; each case copies it.
let prepared, preparedConfig;

beforeAll(() => {
  prepared = realpathSync(tempDir("finish-tick-prepared-"));
  const main = join(prepared, "repo");
  const bin = join(prepared, "bin");
  mkdirSync(bin);
  mkdirSync(join(prepared, "state"));
  mkdirSync(join(prepared, "iTerm.app"));
  mkdirSync(join(prepared, "stack-state"));
  writeFileSync(join(bin, "claude-stub"), STUB);
  writeFileSync(join(bin, "osascript"), "#!/usr/bin/env bash\n");
  for (const f of ["claude-stub", "osascript"]) chmodSync(join(bin, f), 0o755);

  execFileSync("git", ["init", "-q", "-b", "dev", main]);
  for (const [k, v] of [
    ["user.email", "test@example.com"],
    ["user.name", "Test"],
    ["commit.gpgsign", "false"],
  ])
    git(main, "config", k, v);
  mkdirSync(join(main, "loops"), { recursive: true });
  mkdirSync(join(main, "backlog"), { recursive: true });
  for (const f of readdirSync(HERE).filter(loopsCopyFilter))
    copyFileSync(join(HERE, f), join(main, "loops", f));
  copyLoopsFolders(join(main, "loops"));
  cpSync(join(HERE, "prompts"), join(main, "loops", "prompts"), { recursive: true });
  const backlogDir = join(HERE, "../backlog");
  for (const f of readdirSync(backlogDir).filter((f) => f.endsWith(".mjs") && !f.includes(".test.")))
    copyFileSync(join(backlogDir, f), join(main, "backlog", f));
  mkdirSync(join(main, "ci"), { recursive: true });
  for (const f of ["outstanding.mjs", "tier-data.mjs"])
    copyFileSync(join(HERE, "../ci", f), join(main, "ci", f));
  fixtureTierData(main);
  writeFileSync(join(main, ".gitignore"), ".loops/\n");
  mkdirSync(join(main, "plans"));
  writeFileSync(join(main, "plans/backlog.md"), REGISTRY);
  for (const t of TOPICS) writeFileSync(join(main, `plans/${t}-plan.md`), PLAN);
  writeFileSync(join(prepared, "load"), "1 1 1");
  writeFileSync(join(prepared, "processes"), "");
  preparedConfig = relative(prepared, stubHookConfig(main));
  git(main, "add", ".");
  git(main, "commit", "-q", "-m", "chore: init");
  git(main, "repack", "-adq");
}, scaledWait(60_000));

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
  const sessions = join(loops, ".sessions");
  const asks = join(root, "asks");
  const state = join(root, "state");
  /** @type {(() => void)[]} */
  const stops = [];
  /** @type {number[]} */
  const pids = [];
  context.onTestFinished(() => {
    for (const stop of stops) stop();
    for (const pid of pids)
      try {
        process.kill(pid, "SIGKILL");
      } catch {
        /* gone */
      }
    removeTemp(root);
  });
  const onFinished = (/** @type {() => void} */ fn) => stops.push(fn);
  const env = {
    ...process.env,
    PATH: `${join(root, "bin")}:${process.env.PATH}`,
    TRUNK: "dev",
    RISA_MAIN: main,
    RISA_CONFIG: join(root, preparedConfig),
    RISA_CLAUDE_BIN: join(root, "bin", "claude-stub"),
    RISA_ITERM_APP: join(root, "iTerm.app"),
    RISA_SESSIONS_DIR: sessions,
    RISA_LANDING_DIR: join(root, "landing"),
    RISA_ASKS_DIR: asks,
    RISA_ASK_NOTIFY: "",
    RISA_REQUESTS_DIR: join(root, "requests"),
    RISA_NOTICES_DIR: join(root, "notices"),
    RISA_WATCH_DIR: join(root, "watch"),
    RISA_END_WAIT: "3",
    RISA_SESSION: "",
    RISA_LOAD_FILE: join(root, "load"),
    RISA_LOAD_BUSY: "8",
    RISA_LOAD_GATE: "",
    RISA_MAX_PRDS: "",
    RISA_CLOCK_FILE: "",
    RISA_FINISH_IDLE_MIN: "",
    RISA_KEEP_SESSIONS: "off",
    RISA_PROCESS_FILE: join(root, "processes"),
    RISA_USAGE_WATCH: "off",
    RISA_USAGE_DIR: join(root, "usage"),
    RISA_PICKUP_EVERY: "off",
    RISA_STUCK_WATCH: "off",
    RISA_INBOX_DIR: join(root, "home/.risa/inbox"),
    RISA_CLAUDE_PROJECTS: join(root, "projects"),
    RISA_CLAUDE_CONFIG: join(root, "claude.json"),
    RISA_MACHINE_CONFIG: join(root, "machine.json"),
    BACKLOG_BY: "",
    STUB_STATE: state,
    // session.sh's pidfile (mktemp in $TMPDIR) goes in the case's dir, removed with it
    // although the case's end kills session.sh before its EXIT trap can remove the file.
    // The dir itself, so the records' folder is still in the temp dir (sessions.mjs's guard).
    TMPDIR: root,
    SAMPLE_STACK_STATE: join(root, "stack-state"),
  };

  /** dispatch.mjs with ARGS, async, in a process group of its own. */
  const dispatch = (args, extra = {}) =>
    new Promise((resolve, reject) => {
      const child = spawnGroup(process.execPath, [join(main, "loops/dispatch.mjs"), ...args], {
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
  const filedFor = (topic) =>
    existsSync(asks)
      ? readdirSync(asks)
          .filter((f) => f.endsWith(".json"))
          .map((f) => JSON.parse(readFileSync(join(asks, f), "utf8")))
          .filter((a) => a.topic === topic)
      : [];
  const dstate = () => JSON.parse(readFileSync(join(loops, ".dispatch.json"), "utf8"));

  /** prd/<t> landed in dev, then TAIL committed on it, checked out at .loops/<t> with a slot. */
  function landedTopic(topic, tail) {
    const dir = join(loops, topic);
    git(main, "worktree", "add", "-q", "-b", `prd/${topic}`, dir, "dev");
    writeFileSync(join(dir, `${topic}.txt`), "work\n");
    git(dir, "add", "-A");
    git(dir, "commit", "-q", "-m", `feat(${topic}): work`);
    git(main, "merge", "-q", "--no-ff", "-m", `feat(${topic}): land`, `prd/${topic}`);
    for (const [f, text] of Object.entries(tail)) {
      mkdirSync(join(dir, f, ".."), { recursive: true });
      writeFileSync(join(dir, f), text);
    }
    git(dir, "add", "-A");
    git(dir, "commit", "-q", "-m", `docs(${topic}): landed`);
    const slot = join(loops, ".slots", String(TOPICS.indexOf(topic) + 1));
    mkdirSync(slot, { recursive: true });
    writeFileSync(join(slot, "name"), `${topic}\n`);
    return dir;
  }

  /** A recorded session prd-<t> (the stub under session.sh) in its worktree, idle 20 minutes by its heartbeat. */
  async function idleSession(topic) {
    spawnGroup("bash", [join(main, "loops/sessions/session.sh"), `prd-${topic}`, "--", "x"], {
      cwd: join(loops, topic),
      env: { ...env, STUB_NAME: `prd-${topic}` },
      stdio: "ignore",
      limit: 600,
      onFinished,
    });
    await until(() => existsSync(join(state, `ready-prd-${topic}`)));
    const pid = JSON.parse(readFileSync(join(sessions, `prd-${topic}.json`), "utf8")).pid;
    pids.push(pid);
    const at = new Date(Date.now() - 20 * 60_000).toISOString();
    const hb = join(loops, ".heartbeat", `prd-${topic}`);
    mkdirSync(hb, { recursive: true });
    writeFileSync(
      join(hb, "session.json"),
      JSON.stringify({
        session: `prd-${topic}`,
        pid,
        agent: null,
        firstAt: at,
        lastStart: at,
        lastEnd: at,
        stoppedAt: at,
        running: {},
      }),
    );
    return pid;
  }

  return { root, main, loops, state, dispatch, filedFor, dstate, landedTopic, idleSession };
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

const until = async (what, ms = 10_000) => {
  const end = Date.now() + scaledWait(ms);
  while (!what()) {
    if (Date.now() > end) throw new Error("timed out waiting");
    await new Promise((r) => setTimeout(r, 50));
  }
};

// Each case is a dispatcher tick or two (3-8 s alone), with its own copy of the checkout,
// so they run concurrently (RISA-3567); a case gets twice the default, scaled for the load.
const TICKS = { timeout: scaledWait(2 * BASE.testTimeout) };

describe.concurrent("finishStep (dispatch.mjs)", () => {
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
