// rotate-into.sh for a headless orchestrator (RISA-438), against
// test-support/rotate-fixture.mjs's throwaway repo and a stub claude of this file's that
// answers `--bg`, `agents --json` and `stop` as the spike saw Claude Code do
// (`risa research show self-recovery-4-spike`), logging each call. The old and new
// sessions' pids are real sleeping processes of the test's, so `ps` has a
// start to read; the stub's `stop` ends the old one. A tab record's rotation
// is rotate-into.test.mjs's. A rotation whose tab iTerm2 doesn't answer (RISA-2298: a
// stand-in osascript failing -1712) starts headless when it runs through, and stops loudly
// when it needs someone at its tab; the host is marked hung, with one notice. A tab that still
// opens late (RISA-1959) is waited for, and nothing starts beside it.
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { listNotices } from "./asks/notices.mjs";
import { BASE, scaledWait } from "./test-support/test-limits.mjs";
import {
  root,
  main,
  loops,
  sessions,
  state,
  env,
  wt,
  scripts,
  record,
  shown,
  useRotateRepo,
  liveSession,
  run,
  tabEnv,
  until,
  waitSecs,
} from "./test-support/rotate-fixture.mjs";

vi.setConfig({ testTimeout: scaledWait(BASE.testTimeout), hookTimeout: scaledWait(BASE.hookTimeout) });
useRotateRepo();

const OLD_SESSION = "0b5e1d2c-4a3f-4e6d-8c7b-9a1f2e3d4c5b";

// STUB_BG=fail: `--bg` refused; STUB_PID: the new row's pid; STUB_KILL: the pid `stop` ends.
// Any other call (the fresh session in a tab) logs and exits 0.
const STUB = `#!/usr/bin/env node
const fs = require("fs"), path = require("path");
const S = process.env.STUB_STATE, a = process.argv.slice(2);
fs.mkdirSync(S, { recursive: true });
fs.appendFileSync(path.join(S, "calls"), JSON.stringify({ args: a }) + "\\n");
const rowFile = path.join(S, "row.json");
const v = (f) => { const i = a.indexOf(f); return i < 0 ? undefined : a[i + 1]; };
if (a[0] === "--bg") {
  if (process.env.STUB_BG === "fail") {
    console.error("Workspace not trusted. Run \`claude\` in " + process.cwd() + " once and accept the trust prompt, then retry.");
    process.exit(1);
  }
  const sid = v("--session-id") ?? v("--resume"), id = sid.slice(0, 8), name = v("--name") ?? "woken";
  console.log("backgrounded · " + id + " · " + name);
  fs.writeFileSync(rowFile, JSON.stringify({ pid: Number(process.env.STUB_PID), id, cwd: process.cwd(),
    kind: "background", startedAt: Date.now(), sessionId: sid, name, status: "busy", state: "working" }));
} else if (a[0] === "agents") {
  console.log(JSON.stringify(fs.existsSync(rowFile) ? [JSON.parse(fs.readFileSync(rowFile, "utf8"))] : []));
} else if (a[0] === "stop") {
  fs.rmSync(rowFile, { force: true });
  try { process.kill(Number(process.env.STUB_KILL), "SIGTERM"); } catch {}
  console.log("stopped " + a[1]);
}
`;

/** @type {import("node:child_process").ChildProcess[]} */
const sleepers = [];
const sleeper = () => {
  const p = spawn("sleep", ["600"], { stdio: "ignore" });
  sleepers.push(p);
  return /** @type {number} */ (p.pid);
};
let hstub = "",
  machine = "";
const HERE = new URL(".", import.meta.url).pathname;
beforeAll(() => {
  // The kind's settings the launcher builds on (the fixture copies only scripts).
  for (const f of ["context-settings.json", "inbox-settings.json"]) copyFileSync(join(HERE, f), scripts(f));
  hstub = join(root, "headless-stub");
  writeFileSync(hstub, STUB);
  chmodSync(hstub, 0o755);
  machine = join(root, "machine.json");
  writeFileSync(machine, JSON.stringify({ repos: [{ path: main, claudeConfigDir: "/acct/w" }] }));
});
afterAll(() => {
  for (const p of sleepers) p.kill();
});

const calls = () =>
  existsSync(join(state, "calls"))
    ? readFileSync(join(state, "calls"), "utf8")
        .split("\n")
        .filter(Boolean)
        .map((l) => /** @type {{ args: string[] }} */ (JSON.parse(l)).args)
    : [];

