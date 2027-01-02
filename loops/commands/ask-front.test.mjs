// pnpm prd ask | asks | answer (ask-front.ts) against a throwaway RISA_ASKS_DIR. `ask` and `asks` run in
// this process (`here`: the functions ask-front.ts calls, a Node a call was most of this file's time);
// `raw` runs ask-front.ts itself, for a wait, an answer and how it ends a refusal, and `front` goes
// through the front door (commands/cli.ts). osascript is a stub that records its
// arguments (never a real notification), and RISA_ASK_NOTIFY names stub hooks.
import { spawn, spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { entries as queueEntries, put as queuePut } from "../attention/asks-queue.ts";
import { moveAsks } from "../attention/asks-import.ts";
import { ON_HUB } from "../attention/asks-store.ts";
import {
  DISPATCHER_SESSIONS,
  RELAY_LINE,
  UNRELAYED_LINE,
  answerAsk,
  awaitsAnswer,
  createAsk,
  listAsks,
  setVerdict,
} from "../attention/door.ts";
import { loadConfig } from "../config/config.ts";
import { MIGRATIONS_DIR, connect, migrate } from "../store/hub-db.ts";
import { CONTEXT_SESSION } from "../dispatch/dispatch-context.ts";
import { DISPATCH_SESSION, KEEP_SESSION } from "../shared/dispatch-names.ts";
import { STUCK_SESSION } from "../dispatch/names.ts";
import { LOGIN_SESSION } from "../dispatch/step-login.ts";
import { CAP_SESSION } from "../dispatch/watchdog-rules.ts";
import { SAMPLE_CONFIG } from "../sample-project/repo.mjs";
import { freshHub } from "../test-support/test-hub.ts";
import { recordVerdict } from "../review/door.ts";
import { fileAsk } from "./ask-filing.ts";
import { asks as asksOf } from "./asks-front.ts";
import { askHere } from "../test-support/ask-here.ts";
import { BASE, scaledWait } from "../test-support/test-limits.mjs";
import { removeTemp, runGroup, spawnGroup, tempDir } from "../test-support/test-temp.mjs";
import { lineWith } from "../test-support/line-with.ts";

// RISA-994: a busy machine slows each spawned node and hook, so the waits below
// scale with load (unchanged at a load of 15 or under). The bounds under test
// (a 1 s hook limit, a 1 s --wait timeout) stay fixed: they are what is checked.
vi.setConfig({ hookTimeout: scaledWait(BASE.hookTimeout) });
/** S seconds, scaled for the load, as a script's seconds argument. */
const secs = (s) => String(Math.round(scaledWait(s * 1000) / 1000));

const FRONT = new URL("./cli.ts", import.meta.url).pathname;
// ask-front.ts itself: the front door (bash, then commands/cli.ts) adds two process starts a call and
// only sets the folders these tests set, so only the route's own cases go through it.
const ASK_MJS = new URL("./ask-front.ts", import.meta.url).pathname;
/** The notification names the project, capitalized. */
const PROJECT = loadConfig().config.name.replace(/^./, (c) => c.toUpperCase());

// A gone process's pid, real on every OS: macOS's ps refuses one past its pid limit (99999),
// and that refusal hides every pid of the same batched ps, the live go-between's too (RISA-3076).
const GONE = spawnSync("sh", ["-c", ":"]).pid;

let root, dir, skepticDir, stubs, env;
const children = [];

beforeAll(() => {
  root = tempDir("ask-test-");
  stubs = join(root, "bin");
  mkdirSync(stubs);
  const osascript = join(stubs, "osascript");
  writeFileSync(osascript, `#!/bin/sh\nprintf '%s\\n' "$@" > "${root}/osascript.args"\n`);
  chmodSync(osascript, 0o755);
  // Never the machine's Claude daemon: a headless record's probe reads no rows unless a case
  // stubs its own (RISA-3059).
  const claude = join(stubs, "claude");
  writeFileSync(claude, "#!/bin/sh\nprintf '[]'\n");
  chmodSync(claude, 0o755);
});
beforeEach(() => {
  dir = mkdtempSync(join(root, "asks-"));
  skepticDir = mkdtempSync(join(root, "skeptic-"));
  rmSync(join(root, "osascript.args"), { force: true });
  env = {
    ...process.env,
    PATH: `${stubs}:${process.env.PATH}`,
    RISA_ASKS_DIR: dir,
    RISA_SKEPTIC_DIR: skepticDir,
    RISA_ASK_POLL: "0.2",
  };
  for (const k of [
    "RISA_ASK_NOTIFY",
    "RISA_SESSION",
    "RISA_SESSION_NAME",
    "RISA_ASK_DEFAULT_MIN",
    "RISA_ASK_RELAY_MIN",
    "RISA_ASK_IDLE_MIN",
    "RISA_ASK_REPORT_DAYS",
    "RISA_ASK_ARCHIVE_DAYS",
    "RISA_CLOCK_FILE",
    "RISA_CLAUDE_BIN",
  ])
    delete env[k];
  // Hermetic: an empty records folder of its own, so no live backlog session is a go-between.
  env.RISA_SESSIONS_DIR = mkdtempSync(join(root, "sessions-"));
  // The hook's limit: ask-front.ts's default 10 s, scaled, so a hook that only runs slowly isn't cut off.
  env.RISA_ASK_NOTIFY_TIMEOUT = secs(10);
});
afterEach(() => {
  for (const c of children.splice(0)) if (c.exitCode === null && c.signalCode === null) c.kill("SIGKILL");
});
afterAll(() => removeTemp(root));

const raw = (args, extra = {}) =>
  spawnSync(process.execPath, [ASK_MJS, ...args], { cwd: root, encoding: "utf8", env: { ...env, ...extra } });
/** Through the front door (commands/cli.ts, its route), as a session runs it. */
const front = (args, extra = {}) =>
  spawnSync(process.execPath, [FRONT, ...args], { cwd: root, encoding: "utf8", env: { ...env, ...extra } });
/**
 * CALLS ([script, args, extra]) at once, for calls that file nothing and so can't race:
 * their results, as spawnSync's (status, stdout, stderr), in order.
 */
const atOnce = (calls) =>
  Promise.all(
    calls.map(([script, args, extra = {}]) => {
      const child = spawnGroup(process.execPath, [script, ...args], {
        cwd: root,
        env: { ...env, ...extra },
        stdio: ["ignore", "pipe", "pipe"],
      });
      children.push(child);
      let stdout = "";
      let stderr = "";
      child.stdout.on("data", (d) => (stdout += d));
      child.stderr.on("data", (d) => (stderr += d));
      return new Promise((r) => child.on("close", (status) => r({ status, stdout, stderr })));
    }),
  );
/**
 * `ask` or `asks` with ARGS in this process, under the environment and folder a session's own would
 * have: the result as raw gives it. A refusal ends it as ask-front.ts does (`raw`'s cases prove that).
 */
const here = ([cmd, ...argv], extra = {}, cwd = root) =>
  askHere(
    () =>
      cmd === "ask"
        ? fileAsk(argv, async () => {
            throw new Error("a wait runs in a process of its own: raw or start");
          })
        : asksOf(argv),
    { env: { ...env, ...extra }, cwd },
  );
// The queue's own behavior, filed as the dispatcher (no skeptic); the skeptic's tests use here.
const prd = (args, extra) =>
  here(args[0] === "ask" && args.includes("--question") ? [...args, "--session", "dispatch"] : args, extra);
const start = (args) => {
  const child = spawn(process.execPath, [ASK_MJS, ...args], {
    cwd: root,
    env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  children.push(child);
  const p = { child, out: "", err: "" };
  child.stdout.on("data", (d) => (p.out += d));
  child.stderr.on("data", (d) => (p.err += d));
  p.exit = new Promise((r) => child.once("exit", (code) => r(code)));
  return p;
};
const hook = (name, body) => {
  const f = join(root, name);
  writeFileSync(f, `#!/bin/sh\n${body}\n`);
  chmodSync(f, 0o755);
  return f;
};
const QUESTION = [
  "ask",
  "--topic",
  "demo",
  "--question",
  "Land wave 1 now?",
  "--option",
  "yes",
  "--option",
  "after the check",
  "--recommend",
  "yes",
  "--waits",
];
const askQuestion = (extra) => prd(QUESTION, extra);
/** A question that takes "yes" after RISA_ASK_DEFAULT_MIN minutes. */
const askDefaulting = (minutes, extra = {}) =>
  prd(
    [
      "ask",
      "--topic",
      "demo",
      "--question",
      "Land wave 1 now?",
      "--option",
      "yes",
      "--option",
      "after the check",
      "--recommend",
      "yes",
      "--defaults",
    ],
    { RISA_ASK_DEFAULT_MIN: String(minutes), ...extra },
  );
const stored = (id) => JSON.parse(readFileSync(join(dir, `${id}.json`), "utf8"));
const hhmm = (iso) => {
  const d = new Date(iso);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
};

describe("pnpm prd ask", () => {
  it("files a question: prints the id, what comes of it and the wait, and notifies", async () => {
    const r = front([...QUESTION, "--session", "dispatch"]);
    expect(r.status, r.stderr).toBe(0);
    const lines = r.stdout.trim().split("\n");
    expect(lines[0]).toBe("a1");
    expect(lines[1]).toBe(UNRELAYED_LINE);
    expect(lines[2]).toMatch(/pnpm prd ask --wait a1$/);
    const stored = JSON.parse(readFileSync(join(dir, "a1.json"), "utf8"));
    expect(stored).toMatchObject({ kind: "question", topic: "demo", options: ["yes", "after the check"] });
    // RISA-1171: wait for the stub's args file (a loaded run's stub writes it late).
    await vi.waitFor(
      () =>
        expect(readFileSync(join(root, "osascript.args"), "utf8")).toContain(
          `${PROJECT} question: demo\nLand wave 1 now?\n`,
        ),
      { timeout: scaledWait(5_000), interval: 50 },
    );
  });

  it("files a report", async () => {
    const text = `Wave 1 landed. ${"Try the list. ".repeat(20)}`;
    const r = await prd(["ask", "--topic", "demo", "--report", text, "--session", "prd-demo"]);
    expect(r.status, r.stderr).toBe(0);
    const lines = r.stdout.trim().split("\n");
    // The id and one line on it: nothing that tells a session to push.
    expect([lines[0], lines.length]).toEqual(["a1", 2]);
    expect(JSON.parse(readFileSync(join(dir, "a1.json"), "utf8")).session).toBe("prd-demo");
  });

  it(
    "refuses in a checkout whose asks are in files while its project's are on the hub, saying where to send it (RISA-6350)",
    async () => {
      const { url, drop } = await freshHub(join(mkdtempSync(join(root, "unseen-hub-")), "hub"));
      const sample = JSON.parse(readFileSync(SAMPLE_CONFIG, "utf8"));
      const checkout = (/** @type {string} */ name) => {
        const main = mkdtempSync(join(root, `${name}-`));
        writeFileSync(
          join(main, "risa.json"),
          JSON.stringify({ ...sample, name: "larch", inbox: undefined }),
        );
        mkdirSync(join(main, ".loops", ".asks"), { recursive: true });
        return join(main, ".loops", ".asks");
      };
      try {
        const [home, old] = [checkout("home"), checkout("old")];
        for (const at of [home, old]) createAsk(at, { kind: "report", topic: "demo", text: "Old." });
        const noJob = { jobRelease: () => null };
        expect(moveAsks(home, { ...noJob, env: { ...env, RISA_HUB_URL: url } })).toMatchObject({
          moved: true,
        });
        const r = raw(["ask", "--topic", "demo", "--report", "Landed."], {
          RISA_ASKS_DIR: old,
          RISA_HUB_URL: url,
        });
        expect(r.status).toBe(1);
        expect(r.stdout).toBe("");
        expect(r.stderr).toMatch(/nobody would see it.*message larch --to coordinator/);
        expect(readdirSync(old).filter((f) => f.startsWith("a"))).toEqual(["a1.json"]);
      } finally {
        await drop();
      }
    },
    scaledWait(60_000),
  );

  it("runs RISA_ASK_NOTIFY with the id, kind, topic and text", async () => {
    const out = join(root, "hook.args");
    const r = await askQuestion({ RISA_ASK_NOTIFY: hook("notify-ok", `printf '%s\\n' "$@" > "${out}"`) });
    expect(r.status, r.stderr).toBe(0);
    expect(readFileSync(out, "utf8")).toBe("a1\nquestion\ndemo\nLand wave 1 now?\n");
  });

  it("ignores a failing hook", async () => {
    const r = await askQuestion({ RISA_ASK_NOTIFY: hook("notify-fail", "exit 3") });
    expect(r.status).toBe(0);
    expect(r.stdout).toMatch(/^a1\n/);
    expect(r.stderr).toEqual(lineWith("RISA_ASK_NOTIFY", /\bexit 3\b/));
  });

  it("bounds a hanging hook's time, killing it", async () => {
    const pidFile = join(root, "notify-hang.pid");
    const r = await askQuestion({
      RISA_ASK_NOTIFY: hook("notify-hang", `echo $ > "${pidFile}"; exec sleep 30`),
      RISA_ASK_NOTIFY_TIMEOUT: "1",
    });
    expect(r.status).toBe(0);
    expect(r.stderr).toEqual(lineWith("RISA_ASK_NOTIFY", /\btimed out\b/));
    const pid = Number(readFileSync(pidFile, "utf8"));
    await vi.waitFor(() => expect(() => process.kill(pid, 0)).toThrow(), {
      timeout: scaledWait(5_000),
      interval: 50,
    });
  });

  describe("each option or pair it refuses, filing nothing", () => {
    const Q = ["--topic", "demo", "--question", "Drop it?", "--option", "keep", "--option", "drop"];
    const R = ["--topic", "demo", "--report", "Wave 1 landed."];
    const CARD = [...Q, "--card", "--waits"];
    afterEach(() => {
      vi.unstubAllEnvs();
      vi.restoreAllMocks();
    });
    it.each([
      ["a loose word", [...Q, "please"], "please"],
      ["an unknown option", [...Q, "--soon"], "--soon"],
      ["an option with no value", [...Q, "--recommend"], "--recommend"],
      ["neither text", ["--topic", "demo"], "--question"],
      ["no topic outside a worktree", ["--question", "q"], "needs --topic"],
      ["both texts", [...Q, "--report", "Done."], "--question"],
      ["--no-wait without --card", [...Q, "--no-wait"], ["--no-wait", "--card"]],
      ["--card without a topic", ["--question", "Build it?", "--card", "--waits"], "--topic"],
      [
        "--card with only the worktree's topic",
        ["--here-topic", "t", "--question", "Build it?", "--card", "--waits"],
        ["card", "--topic"],
      ],
      ["--card with --report", [...R, "--card", "--waits"], "drop --report"],
      ["--card with --decided", [...CARD, "--decided"], "drop --decided"],
      ["--card with --defaults", [...CARD, "--defaults"], "flags+=no-card-wait"],
      ["--card without --waits", [...Q, "--card"], "add --waits"],
      ["--report with --defaults", [...R, "--defaults"], "drop --defaults"],
      ["--report with --waits", [...R, "--waits"], "drop --defaults/--waits"],
      ["--defaults with --waits", [...Q, "--defaults", "--waits"], "not both"],
      ["--recommend with neither", [...Q, "--recommend", "keep"], "what silence means"],
      ["--report with --skeptic", [...R, "--skeptic", "s1"], "needs no skeptic"],
      ["--report with --evidence", [...R, "--evidence", "why.md"], "needs no skeptic"],
      ["--report with --reworded", [...R, "--reworded", "s1"], "needs no skeptic"],
      ["--report with --decided", [...R, "--decided"], "needs no skeptic"],
      ["--evidence with --reworded", [...Q, "--evidence", "why.md", "--reworded", "s1"], "one of --evidence"],
      ["--evidence with --skeptic", [...Q, "--evidence", "why.md", "--skeptic", "s1"], "one of --evidence"],
      ["--reworded with --skeptic", [...Q, "--reworded", "s1", "--skeptic", "s1"], "one of --reworded"],
      [
        "--decided with --evidence",
        [...Q, "--decided", "--evidence", "why.md"],
        ["--decided", "files a verdict"],
      ],
      [
        "--decided with --reworded",
        [...Q, "--decided", "--reworded", "s1"],
        ["--decided", "files a verdict"],
      ],
      ["--decided without --skeptic", [...Q, "--decided", "--chose", "keep"], "--decided needs --skeptic"],
      ["--decided without --chose", [...Q, "--decided", "--skeptic", "s1"], "and --chose"],
      ["--chose without --decided", [...Q, "--chose", "keep"], ["--chose", "--decided"]],
      ["--report with --blocks", [...R, "--blocks", "now"], "drop --blocks"],
      ["--unless-same with a question", [...Q, "--unless-same"], ["--unless-same", "--report"]],
      ["another --blocks value", [...Q, "--blocks", "later"], "not later"],
    ])("%s", async (_, args, why) => {
      vi.stubEnv("RISA_ASKS_DIR", dir);
      vi.stubEnv("RISA_SKEPTIC_DIR", skepticDir);
      const exit = vi.spyOn(process, "exit").mockImplementation((code) => {
        throw new Error(`exit ${code}`);
      });
      const err = vi.spyOn(console, "error").mockImplementation(() => {});
      await expect(fileAsk(args, async () => {})).rejects.toThrow("exit 1");
      expect(exit).toHaveBeenCalledTimes(1);
      expect(err.mock.calls[0]?.[0]).toEqual(lineWith(...[why].flat()));
      expect(listAsks(dir, { all: true })).toEqual([]);
    });
  });

  it("answer needs an id and words, and an unknown command is refused", async () => {
    const calls = [["answer"], ["answer", "a1"], ["answer", "a1", "--settled"], ["asked"]];
    const [none, noWords, settled, unknown] = await atOnce(calls.map((args) => [ASK_MJS, args]));
    for (const r of [none, noWords, settled])
      expect([r.status, r.stderr]).toEqual([1, expect.stringContaining("answer <id>")]);
    expect([unknown.status, unknown.stderr]).toEqual([1, expect.stringContaining("asked")]);
  });
});

describe("ask --card", () => {
  const card = (...flags) => prd(["ask", "--topic", "t", "--question", "The card: build it?", ...flags]);

  it("marks a card, and an unwaited one, only when asked", async () => {
    expect((await card("--waits", "--card")).status).toBe(0);
    expect((await card("--waits")).status).toBe(0);
    const other = ["ask", "--topic", "u", "--question", "The card: build it?", "--waits", "--card"];
    expect((await prd([...other, "--no-wait"])).status).toBe(0);
    expect(stored("a1")).toMatchObject({ card: true });
    expect(stored("a1")).not.toHaveProperty("unwaited");
    expect(stored("a2")).not.toHaveProperty("card");
    expect(stored("a3")).toMatchObject({ card: true, unwaited: true });
  });

  it("marks the options that need the user's own words, a card's Steer by itself (RISA-6110)", async () => {
    const options = ["Build it as carded", "Steer", "Later"].flatMap((o) => ["--option", o]);
    expect((await card("--waits", "--card", ...options)).status).toBe(0);
    expect((await card("--waits", ...options)).status).toBe(0);
    const marked = await card("--waits", ...options, "--own-words", "3", "--own-words", "Steer");
    expect(marked.status, marked.stderr).toBe(0);
    expect(["a1", "a2", "a3"].map((id) => stored(id).ownWords)).toEqual([["Steer"], [], ["Steer", "Later"]]);
    const listed = (await prd(["asks"])).stdout.split("\n");
    expect(listed.filter((l) => l.includes("own words"))).toHaveLength(3);
    const wrong = await card("--waits", ...options, "--own-words", "Never");
    expect(wrong.status).toBe(1);
    expect(wrong.stderr).toEqual(lineWith("Never", "isn't one of the options"));
    expect((await prd(["ask", "--topic", "t", "--report", "Done.", "--own-words", "1"])).status).toBe(1);
  });

  it("files a redraft in the place of the waiting card it names, which is dismissed (RISA-5113)", async () => {
    expect((await card("--waits", "--card")).status).toBe(0);
    const r = await card("--waits", "--card", "--replaces", "a1");
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toMatch(/(?=.*\ba1\b.*dismissed)(?=.*\ba2\b)/);
    expect(awaitsAnswer(stored("a1"))).toBe(false);
    expect(stored("a2")).toMatchObject({ card: true });
    expect((await card("--waits", "--replaces", "a2")).stderr).toEqual(lineWith("--replaces", "--card"));
  });

  it("is listed, relayed and answered as any --waits question", async () => {
    await card("--waits", "--card", "--option", "Build it as carded", "--option", "Steer");
    expect(awaitsAnswer(stored("a1"))).toBe(true);
    expect(JSON.parse((await prd(["asks", "--json"])).stdout).map((a) => a.id)).toEqual(["a1"]);
    const relay = JSON.parse((await prd(["asks", "--relay", "--json"])).stdout);
    expect(relay.questions.map((q) => q.id)).toEqual(["a1"]);
    answerAsk(dir, "a1", "1");
    expect(stored("a1")).toMatchObject({ card: true, answer: "Build it as carded" });
    expect(awaitsAnswer(stored("a1"))).toBe(false);
  });
});

describe("ask --card a second time (RISA-2229)", () => {
  const TEXT = "The card: build it?";
  const OFFERS = ["Build it as carded", "Steer"];
  // The registry on TOPIC t, its flags FLAGS.
  const registry = (flags = "—") =>
    writeFileSync(
      join(repo, "work/backlog.md"),
      [
        "# Backlog tracker",
        "",
        "## Topics",
        "",
        "| PRD | Flags | After | Hot files | Doc and notes |",
        "| --- | ----- | ----- | --------- | ------------- |",
        `| \`t\` | ${flags} | — | — | a design |`,
        "",
        "## Items",
        "",
      ].join("\n"),
    );
  let repo, repoEnv;
  // One repo for them all: a case only reads it, or flags its row (put back before the next).
  beforeAll(() => {
    repo = mkdtempSync(join(root, "repo-"));
    const git = (args) => runGroup("git", ["-C", repo, ...args], { encoding: "utf8", limit: 30 });
    git(["init", "-q", "-b", "main"]);
    mkdirSync(join(repo, "work"));
    registry();
    git(["add", "."]);
    git(["-c", "user.name=T", "-c", "user.email=t@example.test", "commit", "-qm", "init"]);
  });
  beforeEach(() => {
    registry();
    // Never this checkout's config: the sample project's (a main trunk, work/backlog.md).
    const { RISA_CONFIG_FOUND: _f, ...rest } = env;
    repoEnv = { ...rest, RISA_CONFIG: SAMPLE_CONFIG, BACKLOG_BY: "", BACKLOG_PICKUP: "off" };
  });
  const ASKED = ["ask", "--topic", "t", "--question", TEXT, ...OFFERS.flatMap((o) => ["--option", o])];
  const cardOf = (skeptic) => [
    ...ASKED,
    "--waits",
    "--card",
    ...(skeptic ? ["--skeptic", skeptic] : ["--session", "dispatch"]),
  ];
  /** File t's card from REPO: as the dispatcher, or with the skeptic record SKEPTIC. */
  const fileCard = (skeptic = null) => here(cardOf(skeptic), repoEnv, repo);
  /** The same in a process of its own, with EXTRA: the hub form, whose config is another checkout's. */
  const fileCardOnHub = (skeptic, extra) =>
    runGroup(process.execPath, [ASK_MJS, ...cardOf(skeptic)], {
      cwd: repo,
      encoding: "utf8",
      env: { ...repoEnv, ...extra },
      limit: 60,
    });
  /** t's card already there, as a1. */
  const waitingCard = () =>
    createAsk(dir, {
      kind: "question",
      card: true,
      topic: "t",
      text: TEXT,
      options: OFFERS,
      session: "dispatch",
    });
  const filed = () => readdirSync(dir).filter((f) => /^a\d+\.json$/.test(f)).length;

  it("refuses while t's card waits and after a go, without spending the skeptic record; files once the row is flagged replan", async () => {
    waitingCard();
    const skeptic = recordVerdict(skepticDir, {
      kind: "ask",
      verdict: "ask",
      why: "the user's call",
      topic: "t",
      question: TEXT,
      offers: OFFERS,
      askerClass: "waits",
    }).id;
    const waiting = await fileCard(skeptic);
    expect(waiting.status).toBe(1);
    expect(waiting.stderr).toContain("ask --wait a1");
    answerAsk(dir, "a1", "Build it as carded");
    const answered = await fileCard(skeptic);
    expect(answered.status).toBe(1);
    expect(answered.stderr).toContain("card t");
    expect(filed()).toBe(1);
    registry("replan");
    const replan = await fileCard(skeptic);
    expect(replan.status, replan.stderr).toBe(0);
    expect(stored("a2")).toMatchObject({ card: true, topic: "t" });
  });

  it("refuses --card with a plan record, naming the plain form and leaving it unspent; files without --card (RISA-2334)", async () => {
    waitingCard();
    answerAsk(dir, "a1", "Build it as carded");
    const plan = recordVerdict(skepticDir, {
      kind: "plan",
      verdict: "findings",
      why: "one your call",
      topic: "t",
    }).id;
    const carded = await fileCard(plan);
    expect(carded.status).toBe(1);
    expect(carded.stderr).toContain(`ask --waits --topic t --skeptic ${plan}`);
    expect(filed()).toBe(1);
    expect(existsSync(join(skepticDir, `${plan}.used`))).toBe(false);
    const plain = await here([...ASKED, "--waits", "--skeptic", plan], repoEnv, repo);
    expect(plain.status, plain.stderr).toBe(0);
    expect(filed()).toBe(2);
    expect(existsSync(join(skepticDir, `${plan}.used`))).toBe(true);
  });

  it("with the hub out of reach queues the card, and refuses a second while it waits, its skeptic record unspent (RISA-2265)", () => {
    // As ask-queue.test.mjs fakes an outage: the folder marked on the hub, nothing on port 1.
    // The hub form reads the config of the asks folder's checkout (its grandparent).
    const main = mkdtempSync(join(root, "main-"));
    const asks = join(main, ".loops", ".asks");
    mkdirSync(asks, { recursive: true });
    writeFileSync(join(main, "risa.json"), readFileSync(SAMPLE_CONFIG, "utf8"));
    writeFileSync(join(asks, ON_HUB), "");
    const home = mkdtempSync(join(root, "home-"));
    const outage = {
      RISA_ASKS_DIR: asks,
      HOME: home,
      RISA_MACHINE_CONFIG: join(home, "machine.json"),
      RISA_HUB_URL: "postgres://fleet:secret@127.0.0.1:1/fleet",
      RISA_MACHINE_NAME: "galley",
    };
    const skeptic = () =>
      recordVerdict(skepticDir, {
        kind: "ask",
        verdict: "ask",
        why: "the user's call",
        topic: "t",
        question: TEXT,
        offers: OFFERS,
        askerClass: "waits",
      }).id;
    const first = fileCardOnHub(skeptic(), outage);
    expect(first.status, first.stderr).toBe(0);
    expect(first.stdout.split("\n")[0]).toBe("q1");
    expect(first.stdout).toMatch(/\bqueued\b/i);
    const second = skeptic();
    const again = fileCardOnHub(second, outage);
    expect(again.status).toBe(1);
    expect(again.stderr).toContain("q1");
    expect(existsSync(join(skepticDir, `${second}.used`))).toBe(false);
    expect(queueEntries(asks).map((e) => e.id)).toEqual(["q1"]);
  });

  it("with the hub too old fails before spending the skeptic record, filing and queueing nothing (RISA-2268)", async () => {
    // A hub at schema 10, below the asks table's 11: every asks call is HubOld.
    const files = mkdtempSync(join(root, "migrations-"));
    // The listing stands alone: test-loops-files.test.mjs reads a listing feeding a copy
    // in one statement as a loops/ copy.
    const upTo10 = readdirSync(MIGRATIONS_DIR).filter((f) => Number(f.slice(0, 3)) <= 10);
    for (const f of upTo10) copyFileSync(join(MIGRATIONS_DIR, f), join(files, f));
    // On the test Postgres (freshHub, empty), migrated only to 10: a pglite: folder cost the
    // child ~3 s a hub call under load and timed the case out (RISA-2299, RISA-3014).
    const { url, drop } = await freshHub(join(mkdtempSync(join(root, "old-hub-")), "hub"), undefined, {
      migrate: false,
    });
    onTestFinished(drop);
    const db = await connect(url);
    try {
      await migrate(db, { dir: files });
    } finally {
      await db.end();
    }
    const main = mkdtempSync(join(root, "main-"));
    const asks = join(main, ".loops", ".asks");
    mkdirSync(asks, { recursive: true });
    writeFileSync(join(main, "risa.json"), readFileSync(SAMPLE_CONFIG, "utf8"));
    writeFileSync(join(asks, ON_HUB), "");
    const home = mkdtempSync(join(root, "home-"));
    const skeptic = recordVerdict(skepticDir, {
      kind: "ask",
      verdict: "ask",
      why: "the user's call",
      topic: "t",
      question: TEXT,
      offers: OFFERS,
      askerClass: "waits",
    }).id;
    const r = fileCardOnHub(skeptic, {
      RISA_ASKS_DIR: asks,
      HOME: home,
      RISA_MACHINE_CONFIG: join(home, "machine.json"),
      RISA_HUB_URL: url,
      RISA_MACHINE_NAME: "galley",
    });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("nothing was filed");
    expect(existsSync(join(skepticDir, `${skeptic}.used`))).toBe(false);
    expect(queueEntries(asks)).toEqual([]);
  });

  it("with the hub up refuses while t's card is still in this machine's queue, its skeptic record unspent (RISA-2267)", async () => {
    queuePut(dir, { kind: "question", card: true, topic: "t", text: TEXT }, { machine: "galley" });
    const skeptic = recordVerdict(skepticDir, {
      kind: "ask",
      verdict: "ask",
      why: "the user's call",
      topic: "t",
      question: TEXT,
      offers: OFFERS,
      askerClass: "waits",
    }).id;
    const r = await fileCard(skeptic);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("q1");
    expect(existsSync(join(skepticDir, `${skeptic}.used`))).toBe(false);
    expect(filed()).toBe(0);
  });

  it("files the redraft after a Steer answer", async () => {
    waitingCard();
    answerAsk(dir, "a1", "Steer: smaller");
    const r = await fileCard();
    expect(r.status, r.stderr).toBe(0);
    expect(stored("a2")).toMatchObject({ card: true });
  });
});

describe("defaults on silence", () => {
  it("refuses a recommended question with neither flag: files nothing, names both flags and the never list", async () => {
    const r = await prd(["ask", "--topic", "d", "--question", "q", "--option", "a", "--recommend", "a"]);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("--defaults");
    expect(r.stderr).toContain("--waits");
    // Every sensitive class is named.
    for (const word of ["money", "data loss", "deploy", "destructive", "dependency", "compliance"])
      expect(r.stderr).toContain(word);
    expect(existsSync(join(dir, "a1.json"))).toBe(false);
  });

  it("refuses both flags, --defaults with no recommendation, and either on a report", async () => {
    const both = ["ask", "--topic", "d", "--question", "q", "--option", "a", "--recommend", "a"];
    expect((await prd([...both, "--defaults", "--waits"])).stderr).toMatch(/not both/);
    expect(
      (await prd(["ask", "--topic", "d", "--question", "q", "--option", "a", "--defaults"])).stderr,
    ).toMatch(/\brecommendation\b/);
    expect((await prd(["ask", "--topic", "d", "--report", "r", "--waits"])).stderr).toMatch(/report neither/);
    expect(existsSync(join(dir, "a1.json"))).toBe(false);
    // A question with no recommendation waits, flag or not.
    expect((await prd(["ask", "--topic", "d", "--question", "q", "--option", "a"])).status).toBe(0);
    expect(stored("a1")).toMatchObject({ defaults: false, defaultAt: null });
  });

  it("a defaulting question is stored with its time; a waiting one has none", async () => {
    const r = await askDefaulting(30);
    expect(r.status, r.stderr).toBe(0);
    const a = stored("a1");
    expect(a).toMatchObject({ defaults: true, recommended: "yes", defaulted: false });
    expect(Date.parse(a.defaultAt) - Date.parse(a.askedAt)).toBe(30 * 60_000);
    expect((await askQuestion()).status).toBe(0);
    expect(stored("a2")).toMatchObject({ defaults: false });
  });

  it("--wait on a due ask prints the option, says it was defaulted, and exits 0", async () => {
    await askDefaulting(0.005); // 0.3 s
    const w = start(["ask", "--wait", "a1", "--timeout", secs(15)]);
    expect(await w.exit).toBe(0);
    const [answer, note] = w.out.trim().split("\n");
    expect(answer).toBe("yes");
    expect(note).toMatch(/^\(defaulted\b(?=.*\b0s\b)(?=.*\d\d:\d\d)/);
    expect(stored("a1")).toMatchObject({ answer: "yes", defaulted: true });
  });

  it("asks shows the countdown from a fixed now, and a due ask as due without settling it: it can still be answered", async () => {
    // RISA_CLOCK_FILE: ask files at, and asks lists from, these epoch seconds.
    const clockFile = join(root, "clock");
    const T = 1_794_999_960; // a whole minute (2026-11-18)
    const at = (s) => {
      writeFileSync(clockFile, String(T + s));
      return { RISA_CLOCK_FILE: clockFile };
    };
    expect((await askDefaulting(30, at(0))).status).toBe(0);
    const when = hhmm(stored("a1").defaultAt);
    const first = async (s) => (await prd(["asks"], at(s))).stdout.split("\n")[0];
    const line = (ago, left) =>
      new RegExp(`^a1 (?=.* ${ago} ago)(?=.*dispatch)(?=.*"yes")(?=.*\\bin ${left}\\b)(?=.*${when})`);
    expect(await first(0)).toMatch(line("0s", "30m"));
    // Whole minutes left, rounded down: 1 s and 59 s past a minute boundary both read 29m.
    expect(await first(1)).toMatch(line("1s", "29m"));
    expect(await first(59)).toMatch(line("59s", "29m"));
    expect(await first(60)).toMatch(line("1m", "29m"));
    expect(await first(61)).toMatch(line("1m", "28m"));
    await askDefaulting(0.001, at(59)); // due 60 ms later
    const listed = (await prd(["asks"], at(60))).stdout;
    expect(listed).toMatch(/^a2 (?=.*\b1s ago)(?=.*dispatch)(?=.*"yes")(?=.*\bdue\b)/m);
    expect(stored("a2")).toMatchObject({ answeredAt: null, defaulted: false });
    expect((await prd(["asks", "--json"])).status).toBe(0);
    expect(stored("a2").answeredAt).toBe(null);
    expect(answerAsk(dir, "a2", "2")).toMatchObject({ answer: "after the check", defaulted: false });
  });
});

describe("pnpm prd ask --wait and answer", () => {
  it("returns the answer once another process answers", async () => {
    await askQuestion();
    const w = start(["ask", "--wait", "a1", "--timeout", secs(15)]);
    await new Promise((r) => setTimeout(r, 600));
    expect(w.child.exitCode).toBe(null);
    const a = raw(["answer", "a1", "2"]);
    expect(a.stdout).toMatch(/(?=.*\ba1\b)(?=.*after the check)/);
    expect(await w.exit).toBe(0);
    expect(w.out).toBe("after the check\n");
  });

  it("returns at once for an answered question; refuses a report or an unknown id", async () => {
    await askQuestion();
    answerAsk(dir, "a1", "ship it");
    createAsk(dir, { kind: "report", topic: "demo", text: "done" });
    const [answered, aReport, unknown] = await atOnce(
      ["a1", "a2", "a9"].map((id) => [ASK_MJS, ["ask", "--wait", id]]),
    );
    expect(answered.stdout).toBe("ship it\n");
    expect(aReport.stderr).toMatch(/is a report/);
    expect(unknown.stderr).toMatch(/no ask a9/);
  });
});

describe("pnpm prd asks", () => {
  it("lists the open asks, as text or JSON, and dismisses one", async () => {
    await askQuestion();
    await prd(["ask", "--topic", "other", "--report", "Landed.", "--session", "prd-other"]);
    const r = raw(["asks"]);
    expect(r.stdout).toMatch(
      /^a1 +question +demo +\d+s ago.*dispatch\n[^]*yes\b.*recommended.*\n +2\.[^]*\na2 +report +other +\d+s ago.*prd-other\n +Landed\.\n$/,
    );
    expect(JSON.parse((await prd(["asks", "--json"])).stdout).map((a) => a.id)).toEqual(["a1", "a2"]);
    expect((await prd(["asks", "--done", "a2"])).stdout).toBe("a2 dismissed\n");
    expect(raw(["answer", "a1", "ship", "it"]).stdout).toMatch(/(?=.*\ba1\b)(?=.*ship it)/);
    expect((await prd(["asks"])).stdout).toMatch(/^No open asks\b.*\n$/);
    expect(JSON.parse((await prd(["asks", "--json"])).stdout)).toEqual([]);
  });

  it("asks --tidy expires old reports, archives old answered asks, and refuses a bad knob", async () => {
    expect((await prd(["asks", "--tidy"])).stdout).toMatch(/^Nothing\b.*\n$/);
    const clockFile = join(root, "clock");
    const T = Math.floor(Date.now() / 1000);
    const at = (s) => {
      writeFileSync(clockFile, String(T + s));
      return { RISA_CLOCK_FILE: clockFile };
    };
    const DAY = 86_400;
    await prd(["ask", "--topic", "demo", "--report", "Landed."], at(0));
    await askQuestion(at(0));
    answerAsk(dir, "a2", "1");
    // Past both thresholds: the report (2 days) expires, the answered question (1 day) archives.
    const r = await prd(["asks", "--tidy"], at(4 * DAY));
    expect(r.status).toBe(0);
    expect(r.stdout).toMatch(
      /(?=.*\b1 reports? expired \(a1\))(?=.*\b1 asks? archived \(a2\))(?=.*\b0 questions?\b)/,
    );
    expect(stored("a1")).toMatchObject({ expired: true });
    expect(typeof stored("a1").doneAt).toBe("string");
    expect(existsSync(join(dir, "a2.json"))).toBe(false);
    expect(existsSync(join(dir, "archive", "a2.json"))).toBe(true);
    // A minute later the just-expired report isn't a day past its expiry: it stays.
    expect((await prd(["asks", "--tidy", "--json"], at(4 * DAY + 60))).stdout).toBe(
      JSON.stringify({ expired: [], archived: [], marked: [] }, null, 2) + "\n",
    );
    expect(existsSync(join(dir, "a1.json"))).toBe(true);
    // An archived ask is still found by id, and read-only.
    expect(raw(["ask", "--wait", "a2"]).stdout).toBe("yes\n");
    const done = await prd(["asks", "--done", "a2"]);
    expect(done.status).toBe(1);
    expect(done.stderr).toMatch(/\ba2\b.*archived/);
    // A day past the expiry, the report archives too; --json lists it.
    expect(JSON.parse((await prd(["asks", "--tidy", "--json"], at(5 * DAY + 60))).stdout)).toEqual({
      expired: [],
      archived: ["a1"],
      marked: [],
    });
    for (const k of ["RISA_ASK_REPORT_DAYS", "RISA_ASK_ARCHIVE_DAYS"]) {
      const bad = await prd(["asks", "--tidy"], { [k]: "x" });
      expect(bad.status).toBe(1);
      expect(bad.stderr).toContain(k);
    }
  });

  it("is in pnpm prd help under its own group", async () => {
    const [help, ...helps] = await atOnce(
      [["help"], ...["ask", "asks", "answer"].map((w) => [w, "--help"])].map((args) => [FRONT, args]),
    );
    expect(help.stdout).toMatch(/^ {2}Asks /m);
    const group = helps.map((r) => r.stdout).join("");
    for (const c of [
      "ask --topic",
      "--blocks now|soon|no",
      "ask --wait",
      "asks [--json]",
      "asks --done",
      "asks --tidy",
      "RISA_ASK_REPORT_DAYS",
      "RISA_ASK_ARCHIVE_DAYS",
      "asks --go-between",
      "asks --relay",
      "asks --relayed",
      "asks --watch",
      "answer <id>",
    ])
      expect(group).toContain(c);
  });
});

describe("a skeptic before every ask", () => {
  const Q = "Keep the old column?";
  const OFFERS = ["keep", "drop"];
  const question = (...more) => [
    "ask",
    "--topic",
    "demo",
    "--question",
    Q,
    ...OFFERS.flatMap((o) => ["--option", o]),
    ...more,
  ];
  const verdict = (fields = {}) =>
    recordVerdict(skepticDir, {
      kind: "ask",
      verdict: "ask",
      why: "the user's call",
      topic: "demo",
      question: Q,
      offers: OFFERS,
      askerClass: "defaults",
      ...fields,
    }).id;
  const decide = (fields = {}) =>
    verdict({ verdict: "decide", option: "keep", why: "reversible", ...fields });
  const filed = () => (existsSync(join(dir, "a1.json")) ? stored("a1") : null);

  it("without --skeptic it files nothing and names --evidence", async () => {
    const r = await here(question("--recommend", "keep", "--defaults"));
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("skeptic");
    expect(r.stderr).toContain("--evidence <file>");
    expect(filed()).toBeNull();
  });

  it("one the user left unanswered in a chat of theirs is filed at once, and in no other session (RISA-6079)", async () => {
    const as = (/** @type {string} */ name, /** @type {object} */ record) => {
      const at = "2026-12-01T09:00:00.000Z";
      writeFileSync(join(env.RISA_SESSIONS_DIR, `${name}.json`), JSON.stringify({ ...record, started: at }));
      return { RISA_SESSION_NAME: name };
    };
    const left = question("--recommend", "keep", "--waits", "--unanswered");
    const planner = await here(left, as("plan-demo", { kind: "plan", topic: "demo" }));
    expect([planner.status, filed()]).toEqual([1, null]);
    expect(planner.stderr).toContain("plan-demo isn't known to");
    for (const env of [{}, { RISA_SESSION_NAME: "backlog" }, { RISA_SESSION_ID: "launch-9" }])
      expect((await here(left, env)).stderr).toContain("isn't known to");
    expect(filed()).toBeNull();
    const backlog = as("backlog", { kind: "backlog" });
    expect((await here([...left, "--skeptic", "s1"], backlog)).stderr).toContain("drop");
    expect((await here(left, backlog)).status).toBe(0);
    expect([filed().text, filed().skeptic ?? null]).toEqual([Q, null]);
  });

  it("one whose own session records the user's answer is heard by it, so no wait tells it again (RISA-6042)", () => {
    const main = mkdtempSync(join(root, "main-"));
    spawnSync("git", ["init", "-q", main]);
    const ids = ["lead-demo", "lead-other"].map(
      (asker) =>
        createAsk(dir, { kind: "question", topic: "demo", text: `${Q} ${asker}`, options: ["a", "b"], asker })
          .id,
    );
    for (const id of ids) {
      const as = { ...env, RISA_SESSION_NAME: "lead-demo" };
      const args = [ASK_MJS, "answer", id, "1", "--said", "the first"];
      const r = spawnSync(process.execPath, args, { cwd: main, encoding: "utf8", env: as });
      expect([r.status, r.stderr]).toEqual([0, ""]);
    }
    const { heard } = JSON.parse(readFileSync(join(main, ".loops", ".waits", "lead-demo.json"), "utf8"));
    expect(Object.keys(heard)).toEqual([ids[0]]);
  });

  it("only the dispatcher's sessions are exempt, and only by an explicit --session", async () => {
    expect(DISPATCHER_SESSIONS).toEqual([
      DISPATCH_SESSION,
      CONTEXT_SESSION,
      KEEP_SESSION,
      STUCK_SESSION,
      LOGIN_SESSION,
      CAP_SESSION,
    ]);
    for (const s of DISPATCHER_SESSIONS)
      expect((await here(question("--session", s, "--waits"))).status).toBe(0);
    expect((await here(question("--session", "prd-demo", "--waits"))).status).toBe(1);
    expect((await here(question("--waits"), { RISA_SESSION: "dispatch" })).status).toBe(1);
  });

  it("a report needs none, and refuses one", async () => {
    expect((await here(["ask", "--topic", "demo", "--report", "Landed."])).status).toBe(0);
    const r = await here(["ask", "--topic", "demo", "--report", "Landed.", "--skeptic", "s1"]);
    expect(r.stderr).toMatch(/no skeptic/);
  });

  it("an ask verdict files it as today, --defaults and --waits unchanged, carrying the verdict", async () => {
    const d = await here(question("--recommend", "keep", "--defaults", "--skeptic", verdict()));
    expect(d.status).toBe(0);
    expect(stored("a1")).toMatchObject({
      defaults: true,
      skeptic: { id: "s1", verdict: "ask", why: "the user's call" },
    });
    const w = await here(
      question("--recommend", "keep", "--waits", "--skeptic", verdict({ askerClass: "waits" })),
    );
    expect(w.status).toBe(0);
    expect(stored("a2")).toMatchObject({ defaults: false, defaultAt: null });
  });

  it("a question with no recommendation counts as --waits", async () => {
    expect((await here(question("--skeptic", verdict()))).status).toBe(1);
    expect((await here(question("--skeptic", verdict({ askerClass: "waits" })))).status).toBe(0);
  });

  it("another question, a reused record and an unknown one are refused", async () => {
    const other = await here([
      ...question("--recommend", "keep", "--defaults", "--skeptic", verdict({ question: "Something else?" })),
    ]);
    expect(other.stderr).toMatch(/another question/);
    const id = verdict();
    expect((await here(question("--recommend", "keep", "--defaults", "--skeptic", id))).status).toBe(0);
    const again = raw(question("--recommend", "keep", "--defaults", "--skeptic", id));
    expect(again.status).toBe(1);
    // The command's own end for a skeptic's refusal: the one line, no trace.
    expect(again.stderr).toMatch(/^[^\n]*already used[^\n]*\n$/);
    expect((await here(question("--waits", "--skeptic", "s99"))).stderr).toMatch(/skeptic record/);
  });

  it("a question that can't be filed doesn't burn the verdict", async () => {
    const id = verdict();
    const bad = raw(question("--recommend", "neither", "--defaults", "--skeptic", id));
    // The command's own end for a filing's refusal: the one line, no trace.
    expect([bad.status, bad.stderr]).toEqual([1, expect.stringMatching(/^[^\n]*\boptions\b[^\n]*\n$/)]);
    expect(filed()).toBeNull();
    expect(existsSync(join(skepticDir, `${id}.used`))).toBe(false);
    expect((await here(question("--recommend", "keep", "--defaults", "--skeptic", id))).status).toBe(0);
  });

  describe("--decided", () => {
    const decided = (id, ...more) => question("--decided", "--skeptic", id, "--chose", "keep", ...more);

    it("files a settled record, with no notification; it is listed under decided for you with its why, --json carries it, --done dismisses it", async () => {
      const hookFile = join(root, "decided-hook");
      const r = await here(decided(decide()), { RISA_ASK_NOTIFY: `touch ${hookFile}; true` });
      expect(r.status).toBe(0);
      expect(r.stdout.split("\n")[0]).toBe("a1");
      expect(existsSync(join(root, "osascript.args"))).toBe(false);
      expect(existsSync(hookFile)).toBe(false);
      expect(stored("a1")).toMatchObject({
        answer: "keep",
        defaulted: true,
        defaults: false,
        skeptic: { id: "s1", verdict: "decide", why: "reversible" },
      });
      const listed = (await here(["asks"])).stdout;
      expect(listed).toContain("DECIDED FOR YOU");
      expect(listed).toMatch(/→ (?=.*skeptic)(?=.*"keep")(?=.*\d\d:\d\d)(?=.*\d+s ago)(?=.*reversible)/);
      const [json] = JSON.parse((await here(["asks", "--json"])).stdout);
      expect(json.skeptic).toEqual({ id: "s1", verdict: "decide", why: "reversible" });
      expect(raw(["ask", "--wait", "a1"]).stdout).toMatch(/(?=.*skeptic s1\b)(?=.*reversible)/);
      expect(() => answerAsk(dir, "a1", "2")).toThrow(/\bskeptic\b/);
      expect((await here(["asks", "--done", "a1"])).status).toBe(0);
      expect((await here(["asks"])).stdout).toMatch(/^No open asks\b.*\n$/);
    });

    it("takes the option by number", async () => {
      const r = await here(question("--decided", "--skeptic", decide(), "--chose", "1"));
      expect(r.status).toBe(0);
      expect(stored("a1").answer).toBe("keep");
    });

    it("refuses a --waits class, another choice, an ask verdict and a reuse", async () => {
      expect((await here(decided(decide(), "--waits"))).stderr).toMatch(/--waits/);
      expect((await here(question("--decided", "--skeptic", decide(), "--chose", "other"))).stderr).toMatch(
        /\boptions\b/,
      );
      expect((await here(question("--decided", "--skeptic", decide(), "--chose", "drop"))).stderr).toMatch(
        /chose "keep"/,
      );
      expect((await here(decided(verdict()))).stderr).toMatch(/decide verdict/);
      expect(filed()).toBeNull();
      const id = decide();
      expect((await here(decided(id))).status).toBe(0);
      expect((await here(decided(id))).stderr).toMatch(/already used/);
    });
  });
});

describe("the go-between (asks-relay)", () => {
  let loopsDir, sessionsDir;
  beforeEach(() => {
    // The main checkout's layout: .loops/.asks beside .loops/.sessions and .loops/.heartbeat.
    loopsDir = join(mkdtempSync(join(root, "main-")), ".loops");
    dir = join(loopsDir, ".asks");
    sessionsDir = join(loopsDir, ".sessions");
    mkdirSync(dir, { recursive: true });
    mkdirSync(sessionsDir, { recursive: true });
    env.RISA_ASKS_DIR = dir;
    env.RISA_SESSIONS_DIR = sessionsDir;
    // Hermetic with RISA_SESSIONS_DIR unset too: the records folder (sessions.ts
    // defaultDir) is RISA_MAIN's, never the real main checkout's from `git worktree list` (RISA-3059).
    env.RISA_MAIN = dirname(loopsDir);
  });
  const record = (name, fields) =>
    writeFileSync(join(sessionsDir, `${name}.json`), JSON.stringify({ topic: name, ...fields }));
  /** A record live by isLive: this test's own pid, started when it did. */
  const live = (name, kind, fields = {}) =>
    record(name, {
      kind,
      pid: process.pid,
      started: new Date(Date.now() - process.uptime() * 1000).toISOString(),
      ...fields,
    });
  const goBetween = () => live("backlog", "backlog");
  /** File the question as session NAME (its record's), past a skeptic's ask verdict; CLASS waits or defaults. */
  const fileAs = (name, more = [], extra = {}, askerClass = "waits") => {
    const id = recordVerdict(skepticDir, {
      kind: "ask",
      verdict: "ask",
      why: "the user's call",
      topic: "demo",
      question: "Land wave 1 now?",
      offers: ["yes", "after the check"],
      askerClass,
    }).id;
    return here(
      [
        "ask",
        "--topic",
        "demo",
        "--question",
        "Land wave 1 now?",
        "--option",
        "yes",
        "--option",
        "after the check",
        "--recommend",
        "yes",
        `--${askerClass}`,
        "--skeptic",
        id,
        "--session",
        name,
        ...more,
      ],
      { RISA_SESSION_NAME: name, ...extra },
    );
  };
  const tab = () => record("prd-demo", { kind: "prd", pid: GONE });
  const headless = () => record("prd-demo", { kind: "prd", pid: GONE, headless: "true", sessionId: "s-1" });
  const unset = { RISA_SESSIONS_DIR: undefined };
  const lines = (r) => r.stdout.trim().split("\n");

  it("with no live backlog session a question is nobody's to relay, and nobody is told to push it", async () => {
    tab();
    record("backlog", { kind: "backlog", pid: GONE, started: new Date().toISOString() }); // not live
    const r = await fileAs("prd-demo");
    expect(r.status, r.stderr).toBe(0);
    expect(lines(r)[1]).toBe(UNRELAYED_LINE);
    expect(r.stdout).not.toContain("PushNotification");
    expect(stored("a1").push).toBeUndefined();
  });

  it("with a live backlog session a question prints the relay line, push go-between (RISA_SESSIONS_DIR unset)", async () => {
    tab();
    live("backlog-triage", "backlog"); // a task backlog session is no go-between
    expect(lines(await fileAs("prd-demo", [], unset))[1]).toBe(UNRELAYED_LINE);
    expect(stored("a1").push).toBeUndefined();
    expect((await here(["asks", "--go-between"], unset)).stdout).toBe("none\n");
    goBetween();
    const r = await fileAs("prd-demo", [], unset);
    expect(r.status, r.stderr).toBe(0);
    expect(lines(r)).toEqual(["a2", RELAY_LINE, expect.stringMatching(/pnpm prd ask --wait a2$/)]);
    expect(r.stdout).not.toContain("PushNotification");
    expect(stored("a2").push).toBe("go-between");
    expect((await here(["asks", "--go-between"], unset)).stdout).toBe("live\n");
  });

  it("a live go-between between two waits still takes a question, to judge it first (RISA-6249)", async () => {
    goBetween();
    const hb = join(loopsDir, ".heartbeat", "backlog");
    mkdirSync(hb, { recursive: true });
    const beat = { session: "backlog", pid: process.pid, agent: null, background: {} };
    writeFileSync(join(hb, "session.json"), JSON.stringify(beat));
    tab();
    expect((await here(["asks", "--go-between"])).stdout).toBe("live\n");
    expect(lines(await fileAs("prd-demo"))[1]).toBe(RELAY_LINE);
    const a = stored("a1");
    expect(a.push).toBe("go-between");
    expect(Date.parse(a.showAt) - Date.parse(a.askedAt)).toBe(120_000);
  });

  it("asks --now says when their phone rings, with no push to send, and marks it so for the ranking", async () => {
    tab();
    goBetween();
    await fileAs("prd-demo");
    const own = { RISA_SESSION_NAME: "backlog" };
    expect((await here(["asks", "--later", "a1"], own)).stdout).toBe("a1: can wait\n");
    await here(["asks", "--relayed", "a1"]);
    const judged = lines(await here(["asks", "--now", "a1"], own));
    expect(judged).toEqual([expect.stringMatching(/^a1: needs the user now\b.*phone rings/)]);
    expect(stored("a1")).toMatchObject({ verdict: "now" });
    expect(stored("a1").pushedAt).toBeUndefined();
  });

  it("filing reads `claude agents --json` at most once, a report and a --decided ask not at all (RISA-3429)", async () => {
    // Headless records whose pids are gone, each asking the daemon; only the go-between's has a row,
    // under a running pid, so the relay decision rests on the one read.
    const bin = mkdtempSync(join(root, "claude-"));
    const calls = join(bin, "calls");
    const rows = JSON.stringify([{ kind: "background", id: "bg-backlog-1", pid: process.pid }]);
    writeFileSync(
      join(bin, "claude"),
      `#!/bin/sh\n[ "$1 $2" = "agents --json" ] && echo x >> "${calls}"\nprintf '%s' '${rows}'\n`,
    );
    chmodSync(join(bin, "claude"), 0o755);
    const headlessAt = (name, kind, bgId) =>
      record(name, { kind, pid: GONE, headless: "true", sessionId: `s-${name}`, bgId });
    headlessAt("prd-demo", "prd", "bg-demo");
    headlessAt("prd-other", "prd", "bg-other");
    headlessAt("plan-third", "plan", "bg-third");
    headlessAt("backlog", "backlog", "bg-backlog");
    const extra = { PATH: `${bin}:${env.PATH}`, RISA_CLAUDE_BIN: undefined };
    const count = () =>
      existsSync(calls) ? readFileSync(calls, "utf8").split("\n").filter(Boolean).length : 0;
    const r = await fileAs("prd-demo", [], extra);
    expect(r.status, r.stderr).toBe(0);
    expect(count()).toBe(1);
    expect(stored("a1").push).toBe("go-between");
    rmSync(calls, { force: true });
    const report = await here(["ask", "--topic", "demo", "--report", "Wave 1 landed."], {
      ...extra,
      RISA_SESSION_NAME: "prd-demo",
    });
    expect(report.status, report.stderr).toBe(0);
    const id = recordVerdict(skepticDir, {
      kind: "ask",
      verdict: "decide",
      option: "yes",
      why: "reversible",
      topic: "demo",
      question: "Land wave 1 now?",
      offers: ["yes", "after the check"],
      askerClass: "defaults",
    }).id;
    const decided = await here(
      [
        "ask",
        "--topic",
        "demo",
        "--question",
        "Land wave 1 now?",
        "--option",
        "yes",
        "--option",
        "after the check",
        "--decided",
        "--skeptic",
        id,
        "--chose",
        "yes",
        "--session",
        "prd-demo",
      ],
      { ...extra, RISA_SESSION_NAME: "prd-demo" },
    );
    expect(decided.status, decided.stderr).toBe(0);
    expect(count()).toBe(0);
  });

  it("--wait on a question judged now and past its relay time waits on, and marks nothing", async () => {
    tab();
    goBetween();
    await fileAs("prd-demo");
    setVerdict(dir, "a1", "now");
    env.RISA_ASK_RELAY_MIN = "0";
    expect(await start(["ask", "--wait", "a1", "--timeout", "0.5"]).exit).toBe(75);
    expect(stored("a1")).toMatchObject({ push: "go-between", relayedAt: null });
    expect(stored("a1").pushedAt).toBeUndefined();
  });

  it("asks --tidy --json lists a question past the relay clock under marked (RISA-3087)", async () => {
    tab();
    goBetween();
    const f = await fileAs("prd-demo", [], {}, "defaults"); // one that defaults isn't marked at filing
    expect(f.status, f.stderr).toBe(0);
    expect(stored("a1")).toMatchObject({ push: "go-between" });
    expect(stored("a1").needsUser).toBeUndefined();
    const r = await here(["asks", "--tidy", "--json"], { RISA_ASK_RELAY_MIN: "0" });
    expect(r.status, r.stderr).toBe(0);
    expect(JSON.parse(r.stdout).marked).toEqual(["a1"]);
    expect(stored("a1").needsUser).toBe(true);
  });

  it("a headless asker's question goes to a live go-between too, and with none is nobody's", async () => {
    headless();
    expect(lines(await fileAs("prd-demo"))[1]).toBe(UNRELAYED_LINE);
    expect(stored("a1").push).toBeUndefined();
    goBetween();
    expect(lines(await fileAs("prd-demo"))[1]).toBe(RELAY_LINE);
    expect(stored("a2").push).toBe("go-between");
  });

  it("asks --relayed --pushed marks it, and a later --wait waits on", async () => {
    tab();
    goBetween();
    await fileAs("prd-demo");
    const r = await here(["asks", "--relayed", "a1", "--pushed"]);
    expect(r.stdout, r.stderr).toMatch(/^a1\b(?=.*relayed)(?=.*pushed)/);
    expect(typeof stored("a1").relayedAt).toBe("string");
    expect(typeof stored("a1").pushedAt).toBe("string");
    env.RISA_ASK_RELAY_MIN = "0";
    expect(await start(["ask", "--wait", "a1", "--timeout", "0.5"]).exit).toBe(75);
    expect((await here(["asks", "--relayed", "a9"])).stderr).toMatch(/no ask a9/);
    expect((await here(["asks", "--pushed"])).stderr).toMatch(/goes with --relayed/);
  });

  it("asks --relay --json: only a question judged now rings, while the user is away", async () => {
    tab();
    await fileAs("prd-demo"); // a1: no go-between at filing
    goBetween();
    await fileAs("prd-demo"); // a2: now
    await fileAs("prd-demo", ["--blocks", "soon"]); // a3: soon
    await prd(["ask", "--topic", "demo", "--report", "Wave 1 landed.", "--session", "prd-demo"]); // a4
    const relay = async () => JSON.parse((await here(["asks", "--relay", "--json"])).stdout);
    const unjudged = await relay();
    expect(unjudged.questions.map((q) => q.push)).toEqual([false, false, false]);
    setVerdict(dir, "a2", "now");
    const away = await relay();
    const of = (plan, id) => plan.questions.find((q) => q.id === id);
    expect(away.questions.map((q) => q.id)).toEqual(["a1", "a2", "a3"]);
    expect(of(away, "a2")).toMatchObject({ push: true, urgency: "now" });
    expect(of(away, "a1")).toMatchObject({ push: false });
    expect(of(away, "a3")).toMatchObject({ push: false, urgency: "soon" });
    expect(away.reports.map((a) => a.id)).toEqual(["a4"]);
    // The user typed to the go-between just now: nothing rings.
    const hb = join(loopsDir, ".heartbeat", "backlog");
    mkdirSync(hb, { recursive: true });
    writeFileSync(
      join(hb, "session.json"),
      JSON.stringify({
        session: "backlog",
        pid: process.pid,
        agent: null,
        promptAt: new Date().toISOString(),
      }),
    );
    expect(of(await relay(), "a2").push).toBe(false);
    // An older prompt than RISA_ASK_IDLE_MIN: away again.
    const r = JSON.parse((await here(["asks", "--relay", "--json"], { RISA_ASK_IDLE_MIN: "0" })).stdout);
    expect(of(r, "a2").push).toBe(true);
    // Relayed ones leave the list; the text form shows each in full.
    await here(["asks", "--relayed", "a1"]);
    expect((await relay()).questions.map((q) => q.id)).toEqual(["a2", "a3"]);
    const text = (await here(["asks", "--relay"])).stdout;
    expect(text).toMatch(
      /^a2 +demo +\d+s ago(?=.*prd-demo)(?=.*blocks now)(?!.*rings)(?=.*needs you).*\n +Land wave 1 now\?\n +1\. yes +\(recommended\)/,
    );
    expect(text).toMatch(/\nreports: 1\b(?=.*\b0 stale)(?=.* asks --relay --reports\b)/);
    expect(text).not.toContain("REPORTS (");
    expect((await here(["asks", "--relay", "--reports"])).stdout).toContain("REPORTS (1");
  });

  it("asks --watch exits printing a question filed after it started", async () => {
    tab();
    goBetween();
    await fileAs("prd-demo");
    const w = start(["asks", "--watch"]);
    // Its first look taken, it has put down what it saw: a question filed before that is none it tells.
    await vi.waitFor(() => expect(existsSync(join(dir, ".watch-seen.json"))).toBe(true), {
      timeout: scaledWait(30_000),
      interval: 50,
    });
    expect(w.child.exitCode).toBe(null);
    await fileAs("prd-demo");
    expect(await w.exit).toBe(0);
    expect(w.out).toBe("a2\n");
  });
});

describe("ask --card with many dead headless records (RISA-3422)", () => {
  const TEXT = "The card: build it?";
  const OFFERS = ["Build it as carded", "Steer"];
  let hub = "";
  let dropHub = async () => {};
  beforeAll(async () => {
    ({ url: hub, drop: dropHub } = await freshHub(join(root, "card-hub")));
  }, scaledWait(60_000));
  afterAll(() => dropHub());

  it("a filing reads `claude agents --json` only for the go-between, at most once, in three hub calls (the last: who accepts cards while away); a refused second card in one", () => {
    // The hub form, as a session files it: the folder marked on a live hub, beside its records.
    const main = mkdtempSync(join(root, "main-"));
    const asks = join(main, ".loops", ".asks");
    const sessions = join(main, ".loops", ".sessions");
    mkdirSync(asks, { recursive: true });
    mkdirSync(sessions);
    writeFileSync(join(main, "risa.json"), readFileSync(SAMPLE_CONFIG, "utf8"));
    writeFileSync(join(asks, ON_HUB), "");
    const headless = (name, kind) =>
      writeFileSync(
        join(sessions, `${name}.json`),
        JSON.stringify({
          topic: name,
          kind,
          pid: GONE,
          headless: "true",
          sessionId: `s-${name}`,
          bgId: `bg-${name}`,
        }),
      );
    for (let i = 0; i < 30; i++) headless(`prd-t${i}`, "prd");
    // The daemon's rows: only the go-between runs, under this test's pid; each call counted.
    const bin = mkdtempSync(join(root, "claude-"));
    const claudeCalls = join(bin, "calls");
    writeFileSync(
      join(bin, "claude"),
      `#!/bin/sh\necho x >> "${claudeCalls}"\nprintf '%s' '${JSON.stringify([{ kind: "background", id: "bg-backlog-1", pid: process.pid }])}'\n`,
    );
    chmodSync(join(bin, "claude"), 0o755);
    // Each hub call is a hub-ops child: a preload in the asker logs its op.
    const ops = join(bin, "ops");
    const preload = join(bin, "count-hub.cjs");
    writeFileSync(
      preload,
      `const cp = require("node:child_process");
const fs = require("node:fs");
const real = cp.execFileSync;
cp.execFileSync = function (file, args, opts) {
  if (Array.isArray(args) && args.some((a) => String(a).endsWith("hub-ops.ts")))
    fs.appendFileSync(${JSON.stringify(ops)}, JSON.parse(opts.input).op + "\\n");
  return real.apply(this, arguments);
};
require("node:module").syncBuiltinESMExports();
`,
    );
    const home = mkdtempSync(join(root, "home-"));
    const extra = {
      RISA_ASKS_DIR: asks,
      RISA_SESSIONS_DIR: sessions,
      HOME: home,
      RISA_MACHINE_CONFIG: join(home, "machine.json"),
      RISA_HUB_URL: hub,
      RISA_MACHINE_NAME: "galley",
      PATH: `${bin}:${env.PATH}`,
      RISA_CLAUDE_BIN: undefined,
      RISA_SESSION_NAME: "prd-t0",
      NODE_OPTIONS: `${env.NODE_OPTIONS ?? ""} --require ${preload}`,
    };
    const read = (f) => (existsSync(f) ? readFileSync(f, "utf8").split("\n").filter(Boolean) : []);
    /** File TOPIC's card past a fresh skeptic record: the result, the claude calls and the hub ops it made. */
    const fileCard = (topic) => {
      rmSync(claudeCalls, { force: true });
      rmSync(ops, { force: true });
      const skeptic = recordVerdict(skepticDir, {
        kind: "ask",
        verdict: "ask",
        why: "the user's call",
        topic,
        question: TEXT,
        offers: OFFERS,
        askerClass: "waits",
      }).id;
      const r = raw(
        ["ask", "--topic", topic, "--question", TEXT, ...OFFERS.flatMap((o) => ["--option", o])].concat([
          "--waits",
          "--card",
          "--skeptic",
          skeptic,
          "--session",
          "prd-t0",
        ]),
        extra,
      );
      return { r, claude: read(claudeCalls).length, ops: read(ops) };
    };
    // No go-between's record: the dead headless ones ask the daemon nothing.
    const first = fileCard("t");
    expect(first.r.status, first.r.stderr).toBe(0);
    expect(first.claude).toBe(0);
    expect(first.ops, first.r.stderr).toEqual(["asks.list", "asks.create", "records.list"]);
    // A headless go-between moved by the daemon: one read decides it is live.
    headless("backlog", "backlog");
    const second = fileCard("u");
    expect(second.r.status, second.r.stderr).toBe(0);
    expect(second.r.stdout.split("\n")[1]).toBe(RELAY_LINE);
    expect(second.claude).toBe(1);
    expect(second.ops, second.r.stderr).toEqual(["asks.list", "asks.create", "records.list"]);
    // A second card while t's waits: refused on the one list, before any probe.
    const again = fileCard("t");
    expect(again.r.status, again.r.stdout + again.r.stderr).toBe(1);
    expect(again.claude).toBe(0);
    expect(again.ops, again.r.stderr).toEqual(["asks.list"]);
  });
});
