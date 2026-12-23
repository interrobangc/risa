// The fleet folder's plan, its refusals and the dry run (fleet-workspace slice 1): a temp
// home with fictional checkouts made by `git init`, each with a config, and a machine
// config naming them.
import { stayDownMark } from "../dispatch/marks.ts";
import { SESSION_STATE } from "../sessions/facts-paths.ts";
import { renameTranscripts } from "../landing/run-log.ts";
import { runLogIn } from "../shared/run-log-path.ts";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import { FIXTURE_CONFIG } from "../test-support/config-fixture.mjs";
import { loadMachineConfig } from "../config/machine.ts";
import { processTable } from "../shared/processes.ts";
import { runGroup, spawnGroup, testTempDir } from "../test-support/test-temp.mjs";
import { blockers, dryRunLines, main, otherMentions } from "./workspace.ts";
import { editJsonFile } from "../shared/paths.ts";
import { migratePlan } from "./workspace-steps.ts";

/** The run log's rename, as landing's front hands it in. */
const renameInRunLog = (loops, moved) => renameTranscripts(runLogIn({}, loops), moved);

const ROOT = fileURLToPath(new URL("../..", import.meta.url));

/** A git checkout at DIR, with a config named NAME (none when NAME is null). */
function checkout(/** @type {string} */ dir, /** @type {string | null} */ name) {
  mkdirSync(dir, { recursive: true });
  expect(runGroup("git", ["init", "-q", dir], { limit: 30 }).status).toBe(0);
  if (name !== null) {
    const config = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));
    writeFileSync(join(dir, "risa.json"), `${JSON.stringify({ ...config, name }, null, 2)}\n`);
  }
  return dir;
}

/**
 * A temp home: checkouts src/acme-co (named acme) and src/acme-console, and a machine
 * config naming the given paths (default both).
 */
function home(/** @type {{ repos?: (h: string) => string[] }} */ { repos } = {}) {
  const h = realpathSync(testTempDir("workspace-"));
  const acme = checkout(join(h, "src", "acme-co"), "acme");
  const other = checkout(join(h, "src", "acme-console"), "acme-console");
  mkdirSync(join(h, ".risa"));
  const machineFile = join(h, ".risa", "machine.json");
  const paths = repos ? repos(h) : [acme, other];
  writeFileSync(
    machineFile,
    `${JSON.stringify({ repos: paths.map((path) => ({ path, work: true })) }, null, 2)}\n`,
  );
  /** @type {Record<string, string | undefined>} */
  const env = {
    HOME: h,
    RISA_MACHINE_CONFIG: machineFile,
    RISA_SERVICES_CONFIG: join(h, ".risa", "services.json"),
  };
  const plan = () => migratePlan({ machine: loadMachineConfig({ env }), env });
  return { h, acme, console: other, machineFile, env, plan, root: join(h, "git", "risa-fleet") };
}

/** Readers that find nothing: blockers' every injectable reader. */
const quiet = {
  table: () => new Map(),
  cwdOf: () => null,
  busy: () => null,
  stayDown: stayDownMark,
  dispatcher: () => null,
  services: () => [],
  toolRoot: "/nowhere/release",
  jobTool: () => null,
};