/** A live headless prd-w record at a sleeper's pid, run-through and the dispatcher's. */
const headlessRecord = () => {
  const pid = sleeper();
  mkdirSync(sessions, { recursive: true });
  writeFileSync(
    join(sessions, "prd-w.json"),
    JSON.stringify({
      kind: "prd",
      topic: "w",
      pid,
      started: new Date().toISOString(),
      auto: true,
      managed: true,
      model: "opus",
      remote: "prd-w",
      dir: wt,
      headless: "true",
      sessionId: OLD_SESSION,
      bgId: OLD_SESSION.slice(0, 8),
      configDir: "/acct/w",
      settingsFile: join(sessions, ".headless/prd-w.settings.json"),
    }),
  );
  return pid;
};

/** rotate-into.sh prd-w PID, as the transient tab runs it. */
const rotate = (/** @type {number} */ pid, extra = {}) =>
  spawnSync("bash", ["-c", `cd ${wt} && ${scripts("sessions/rotate-into.sh")} prd-w ${pid}`], {
    cwd: root,
    encoding: "utf8",
    env: {
      ...env,
      RISA_CLAUDE_BIN: hstub,
      RISA_MACHINE_CONFIG: machine,
      RISA_HEADLESS_WAIT: "2",
      RISA_ROTATE_WAIT: "3",
      STUB_KILL: String(pid),
      ...extra,
    },
  });

