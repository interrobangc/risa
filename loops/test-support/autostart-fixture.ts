// autostart-fixture.ts: the autostart CLI tests' shared fixture (dispatch/autostart-launchd.test.mjs,
// dispatch/autostart-systemd.test.mjs): a temp main checkout, stub tools and node, a temp HOME, and
// the host's env variables pointing at temp folders, so nothing touches the real launchd or
// systemd. Each test file writes its own host's launchctl or systemctl stub.
import { type ChildProcess, spawn } from "node:child_process";
import { chmodSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { runShort, tempDir } from "./test-temp.mjs";

const CLI = fileURLToPath(new URL("../dispatch/autostart.ts", import.meta.url));

/** An executable sh script at DIR/NAME running BODY. */
export function stub(dir: string, name: string, body: string): void {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, name), `#!/bin/sh\n${body}\n`);
  chmodSync(join(dir, name), 0o755);
}

export function autostartFixture(host: "launchd" | "systemd", prefix: string) {
  const root = tempDir(prefix);
  const main = join(root, "main");
  mkdirSync(join(main, ".loops"), { recursive: true });
  const tools = join(root, "tools");
  const names = ["docker", "gh", "git", "claude", "pnpm"];
  if (host === "launchd") names.push("osascript");
  for (const t of names) stub(tools, t, "exit 0");
  stub(join(root, "node24"), "node", "echo v24.9.0");
  /** The unit folder: LaunchAgents, or the systemd user folder. */
  const unitDir = host === "launchd" ? join(root, "LaunchAgents") : join(root, "systemd", "user");
  let hostEnv: Record<string, string>;
  if (host === "launchd") {
    mkdirSync(join(root, "iTerm.app"));
    hostEnv = {
      RISA_HOST_TABS: "iterm",
      RISA_ITERM_APP: join(root, "iTerm.app"),
      RISA_LAUNCH_AGENTS_DIR: unitDir,
      RISA_SERVICES_DIR: join(root, "services"),
      RISA_LAUNCHCTL: join(root, "sbin/launchctl"),
    };
  } else {
    hostEnv = { RISA_SYSTEMD_USER_DIR: unitDir, RISA_SYSTEMCTL: join(root, "sbin/systemctl") };
  }
  const env: Record<string, string | undefined> = {
    ...process.env,
    HOME: join(root, "home"),
    PATH: `${tools}:/usr/bin:/bin`,
    RISA_HOST_AUTOSTART: host,
    ...hostEnv,
    RISA_NODE_BIN: join(root, "node24/node"),
    RISA_USAGE_DIR: join(main, ".loops/.usage"),
  };
  const sleepers: ChildProcess[] = [];
  return {
    root,
    main,
    tools,
    unitDir,
    env,
    sleepers,
    /** `autostart CMD` on the temp main checkout. */
    run: (cmd: string, extra: Record<string, string> = {}) => {
      const r = runShort(process.execPath, [CLI, cmd, "--main", main], {
        encoding: "utf8",
        env: { ...env, ...extra },
        limit: 120,
      });
      return { status: r.status, stdout: String(r.stdout), stderr: String(r.stderr) };
    },
    /** A stand-in dispatcher: a process holding the lock; the unit's pid is the stub's answer. */
    holdLock: ({ unit }: { unit: boolean }) => {
      const child = spawn("sleep", ["300"], { stdio: "ignore" }); // raw-child: a stand-in dispatcher, killed by cleanup
      sleepers.push(child);
      writeFileSync(join(main, ".loops", ".dispatch.lock"), `${child.pid}\n`);
      if (unit) writeFileSync(join(root, "dpid"), `${child.pid}\n`);
      return child.pid;
    },
    cleanup: () => {
      for (const c of sleepers) c.kill("SIGKILL");
      rmSync(root, { recursive: true, force: true });
    },
  };
}
