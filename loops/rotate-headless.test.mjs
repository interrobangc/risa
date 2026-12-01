// rotate-into.sh for a headless orchestrator (RISA-438), against
// rotate-fixture.mjs's throwaway repo and a stub claude of this file's that
// answers `--bg`, `agents --json` and `stop` as the spike saw Claude Code do
// (`risa research show self-recovery-4-spike`), logging each call. The old and new
// sessions' pids are real sleeping processes of the test's, so `ps` has a
// start to read; the stub's `stop` ends the old one. A tab record's rotation
// is rotate-into.test.mjs's.
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { BASE, scaledWait } from "./test-limits.mjs";
import {
  root,
  main,
  sessions,
  state,
  env,
  wt,
  scripts,
  record,
  shown,
  useRotateRepo,
} from "./rotate-fixture.mjs";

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
  spawnSync("bash", ["-c", `cd ${wt} && ${scripts("rotate-into.sh")} prd-w ${pid}`], {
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
    const prompt = launch.at(-1);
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
    expect(tab.at(-1)).toContain("**You're taking over after an interruption**");
    const rec = record("prd-w");
    expect(rec).toMatchObject({ managed: true, auto: true, exit: 0 });
    expect(rec.pid).not.toBe(old);
    for (const k of ["headless", "sessionId", "bgId", "rotating"]) expect(rec).not.toHaveProperty(k);
  });
});
