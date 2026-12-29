import { chmodSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { adapterFor } from "../providers/door.ts";
import { describe as roleGets } from "../roles/door.ts";
import { CONTEXT_LINK, DEFAULT_HOOK, ONE_SHOT_TURN_LINE } from "../sessions/agent-cli.ts";
import { FIXTURE_CONFIG } from "../test-support/config-fixture.mjs";
import { childEnv } from "../test-support/test-env.mjs";
import { scaledWait } from "../test-support/test-limits.mjs";
import { alive, runShort, spawnGroup, testTempDir } from "../test-support/test-temp.mjs";
import { listRecords } from "./record-store.ts";
import { ANSWER_REFUSED_EXIT } from "./verdict-values.ts";
import { skepticAgents } from "./skeptic-agents.ts";
import { runSkeptic } from "./skeptic-run.ts";

const SKEPTIC = fileURLToPath(new URL("../commands/skeptic-front.ts", import.meta.url));
const LAUNCH = new URL("../commands/reviewer-launch.ts", import.meta.url).href;
const ASK = fileURLToPath(new URL("../commands/ask-front.ts", import.meta.url));

// A fake CLI: records its argv and answers $FAKE_ANSWER, to the last-message file when
// given one (codex), else on stdout (claude).
const FAKE = `#!${process.execPath}
const fs = require("node:fs");
const argv = process.argv.slice(2);
fs.writeFileSync(process.env.FAKE_ARGV, JSON.stringify(argv));
fs.writeFileSync(process.env.FAKE_ARGV + ".env", JSON.stringify(process.env));
if (process.env.FAKE_CODEX_SAYS && argv[0] === "exec") {
  console.error(process.env.FAKE_CODEX_SAYS);
  process.exit(1);
}
if (process.env.FAKE_EXIT) {
  console.error("model overloaded");
  process.exit(Number(process.env.FAKE_EXIT));
}
const at = argv.indexOf("--output-last-message");
if (at < 0) process.stdout.write(process.env.FAKE_ANSWER);
else fs.writeFileSync(argv[at + 1], process.env.FAKE_ANSWER);
`;

function setup(agents) {
  const dir = testTempDir("skeptic-run-");
  for (const name of ["codex", "claude"]) {
    writeFileSync(join(dir, name), FAKE);
    chmodSync(join(dir, name), 0o755);
  }
  const machine = join(dir, "machine.json");
  writeFileSync(machine, JSON.stringify({ repos: [], ...(agents ? { agents } : {}) }));
  const brief = join(dir, "brief.md");
  writeFileSync(brief, "Judge this question.\n");
  const argvFile = join(dir, "argv.json");
  const envOf = (env) => ({
    ...process.env,
    PATH: `${dir}${delimiter}${process.env.PATH}`,
    RISA_CLAUDE_BIN: "",
    RISA_MACHINE_CONFIG: machine,
    FAKE_ARGV: argvFile,
    FAKE_ANSWER: "decide: keep",
    ...env,
  });
  const run = (more = [], env = {}) =>
    runShort(
      process.execPath,
      [SKEPTIC, "run", ...(more.includes("--kind") ? [] : ["--kind", "ask"]), "--brief", brief, ...more],
      {
        cwd: dir,
        encoding: "utf8",
        env: envOf(env),
      },
    );
  run.start = (file) => spawnGroup(process.execPath, [file], { cwd: dir, env: envOf({}), stdio: "ignore" });
  const argv = () => JSON.parse(readFileSync(argvFile, "utf8"));
  const after = (flag) => argv()[argv().indexOf(flag) + 1];
  const childEnv = () => JSON.parse(readFileSync(`${argvFile}.env`, "utf8"));
  return { dir, run, argv, after, childEnv };
}

const CODEX = { skeptic: { cli: "codex", model: "gpt-test" } };
/** A machine whose skeptic entry names the default program: its reviewer there, whoever the author is. */
const CLAUDE = { skeptic: { cli: "claude" } };
/** The role's reviewers, read from the role table: the first is another program's than the default one. */
const [FIRST, SECOND] = roleGets("skeptic", { when: "job" }).reviewers;

/** The programs a skeptic runs on, each with the machine's `agents` that choose it. */
const PROGRAMS = [
  ["Claude", CLAUDE],
  ["Codex", CODEX],
];

describe("risa skeptic run", () => {
  it("runs Codex read-only on the role's model, prints the last message and writes --out", () => {
    const { dir, run, argv, after } = setup(CODEX);
    const out = join(dir, "answer.md");
    const r = run(["--out", out]);
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout.trim()).toBe("decide: keep");
    expect(readFileSync(out, "utf8")).toBe("decide: keep");
    expect(argv()[0]).toBe("exec");
    expect(after("--sandbox")).toBe("read-only");
    expect(after("-m")).toBe("gpt-test");
    const prompt = argv().at(-1);
    expect(prompt).toContain("Judge this question.");
    expect(prompt).toContain(ONE_SHOT_TURN_LINE);
    expect(prompt.trimEnd().split("\n").at(-1)).toMatch(/reads of the hub aren't available/);
  });

  it("records a Fable skeptic's yes to a landing past its review rounds itself, asked that whatever its brief asks (RISA-5627)", () => {
    const { dir, run, argv } = setup(CLAUDE);
    const TIP = "a".repeat(40);
    const records = join(dir, "records");
    const evidence = join(dir, "land.md");
    writeFileSync(evidence, "May this Codex finding be declined?\n");
    const ask = (answer, more = [], tip = TIP) =>
      run(["--kind", "land", "--topic", "t", "--brief", evidence, "--past-rounds", tip, ...more], {
        ...{ RISA_CONFIG: FIXTURE_CONFIG, RISA_HUB_URL: "", RISA_SKEPTIC_DIR: records },
        FAKE_ANSWER: answer,
      });
    expect(ask("go\nit holds", [], "bbbbbbb").status).toBe(1);
    expect(ask("go\nit holds", ["--model", "opus"]).status).toBe(1);
    expect(ask("go\nit holds\nbut read this").status).toBe(ANSWER_REFUSED_EXIT);
    expect(listRecords(records)).toEqual([]);
    const r = ask("go\nit holds");
    expect(r.status, r.stderr).toBe(0);
    const asked = argv().join("\n");
    expect(asked.indexOf(TIP)).toBeGreaterThan(asked.indexOf("be declined?"));
    expect(listRecords(records)).toMatchObject([
      {
        kind: "land",
        action: "past-rounds",
        reader: "skeptic",
        model: "fable",
        verdict: "go",
        tip: TIP,
        topic: "t",
      },
    ]);
  });

  it("fails on an empty answer or a failed run, naming why and writing no --out", () => {
    const { dir, run } = setup(CODEX);
    const out = join(dir, "answer.md");
    const empty = run(["--out", out], { FAKE_ANSWER: " \n" });
    expect(empty.status).toBe(1);
    expect(empty.stderr).toContain("empty answer");
    const failed = run(["--out", out], { FAKE_EXIT: "3" });
    expect(failed.status).toBe(1);
    expect(failed.stderr).toContain("exit 3");
    expect(failed.stderr).toContain("model overloaded");
    expect(existsSync(out)).toBe(false);
  });

  it("with nothing set, runs work of the default program on the other program's reviewer, at its effort, and says which", () => {
    const { run, argv, after } = setup();
    const r = run();
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout.trim()).toBe("decide: keep");
    expect(argv()[0]).toBe("exec");
    expect(after("-m")).toBe(FIRST.model);
    expect(argv().join(" ")).toContain(FIRST.effort);
    expect(r.stderr).toContain(FIRST.model);
  });

  it("a run the other program fails says its program and model, and starts no other program", () => {
    const { run, argv } = setup();
    const failed = run([], { FAKE_EXIT: "3" });
    expect(failed.status).toBe(1);
    expect(failed.stderr).toContain("Codex");
    expect(failed.stderr).toContain(FIRST.model);
    expect(failed.stderr).toContain("model overloaded");
    // The last program started is still the failed one's: no second try on the default program.
    expect(argv()[0]).toBe("exec");
  });

  it.each(["ask", "land", "plan", "stall", "hard", "code"])(
    "a %s run whose program is out answers from the next reviewer, and says so (RISA-5438)",
    (kind) => {
      const { dir, run, argv, after } = setup();
      const out = join(dir, "answer.md");
      const says = "ERROR: You\u2019ve hit your usage limit. Try again at 9:40 AM.";
      const r = run(["--kind", kind, "--out", out], { FAKE_CODEX_SAYS: says });
      expect(r.status, r.stderr).toBe(0);
      expect(argv()[0]).toBe("-p");
      expect(after("--model")).toBe(SECOND.model);
      expect(readFileSync(out, "utf8")).toBe("decide: keep");
      expect(r.stderr).toContain("hit your usage limit");
      expect(r.stderr).toContain(`--model ${SECOND.model}`);
    },
  );

  it("a program that isn't installed is out; one that then fails on the next reviewer is no answer", () => {
    const { dir, run } = setup();
    rmSync(join(dir, "codex"));
    // Only the stand-ins' folder and the system's: no codex of the machine's own.
    const PATH = `${dir}${delimiter}/usr/bin${delimiter}/bin`;
    const r = run([], { PATH });
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout.trim()).toBe("decide: keep");
    const failed = run([], { PATH, FAKE_EXIT: "3" });
    expect(failed.status).toBe(1);
    expect(failed.stdout).toBe("");
    expect(failed.stderr).toContain("model overloaded");
  });

  it("holds each kind's run to its agent definition: the plan's, the code review's, any other's", () => {
    const { run, after } = setup(CLAUDE);
    for (const [kind, agent] of [
      ["plan", "risa-plan-skeptic"],
      ["code", "risa-code-skeptic"],
      ["stall", "risa-skeptic"],
    ]) {
      const r = run(["--kind", kind]);
      expect(r.status, r.stderr).toBe(0);
      expect(after("--agent")).toBe(agent);
      expect(after("--model")).toBe(SECOND.model);
    }
  });

  it("runs on the model asked for, whatever the author and the machine say", () => {
    const { run, argv, after } = setup(CODEX);
    const r = run(["--kind", "hard", "--model", "fable"]);
    expect(r.status, r.stderr).toBe(0);
    expect(argv()[0]).toBe("-p");
    expect(after("--model")).toBe("fable");
  });

  it("ends a run past its limit with no answer, exit 1", () => {
    const { dir, run } = setup(CLAUDE);
    writeFileSync(join(dir, "claude"), "#!/bin/sh\nsleep 300\n");
    const r = run(["--minutes", "0.01"]);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("no answer in");
  });

  it("refuses an unknown kind, and a run with none, as a usage error", () => {
    for (const kind of [["--kind", "design"], ["--kind"]]) {
      const r = runShort(process.execPath, [SKEPTIC, "run", ...kind, "--brief", "x.md"], {
        encoding: "utf8",
      });
      expect(r.status).not.toBe(0);
      expect(r.stderr).toContain("--kind");
    }
  });

  it.each(PROGRAMS)(
    "gives a skeptic on %s nothing that makes its risa calls act as the session running it",
    (_, agents) => {
      const { run, childEnv } = setup(agents);
      const parent = {
        RISA_SESSION: "prd-demo",
        RISA_SESSION_NAME: "prd-demo",
        RISA_SESSION_PID: "4242",
        RISA_SESSION_ID: "launch-1",
        RISA_JOB_ID: "demo-1",
        RISA_CONTEXT_HOOK: "/t/loops/sessions/context.ts",
      };
      const r = run([], parent);
      expect(r.status, r.stderr).toBe(0);
      const names = Object.keys(childEnv());
      expect(names).toContain("RISA_MACHINE_CONFIG");
      for (const name of Object.keys(parent)) expect(names).not.toContain(name);
      expect(childEnv().RISA_NO_SESSION).toBe("1");
    },
  );

  it.each(PROGRAMS)(
    "gives a skeptic on %s none of the parent's Claude Code session and marks it no session (RISA-3760)",
    (_, agents) => {
      const { run, childEnv } = setup(agents);
      const parent = {
        CLAUDECODE: "1",
        CLAUDE_CODE_SESSION_ID: "parent-session",
        CLAUDE_CODE_MESSAGING_SOCKET: "/t/parent.sock",
        CLAUDE_CODE_MESSAGING_TOKEN: "parent-token",
        CLAUDE_CONFIG_DIR: "/t/claude-personal",
      };
      const r = run([], parent);
      expect(r.status, r.stderr).toBe(0);
      const env = childEnv();
      for (const name of ["CLAUDECODE", "CLAUDE_CODE_SESSION_ID", "CLAUDE_CODE_MESSAGING_SOCKET"])
        expect(env).not.toHaveProperty(name);
      expect(env).not.toHaveProperty("CLAUDE_CODE_MESSAGING_TOKEN");
      expect(env.CLAUDE_CONFIG_DIR).toBe("/t/claude-personal");
      expect(env.RISA_NO_SESSION).toBe("1");
    },
  );
});

