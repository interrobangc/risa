// Which processes are an agent program's, on made-up process tables, and the background job a
// shell runs in, by the door's command.
import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { childEnv } from "../test-support/test-env.mjs";
import { runGroup, testTempDir } from "../test-support/test-temp.mjs";
import { isOurs, isService, oursAbove, oursIn, sessionPids, topPids } from "./door.ts";

const COMMAND = fileURLToPath(new URL("./command.ts", import.meta.url));
const env = {};

// 10: the daemon; 20: a session's terminal host; 30: a claude it runs under the command's name; 50: one
// under the versioned binary; 70: a session in a terminal; 71: a claude it started; 80: a Codex driver.
const table = new Map([
  [10, { ppid: 1, args: "/Users/x/.local/bin/claude daemon run --origin transient" }],
  [20, { ppid: 10, args: "claude bg-pty-host --bg-pty-host /x/pty.sock 200 50 -- /x/claude" }],
  [30, { ppid: 20, args: "claude bg-spare --bg-spare /x/claim.sock" }],
  [40, { ppid: 30, args: "/bin/bash -c risa end" }],
  [50, { ppid: 20, args: "/Users/x/.local/share/claude/versions/2.1.351 --resume s" }],
  [60, { ppid: 50, args: "/bin/bash -c risa end" }],
  [70, { ppid: 1, args: "bash /x/bin/claude --continue" }],
  [71, { ppid: 70, args: "/usr/local/bin/claude -p hello" }],
  [72, { ppid: 71, args: "node /x/vitest.mjs claude" }],
]);
const DRIVER = [
  80,
  { ppid: 1, args: "node /r/loops/providers/codex/driver.ts /r/.headless/prd-t.codex.spec.json" },
];
const withDriver = new Map([
  ...table,
  /** @type {any} */ (DRIVER),
  [81, { ppid: 80, args: "codex app-server" }],
  [82, { ppid: 81, args: "bash -c risa end" }],
]);

describe("whose process a command line is", () => {
  it("tells a terminal's, a background's, a versioned one's and the services apart", () => {
    const kinds = Object.fromEntries(
      [...withDriver].map(([pid, { args }]) => [
        pid,
        [isOurs(args, { env }), isOurs(args, { env, background: true }), isService(args)],
      ]),
    );
    expect(kinds).toMatchObject({
      10: [true, true, true],
      20: [true, true, true],
      30: [true, true, false],
      50: [false, true, false],
      70: [true, true, false],
      72: [false, false, false],
      80: [false, false, false],
      81: [false, false, false],
    });
  });

  it("goes by the command the environment names", () => {
    const stub = { RISA_CLAUDE_BIN: "/tmp/bin/claude-stub" };
    expect(isOurs("bash /tmp/bin/claude-stub --remote-control prd-t", { env: stub })).toBe(true);
    expect(isOurs("claude --continue", { env: stub })).toBe(false);
  });
});

describe("the walk up", () => {
  it("finds the nearest one above, never a service, and a versioned one only for a reader", () => {
    expect(oursAbove(72, table, { env })).toBe(71);
    expect(oursAbove(40, table, { env })).toBe(30);
    // The starting process itself is no candidate, and above a service is no session.
    expect(oursAbove(30, table, { env })).toBeNull();
    expect(oursAbove(70, table, { env })).toBeNull();
    // Its answer may be signalled: a background session's process never is (RISA-4249).
    expect(oursAbove(60, table, { env })).toBeNull();
    expect(oursAbove(60, table, { env, background: true })).toBe(50);
  });

  it("ends in a table that loops", () => {
    const loop = new Map([
      [2, { ppid: 3, args: "a" }],
      [3, { ppid: 2, args: "b" }],
    ]);
    expect(oursAbove(2, loop, { env })).toBeNull();
  });
});

describe("a live Codex driver in the table", () => {
  it("changes no list and no walk: it is judged by its pid and start", () => {
    for (const read of [sessionPids, topPids]) expect(read(withDriver, env)).toEqual(read(table, env));
    expect(sessionPids(table, env)).toEqual([30, 50, 70, 71]);
    expect(topPids(table, env)).toContain(70);
    expect(topPids(table, env)).not.toContain(71);
    const read = (/** @type {number[]} */ pids) => new Map(pids.map((p) => [p, p >= 50 ? "/w/t" : "/w"]));
    expect(oursIn("/w/t", { table: withDriver, env, read }).live).toEqual([50, 70, 71]);
    expect(oursAbove(82, withDriver, { env, background: true })).toBeNull();
  });
});

describe("the command", () => {
  /** A stand-in claude that logs its arguments, failing while FAIL is there. */
  const world = () => {
    const dir = testTempDir("providers-command-");
    const claude = join(dir, "claude");
    writeFileSync(
      claude,
      `#!/bin/sh\necho "$*" >> '${dir}/calls'\n[ ! -e '${dir}/fail' ] || { echo "no such job" >&2; exit 1; }\n`,
    );
    chmodSync(claude, 0o755);
    return {
      dir,
      claude,
      calls: () => (existsSync(join(dir, "calls")) ? readFileSync(join(dir, "calls"), "utf8") : ""),
    };
  };
  /** BODY in a shell whose own pid is CLAUDE_PID, with the command as $COMMAND. */
  const under = (/** @type {string} */ body, /** @type {Record<string, string>} */ over = {}) =>
    runGroup("bash", ["-c", `export CLAUDE_PID=\${CLAUDE_PID:-$$}\n${body}\n:`], {
      encoding: "utf8",
      env: childEnv({ PATH: process.env.PATH, COMMAND, CLAUDE_JOB_DIR: "/jobs/c50cd7df/", ...over }),
    });

  it("names the background job a shell runs in, only when its process is above and the one asked for", () => {
    const own = 'node "$COMMAND" own-job';
    expect(under(own).stdout).toBe("c50cd7df claude\n");
    expect(under(`${own} $$`).stdout).toBe("c50cd7df claude\n");
    for (const [body, over] of [
      [`${own} 1`, {}],
      [own, { CLAUDE_PID: "99999999" }],
      [own, { CLAUDE_PID: "x" }],
      [own, { CLAUDE_JOB_DIR: "" }],
    ]) {
      const r = under(`${body}; echo "exit $?"`, /** @type {any} */ (over));
      expect(r.stdout).toBe("exit 1\n");
    }
  });

  it("stops a job by its program's own stop, and fails saying why", () => {
    const w = world();
    const stop = (/** @type {string} */ cli) =>
      runGroup("node", [COMMAND, "stop-job", cli, "c50cd7df"], {
        encoding: "utf8",
        env: childEnv({ PATH: process.env.PATH, RISA_CLAUDE_BIN: w.claude }),
      });
    expect(stop("claude").status).toBe(0);
    expect(w.calls()).toBe("stop c50cd7df\n");
    writeFileSync(join(w.dir, "fail"), "");
    const r = stop("claude");
    expect(r.status).toBe(1);
    expect(String(r.stderr)).toContain("no such job");
    expect(stop("codex").status).toBe(1);
  });
});
