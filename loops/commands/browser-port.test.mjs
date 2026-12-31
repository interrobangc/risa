// RISA-1337: `browser <check>` in a .loops worktree with a stack never runs its
// checks against a server serve didn't start for it. A stub server (a Node
// listener this test starts, not through serve) holds the worktree's port: the
// gate stops, naming it, and the runner is never called. With the port free it
// runs as before; a listener serve's log shows it started for the check build is
// kept. On the sample project, whose stack and serve hooks are the stub's (only
// files, no real server).
// Tests ./browser.sh
import { execFileSync, spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { stubHookConfig } from "../test-support/config-fixture.mjs";
import { makeRepo, SAMPLE_CONFIG } from "../sample-project/repo.mjs";
import { removeTemp, runGroup, tempDir, testTempDir } from "../test-support/test-temp.mjs";
import { lineWith } from "../test-support/line-with.ts";

const MANIFEST = `# check cap never-exits e2e
specpass   30  no   yes
`;
const SPEC = `console.log("PASS core (1ms)");\nconsole.log("1/1 passed");\n`;

let root, repo, wt, env, browser;

beforeAll(() => {
  root = realpathSync(tempDir("browser-port-"));
  repo = join(root, "repo");
  makeRepo(repo, {
    files: {
      "tools/checks": MANIFEST,
      "tools/browser-checks/specpass.mjs": SPEC,
      ".nvmrc": `${process.versions.node.split(".")[0]}\n`,
    },
  });
  browser = join(repo, "loops/commands/browser.sh");
  wt = join(repo, ".loops", "port-1");
  execFileSync("git", ["-C", repo, "worktree", "add", "-q", "-b", "slice/port/1", wt]);
  // In the repo (ignored, under .loops), since the stub finds the worktrees from its config's folder.
  const cfgDir = join(repo, ".loops", "port-config");
  mkdirSync(cfgDir);
  const { RISA_CONFIG: _c, RISA_CONFIG_FOUND: _f, RISA_MAIN: _m, ...rest } = process.env;
  env = {
    ...rest,
    PATH: `${dirname(process.execPath)}:${process.env.PATH}`,
    RISA_CONFIG: stubHookConfig(cfgDir, { base: SAMPLE_CONFIG }),
    RISA_MACHINE_CONFIG: "",
    RISA_BROWSER_LEASES: join(root, "leases"),
    RISA_BROWSER_FLAKES: join(root, "flakes.log"),
    RISA_RUN_LOG: join(root, "run-log.jsonl"),
    RISA_BROWSER_PAUSE: "0",
    RISA_BROWSER_BUSY: "100000",
    RISA_LOAD_GATE: "off",
    SAMPLE_STACK_STATE: join(root, "stack"),
  };
});
afterAll(() => removeTemp(root));

/** The worktree's stack, its web port PORT. */
const stackOn = (port) =>
  writeFileSync(
    join(wt, ".sample-stack"),
    `slot=1\nproject=sample-loop1\nweb_port=${port}\nurl=http://localhost:${port}\n`,
  );

/**
 * A stub server holding a port of its own, in a group the caller ends: { pid, port, stop, began }; began: from when
 * to when it started, in seconds.
 * It waits SETTLE seconds after it starts, so no serve call after it can count it as its
 * own (a process's start is known to within a second; lib.sh's served_by).
 */
const holdPort = (settle = 2.1) => {
  const dir = join(root, `holder-${settle}`);
  mkdirSync(dir);
  const pidFile = join(dir, "pid");
  const src = `require("node:net").createServer().listen(0, "127.0.0.1", function () {
    require("node:fs").writeFileSync(${JSON.stringify(pidFile)}, process.pid + " " + this.address().port);
  });`;
  const before = Math.floor(Date.now() / 1000);
  const r = runGroup(
    "bash",
    [
      "-c",
      `node -e '${src}' </dev/null >/dev/null 2>&1 & until [[ -s "$1" ]]; do sleep 0.05; done; sleep "$2"`,
      "x",
      pidFile,
      String(settle),
    ],
    { hold: true, limit: 300 },
  );
  expect(r.status).toBe(0);
  const [pid, port] = readFileSync(pidFile, "utf8").split(" ").map(Number);
  return { pid, port, stop: r.stopGroup, began: [before, Math.ceil(Date.now() / 1000)] };
};

/** commands/browser.sh ARGS in the worktree: { out, status, ran } (ran: the runner's calls). */
const run = async (args, extra = {}) => {
  const log = join(root, "runner.log");
  rmSync(log, { force: true });
  const child = spawn("bash", [browser, ...args], {
    cwd: wt,
    env: { ...env, SAMPLE_BROWSER_LOG: log, ...extra },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let out = "";
  child.stdout.setEncoding("utf8").on("data", (d) => (out += d));
  child.stderr.setEncoding("utf8").on("data", (d) => (out += d));
  const status = await new Promise((resolve) =>
    child.once("close", (code, signal) => resolve(code ?? signal)),
  );
  return { out, status, ran: existsSync(log) ? readFileSync(log, "utf8") : "" };
};

/** The worktree's serve log (lib.sh's served_file). */
const servedFile = () =>
  join(
    execFileSync("git", ["-C", wt, "rev-parse", "--absolute-git-dir"], { encoding: "utf8" }).trim(),
    "sample-served",
  );

const SLOW = { timeout: 90_000 };

describe("browser and the port's holder (RISA-1337)", SLOW, () => {
  /** The one server of the three cases that meet one: it only listens. @type {ReturnType<typeof holdPort>} */
  let holder;
  beforeAll(() => {
    holder = holdPort();
  });
  afterAll(() => holder?.stop());

  it("refuses a server serve didn't start, naming it, and runs no check", async () => {
    stackOn(holder.port);
    const { out, status, ran } = await run(["specpass"]);
    expect(status, out).not.toBe(0);
    expect(out).toMatch(
      new RegExp(`Port ${holder.port} is held by pid ${holder.pid} \\(node .*\\), not the built server`),
    );
    expect(out).toMatch(/serve port-1 --stop, or \S+ browser --dev/);
    expect(ran).toBe("");
    // --dev refuses it too, its fix only the stop.
    const dev = await run(["specpass", "--dev"]);
    expect(dev.status, dev.out).not.toBe(0);
    expect(dev.out).toMatch(/not the dev server .*serve port-1 --stop$/m);
    expect(dev.ran).toBe("");
  });

  it("refuses a listener it can't name (no lsof or ss answers)", async () => {
    const bin = testTempDir("browser-port-bin-");
    for (const tool of ["lsof", "ss"]) {
      writeFileSync(join(bin, tool), "#!/bin/sh\nexit 1\n");
      chmodSync(join(bin, tool), 0o755);
    }
    stackOn(holder.port);
    const { out, status, ran } = await run(["specpass"], { PATH: `${bin}:${env.PATH}` });
    expect(status, out).not.toBe(0);
    expect(out).toEqual(lineWith(`Port ${holder.port} `, "can't name"));
    expect(ran).toBe("");
  });

  it("runs as before with the port free", async () => {
    const free = holdPort(0);
    free.stop();
    stackOn(free.port);
    const { out, status, ran } = await run(["specpass"]);
    expect(status, out).toBe(0);
    expect(out).toMatch(/■ specpass\.mjs: pass/);
    expect(ran).toBe("run specpass\n");
  });

  it("keeps a server that started during a serve call for its kind", async () => {
    try {
      stackOn(holder.port);
      writeFileSync(servedFile(), `dev ${holder.began.join(" ")}\n`);
      // Started in a dev call: refused for the check build, kept for --dev.
      expect((await run(["specpass"])).ran).toBe("");
      const dev = await run(["specpass", "--dev"]);
      expect(dev.status, dev.out).toBe(0);
      expect(dev.ran).toBe("run specpass\n");
    } finally {
      rmSync(servedFile(), { force: true });
    }
  });
});
