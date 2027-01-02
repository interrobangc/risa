// An agent job whose role the machine config puts on Codex: the tab's line, then
// `agent-job-result.ts one-shot` against a fake `codex` first on PATH (no real Codex, no tab), and
// a stub claude (bg-claude-stub.ts) for the Claude start (no real claude).
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import { jobsIn } from "../test-support/job-record.ts";
import { bgCalls, bgClaudeStub } from "../test-support/bg-claude-stub.ts";
import { PARROT } from "../test-support/parrot-fixture.ts";
import { copyLoops } from "../test-support/test-loops-files.mjs";
import { BASE, scaledWait } from "../test-support/test-limits.mjs";
import { alive, runGroup, runShort, spawnGroup, testTempDir } from "../test-support/test-temp.mjs";
import { authorsOf } from "../commands/reviewer-launch.ts";
import * as reviewSeam from "../build/lander-review.ts";
import { parseAgentArgs, sessionStart } from "./agent-job.ts";
import { isFailedResult, isResult, resultPath } from "./agent-job-result.ts";
import { useCompileCache } from "../test-support/compile-cache.ts";

const compileCache = useCompileCache();

vi.setConfig({ hookTimeout: scaledWait(BASE.hookTimeout) });

const SCRIPT = fileURLToPath(new URL("./agent-job-result.ts", import.meta.url));
const JOB = fileURLToPath(new URL("../commands/job-front.ts", import.meta.url));
const CODEX = { cli: "codex", model: "gpt-test" };
const ID = "j-1";
// Records its argv and pid, writes FAKE_LAST (when set) as the last message, then holds
// (a child beside it, as a command Codex runs) or exits FAKE_EXIT, 30 lines and FAKE_ERR on stderr.
const FAKE = `#!/usr/bin/env bash
printf '%s\\0' "$@" > "$FAKE_STATE/args"
while (($#)); do [[ $1 != --output-last-message ]] || out=$2; shift; done
[[ -z \${FAKE_LAST:-} ]] || printf '%s' "$FAKE_LAST" > "$out"
if [[ -n \${FAKE_HOLD:-} ]]; then
  trap '' TERM
  sleep 60 &
  echo "$$ $!" > "$FAKE_STATE/pids"
  while [[ -d $FAKE_STATE ]]; do sleep 0.1; done
fi
[[ -z \${FAKE_ERR:-} ]] || { printf 'step %s.\\n' {1..30}; echo "$FAKE_ERR"; } >&2
exit "\${FAKE_EXIT:-0}"
`;

describe("sessionStart by role", () => {
  const o = {
    loops: "/t/loops",
    id: ID,
    session: "side-j-1",
    model: "opus",
    sessions: "/p/sessions",
    configDir: "/c",
    prompt: "go",
  };
  const roleOf = (/** @type {string[]} */ opts) => parseAgentArgs([...opts, "--", "Do it."]).role;
  const flags = (/** @type {{ args: string[] }} */ start) => start.args.slice(1);

  it("is the Claude start of a job with no role while the machine names no agent", () => {
    for (const role of [roleOf(["--role", "review"]), roleOf(["--planner", "card"])]) {
      expect(role).toBeTruthy();
      for (const machine of [null, { repos: [] }]) {
        const start = sessionStart({ ...o, role, machine });
        expect(start).toEqual(sessionStart(o));
        expect(flags(start).slice(0, 6)).toEqual([
          "side-j-1",
          "--kind",
          "side",
          "--headless",
          "--",
          "--model",
        ]);
        expect(start.args[start.args.indexOf("--model") + 1]).toBe("opus");
      }
    }
  });

  it("runs one-shot in session.sh's plain mode for the role on Codex, and for that role only", () => {
    const plain = ["--plain", "--", "node", "/t/loops/sessions/agent-job-result.ts", "one-shot", "j-1"];
    const machine = { repos: [], agents: { review: CODEX } };
    const card = roleOf(["--planner", "card"]);
    const review = sessionStart({ ...o, role: roleOf(["--role", "review"]), machine });
    expect(review.args.slice(-plain.length)).toEqual(plain);
    expect(sessionStart({ ...o, role: card, machine })).toEqual(sessionStart(o));
    expect(
      sessionStart({ ...o, role: card, machine: { repos: [], agents: { planner: CODEX } } }).args.slice(
        -plain.length,
      ),
    ).toEqual(plain);
  });

  it("follows an asked model to its program, with no role and over the role's entry", () => {
    const plain = ["--plain", "--", "node", "/t/loops/sessions/agent-job-result.ts", "one-shot", "j-1"];
    expect(sessionStart({ ...o, asked: "gpt-asked" }).args.slice(-plain.length)).toEqual(plain);
    const machine = { repos: [], agents: { review: CODEX } };
    const { args } = sessionStart({ ...o, asked: "sonnet", role: "review", machine });
    expect(args).toContain("--headless");
    expect(args[args.indexOf("--model") + 1]).toBe("sonnet");
  });

  it("takes the model the machine names for a role on Claude", () => {
    const machine = { repos: [], agents: { review: { cli: "claude", model: "fable" } } };
    const { args } = sessionStart({ ...o, role: "review", machine });
    expect(args[args.indexOf("--model") + 1]).toBe("fable");
  });
});