describe("the plan", () => {
  it("sends each checkout to its configured name in the fleet folder, else its folder's name", () => {
    const f = home({ repos: (h) => [join(h, "src", "acme-co"), checkout(join(h, "src", "plain"), null)] });
    const plan = f.plan();
    expect(plan.root).toBe(f.root);
    expect(plan.problems).toEqual([]);
    expect(plan.repos.map((r) => [r.name, r.from, r.to, r.state])).toEqual([
      ["acme", f.acme, join(f.root, "acme"), "move"],
      ["plain", join(f.h, "src", "plain"), join(f.root, "plain"), "move"],
    ]);
    expect(plan.steps.map((s) => s.kind)).toEqual([
      "move",
      "move",
      "worktrees",
      "worktrees",
      "state",
      "state",
      "config",
      "doc",
    ]);
    const moved = migratePlan({
      machine: loadMachineConfig({ env: f.env }),
      env: { ...f.env, RISA_WORKSPACE: join(f.h, "fleet") },
    });
    expect(moved.repos.map((r) => r.to)).toEqual([join(f.h, "fleet", "acme"), join(f.h, "fleet", "plain")]);
  });

  it("gives a services file a step only when it names a moved path", () => {
    const f = home();
    writeFileSync(
      f.env.RISA_SERVICES_CONFIG ?? "",
      JSON.stringify({ repos: [{ path: f.acme, services: {} }] }),
    );
    expect(f.plan().steps.filter((s) => s.kind === "config")).toHaveLength(2);
    writeFileSync(
      f.env.RISA_SERVICES_CONFIG ?? "",
      JSON.stringify({ repos: [{ path: "/else", services: {} }] }),
    );
    expect(f.plan().steps.filter((s) => s.kind === "config")).toHaveLength(1);
  });

  it("leaves a checkout already in the fleet folder there, and says when nothing moves", () => {
    const f = home({
      repos: (h) => [checkout(join(h, "git", "risa-fleet", "acme"), "acme"), join(h, "src", "acme-console")],
    });
    const plan = f.plan();
    expect(plan.repos.map((r) => r.state)).toEqual(["there", "move"]);
    expect(plan.steps.filter((s) => s.kind === "move").map((s) => s.id)).toEqual(["move:acme-console"]);

    const g = home({ repos: (h) => [checkout(join(h, "git", "risa-fleet", "acme"), "acme")] });
    expect(g.plan().steps).toEqual([]);
    /** @type {string[]} */
    const out = [];
    expect(
      main(["migrate", "--dry-run"], {
        env: g.env,
        out: (s) => out.push(s),
        err: (s) => out.push(s),
        readers: quiet,
        sessionState: SESSION_STATE,
        renameInRunLog,
      }),
    ).toBe(0);
    expect(out.some((l) => /nothing to move/i.test(l))).toBe(true);
  });

  it("names two projects with one name, an existing destination and no machine config as problems", () => {
    const twin = home({ repos: (h) => [join(h, "src", "acme-co"), checkout(join(h, "other", "x"), "acme")] });
    const twinPlan = twin.plan();
    expect(twinPlan.problems).toHaveLength(1);
    expect(twinPlan.problems[0]).toContain(join(twin.h, "other", "x"));

    const taken = home();
    mkdirSync(join(taken.root, "acme"), { recursive: true });
    const takenPlan = taken.plan();
    expect(takenPlan.problems).toHaveLength(1);
    expect(takenPlan.problems[0]).toContain(join(taken.root, "acme"));

    const none = migratePlan({
      machine: null,
      env: { HOME: taken.h, RISA_MACHINE_CONFIG: join(taken.h, "none.json") },
    });
    expect(none.problems).toHaveLength(1);
    expect(none.problems[0]).toContain(join(taken.h, "none.json"));

    for (const plan of [twinPlan, takenPlan, none]) {
      const lines = dryRunLines({ plan, blocked: [], mentions: [] });
      for (const p of plan.problems) expect(lines).toContain(`  ${p}`);
    }
  });
});