describe("rotate-into.sh, headless", () => {
  it("stops the old session, then launches a fresh headless one with the resume prompt", () => {
    const old = headlessRecord();
    const fresh = sleeper();
    const r = rotate(old, { STUB_PID: String(fresh) });
    expect(r.stderr).toBe("");
    expect(r.status).toBe(0);
    expect(r.stdout).toContain(`Rotating prd-w: ending pid ${old}`);
    expect(r.stdout).toContain("prd-w rotated into a fresh headless session.");
    expect(r.stdout).not.toContain("killed it");
    const log = calls();
    const stop = log.findIndex((a) => a[0] === "stop");
    const bg = log.findIndex((a) => a[0] === "--bg");
    expect(log[stop]).toEqual(["stop", OLD_SESSION.slice(0, 8)]);
    expect(bg).toBeGreaterThan(stop);
    const launch = log[bg];
    expect(launch).not.toContain("--continue");
    expect(launch).not.toContain("--resume");
    expect(launch.slice(1, 3)).toEqual(["--name", shown("prd-w", "prd", "prd-w")]);
    expect(launch).toContain("--settings");
    const prompt = launch.at(-3);
    expect(prompt).toContain('You are the PRD orchestrator for "w".');
    expect(prompt).toContain("**You're taking over after an interruption**");
    expect(prompt).toContain("**Landing mode: run everything through.**");
    // Only `--bg`, `agents` and `stop`: no session in this tab.
    expect(log.every((a) => ["--bg", "agents", "stop"].includes(/** @type {string} */ (a[0])))).toBe(true);
    const rec = record("prd-w");
    const sid = launch[launch.indexOf("--session-id") + 1];
    expect(rec).toMatchObject({
      pid: fresh,
      headless: "true",
      sessionId: sid,
      bgId: sid?.slice(0, 8),
      configDir: "/acct/w",
      managed: true,
      auto: true,
      model: "opus",
    });
    expect(sid).not.toBe(OLD_SESSION);
    expect(rec).not.toHaveProperty("rotating");
    expect(rec).not.toHaveProperty("ended");
  });

  it("opens the fresh session in the tab, as for a tab record, when the headless start fails", () => {
    const old = headlessRecord();
    const r = rotate(old, { STUB_BG: "fail" });
    expect(r.status).toBe(0);
    expect(r.stdout).toMatch(
      /rotate-into: the headless start failed \(headless: prd-w didn't start headless: Workspace not trusted\.[^)]*\): opening prd-w in this tab\./,
    );
    const log = calls();
    expect(log[0]).toEqual(["stop", OLD_SESSION.slice(0, 8)]);
    const tab = log.at(-1) ?? [];
    expect(tab[0]).toBe("--settings");
    expect(tab).not.toContain("--bg");
    expect(tab).not.toContain("--continue");
    expect(tab.slice(2, 8)).toEqual([
      "--permission-mode",
      "auto",
      "--model",
      "opus",
      "--remote-control",
      shown("prd-w", "prd", "prd-w"),
    ]);
    expect(tab.at(-3)).toContain("**You're taking over after an interruption**");
    const rec = record("prd-w");
    expect(rec).toMatchObject({ managed: true, auto: true, exit: 0 });
    expect(rec.pid).not.toBe(old);
    for (const k of ["headless", "sessionId", "bgId", "rotating"]) expect(rec).not.toHaveProperty(k);
  });
});

describe("rotate.sh, a tab iTerm2 doesn't answer (RISA-2298)", () => {
  it("rotates a run-through orchestrator headless, saying so; one that asks the user stops, ending nothing; one notice", async () => {
    // iTerm2 answers, but its `create tab` times out: osascript's -1712 (host.mjs TAB_HUNG).
    const hungBin = join(root, "hung-bin");
    mkdirSync(hungBin, { recursive: true });
    writeFileSync(
      join(hungBin, "osascript"),
      "#!/usr/bin/env bash\ncat > /dev/null\necho 'execution error: iTerm got an error: AppleEvent timed out. (-1712)' >&2\nexit 1\n",
    );
    chmodSync(join(hungBin, "osascript"), 0o755);
    const notices = join(root, "hung-notices");
    const hung = {
      ...tabEnv,
      PATH: `${hungBin}:${tabEnv.PATH}`,
      RISA_NOTICES_DIR: notices,
      RISA_CLAUDE_BIN: hstub,
      RISA_MACHINE_CONFIG: machine,
      RISA_HEADLESS_WAIT: "2",
      RISA_ROTATE_TAB_LATE_WAIT: "1",
    };

    const { s, pid } = await liveSession({ auto: true });
    const fresh = sleeper();
    const r = run("commands/cli.ts", ["rotate", "w"], { ...hung, STUB_PID: String(fresh) });
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toContain("rotating it headless instead, with no tab");
    await until(() => {
      try {
        return record("prd-w").pid === fresh;
      } catch {
        return false;
      }
    }, 20_000);
    await s.done;
    expect(record("prd-w")).toMatchObject({ headless: "true", auto: true });
    expect(calls().some((a) => a[0] === "--bg")).toBe(true);
    expect(readFileSync(join(sessions, "prd-w.log"), "utf8")).toMatch(/start: headless: .*-1712/);
    expect(existsSync(join(loops, ".tabs-hung")), r.stderr).toBe(true);
    expect(listNotices(notices)).toHaveLength(1);

    // Not run-through (the plan asks before each landing): it needs the user at its tab.
    process.kill(fresh);
    rmSync(state, { recursive: true, force: true });
    // A tab start drops the headless fields first, as open-session.sh and rotate-into.sh do: a
    // tab session's record left a stale bgId reads dead once the daemon has no row (RISA-3458).
    const tab = record("prd-w");
    for (const k of ["headless", "sessionId", "launchId", "bgId"]) delete tab[k];
    writeFileSync(join(sessions, "prd-w.json"), JSON.stringify(tab));
    const asks = await liveSession();
    const u = run("commands/cli.ts", ["rotate", "w"], hung);
    expect(u.status, u.stderr).toBe(124);
    expect(u.stderr).toMatch(/-1712.*nothing was ended.*dismiss the iTerm2 dialog, or restart iTerm2/is);
    expect(spawnSync("kill", ["-0", String(asks.pid)]).status).toBe(0);
    expect(record("prd-w")).not.toHaveProperty("rotating");
    expect(listNotices(notices)).toHaveLength(1);
    process.kill(asks.pid, "SIGTERM");
    await asks.s.done;
    expect(pid).not.toBe(asks.pid);
  });
  it("a tab that opens late is waited for: no headless rotate-into beside it, one rotation (RISA-1959)", async () => {
    // -1712, then the late tab's rotate-into marking the record rotating a second on.
    const lateBin = join(root, "late-bin");
    mkdirSync(lateBin, { recursive: true });
    const mark = `const f = ${JSON.stringify(join(sessions, "prd-w.json"))}, fs = require("fs"); fs.writeFileSync(f, JSON.stringify({ ...JSON.parse(fs.readFileSync(f, "utf8")), rotating: true }))`;
    writeFileSync(
      join(lateBin, "osascript"),
      `#!/usr/bin/env bash\ncat > /dev/null\n(sleep 1; node -e '${mark}') </dev/null >/dev/null 2>&1 &\necho 'execution error: iTerm got an error: AppleEvent timed out. (-1712)' >&2\nexit 1\n`,
    );
    chmodSync(join(lateBin, "osascript"), 0o755);
    const runLog = join(root, "late-run-log.jsonl");
    const { s, pid } = await liveSession({ auto: true });
    const r = run("commands/cli.ts", ["rotate", "w"], {
      ...tabEnv,
      PATH: `${lateBin}:${tabEnv.PATH}`,
      RISA_NOTICES_DIR: join(root, "late-notices"),
      RISA_CLAUDE_BIN: hstub,
      RISA_MACHINE_CONFIG: machine,
      RISA_ROTATE_TAB_LATE_WAIT: waitSecs(5),
      RISA_RUN_LOG: runLog,
    });
    expect(r.status, r.stderr).toBe(0);
    expect(existsSync(join(sessions, "prd-w.rotate.log"))).toBe(false);
    const rotations = readFileSync(runLog, "utf8")
      .split("\n")
      .filter(Boolean)
      .map((l) => JSON.parse(l))
      .filter((e) => e.kind === "rotate");
    expect(rotations.map((e) => e.outcome)).toEqual(["opened"]);
    expect(calls().some((a) => a[0] === "--bg")).toBe(false);
    expect(record("prd-w")).toMatchObject({ pid, rotating: true });
    process.kill(pid, "SIGTERM");
    await s.done;
  });
});

describe("rotate.sh, a stale refusal before a -1712 retry (RISA-3849)", () => {
  /** A stand-in osascript failing -1712 after running LATE (bash) in the background, as a late tab. */
  const opener = (/** @type {string} */ dir, late = "") => {
    const bin = join(root, dir);
    mkdirSync(bin, { recursive: true });
    writeFileSync(
      join(bin, "osascript"),
      `#!/usr/bin/env bash\ncat > /dev/null\n${late ? `(${late}) </dev/null >/dev/null 2>&1 &\n` : ""}echo 'execution error: iTerm got an error: AppleEvent timed out. (-1712)' >&2\nexit 1\n`,
    );
    chmodSync(join(bin, "osascript"), 0o755);
    return {
      ...tabEnv,
      PATH: `${bin}:${tabEnv.PATH}`,
      RISA_NOTICES_DIR: join(root, `${dir}-notices`),
      RISA_CLAUDE_BIN: hstub,
      RISA_MACHINE_CONFIG: machine,
      RISA_HEADLESS_WAIT: "2",
    };
  };
  const refused = () => join(sessions, "prd-w.refused");
  const stale = (/** @type {number} */ pid) =>
    writeFileSync(refused(), `${pid}\tan earlier attempt's refusal\n`);

  it("a late tab is read as opened, not as the earlier attempt's refusal; the stale file is cleared", async () => {
    const mark = `const f = ${JSON.stringify(join(sessions, "prd-w.json"))}, fs = require("fs"); fs.writeFileSync(f, JSON.stringify({ ...JSON.parse(fs.readFileSync(f, "utf8")), rotating: true }))`;
    const { s, pid } = await liveSession({ auto: true });
    stale(pid);
    const r = run("commands/cli.ts", ["rotate", "w"], {
      ...opener("stale-late-bin", `sleep 1; node -e '${mark}'`),
      RISA_ROTATE_TAB_LATE_WAIT: waitSecs(5),
    });
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toContain("the tab opened late");
    expect(calls().some((a) => a[0] === "--bg")).toBe(false);
    expect(existsSync(refused())).toBe(false);
    process.kill(pid, "SIGTERM");
    await s.done;
  });

  it("a run-through rotation with no late tab takes the headless fallback past the stale refusal", async () => {
    const { s, pid } = await liveSession({ auto: true });
    stale(pid);
    const fresh = sleeper();
    const r = run("commands/cli.ts", ["rotate", "w"], {
      ...opener("stale-hung-bin"),
      RISA_ROTATE_TAB_LATE_WAIT: "1",
      STUB_PID: String(fresh),
    });
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toContain("rotating it headless instead, with no tab");
    await until(() => {
      try {
        return record("prd-w").pid === fresh;
      } catch {
        return false;
      }
    }, 20_000);
    await s.done;
    expect(calls().some((a) => a[0] === "--bg")).toBe(true);
    process.kill(fresh);
  });

  it("a refusal the late tab writes after the open is still reported", async () => {
    const { s, pid } = await liveSession({ auto: true });
    const write = `sleep 1; printf '%s\\t%s\\n' ${pid} 'the late tab refused' > ${JSON.stringify(refused())}`;
    const r = run("commands/cli.ts", ["rotate", "w"], {
      ...opener("refusing-late-bin", write),
      RISA_ROTATE_TAB_LATE_WAIT: waitSecs(5),
    });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("the late tab refused");
    expect(r.stderr).toContain("its rotate-into refused");
    expect(calls().some((a) => a[0] === "--bg")).toBe(false);
    process.kill(pid, "SIGTERM");
    await s.done;
  });
});