describe("runSkeptic told of a program that is out", () => {
  it("waits for the telling no longer than its own time limit, and keeps the answer", async () => {
    const { dir } = setup();
    vi.stubEnv("RISA_CLAUDE_BIN", join(dir, "claude"));
    onTestFinished(() => void vi.unstubAllEnvs());
    /** @type {AbortSignal | undefined} */
    let stop;
    const onOutage = vi.fn((_program, _why, _model, signal) => {
      stop = signal;
      return new Promise(() => {});
    });
    const got = await runSkeptic({
      brief: join(dir, "brief.md"),
      cwd: dir,
      timeLimit: scaledWait(4000),
      launch: () => ({
        ...{ authors: ["claude"], machine: null, permissionMode: "auto", turnLine: ONE_SHOT_TURN_LINE },
        ...{ hook: DEFAULT_HOOK, hookLink: CONTEXT_LINK, onOutage },
        env: childEnv({
          PATH: `${dir}${delimiter}${process.env.PATH}`,
          FAKE_ARGV: join(dir, "argv.json"),
          FAKE_ANSWER: "decide: keep",
          FAKE_CODEX_SAYS: "Error: Not logged in. Run `codex login`.",
        }),
      }),
    });
    expect(got.answer).toBe("decide: keep");
    expect(onOutage).toHaveBeenCalledOnce();
    expect(stop?.aborted).toBe(true);
  });
});