describe("the blockers", () => {
  it("names a live Claude process outside every project from the real process table, until it ends", async () => {
    const f = home();
    const bin = join(f.h, "bin");
    mkdirSync(bin);
    const name = `claude-ws-${process.pid}`;
    const stub = join(bin, name);
    writeFileSync(stub, "#!/bin/bash\nsleep 60\n");
    chmodSync(stub, 0o755);
    const elsewhere = join(f.h, "elsewhere");
    mkdirSync(elsewhere);
    const child = spawnGroup(stub, [], { cwd: elsewhere, stdio: "ignore", limit: 60 });
    const pid = /** @type {number} */ (child.pid);
    const plan = f.plan();
    const named = () =>
      blockers({
        ...quiet,
        plan,
        env: { ...f.env, RISA_CLAUDE_BIN: name },
        table: processTable,
        cwdOf: undefined,
      });
    const until = async (/** @type {() => boolean} */ ok) => {
      for (let i = 0; i < 100 && !ok(); i++) await new Promise((r) => setTimeout(r, 50));
    };
    await until(() => processTable().has(pid));
    expect(named().some((l) => l.includes(`pid ${pid}`))).toBe(true);
    child.stopGroup();
    await until(() => !processTable().has(pid));
    expect(named().some((l) => l.includes(`pid ${pid}`))).toBe(false);
  });

  it("names each thing that runs, with its command, and nothing when nothing runs", () => {
    const f = home();
    const plan = f.plan();
    expect(blockers({ ...quiet, plan, env: f.env })).toEqual([]);

    const worktree = join(f.acme, ".loops", "acme-1");
    mkdirSync(worktree, { recursive: true });
    const table = new Map([
      [101, { ppid: 1, args: "/opt/bin/claude-stub --resume" }],
      [102, { ppid: 1, args: "claude-stub" }],
      [103, { ppid: 1, args: "/bin/bash /rel/loops/prd.sh watchdog" }],
      [104, { ppid: 1, args: "node /rel/loops/watchdog.mjs --main /x" }],
      [105, { ppid: 1, args: "/usr/bin/vim notes" }],
      [106, { ppid: 1, args: "node /rel/loops/dispatch/watchdog.ts --main /x" }],
    ]);
    const lines = blockers({
      ...quiet,
      plan,
      env: { ...f.env, RISA_CLAUDE_BIN: "claude-stub" },
      table: () => table,
      cwdOf: (pid) => (pid === 101 ? join(f.h, "elsewhere") : pid === 102 ? worktree : null),
      busy: () => "a check runs: lease 1: acme-1",
      dispatcher: (dir) => (dir === f.acme ? { pid: 4242, stop: "risa dispatch --stop" } : null),
      services: (dir) => (dir === f.console ? [{ name: "web", pid: 777 }] : []),
    });
    const has = (/** @type {string[]} */ ...parts) => lines.some((l) => parts.every((p) => l.includes(p)));
    // A pid by its own "(pid N" token: a bare "105" also matches the temp home's path, which
    // carries this test process's pid (RISA-2377).
    const pid = (/** @type {number} */ n, /** @type {string[]} */ ...parts) =>
      lines.some((l) => new RegExp(`\\(pid ${n}[,)]`).test(l) && parts.every((p) => l.includes(p)));
    expect(pid(101, "kill 101")).toBe(true);
    expect(pid(102, worktree, "kill 102")).toBe(true);
    expect(pid(103)).toBe(true);
    expect(pid(104)).toBe(true);
    expect(pid(105)).toBe(false);
    expect(pid(106)).toBe(true);
    expect(has(f.acme, "risa down --stay")).toBe(true);
    expect(has(f.console, "risa down --stay")).toBe(false);
    expect(has("4242", "risa dispatch --stop")).toBe(true);
    expect(has("a check runs")).toBe(true);
    expect(has("risa service stop web")).toBe(true);
    expect(lines).toHaveLength(9);
  });

  it("checks a project found only at its destination there", () => {
    const f = home({ repos: (h) => [join(h, "src", "acme-co"), join(h, "src", "gone")] });
    const plan = f.plan();
    const to = join(f.root, "gone");
    mkdirSync(join(to, ".loops"), { recursive: true });
    /** @type {string[]} */
    const asked = [];
    const lines = blockers({ ...quiet, plan, env: f.env, services: (dir) => (asked.push(dir), []) });
    expect(asked).toEqual([f.acme, to]);
    expect(lines.some((l) => l.includes(to) && l.includes("risa down --stay"))).toBe(true);
    writeFileSync(join(to, ".loops", ".stay-down.json"), "{}\n");
    expect(blockers({ ...quiet, plan, env: f.env })).toEqual([]);
  });

  it("names Risa running from a checkout to move, by its folder or the autostart job's", () => {
    const f = home();
    const plan = f.plan();
    const own = blockers({ ...quiet, plan, env: f.env, toolRoot: f.acme });
    expect(own).toHaveLength(1);
    expect(own[0]).toContain("risa install");
    const job = blockers({ ...quiet, plan, env: f.env, jobTool: () => f.console });
    expect(job).toHaveLength(1);
    expect(job[0]).toContain("risa install");
    const release = join(f.h, ".risa", "releases", "v0.9.0");
    mkdirSync(release, { recursive: true });
    expect(blockers({ ...quiet, plan, env: f.env, toolRoot: release, jobTool: () => release })).toEqual([]);
  });
});

