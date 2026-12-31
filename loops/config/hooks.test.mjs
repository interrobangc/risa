// hooks.ts, the project's hooks from Node, on configs written to a throwaway
// folder (RISA_CONFIG): an unset hook, where a hook runs and what it's given,
// and reading its facts; and that a project with no stackEngine or testDb hook
// has nothing for recover to start.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { FIXTURE_CONFIG } from "../test-support/config-fixture.mjs";
import { fact, factList, runHook, startHook } from "./hooks.ts";
import { collectFacts } from "../commands/inventory-facts.ts";
import { inventory } from "../build/inventory.ts";
import { scaledWait } from "../test-support/test-limits.mjs";
import { makeRepo, SAMPLE_CONFIG } from "../sample-project/repo.mjs";
import { alive, removeTemp, runGroup, spawnGroup, tempDir } from "../test-support/test-temp.mjs";

const HERE = new URL(".", import.meta.url).pathname;

let root;
/** Waits for MET, failing past a bound. */
const until = async (met) => {
  for (const end = Date.now() + scaledWait(15_000); !met();) {
    if (Date.now() > end) throw new Error(`never so: ${met}`);
    await new Promise((r) => setTimeout(r, 20));
  }
};
/** A config like this repo's, with these hooks only; its path as RISA_CONFIG. */
const withHooks = (name, hooks) => {
  const raw = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));
  raw.hooks = hooks;
  const file = join(root, `${name}.json`);
  writeFileSync(file, JSON.stringify(raw));
  return { ...process.env, RISA_CONFIG: file };
};

beforeAll(() => {
  root = realpathSync(tempDir("hooks-test-"));
});
afterAll(() => removeTemp(root));

describe("startHook's limit", () => {
  it("answers only once the whole group is gone, a child deaf to TERM and silent on the pipes too", async () => {
    const pid = join(root, "deaf.pid");
    const deaf = `bash -c 'trap "" TERM; echo $$ > ${pid}; while [ -d ${root} ]; do sleep 0.2; done' >/dev/null 2>&1 & wait`;
    const script = join(root, "deaf.sh");
    writeFileSync(script, deaf);
    const env = withHooks("deaf", { landCheck: `bash ${script}` });
    const r = await startHook("landCheck", [], { env, limitMs: scaledWait(1500) });
    expect(r).toMatchObject({ status: 124, ok: false, timedOut: true });
    expect(alive(Number(readFileSync(pid, "utf8")))).toBe(false);
  });
});

describe("a hook with a limit, and the process that started it", () => {
  /** HOOK started by a process of its own, which does THEN once it has the answer. */
  const started = (name, hook, then = "") => {
    const { RISA_CONFIG } = withHooks(name, { landed: hook });
    const code = `const { startHook } = await import(${JSON.stringify(join(HERE, "hooks.ts"))});
const r = await startHook("landed", [], { limitMs: ${scaledWait(60_000)} });
console.log(JSON.stringify(r));${then}`;
    return spawnGroup(process.execPath, ["--input-type=module", "-e", code], {
      env: { ...process.env, RISA_CONFIG },
      stdio: ["ignore", "pipe", "inherit"],
    });
  };
  const pidIn = async (file) => {
    await until(() => existsSync(file) && readFileSync(file, "utf8").trim());
    return Number(readFileSync(file, "utf8"));
  };

  it.each(["SIGTERM", "SIGKILL"])(
    "is ended with it, one deaf to TERM too, on a %s (RISA-6266)",
    async (signal) => {
      const file = join(root, `${signal}.pid`);
      const script = join(root, `${signal}.sh`);
      writeFileSync(script, `trap "" TERM; echo $$ > ${file}; while [ -d ${root} ]; do sleep 0.2; done`);
      const child = started(signal, `bash ${script}`);
      const pid = await pidIn(file);
      process.kill(child.pid, signal);
      await until(() => !alive(pid));
    },
  );

  it("leaves what a hook that is over left running", async () => {
    const file = join(root, "left.pid");
    const script = join(root, "left.sh");
    writeFileSync(script, `sleep 30 >/dev/null 2>&1 & echo $! > ${file}; echo well`);
    const child = started("left", `wait; bash ${script}`);
    let said = "";
    child.stdout.on("data", (d) => (said += d));
    await new Promise((r) => child.on("close", r));
    expect(JSON.parse(said)).toMatchObject({ ok: true, out: "well" });
    const pid = await pidIn(file);
    // Longer than the watcher's TERM would take.
    await new Promise((r) => setTimeout(r, 500));
    expect(alive(pid)).toBe(true);
    process.kill(pid, "SIGKILL");
  });
});