describe("runSkeptic given an agent", () => {
  it("gives claude the agent and its definition, whose tools edit nothing", () => {
    const argv = adapterFor("claude").oneShot({
      ...{ prompt: "Judge.", cwd: "/t", sandbox: "read-only", lastMessage: "/t/last" },
      ...{ agents: skepticAgents(), agent: "risa-code-skeptic" },
      ...{ turnLine: ONE_SHOT_TURN_LINE, permissionMode: "auto", hook: DEFAULT_HOOK, hookLink: CONTEXT_LINK },
    });
    expect(argv[argv.indexOf("--agent") + 1]).toBe("risa-code-skeptic");
    const { tools } = JSON.parse(argv[argv.indexOf("--agents") + 1])["risa-code-skeptic"];
    expect(tools).toEqual(["Read", "Grep", "Glob", "Bash"]);
  });

  it("ends what an answered skeptic left running, its output held open, and keeps the answer", async () => {
    const { dir, run } = setup(CLAUDE);
    const [left, out] = [join(dir, "left"), join(dir, "out.md")];
    writeFileSync(join(dir, "claude"), `#!/bin/sh\nsleep 300 &\necho $! > ${left}\necho "decide: keep"\n`);
    writeFileSync(
      join(dir, "runner.mjs"),
      `import { runSkeptic } from ${JSON.stringify(new URL("./skeptic-run.ts", import.meta.url).href)};
import { reviewerLaunch } from ${JSON.stringify(LAUNCH)};
await runSkeptic({ brief: ${JSON.stringify(join(dir, "brief.md"))}, out: ${JSON.stringify(out)}, cwd: ${JSON.stringify(dir)}, agent: "risa-skeptic", launch: reviewerLaunch });`,
    );
    run.start(join(dir, "runner.mjs"));
    await vi.waitFor(() => expect(existsSync(out)).toBe(true), { timeout: scaledWait(20_000) });
    expect(readFileSync(out, "utf8").trim()).toBe("decide: keep");
    expect(alive(Number(readFileSync(left, "utf8")))).toBe(false);
  });

  it("leaves no skeptic process when the runner is interrupted", async () => {
    const { dir, run } = setup(CLAUDE);
    const pids = join(dir, "pids");
    writeFileSync(
      join(dir, "claude"),
      `#!/bin/sh\nsleep 300 &\necho $$ $! > ${pids}.tmp\nmv ${pids}.tmp ${pids}\nwait\n`,
    );
    writeFileSync(
      join(dir, "runner.mjs"),
      `import { writeFileSync } from "node:fs";
import { runSkeptic } from ${JSON.stringify(new URL("./skeptic-run.ts", import.meta.url).href)};
import { reviewerLaunch } from ${JSON.stringify(LAUNCH)};
writeFileSync(${JSON.stringify(join(dir, "runner.pid"))}, String(process.pid));
await runSkeptic({ brief: ${JSON.stringify(join(dir, "brief.md"))}, cwd: ${JSON.stringify(dir)}, agent: "risa-skeptic", launch: reviewerLaunch });`,
    );
    run.start(join(dir, "runner.mjs"));
    await vi.waitFor(() => expect(existsSync(pids)).toBe(true), { timeout: scaledWait(20_000) });
    const runner = Number(readFileSync(join(dir, "runner.pid"), "utf8"));
    process.kill(runner, "SIGTERM");
    await vi.waitFor(() => expect(alive(runner)).toBe(false), { timeout: scaledWait(20_000) });
    expect(readFileSync(pids, "utf8").trim().split(" ").map(Number).map(alive)).toEqual([false, false]);
  });
});

describe("risa ask with no skeptic's verdict", () => {
  it("still refuses, naming --evidence", () => {
    const dir = testTempDir("skeptic-run-ask-");
    const r = runShort(
      process.execPath,
      [ASK, "ask", "--topic", "demo", "--question", "Keep it?", "--waits", "--session", "s1"],
      { cwd: dir, encoding: "utf8", env: { ...process.env, RISA_ASKS_DIR: dir } },
    );
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("--evidence <file>");
  });
});