describe("the other mentions", () => {
  it("lists a Claude settings file and a checkout's local settings naming an old path, and no other", () => {
    const f = home();
    const plan = f.plan();
    const settings = join(f.h, ".claude", "settings.json");
    mkdirSync(join(f.h, ".claude"));
    writeFileSync(settings, JSON.stringify({ permissions: { allow: [`Read(${f.acme}/**)`] } }));
    const local = join(f.console, ".claude", "settings.local.json");
    mkdirSync(join(f.console, ".claude"));
    writeFileSync(local, JSON.stringify({ dir: f.console }));
    const other = join(f.acme, ".claude", "settings.local.json");
    mkdirSync(join(f.acme, ".claude"));
    writeFileSync(other, JSON.stringify({ dir: `${f.acme}-old` }));
    writeFileSync(join(f.h, ".risa", "ports.json"), JSON.stringify({ at: f.acme }));
    expect(otherMentions(plan, f.env).sort()).toEqual(
      [join(f.h, ".risa", "ports.json"), settings, local].sort(),
    );
  });
});

describe("a read that fails", () => {
  it("says so for an unreadable services file and finishes the move as before", () => {
    const f = home();
    mkdirSync(f.env.RISA_SERVICES_CONFIG ?? "");
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      expect(
        main(["migrate"], {
          env: f.env,
          out: () => {},
          err: () => {},
          readers: quiet,
          sessionState: SESSION_STATE,
          renameInRunLog,
        }),
      ).toBe(0);
      expect(spy.mock.calls.flat().join("\n")).toContain("workspace: can't read the services file");
    } finally {
      spy.mockRestore();
    }
    expect(existsSync(join(f.root, "acme"))).toBe(true);
  });
});

describe("editJsonFile", () => {
  it("keeps unknown keys and the file's mode, and leaves the file whole when the edit throws", () => {
    const dir = testTempDir("workspace-json-");
    const file = join(dir, "machine.json");
    const text = `${JSON.stringify({ repos: [{ path: "/a", work: true }], later: { x: 1 } }, null, 2)}\n`;
    writeFileSync(file, text);
    chmodSync(file, 0o600);
    editJsonFile(file, (v) => {
      v.repos[0].path = "/b";
    });
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({
      repos: [{ path: "/b", work: true }],
      later: { x: 1 },
    });
    expect(statSync(file).mode & 0o777).toBe(0o600);
    const before = readFileSync(file, "utf8");
    expect(() =>
      editJsonFile(file, () => {
        throw new Error("no");
      }),
    ).toThrow("no");
    expect(readFileSync(file, "utf8")).toBe(before);
    expect(readdirSync(dir)).toEqual(["machine.json"]);
  });
});

describe("the command, run through bin/risa", () => {
  /** Every path under DIR with its file's bytes (a folder: its name alone). */
  const snapshot = (/** @type {string} */ dir) => {
    /** @type {string[]} */
    const out = [];
    const walk = (/** @type {string} */ d) => {
      for (const n of readdirSync(d).sort()) {
        const p = join(d, n);
        if (statSync(p).isDirectory()) {
          out.push(`${p}/`);
          walk(p);
        } else out.push(`${p} ${readFileSync(p, "base64")}`);
      }
    };
    walk(dir);
    return out;
  };

  it("prints the moves from a folder that is no repo and changes nothing; a wrong word exits 2", () => {
    const f = home();
    writeFileSync(
      f.env.RISA_SERVICES_CONFIG ?? "",
      `${JSON.stringify({ repos: [{ path: f.acme, services: {} }] })}\n`,
    );
    const env = {
      ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("RISA_"))),
      ...f.env,
      RISA_CLAUDE_BIN: `claude-ws-none-${process.pid}`,
      RISA_LEASE_ROOT: join(f.h, "no-leases"),
    };
    const before = snapshot(f.h);
    const run = (/** @type {string[]} */ ...args) =>
      runGroup(join(ROOT, "bin", "risa"), ["workspace", ...args], {
        cwd: f.h,
        env,
        encoding: "utf8",
        limit: 60,
      });
    const dry = run("migrate", "--dry-run");
    expect(dry.status, String(dry.stderr)).toBe(0);
    expect(dry.stdout).toContain(`${f.acme} -> ${join(f.root, "acme")}`);
    expect(dry.stdout).toContain(`${f.console} -> ${join(f.root, "acme-console")}`);
    expect(run("migrate", "--bogus").status).toBe(2);
    expect(run().status).toBe(2);
    expect(run("nosuch").status).toBe(2);
    expect(snapshot(f.h)).toEqual(before);
    expect(existsSync(f.root)).toBe(false);
  });
});