describe("runHook", () => {
  it("gives 127, and says why, for a hook the config doesn't set", () => {
    const r = runHook("stackReady", ["x"], { env: withHooks("none", {}) });
    expect(r).toEqual({ status: 127, ok: false, out: "", err: "no hooks.stackReady in the config" });
  });

  it("runs from the config's folder when that is no checkout, its args after the command, and passes env on", () => {
    const env = {
      ...withHooks("echo", {
        stackStatus: 'printf "%s\\n" "top=$PWD" "mark=$HOOK_MARK"; printf "arg=%s\\n"',
      }),
    };
    env.HOOK_MARK = "m1";
    const r = runHook("stackStatus", ["a b", "c"], { env });
    expect(r.ok).toBe(true);
    expect(fact("top", r.out)).toBe(root);
    expect(fact("mark", r.out)).toBe("m1");
    expect(factList("arg", r.out)).toEqual(["a b", "c"]);
  });

  it("passes a hook's stderr on to its caller's own when asked, keeping none of it", () => {
    const config = withHooks("loud", { stackStatus: "echo said >&2; echo slot=3; exit 4" }).RISA_CONFIG;
    const code = `const { runHook } = await import(${JSON.stringify(join(HERE, "hooks.ts"))});
console.log(JSON.stringify(runHook("stackStatus", [], { stderr: "inherit" })));`;
    const r = runGroup(process.execPath, ["--input-type=module", "-e", code], {
      encoding: "utf8",
      env: { ...process.env, RISA_CONFIG: config },
    });
    expect(r.stderr).toBe("said\n");
    expect(JSON.parse(r.stdout)).toEqual({ status: 4, ok: false, out: "slot=3", err: "" });
  });

  // B-846: the tool lives outside the project, so a stack hook runs from the top of
  // the project's main checkout (of the repo its config is in), never the tool's,
  // and never a worktree's, even when the config is the worktree's own (RISA-972).
  it("runs from the top of the main checkout the config is in, from Node and from lib.sh's stack_hook", () => {
    const project = join(root, "project");
    mkdirSync(join(project, "tools"), { recursive: true });
    execFileSync("git", ["init", "-q", project]);
    const raw = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));
    raw.hooks = { stackStatus: 'echo "top=$PWD"' };
    // A config below the top: the hook still runs from the top.
    writeFileSync(join(project, "tools/risa.json"), JSON.stringify(raw));
    const env = { ...process.env, RISA_CONFIG: join(project, "tools/risa.json"), RISA_MACHINE_CONFIG: "" };
    expect(fact("top", runHook("stackStatus", [], { env }).out)).toBe(project);
    const sh = execFileSync(
      "bash",
      ["-c", `source "${join(HERE, "..", "shared/lib.sh")}" && stack_hook stackStatus`],
      {
        cwd: root,
        encoding: "utf8",
        env,
      },
    );
    expect(fact("top", sh.trim())).toBe(project);

    // A worktree of the project with its own config: stack hooks still run from
    // the main checkout; run_hook (a non-stack hook) from the worktree's top.
    const git = (/** @type {string[]} */ ...a) =>
      execFileSync("git", ["-C", project, ...a], { stdio: "ignore" });
    git(
      "-c",
      "user.name=T",
      "-c",
      "user.email=t@example.test",
      "commit",
      "-q",
      "--allow-empty",
      "--no-verify",
      "-m",
      "init",
    );
    const wt = join(root, "project-wt");
    git("worktree", "add", "-q", "-b", "wt", wt);
    raw.hooks = { stackStatus: 'echo "top=$PWD"', checkAreas: 'echo "top=$PWD"' };
    writeFileSync(join(wt, "risa.json"), JSON.stringify(raw));
    const wtEnv = { ...env, RISA_CONFIG: join(wt, "risa.json") };
    expect(fact("top", runHook("stackStatus", [], { env: wtEnv }).out)).toBe(project);
    const both = execFileSync(
      "bash",
      [
        "-c",
        `source "${join(HERE, "..", "shared/lib.sh")}" && stack_hook stackStatus && run_hook checkAreas`,
      ],
      { cwd: wt, encoding: "utf8", env: wtEnv },
    );
    expect(factList("top", both.trim())).toEqual([project, wt]);
  });

  // Under set -euo pipefail, git's failure in no checkout must still fall back.
  it("runs a stack hook from the config's folder when that is no checkout, under set -euo pipefail", () => {
    const env = withHooks("strict", { stackStatus: 'echo "top=$PWD"' });
    const sh = execFileSync(
      "bash",
      ["-c", `set -euo pipefail; source "${join(HERE, "..", "shared/lib.sh")}"; stack_hook stackStatus`],
      { cwd: root, encoding: "utf8", env },
    );
    expect(fact("top", sh.trim())).toBe(root);
  });

  it("gives a failing hook's exit status and its stderr", () => {
    const r = runHook("stackReady", [], {
      env: withHooks("fail", { stackReady: "echo half=1; echo boom >&2; exit 3" }),
    });
    expect(r).toEqual({ status: 3, ok: false, out: "half=1", err: "boom" });
  });
});

