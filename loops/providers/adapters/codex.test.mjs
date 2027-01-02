// The Codex adapter: what it does with no driver answering, and its one-off line. The driver's
// launch and stop are headless-codex.test.mjs's.
import { chmodSync, existsSync, mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { homeFolders } from "../../sessions/agent-cli.ts";
import { standIn } from "../../test-support/stand-in.ts";
import { childEnv } from "../../test-support/test-env.mjs";
import {
  removeTemp,
  runGroup,
  runShort,
  spawnGroup,
  tempDir,
  testTempDir,
} from "../../test-support/test-temp.mjs";
import { adapterFor } from "../door.ts";
import { codexFiles, codexPreface, worktreeGitdir } from "./codex.ts";

const codex = adapterFor("codex");

describe("the words that ask for a Codex start", () => {
  it("are its model alone: it takes nothing else, and no process of its has a remote name", () => {
    const ask = { model: "gpt-5", permissionMode: "auto", only: ["Bash"], remote: "prd-t" };
    expect(codex.startWords(ask)).toEqual(["--model", "gpt-5"]);
    expect(codex.words([...codex.startWords(ask), "the prompt"])).toEqual({
      model: "gpt-5",
      prompt: "the prompt",
      others: [],
    });
    expect(codex.startWords({ remote: "prd-t" })).toEqual([]);
    expect(codex.remoteName("codex --remote-control prd-t")).toBeNull();
  });
});

describe("the Codex adapter's stale sockets (RISA-4148)", () => {
  const driverSpec = (dir, extra = {}) => ({
    log: join(dir, "x.log"),
    state: join(dir, "x.state.json"),
    socket: join(dir, "x.sock"),
    cwd: dir,
    ...extra,
  });

  it("removes a leftover socket before the driver starts", () => {
    const dir = realpathSync(tempDir("runner-sock-"));
    const { socket } = codexFiles(dir, "n", "11111111");
    writeFileSync(socket, "");
    // The driver can't start (its folder is missing): the launch is refused, the socket already gone.
    expect(() =>
      codex.launch({
        name: "n",
        display: "n",
        launchId: "11111111",
        cwd: join(dir, "missing"),
        env: process.env,
        files: dir,
        hooks: { file: null, script: "/hook", link: "/link.sh", stop: [] },
        kept: {},
        prompt: "x",
      }),
    ).toThrow();
    expect(existsSync(socket)).toBe(false);
    removeTemp(dir);
  });

  it("leaves no socket after a stop that signalled a driver with no answer", () => {
    const dir = realpathSync(tempDir("runner-sock-"));
    const spec = driverSpec(dir);
    const specFile = join(dir, "x.codex.spec.json");
    writeFileSync(specFile, JSON.stringify(spec));
    writeFileSync(spec.socket, "");
    const driver = spawnGroup("sleep", ["600"], { stdio: "ignore", limit: 600 });
    const said = codex.stop({ pid: driver.pid, name: "x", files: dir });
    expect(said.ok).toBe(true);
    // Removed because the driver is gone: no `ps` stat, or a zombie not yet reaped.
    const stat = runGroup("ps", ["-o", "stat=", "-p", String(driver.pid)], { encoding: "utf8" });
    expect(stat.stdout.trim().replace(/^Z.*/, "")).toBe("");
    expect(existsSync(spec.socket)).toBe(false);
    removeTemp(dir);
  });

  it("stops a driver whose group holds only its unreaped zombie (RISA-4264)", () => {
    const dir = realpathSync(tempDir("runner-sock-"));
    const spec = driverSpec(dir);
    const specFile = join(dir, "x.codex.spec.json");
    writeFileSync(specFile, JSON.stringify(spec));
    writeFileSync(spec.socket, "");
    // The race under load made certain: the driver dies before the group's signal, unreaped (this
    // test holds the event loop), and macOS refuses a signal to a zombie-only group with EPERM.
    const driver = spawnGroup("sleep", ["600"], { stdio: "ignore", limit: 600 });
    process.kill(driver.pid, "SIGKILL");
    const stat = () =>
      runGroup("ps", ["-o", "stat=", "-p", String(driver.pid)], { encoding: "utf8" }).stdout.trim();
    const until = Date.now() + 10_000;
    while (!stat().startsWith("Z") && Date.now() < until)
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
    const said = codex.stop({ pid: driver.pid, name: "x", files: dir });
    expect(said).toMatchObject({ ok: true });
    expect(existsSync(spec.socket)).toBe(false);
    removeTemp(dir);
  });

  it("leaves the socket to a driver still running after the signal", () => {
    const dir = realpathSync(tempDir("runner-sock-"));
    const spec = driverSpec(dir);
    const specFile = join(dir, "x.codex.spec.json");
    writeFileSync(specFile, JSON.stringify(spec));
    writeFileSync(spec.socket, "");
    // A driver that ignores SIGTERM outlives the stop's wait: its socket isn't the stop's to remove.
    const ready = join(dir, "ready");
    const driver = spawnGroup("bash", ["-c", `trap '' TERM; : > ${ready}; exec sleep 600`], {
      stdio: "ignore",
      limit: 600,
    });
    // The trap set before the stop signals it.
    const until = Date.now() + 10_000;
    while (!existsSync(ready) && Date.now() < until)
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
    const said = codex.stop({ pid: driver.pid, name: "x", files: dir });
    // No stop, and said: its caller would record the session ended (RISA-4744).
    expect(said).toMatchObject({
      ok: false,
      said: expect.stringContaining(`pid ${driver.pid}: it still runs`),
    });
    expect(existsSync(spec.socket)).toBe(true);
    driver.stopGroup();
    removeTemp(dir);
  });
});

describe("the Codex adapter's state (RISA-4091)", () => {
  it("reads a running driver live and a zombie one gone", () => {
    const sleeperPid = standIn().pid;
    expect(codex.state({ cli: "codex", pid: sleeperPid })).toEqual({ state: "live", pid: sleeperPid });
    // Killed and left unreaped (this test holds the event loop): a zombie, which ps still lists.
    const driver = spawnGroup("sleep", ["600"], { stdio: "ignore", limit: 600 });
    process.kill(driver.pid, "SIGKILL");
    const stat = () =>
      runGroup("ps", ["-o", "stat=", "-p", String(driver.pid)], { encoding: "utf8" }).stdout.trim();
    const until = Date.now() + 10_000;
    while (!stat().startsWith("Z") && Date.now() < until)
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
    expect(stat()).toMatch(/^Z/);
    expect(codex.state({ cli: "codex", pid: driver.pid })).toEqual({ state: "gone" });
  });
});

describe("codex.resume on a logged-out Codex home (RISA-4269)", () => {
  it("is refused by the saved spec's home, not the caller's", () => {
    const dir = testTempDir("codex-resume-login-");
    const home = join(dir, "out");
    writeFileSync(
      join(dir, "codex"),
      `#!/bin/sh\n[ "$CODEX_HOME" = "${home}" ] && echo "Not logged in" && exit 1\necho "Logged in"\n`,
    );
    chmodSync(join(dir, "codex"), 0o755);
    const specFile = join(dir, "prd-dawn.codex.spec.json");
    const env = childEnv({ PATH: `${dir}:${process.env.PATH}`, CODEX_HOME: home, RISA_LOGIN_CHECK: "" });
    writeFileSync(specFile, JSON.stringify({ env }));
    expect(() => codex.resume({ name: "prd-dawn", files: dir, sessionId: "t-1" }, "go on")).toThrow(
      `CODEX_HOME=${home} codex login`,
    );
  });
});

/** A one-off run's fields that no case here is about. */
const ONE = {
  prompt: "Do it.",
  cwd: "/work",
  model: "gpt-test",
  turnLine: "- Your run ends with your turn.",
  permissionMode: "auto",
  hook: "/hook.ts",
  hookLink: "/link.sh",
};

describe("the preface", () => {
  it("has a run use Codex's own helper agents, and wait for them (RISA-6373)", () => {
    expect(codexPreface("")).toMatch(/`spawn_agent`.*`wait_agent`/);
  });

  it("has an interactive session ask in its reply, and any other through risa ask (RISA-5728)", () => {
    const [marked, plain] = [codexPreface("", true), codexPreface("")];
    expect(marked).toMatch(/in plain text, by `risa:asking`/);
    expect(marked).not.toContain("risa ask");
    expect(plain).toContain("risa ask");
    expect(plain).not.toMatch(/end of your reply/);
  });
});

describe("a one-off run", () => {
  const env = { HOME: "/home/test" };
  let last;
  const run = (extra) => {
    last = join(testTempDir("agent-cli-out-"), "last");
    return codex.oneShot({ ...ONE, lastMessage: last, homeFolders: homeFolders(env), ...extra });
  };

  it("builds a Codex line, adding network and Risa's home folders only for workspace-write", () => {
    const readOnly = run({ sandbox: "read-only", writable: ["/main/.loops"] });
    expect(readOnly.slice(0, 2)).toEqual(["codex", "exec"]);
    expect(readOnly[readOnly.indexOf("-m") + 1]).toBe("gpt-test");
    expect(readOnly[readOnly.indexOf("--sandbox") + 1]).toBe("read-only");
    expect(readOnly[readOnly.indexOf("--output-last-message") + 1]).toBe(last);
    expect(readOnly).not.toContain("--add-dir");
    expect(readOnly).not.toContain("sandbox_workspace_write.network_access=true");
    expect(readOnly.at(-1).startsWith(codexPreface(ONE.turnLine))).toBe(true);
    expect(readOnly.at(-1).endsWith("Do it.")).toBe(true);

    const write = run({ sandbox: "workspace-write", writable: ["/main/.loops/.lander"] });
    expect(write[write.indexOf("-c") + 1]).toBe("sandbox_workspace_write.network_access=true");
    const added = write.filter((_, i) => write[i - 1] === "--add-dir");
    expect(added).toEqual([
      join("/home/test", ".risa", "outbox"),
      join("/home/test", ".risa", "inbox-store"),
      join("/home/test", ".risa", "workers"),
      join("/home/test", ".risa", "leases"),
      "/main/.loops/.lander",
    ]);
    // Never the home itself nor anything holding the installed releases.
    const releases = join("/home/test", ".risa", "releases");
    for (const dir of added) {
      expect(dir === releases || releases.startsWith(`${dir}/`)).toBe(false);
      expect(join("/home/test", ".risa").startsWith(dir)).toBe(false);
    }
  });

  it("gives a Codex run medium effort, or the one given", () => {
    const efforts = (/** @type {string | undefined} */ effort) => {
      const argv = run({ effort, sandbox: "read-only" });
      return argv.filter((a, i) => argv[i - 1] === "-c" && a.startsWith("model_reasoning_effort="));
    };
    expect(efforts(undefined)).toEqual(["model_reasoning_effort=medium"]);
    expect(efforts("high")).toEqual(["model_reasoning_effort=high"]);
  });
});

describe("worktreeGitdir", () => {
  it("finds a worktree's own git folder from anywhere in it, and none in a main checkout", () => {
    const root = testTempDir("agent-cli-gitdir-");
    const main = join(root, "main");
    const tree = join(main, ".loops", "crust-1");
    const git = (/** @type {string[]} */ ...args) =>
      expect(runShort("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args]).status).toBe(
        0,
      );
    git("init", "-q", "-b", "main", main);
    git("-C", main, "commit", "-q", "--allow-empty", "-m", "start");
    git("-C", main, "worktree", "add", "-q", "--detach", tree);
    mkdirSync(join(tree, "sub", "dir"), { recursive: true });
    const gitdir = realpathSync(join(main, ".git", "worktrees", "crust-1"));
    expect(realpathSync(worktreeGitdir(tree))).toBe(gitdir);
    expect(realpathSync(worktreeGitdir(join(tree, "sub", "dir")))).toBe(gitdir);
    // Git itself reads that folder as the worktree's.
    const r = runShort("git", ["-C", tree, "rev-parse", "--absolute-git-dir"], { encoding: "utf8" });
    expect(realpathSync(r.stdout.trim())).toBe(gitdir);
    expect(worktreeGitdir(main)).toBeNull();
    expect(worktreeGitdir(root)).toBeNull();
    // A workspace-write run in the worktree may write its gitdir only when given the main `.git` (a planner's job:
    // plans save's base and rm, RISA-4373, RISA-4378); a run given only other folders (a review's) never.
    const addedFor = (writable) => {
      const argv = codex.oneShot({
        ...ONE,
        cwd: tree,
        sandbox: "workspace-write",
        lastMessage: join(root, "last"),
        writable,
        homeFolders: homeFolders({ HOME: "/home/test" }),
      });
      return argv.filter((_, i) => argv[i - 1] === "--add-dir");
    };
    const planner = addedFor([join(main, ".loops"), join(main, ".git")]);
    expect(realpathSync(planner.at(-1))).toBe(gitdir);
    const reviewer = addedFor([join(main, ".loops", ".lander")]);
    expect(reviewer.filter((d) => existsSync(d)).map((d) => realpathSync(d))).not.toContain(gitdir);
  });
});
