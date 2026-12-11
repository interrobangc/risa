// RISA-3335: `risa rm` removed a topic's worktree and left the dev server `risa serve`
// started listening on its port, and `risa serve <topic> --stop` then refused for want of
// the worktree, so the orphan held the port. On a throwaway sample repo whose serve hook,
// like a project's, refuses a name with no worktree and whose --stop has lost track of its
// server: only Risa's own record can stop it.
// Tests ./rm.sh, ../shared/lib.sh (serve_stack) through the front door.
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { connect, createServer } from "node:net";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { SAMPLE_CONFIG, makeRepo } from "../sample-project/repo.mjs";
import { BASE, scaledWait } from "../test-support/test-limits.mjs";
import { alive, removeTemp, runGroup, spawnGroup, tempDir } from "../test-support/test-temp.mjs";

vi.setConfig({ testTimeout: scaledWait(BASE.testTimeout), hookTimeout: scaledWait(BASE.hookTimeout) });

const {
  RISA_CONFIG: _c,
  RISA_CONFIG_FOUND: _f,
  RISA_MAIN: _m,
  RISA_JOBS_DIR: _d,
  RISA_JOB_ID: _i,
  ...inherited
} = process.env;

// status: the worktree's web_port. serve: a listener on it, its pid in $SERVE_PID; --stop
// stops nothing (its own record lost); a name with no worktree refused.
const HOOK = `#!/usr/bin/env bash
kind=$1; shift
case $kind in
  status) echo "web_port=$SERVE_PORT" ;;
  serve)
    [[ -d $SERVE_MAIN/.loops/$1 ]] || { echo "serve: no worktree at $SERVE_MAIN/.loops/$1" >&2; exit 1; }
    [[ \${2:-} == --stop ]] && exit 0
    nohup node -e "require('net').createServer().listen($SERVE_PORT, '127.0.0.1')" > /dev/null 2>&1 < /dev/null &
    echo $! > "$SERVE_PID"
    for _ in $(seq 1 100); do (exec 3<> "/dev/tcp/127.0.0.1/$SERVE_PORT") 2> /dev/null && exit 0; sleep 0.1; done
    exit 1 ;;
esac
`;

/** A port free now. */
const freePort = () =>
  new Promise((resolve) => {
    const s = createServer().listen(0, "127.0.0.1", () => {
      const { port } = /** @type {import("node:net").AddressInfo} */ (s.address());
      s.close(() => resolve(port));
    });
  });

let tmp, main, env;
beforeAll(() => {
  tmp = realpathSync(tempDir("rm-serve-"));
  main = join(tmp, "repo");
  const config = JSON.parse(readFileSync(SAMPLE_CONFIG, "utf8"));
  config.hooks = { stackStatus: "bash tools/hook.sh status", serve: "bash tools/hook.sh serve" };
  const configFile = join(tmp, "risa.json");
  writeFileSync(configFile, JSON.stringify(config));
  makeRepo(main, { config: configFile, files: { "tools/hook.sh": HOOK } });
  mkdirSync(join(main, ".loops"));
  runGroup("git", ["-C", main, "branch", "topic/t"]);
  env = { ...inherited, RISA_MACHINE_CONFIG: "", SERVE_MAIN: main, SERVE_PID: join(tmp, "pid") };
}, scaledWait(60_000));
afterAll(() => removeTemp(tmp));

const risa = (/** @type {string[]} */ args, /** @type {Record<string, string>} */ extra, hold = false) =>
  runGroup(process.execPath, [join(main, "loops/commands/cli.ts"), ...args], {
    cwd: main,
    env: { ...env, ...extra },
    encoding: "utf8",
    hold,
  });

/** A slice worktree NAME with its server started by `risa serve`: the server's pid. */
const served = async (/** @type {string} */ name) => {
  runGroup("git", [
    "-C",
    main,
    "worktree",
    "add",
    "-q",
    "-b",
    `part/t/${name}`,
    join(main, ".loops", name),
    "topic/t",
  ]);
  const port = String(await freePort());
  const r = risa(["serve", name], { SERVE_PORT: port }, true);
  expect(r.status, r.stderr).toBe(0);
  return { pid: Number(readFileSync(env.SERVE_PID, "utf8")), port, stopGroup: r.stopGroup };
};

/** Whether something accepts connections on PORT at 127.0.0.1. */
const accepts = (/** @type {number} */ port) =>
  new Promise((resolve) => {
    const c = connect(port, "127.0.0.1", () => {
      c.end();
      resolve(true);
    }).on("error", () => resolve(false));
  });

/** A node listener on a free port, its cwd CWD, started outside serve: its pid and port. */
const listener = async (/** @type {string} */ cwd) => {
  const port = await freePort();
  const child = spawnGroup(
    process.execPath,
    ["-e", `require("net").createServer().listen(${port}, "127.0.0.1")`],
    {
      cwd,
      stdio: "ignore",
    },
  );
  for (let i = 0; i < 100 && !(await accepts(port)); i++) await new Promise((r) => setTimeout(r, 100));
  return { pid: /** @type {number} */ (child.pid), port };
};

describe("a served worktree's removal", () => {
  it("rm stops a listener in the worktree that no serve record names, and leaves one outside it", async () => {
    runGroup("git", [
      "-C",
      main,
      "worktree",
      "add",
      "-q",
      "-b",
      "part/t/t-3",
      join(main, ".loops", "t-3"),
      "topic/t",
    ]);
    const inside = await listener(join(main, ".loops", "t-3"));
    const outside = await listener(tmp);
    expect((await accepts(inside.port)) && (await accepts(outside.port))).toBe(true);
    const r = risa(["rm", "t-3"], { SERVE_PORT: String(inside.port) });
    expect(r.status, r.stderr).toBe(0);
    // Its pid lingers as this process's unreaped child: the port says it stopped.
    expect(await accepts(inside.port)).toBe(false);
    expect(r.stdout).toContain(`pid ${inside.pid}, port ${inside.port}`);
    expect(alive(outside.pid) && (await accepts(outside.port))).toBe(true);
  });

  it("rm stops the dev server serve recorded, and the removal succeeds", async () => {
    const s = await served("t-1");
    try {
      expect(alive(s.pid)).toBe(true);
      const r = risa(["rm", "t-1"], { SERVE_PORT: s.port });
      expect(r.status, r.stderr).toBe(0);
      expect(alive(s.pid)).toBe(false);
      expect(runGroup("git", ["-C", main, "worktree", "list"], { encoding: "utf8" }).stdout).not.toContain(
        "t-1",
      );
    } finally {
      s.stopGroup();
    }
  });

  it("serve --stop with the worktree gone stops the recorded server; with nothing recorded it says so", async () => {
    const s = await served("t-2");
    try {
      runGroup("git", ["-C", main, "worktree", "remove", "--force", join(main, ".loops", "t-2")]);
      const r = risa(["serve", "t-2", "--stop"], { SERVE_PORT: s.port });
      expect(r.status, r.stderr).toBe(0);
      expect(alive(s.pid)).toBe(false);
      const again = risa(["serve", "t-2", "--stop"], { SERVE_PORT: s.port });
      expect(again.status, again.stderr).toBe(0);
      expect(again.stdout).toMatch(/No dev server recorded for t-2/);
    } finally {
      s.stopGroup();
    }
  });
});