// RISA-1582: the testDb hook runs from the main checkout, so `risa test-db use`
// (or create) with no name names the .loops worktree it runs in.
describe("risa test-db", () => {
  it("names the worktree it runs in for use with no name, the given name as given, none from main", () => {
    const raw = JSON.parse(readFileSync(SAMPLE_CONFIG, "utf8"));
    raw.hooks = { ...raw.hooks, testDb: 'printf "arg=%s\\n" hook' };
    const config = join(root, "testdb-config.json");
    writeFileSync(config, JSON.stringify(raw));
    const main = join(root, "testdb-main");
    makeRepo(main, { config });
    const added = runGroup(
      "git",
      ["-C", main, "worktree", "add", "-q", "-b", "part/x/1", join(main, ".loops/x-1")],
      {
        encoding: "utf8",
      },
    );
    expect(added.status, String(added.stderr)).toBe(0);
    const env = { ...process.env };
    delete env.RISA_CONFIG;
    const args = (/** @type {string} */ cwd, /** @type {string[]} */ ...a) => {
      const r = runGroup(process.execPath, [join(main, "loops/commands/cli.ts"), "test-db", ...a], {
        cwd,
        encoding: "utf8",
        env,
      });
      expect(r.status, String(r.stderr)).toBe(0);
      return factList("arg", String(r.stdout)).slice(1);
    };
    const wt = join(main, ".loops/x-1");
    expect(args(wt, "use")).toEqual(["use", "x-1"]);
    expect(args(wt, "create")).toEqual(["create", "x-1"]);
    expect(args(wt, "use", "other")).toEqual(["use", "other"]);
    expect(args(wt, "status")).toEqual(["status"]);
    expect(args(main, "use")).toEqual(["use"]);
  });
});

describe("fact and factList", () => {
  const out = "volume=a 1 x\nproject=p1\nvolume=b 2 y\nproject=p2\nempty=\nsummary=a=b";
  it("fact takes a key's last value, and nothing for none", () => {
    expect(fact("project", out)).toBe("p2");
    expect(fact("summary", out)).toBe("a=b");
    expect(fact("empty", out)).toBe("");
    expect(fact("missing", out)).toBe("");
    expect(fact("proj", out)).toBe("");
  });
  it("factList takes every value of a repeated key, in order", () => {
    expect(factList("volume", out)).toEqual(["a 1 x", "b 2 y"]);
    expect(factList("missing", out)).toEqual([]);
  });
});

describe("a project with no stack hooks", () => {
  it("has no engine to start and no test database to bring up", () => {
    const main = join(root, "main");
    mkdirSync(join(main, ".loops"), { recursive: true });
    const env = withHooks("stackless", {});
    const facts = collectFacts({ main, env });
    expect(facts.docker).toEqual({ running: true });
    expect(facts.testDb).toEqual({ running: true, installed: true });
    const steps = inventory(facts).actions.map((a) => a.step);
    expect(steps).not.toContain("docker start");
    expect(steps).not.toContain("test-db up");
  });
});
