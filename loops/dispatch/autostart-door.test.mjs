// The stand-in at loops/autostart.mjs (the old path an older release's install
// imports and runs) against the moved dispatch/autostart.ts: the same exports, and
// as a command the same output, error line and exit code. Every run uses a stub
// launchctl and a temp LaunchAgents folder and HOME: nothing touches this machine's job.
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as door from "../autostart.mjs";
import * as moved from "./autostart.ts";
import { tempDir } from "../test-temp.mjs";

const LOOPS = new URL("..", import.meta.url).pathname;
const FILES = [join(LOOPS, "autostart.mjs"), join(LOOPS, "dispatch", "autostart.ts")];

describe("the autostart stand-in", () => {
  let root, main, env;
  const stub = (dir, name, body) => {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, name), `#!/bin/sh\n${body}\n`);
    chmodSync(join(dir, name), 0o755);
  };
  const run = (file, args) => spawnSync(process.execPath, [file, ...args], { encoding: "utf8", env });

  beforeAll(() => {
    root = tempDir("autostart-door-test-");
    main = join(root, "main");
    mkdirSync(join(main, ".loops"), { recursive: true });
    const loaded = join(root, "loaded");
    stub(
      join(root, "sbin"),
      "launchctl",
      `case $1 in
  bootstrap) [ -f "$3" ] || exit 5; touch "${loaded}" ;;
  bootout) [ -f "${loaded}" ] || exit 3; rm -f "${loaded}" ;;
  print) [ -f "${loaded}" ] ;;
esac`,
    );
    const tools = join(root, "tools");
    for (const t of ["docker", "gh", "git", "claude", "osascript", "pnpm"]) stub(tools, t, "exit 0");
    stub(join(root, "node24"), "node", "echo v24.9.0");
    mkdirSync(join(root, "iTerm.app"));
    env = {
      ...process.env,
      HOME: join(root, "home"),
      PATH: `${tools}:/usr/bin:/bin`,
      RISA_HOST_AUTOSTART: "launchd",
      RISA_HOST_TABS: "iterm",
      RISA_ITERM_APP: join(root, "iTerm.app"),
      RISA_LAUNCH_AGENTS_DIR: join(root, "LaunchAgents"),
      RISA_LAUNCHCTL: join(root, "sbin/launchctl"),
      RISA_NODE_BIN: join(root, "node24/node"),
      RISA_USAGE_DIR: join(main, ".loops/.usage"),
    };
  });
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  it("exports what the moved module exports", () => {
    expect(Object.keys(door).sort()).toEqual(Object.keys(moved).sort());
    for (const name of ["where", "jobMainOf", "jobToolOf", "runsRelease"])
      expect(door[name]).toBe(moved[name]);
  });

  it("gives the same status lines and exit code, before and after an install", () => {
    for (const installed of [false, true]) {
      if (installed) expect(run(FILES[0], ["install", "--main", main]).status).toBe(0);
      const [a, b] = FILES.map((f) => run(f, ["status", "--main", main]));
      expect(a.stdout).not.toBe("");
      expect(a.stdout).toBe(b.stdout);
      expect(a.status).toBe(b.status);
      expect(a.status).toBe(installed ? 0 : 1);
    }
  });

  it("gives the same one error line and exit 1 for a bad command line", () => {
    for (const args of [["status"], ["status", "--main", main, "--nope"]]) {
      const [a, b] = FILES.map((f) => run(f, args));
      expect(a.status).toBe(1);
      expect(b.status).toBe(1);
      expect(a.stderr).toBe(b.stderr);
      expect(a.stderr.trim().split("\n")).toHaveLength(1);
    }
  });

  it("renders a plist naming the release's loops/prd.sh through either", () => {
    const want = `<string>${join(LOOPS, "prd.sh")}</string>`;
    for (const m of [door, moved]) expect(m.plist({ main, path: "/usr/bin" })).toContain(want);
  });
});
