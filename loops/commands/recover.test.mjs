// `pnpm prd recover --dry-run` (recover.sh, recover-lib.ts, commands/inventory-facts.ts,
// build/inventory.ts): what it finds and plans after a cold boot, with a live dispatcher,
// managed sessions or a cut-off landing; and that it changes nothing on disk. The plan's
// rules are inventory.test.mjs's; the real runs, recover-down's and recover-unattended's.
// The throwaway repo and fakes are test-support/recover-fixture.mjs's.
// Tests ./recover.sh and ./recover-lib.ts.
import { existsSync, mkdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { sharedNames } from "../config/config.ts";
import { DEFAULT_NAMES, usage } from "./usage.ts";
import { inventory } from "../build/inventory.ts";
import { collectFacts } from "./inventory-facts.ts";
import {
  root,
  recover,
  okRecover,
  json,
  steps,
  calls,
  put,
  drop,
  snapshot,
  main,
  loops,
  env,
  state,
  useRecoverRepo,
} from "../test-support/recover-fixture.mjs";

// One repo for the file: the dry runs change nothing, and the serve step's cases come last.
useRecoverRepo();
/** The cold boot's inventory, read once for the cases that only read it. */
let coldInv;
const cold = () => (coldInv ??= json());
/** The facts and the plan as the dry run reads them (inventory-facts.ts), in this process. */
const read = (extra = {}) => inventory(collectFacts({ main, env: { ...env, ...extra } }));

describe("recover --dry-run", () => {
  it("classifies every worktree", () => {
    const got = Object.fromEntries(cold().worktrees.map((w) => [w.name, w.class]));
    expect(got).toEqual({
      "plan-u": "plan",
      t: "prd",
      "t-1": "merged",
      "t-2": "active",
      "t-3": "stackless",
      "t-4": "merged",
    });
  });

  it("after a cold boot: stale locks, test Postgres, active stacks, prd servers, gc offers, sessions", () => {
    expect(steps(cold())).toEqual([
      `clear-lock ${join(loops, ".slots/9")}`,
      "test-db up",
      "stack up t",
      "stack up t-2",
      "serve t",
      "offer-gc t-1",
      "offer-gc t-4",
      "open-session t",
      "open-session plan-u",
    ]);
  });

  it("marks the dirty merged slice and keeps the live slot lease", () => {
    const inv = cold();
    expect(inv.actions.find((a) => a.target === "t-4")).toMatchObject({ step: "offer-gc", dirty: true });
    expect(inv.locks.live.map((l) => l.path)).toEqual([join(loops, ".slots/1")]);
  });

  it("leaves a live dispatcher's lock alone, and clears a stale backlog lock", () => {
    const lock = join(loops, ".dispatch.lock");
    const backlogLock = join(main, ".git", sharedNames().backlogLock);
    writeFileSync(lock, `${process.pid}\n`);
    mkdirSync(backlogLock);
    try {
      let inv = read();
      expect(inv.locks.live.map((l) => l.kind)).toEqual(expect.arrayContaining(["dispatch", "backlog"]));
      expect(steps(inv)).not.toContain(`clear-lock ${lock}`);
      expect(steps(inv)).not.toContain("dispatch");
      expect(inv.dispatcher).toEqual({ running: true, pid: process.pid, reopen: false, intent: null });
      const old = (Date.now() - 120_000) / 1000;
      utimesSync(backlogLock, old, old);
      inv = read();
      expect(steps(inv)).toContain(`clear-lock ${backlogLock}`);
    } finally {
      rmSync(lock);
      rmSync(backlogLock, { recursive: true });
    }
  });

  it("marks the open-session actions of managed sessions", () => {
    const sessions = join(loops, ".sessions");
    mkdirSync(sessions, { recursive: true });
    writeFileSync(join(sessions, "prd-t.json"), JSON.stringify({ pid: 1, managed: true }));
    writeFileSync(join(sessions, "plan-u.json"), JSON.stringify({ pid: 2 }));
    try {
      const opens = read().actions.filter((a) => a.step === "open-session");
      expect(opens.map((a) => [a.session, a.managed ?? false])).toEqual([
        ["prd-t", true],
        ["plan-u", false],
      ]);
    } finally {
      rmSync(sessions, { recursive: true });
    }
  });

  it("lists a cut-off landing from its journal, to resume first", () => {
    mkdirSync(join(loops, ".landing"), { recursive: true });
    writeFileSync(
      join(loops, ".landing", "prd-t.json"),
      JSON.stringify({
        branch: "prd/t",
        path: "pr",
        tip: "a".repeat(40),
        step: "dev-sync",
        at: "2026-11-20T10:00:00Z",
      }),
    );
    const inv = read();
    expect(inv.landings).toEqual([
      { branch: "prd/t", path: "pr", step: "dev-sync", at: "2026-11-20T10:00:00Z" },
    ]);
    expect(inv.actions.filter((a) => a.step === "resume-landing").map((a) => a.target)).toEqual(["prd/t"]);
    rmSync(join(loops, ".landing"), { recursive: true });
  });

  it("flags low disk", () => {
    const inv = read({ RISA_FREE_GB: "3", RISA_MIN_FREE_GB: "5" });
    expect(inv.disk).toEqual({ freeGb: 3, minGb: 5, low: true });
  });

  it("changes nothing on disk, and starts, stops, brings up or down nothing", () => {
    const before = snapshot(root);
    const text = okRecover(["--dry-run"], { RISA_FREE_GB: "3" });
    expect(text).toMatch(/disk: 3 GB free \(line: 10 GB\) · LOW/);
    expect(text).toMatch(/^NAME\s+CLASS/);
    expect(text).toMatch(/ 2\. test-db up/);
    expect(text).toMatch(/Dry run: nothing was changed\.$/m);
    expect(steps(json())).toEqual(steps(cold()));
    expect(snapshot(root)).toEqual(before);
    expect(calls()).toMatch(/^stack engine status/m);
    expect(calls()).not.toMatch(/^(stack (up|down|start|stop|engine start)|test-db (up|down)|serve)( |$)/m);
    expect(calls()).not.toMatch(/^(claude|osascript|open) /m);
    expect(existsSync(join(state, "agent-args"))).toBe(false);
  });

  it("refuses unknown options, a bad time, and waiting in a dry run", () => {
    expect(recover(["--bogus"]).stderr).toMatch(/unknown option --bogus/);
    expect(recover(["--at", "25:00"]).stderr).toMatch(/24-hour time/);
    expect(recover(["--dry-run", "--wait"]).stderr).toMatch(/doesn't wait/);
    expect(calls()).not.toMatch(/^(stack|test-db|serve|sleep) /m);
  });

  it("lists recover and down in the help text", () => {
    const r = { stdout: usage(DEFAULT_NAMES) };
    expect(r.stdout).toMatch(/recover \[--at HH:MM\] \[--wait\]/);
    expect(r.stdout).toMatch(/recover --dry-run \[--json\]/);
    expect(r.stdout).toMatch(/^ {4}down {2,}before a planned restart/m);
    expect(r.stdout).toMatch(/\[--no-agent\]/);
    expect(r.stdout).toMatch(/claude --remote-control recover/);
    expect(r.stdout).toMatch(/^ {4}open <name> {2,}reopen/m);
    expect(r.stdout).toMatch(/^ {4}down --stay \[<why>\] {2,}the same, and stay down/m);
    expect(r.stdout).toMatch(/^ {4}autostart install\|remove\|status {2,}the LaunchAgent or systemd units/m);
    expect(r.stdout).toMatch(/^ {4}watchdog \[--dry-run \[--json\]\] {2,}recover --unattended only/m);
  });
});

describe("recover's serve step on a stack whose migrations trail (RISA-1183)", () => {
  const served = () => calls().match(/^serve t( .*)?$/gm) ?? [];
  const allDown = () => {
    put("running", "");
    put("listen", "");
    drop("testdb-up", "engine-down");
  };
  // The fixture's config, with the migrations hook on the stub (in the ignored main checkout).
  const hookConfig = () => {
    const raw = JSON.parse(readFileSync(env.RISA_CONFIG, "utf8"));
    raw.hooks.migrationsBehind = raw.hooks.serve.replace(/ serve$/, " migrations-behind");
    const path = join(main, ".sample-config-migrations.json");
    writeFileSync(path, JSON.stringify(raw));
    return path;
  };

  it("refuses the server with the hook's line and the reset, and lists it as not recovered", () => {
    allDown();
    put("migrations-behind", "missing 0042_add_due_date\n");
    try {
      const r = recover(["--no-agent"], { RISA_CONFIG: hookConfig() });
      expect(r.status).toBe(1);
      expect(r.stdout).toMatch(/^• dev server t\n {2}Refusing to serve t: its stack's migrations trail/m);
      expect(r.stdout).toMatch(/^ {4}missing 0042_add_due_date$/m);
      expect(r.stdout).toMatch(/^ {2}Reset its datastore in .*\/t first: pnpm datastore:reset$/m);
      expect(r.stderr).toMatch(/Didn't recover:\n(?: {2}.*\n)* {2}server t$/m);
      expect(calls()).toMatch(/^migrations-behind t$/m);
      expect(served()).toEqual([]);
    } finally {
      drop("migrations-behind");
    }
  });

  // Everything else is up by now: the server alone is left. (With no hook: recover-down.test.mjs.)
  it("starts it once the hook reports its migrations current", () => {
    const out = okRecover(["--no-agent"], { RISA_CONFIG: hookConfig() });
    expect(out).toMatch(/^• dev server t\n {2}t is running at http:\/\/localhost:6173$/m);
    expect(calls()).toMatch(/^migrations-behind t$/m);
    expect(served()).toEqual(["serve t"]);
  });
});