describe("--role", () => {
  it("is given by the lander's review, and refused when unknown", () => {
    const [, args] = reviewSeam.agentCommand({ label: "l", model: "sonnet", prompt: "read" });
    expect(parseAgentArgs(args.slice(2))).toMatchObject({ role: "review", model: "sonnet", prompt: "read" });
    expect(() => parseAgentArgs(["--role", "builder", "--", "x"])).toThrow(/skeptic, review, planner/);
  });
});

describe("one-shot", () => {
  /** A job record, its machine config and the fake codex; `run` is the step's command line. */
  const setup = (/** @type {Record<string, string>} */ fake) => {
    const root = realpathSync(testTempDir("agent-job-codex-"));
    const [bin, jobs, cwd] = ["bin", "jobs", "work"].map((d) => join(root, d));
    for (const d of [bin, jobs, cwd]) mkdirSync(d);
    writeFileSync(join(bin, "codex"), FAKE);
    chmodSync(join(bin, "codex"), 0o755);
    const machine = join(root, "machine.json");
    writeFileSync(machine, JSON.stringify({ repos: [], agents: { review: CODEX, planner: CODEX } }));
    const data = { session: "side-j-1", prompt: "Read the slice.", model: "sonnet", configDir: null };
    const record = ({ role = /** @type {string | undefined} */ ("review"), at = cwd, asked = "" } = {}) =>
      writeFileSync(
        join(jobs, `${ID}.json`),
        JSON.stringify({
          id: ID,
          kind: "agent",
          cwd: at,
          data: { ...data, ...(role ? { role } : {}), ...(asked ? { asked } : {}) },
        }),
      );
    record();
    const env = {
      ...process.env,
      ...compileCache(root),
      HOME: root,
      PATH: `${bin}${delimiter}${process.env.PATH}`,
      RISA_JOBS_DIR: jobs,
      RISA_MACHINE_CONFIG: machine,
      FAKE_STATE: root,
      ...fake,
    };
    const result = () => JSON.parse(readFileSync(resultPath(jobsIn(jobs), ID), "utf8")).text;
    const args = () => readFileSync(join(root, "args"), "utf8").split("\0").slice(0, -1);
    return { root, cwd, env, result, record, args };
  };
  const run = (/** @type {ReturnType<typeof setup>} */ s, script = SCRIPT) =>
    runGroup(process.execPath, [script, "one-shot", ID], { cwd: s.cwd, env: s.env, encoding: "utf8" });

  it("writes the program it runs on in its session's record, so a review it asks for is of that program's work (RISA-5426)", () => {
    const s = setup({ FAKE_LAST: `Job result: ${ID}\n\nclean` });
    const sessions = join(s.root, "sessions");
    mkdirSync(sessions);
    const name = "side-j-1";
    writeFileSync(join(sessions, `${name}.json`), JSON.stringify({ kind: "side", plain: true }));
    const env = { ...s.env, RISA_SESSIONS_DIR: sessions };
    runShort("git", ["init", "-q", s.cwd], { env });
    expect(run({ ...s, env }).status).toBe(0);
    // Whatever the machine's entry names by now.
    writeFileSync(env.RISA_MACHINE_CONFIG, JSON.stringify({ repos: [] }));
    expect(authorsOf({ kind: "plan" }, { ...env, RISA_SESSION_NAME: name }, s.cwd)).toEqual(["codex"]);
    expect(authorsOf({ kind: "plan" }, { ...env, RISA_SESSION_NAME: "prd-crust" }, s.cwd)).toEqual([
      "claude",
    ]);
  });

  it("makes the last message the job's result, from the role's model and the job's prompt", () => {
    const text = `Job result: ${ID}\n\nclean`;
    const s = setup({ FAKE_LAST: text });
    const r = run(s);
    expect(r.status, String(r.stderr)).toBe(0);
    expect(s.result()).toBe(text);
    const args = s.args();
    expect(args[args.indexOf("-m") + 1]).toBe("gpt-test");
    expect(args[args.indexOf("--sandbox") + 1]).toBe("workspace-write");
    expect(args[args.indexOf("-C") + 1]).toBe(s.cwd);
    expect(args.at(-1)).toContain("Read the slice.");
    expect(args.at(-1)).toContain(`Job result: ${ID}`);
  });

  it("runs the asked model, with no role and over the role's entry", () => {
    const s = setup({ FAKE_LAST: `Job result: ${ID}` });
    const model = () => s.args()[s.args().indexOf("-m") + 1];
    s.record({ role: undefined, asked: "gpt-asked" });
    expect(run(s).status).toBe(0);
    expect(model()).toBe("gpt-asked");
    s.record({ asked: "gpt-other" });
    expect(run(s).status).toBe(0);
    expect(model()).toBe("gpt-other");
  });

  it("takes what a program with no last-message file says on stdout as the result", () => {
    const text = `Job result: ${ID}\n\nclean`;
    const s = setup({ FAKE_SAID: text });
    const tool = join(s.root, "tool");
    copyLoops(tool, { roots: ["loops/sessions/agent-job-result.ts"] });
    writeFileSync(join(tool, "loops", "providers", "adapters", "parrot.ts"), PARROT);
    const parrot = join(s.root, "bin", "parrot");
    writeFileSync(parrot, `#!/usr/bin/env bash\nprintf '%s' "$FAKE_SAID"\n`);
    chmodSync(parrot, 0o755);
    writeFileSync(
      s.env.RISA_MACHINE_CONFIG,
      JSON.stringify({ repos: [], agents: { review: { cli: "parrot", model: "squawk" } } }),
    );
    const r = run(s, join(tool, "loops", "sessions", "agent-job-result.ts"));
    expect(r.status, String(r.stderr)).toBe(0);
    expect(s.result()).toBe(text);
  });

  /** A repo under ROOT with a worktree in its .loops. @param {string} root */
  const repo = (root) => {
    const main = join(root, "main");
    const tree = join(main, ".loops", "crust-1");
    const git = (/** @type {string[]} */ ...args) =>
      expect(runShort("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args]).status).toBe(
        0,
      );
    git("init", "-q", "-b", "main", main);
    git("-C", main, "commit", "-q", "--allow-empty", "-m", "start");
    git("-C", main, "worktree", "add", "-q", "--detach", tree);
    return { main, tree };
  };

  it("lets a review in a worktree write the main checkout's .lander and backlog queue, a planner its .loops and .git", () => {
    const s = setup({ FAKE_LAST: `Job result: ${ID}` });
    const { main, tree } = repo(s.root);
    const added = (/** @type {string} */ role, /** @type {string} */ cwd) => {
      s.record({ role, at: cwd });
      // Run from elsewhere: the folders come from the job's cwd.
      expect(run(s).status).toBe(0);
      // Neither ever gets the full access a builder's session has (RISA-6046).
      expect(s.args()[s.args().indexOf("--sandbox") + 1], role).toBe("workspace-write");
      return s.args().filter((_, i, all) => all[i - 1] === "--add-dir");
    };
    const home = join(s.root, ".risa");
    const outbox = join(home, "outbox");
    // Risa's home folders (agent-cli.ts homeFolders): the outbox, the inbox store (the suite's own
    // when it names one), the test-worker registry and the machine's leases, beside its config.
    const store = s.env.RISA_INBOX_STORE || join(home, "inbox-store");
    const homes = [outbox, store, join(home, "workers"), join(s.root, "leases")];
    const queue = join(main, ".loops", ".backlog-queue");
    expect(existsSync(home)).toBe(false);
    expect(existsSync(queue)).toBe(false);
    const review = added("review", tree);
    expect(review).toEqual([...homes, join(main, ".loops", ".lander"), queue]);
    // Codex refuses a missing --add-dir: the run makes the home folders and the queue that had none.
    for (const dir of homes) expect(existsSync(dir)).toBe(true);
    expect(statSync(queue).isDirectory()).toBe(true);
    const planner = added("planner", main);
    expect(planner).toEqual([...homes, join(main, ".loops"), join(main, ".git")]);
    // Nothing the sandbox writes reaches the installed releases.
    for (const dir of [...review, ...planner]) {
      expect(dir).not.toBe(home);
      expect(dir).not.toBe(s.root);
      expect(join(dir, "x").startsWith(join(home, "releases", ""))).toBe(false);
      expect(join(home, "releases").startsWith(join(dir, ""))).toBe(false);
    }
  });

  it("gives a job with no main checkout no folder of a checkout, and makes no backlog queue", () => {
    const s = setup({ FAKE_LAST: `Job result: ${ID}` });
    expect(run(s).status).toBe(0);
    expect(s.args().filter((_, i, all) => all[i - 1] === "--add-dir")).toEqual([
      join(s.root, ".risa", "outbox"),
      s.env.RISA_INBOX_STORE || join(s.root, ".risa", "inbox-store"),
      join(s.root, ".risa", "workers"),
      join(s.root, "leases"),
    ]);
    expect(String(runShort("find", [s.root, "-name", ".backlog-queue"]).stdout)).toBe("");
    expect(readFileSync(join(s.root, "jobs", `${ID}.log`), "utf8")).toContain("no main checkout found");
  });

  /**
   * A planner job's fixture: a repo with a worktree, a Claude-only machine config, and the stub
   * claude (no real claude), which refuses the launch. `job` runs job.ts; `waited` starts a
   * planner job and waits on it: each started job's runner ends by itself here, failed.
   */
  const plannerSetup = () => {
    const s = setup({});
    const { main, tree } = repo(s.root);
    const claude = join(s.root, "claude.json");
    writeFileSync(claude, JSON.stringify({ repos: [] }));
    const stubs = join(s.root, "claude-stub");
    mkdirSync(stubs);
    const env = {
      ...s.env,
      RISA_CLAUDE_BIN: bgClaudeStub(stubs),
      STUB_BG_FAIL: "Plan it.",
      RISA_SESSIONS_DIR: join(s.root, "sessions"),
      RISA_SIGNAL: "off",
      // `wait` reads the record every 50 ms, not every second.
      RISA_JOB_POLL_MS: "50",
    };
    const job = (/** @type {string[]} */ args, /** @type {string} */ cwd, extra = {}) => {
      const r = runGroup(process.execPath, [JOB, ...args], {
        cwd,
        env: { ...env, ...extra },
        encoding: "utf8",
      });
      return { status: r.status, out: String(r.stdout).trim(), err: String(r.stderr).trim() };
    };
    const plan = ["agent", "--planner", "card", "--", "Plan it."];
    const waited = (/** @type {string} */ cwd, extra = {}) => {
      const started = job(plan, cwd, extra);
      expect(started.status, started.err).toBe(0);
      return job(["wait", started.out], cwd, extra);
    };
    return { main, tree, claude, stubs, job, plan, waited };
  };

  // One start per case (RISA-4390): each start and wait runs job.ts, the runner and session.sh
  // or one-shot as node processes, ~15 s (Codex) and ~29 s (Claude) alone at a load of 14-22;
  // the limits are about twice that, scaled for the load.
  it("refuses a planner job in a worktree", () => {
    const { main, tree, job, plan } = plannerSetup();
    const refused = job(plan, tree);
    expect(refused.status).toBe(1);
    expect(refused.out).toBe("");
    expect(refused.err).toMatch(/from a worktree: start it from the main checkout/);
    expect(refused.err).toContain(main);
  });

  it(
    "starts a planner job from the main checkout on Codex, never running claude",
    () => {
      const { main, stubs, waited } = plannerSetup();
      // The fake codex leaves no last message.
      const onCodex = waited(main);
      expect(onCodex.status).toBe(1);
      expect(onCodex.out).toMatch(/^Job failed: the run left no last message$/m);
      expect(onCodex.out).not.toMatch(/didn't start/);
      expect(bgCalls(stubs)).toEqual([]);
    },
    scaledWait(40_000),
  );

  it(
    "starts a planner job from a worktree on Claude",
    () => {
      const { tree, claude, stubs, waited } = plannerSetup();
      // session.sh's one launch goes to the stub, which refuses it.
      const onClaude = waited(tree, { RISA_MACHINE_CONFIG: claude });
      expect(onClaude.status).toBe(1);
      expect(onClaude.out).toMatch(/didn't start \(session\.sh exited 1\)/);
      expect(onClaude.out).not.toMatch(/Job failed/);
      expect(bgCalls(stubs).map((c) => c.args[0])).toEqual(["--bg"]);
    },
    scaledWait(60_000),
  );

  it("keeps the end of a failed run's stderr in the result, and passes all of it on", () => {
    const s = setup({ FAKE_EXIT: "3", FAKE_ERR: "stream error: model overloaded" });
    const r = run(s);
    expect(r.status).toBe(1);
    expect(isFailedResult(s.result())).toBe(true);
    expect(s.result()).toContain("step 30.\nstream error: model overloaded");
    expect(s.result()).not.toContain("step 1.");
    expect(String(r.stderr)).toContain("step 1.");
  });

  it.each([
    ["a message without the result line", { FAKE_LAST: "All clean." }, /doesn't open with[^]*All clean\./],
    ["no message", {}, /no last message/],
    ["a non-zero exit", { FAKE_LAST: `Job result: ${ID}\nhalf`, FAKE_EXIT: "3" }, /exit 3/],
  ])("leaves a failed result on %s", (_, fake, why) => {
    const s = setup(fake);
    expect(run(s).status).toBe(1);
    expect(isResult(s.result(), ID)).toBe(true);
    expect(isFailedResult(s.result())).toBe(true);
    expect(s.result()).toMatch(why);
  });

  it("ends the child and what it runs on a stop, even one that ignores TERM, and leaves a failed result", async () => {
    const s = setup({ FAKE_LAST: `Job result: ${ID}\nhalf`, FAKE_HOLD: "1" });
    const step = spawnGroup(process.execPath, [SCRIPT, "one-shot", ID], {
      cwd: s.cwd,
      env: s.env,
      stdio: "ignore",
    });
    const exited = new Promise((done) => step.on("exit", done));
    const pidsFile = join(s.root, "pids");
    const pids = () => (existsSync(pidsFile) ? readFileSync(pidsFile, "utf8").trim().split(" ") : []);
    await vi.waitFor(() => expect(pids()).toHaveLength(2), { timeout: scaledWait(30_000), interval: 50 });
    process.kill(/** @type {number} */ (step.pid), "SIGTERM");
    expect(await exited).toBe(1);
    await vi.waitFor(() => expect(pids().filter((p) => alive(Number(p)))).toEqual([]), {
      timeout: scaledWait(10_000),
      interval: 50,
    });
    expect(isFailedResult(s.result())).toBe(true);
    expect(s.result()).toMatch(/stopped \(SIGTERM\)/);
  });
});
