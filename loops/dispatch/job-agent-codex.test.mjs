// An agent job whose role the machine config puts on Codex: the tab's line, then
// `job-agent.mjs codex-run` against a fake `codex` first on PATH (no real Codex, no tab).
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import { BASE, scaledWait } from "../test-support/test-limits.mjs";
import { alive, runGroup, runShort, spawnGroup, testTempDir } from "../test-support/test-temp.mjs";
import { isFailedResult, isResult, parseAgentArgs, resultPath, tabLine } from "./job-agent.mjs";
import * as reviewSeam from "./lander-review.ts";

vi.setConfig({ testTimeout: scaledWait(BASE.testTimeout), hookTimeout: scaledWait(BASE.hookTimeout) });

const SCRIPT = fileURLToPath(new URL("./job-agent.mjs", import.meta.url));
const CODEX = { cli: "codex", model: "gpt-test" };
const ID = "j-1";
// Records its argv and pid, writes FAKE_LAST (when set) as the last message, then holds
// (a child beside it, as a command Codex runs) or exits FAKE_EXIT.
const FAKE = `#!/usr/bin/env bash
printf '%s\\0' "$@" > "$FAKE_STATE/args"
while (($#)); do [[ $1 != --output-last-message ]] || out=$2; shift; done
[[ -z \${FAKE_LAST:-} ]] || printf '%s' "$FAKE_LAST" > "$out"
if [[ -n \${FAKE_HOLD:-} ]]; then
  trap '' TERM
  sleep 60 &
  echo "$$ $!" > "$FAKE_STATE/pids"
  while :; do sleep 0.1; done
fi
exit "\${FAKE_EXIT:-0}"
`;

describe("tabLine by role", () => {
  const o = {
    loops: "/t/loops",
    cwd: "/p",
    id: ID,
    session: "side-j-1",
    model: "opus",
    jobs: "/p/jobs",
    sessions: "/p/sessions",
    configDir: "/c",
  };
  const roleOf = (/** @type {string[]} */ opts) => parseAgentArgs([...opts, "--", "Do it."]).role;

  it("is the Claude line of a job with no role while the machine names no agent", () => {
    for (const role of [roleOf(["--role", "review"]), roleOf(["--planner", "card"])]) {
      expect(role).toBeTruthy();
      for (const machine of [null, { repos: [] }]) {
        const line = tabLine({ ...o, role, machine });
        expect(line).toBe(tabLine(o));
        expect(line).toContain("session.sh' 'side-j-1' --kind side -- --model 'opus' --remote-control ");
      }
    }
  });

  it("runs codex-run in session.sh's plain mode for the role on Codex, and for that role only", () => {
    const plain =
      "session.sh' 'side-j-1' --kind side --plain -- node '/t/loops/dispatch/job-agent.mjs' codex-run 'j-1'";
    const machine = { repos: [], agents: { review: CODEX } };
    const card = roleOf(["--planner", "card"]);
    const review = tabLine({ ...o, role: roleOf(["--role", "review"]), machine });
    expect(review.endsWith(plain)).toBe(true);
    expect(review).toContain("RISA_JOBS_DIR='/p/jobs' ");
    expect(tabLine({ ...o, role: card, machine })).toBe(tabLine(o));
    expect(
      tabLine({ ...o, role: card, machine: { repos: [], agents: { planner: CODEX } } }).endsWith(plain),
    ).toBe(true);
  });

  it("takes the model the machine names for a role on Claude", () => {
    const machine = { repos: [], agents: { review: { cli: "claude", model: "fable" } } };
    expect(tabLine({ ...o, role: "review", machine })).toContain("--kind side -- --model 'fable' ");
  });
});

describe("--role", () => {
  it("is given by the lander's review, and refused when unknown", () => {
    const [, args] = reviewSeam.agentCommand({ label: "l", model: "sonnet", prompt: "read" });
    expect(parseAgentArgs(args.slice(2))).toMatchObject({ role: "review", model: "sonnet", prompt: "read" });
    expect(() => parseAgentArgs(["--role", "builder", "--", "x"])).toThrow(/skeptic, review, planner/);
  });
});

describe("codex-run", () => {
  /** A job record, its machine config and the fake codex; `run` is the step's command line. */
  const setup = (/** @type {Record<string, string>} */ fake) => {
    const root = realpathSync(testTempDir("job-agent-codex-"));
    const [bin, jobs, cwd] = ["bin", "jobs", "work"].map((d) => join(root, d));
    for (const d of [bin, jobs, cwd]) mkdirSync(d);
    writeFileSync(join(bin, "codex"), FAKE);
    chmodSync(join(bin, "codex"), 0o755);
    const machine = join(root, "machine.json");
    writeFileSync(machine, JSON.stringify({ repos: [], agents: { review: CODEX, planner: CODEX } }));
    const job = {
      id: ID,
      kind: "agent",
      session: "side-j-1",
      prompt: "Read the slice.",
      role: "review",
      cwd,
    };
    const record = (/** @type {Record<string, string>} */ extra = {}) =>
      writeFileSync(join(jobs, `${ID}.json`), JSON.stringify({ ...job, ...extra }));
    record();
    const env = {
      ...process.env,
      HOME: root,
      PATH: `${bin}${delimiter}${process.env.PATH}`,
      RISA_JOBS_DIR: jobs,
      RISA_MACHINE_CONFIG: machine,
      FAKE_STATE: root,
      ...fake,
    };
    const result = () => JSON.parse(readFileSync(resultPath(jobs, ID), "utf8")).text;
    const args = () => readFileSync(join(root, "args"), "utf8").split("\0").slice(0, -1);
    return { root, cwd, env, result, record, args };
  };
  const run = (/** @type {ReturnType<typeof setup>} */ s) =>
    runGroup(process.execPath, [SCRIPT, "codex-run", ID], { cwd: s.cwd, env: s.env, encoding: "utf8" });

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

  it("lets a job in a worktree write the main checkout's .loops, and a planner its .git too", () => {
    const s = setup({ FAKE_LAST: `Job result: ${ID}` });
    const main = join(s.root, "main");
    const tree = join(main, ".loops", "crust-1");
    const git = (/** @type {string[]} */ ...args) =>
      expect(runShort("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args]).status).toBe(
        0,
      );
    git("init", "-q", "-b", "main", main);
    git("-C", main, "commit", "-q", "--allow-empty", "-m", "start");
    git("-C", main, "worktree", "add", "-q", "--detach", tree);
    const added = (/** @type {string} */ role) => {
      s.record({ role, cwd: tree });
      // Run from elsewhere: the folders come from the job's cwd.
      expect(run(s).status).toBe(0);
      return s.args().filter((_, i, all) => all[i - 1] === "--add-dir");
    };
    const review = [join(s.root, ".risa"), join(main, ".loops")];
    expect(added("review")).toEqual(review);
    expect(added("planner")).toEqual([...review, join(main, ".git")]);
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
    const step = spawnGroup(process.execPath, [SCRIPT, "codex-run", ID], {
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
