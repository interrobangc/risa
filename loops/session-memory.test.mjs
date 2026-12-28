// Memory at a session's start and end (session.sh, backlog memory sync --when): a tool
// repo (these scripts and backlog/ copied in), a project with an inbox store (a temp bare
// repo), one without, a throwaway machine config giving both a Claude config folder, and
// a stub claude that records the memory folder it saw, may write a file into it, and
// answers `--bg` and `agents --json` for a headless start. Nothing reads ~/.claude,
// ~/.risa or this checkout's store.
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { BRANCH } from "./store/private-store-read.ts";
import { storeFor } from "./store/private-store-write.ts";
import { syncMemory } from "./providers/door.ts";
import { FIXTURE_CONFIG } from "./test-support/config-fixture.mjs";
import { projectFolder } from "./test-support/transcripts.ts";
import { BASE, scaledWait } from "./test-support/test-limits.mjs";
import { useCompileCache } from "./test-support/compile-cache.ts";
import { copyBacklog } from "./test-support/test-backlog-files.mjs";
import { SESSION_SH, copyLoops } from "./test-support/test-loops-files.mjs";
import { removeTemp, runGroup, spawnGroup, tempDir } from "./test-support/test-temp.mjs";

vi.setConfig({ hookTimeout: scaledWait(BASE.hookTimeout) });

const IDENTITY = {
  GIT_AUTHOR_NAME: "T",
  GIT_AUTHOR_EMAIL: "t@example.com",
  GIT_COMMITTER_NAME: "T",
  GIT_COMMITTER_EMAIL: "t@example.com",
};
const FILE = "acme/memory.json";

const STUB = `#!/usr/bin/env node
const fs = require("fs"), path = require("path");
const S = process.env.STUB_STATE, M = process.env.STUB_MEMORY, a = process.argv.slice(2);
const rowFile = path.join(S, "row.json");
if (a[0] === "agents") {
  console.log(JSON.stringify(fs.existsSync(rowFile) ? [JSON.parse(fs.readFileSync(rowFile, "utf8"))] : []));
  process.exit(0);
}
if (a[0] === "stop") process.exit(0);
let names = [];
try { names = fs.readdirSync(M).filter((n) => n.endsWith(".md")).sort(); } catch {}
fs.writeFileSync(path.join(S, "seen.json"),
  JSON.stringify(Object.fromEntries(names.map((n) => [n, fs.readFileSync(path.join(M, n), "utf8")]))));
if (a[0] === "--bg") {
  const i = a.indexOf("--session-id"), sid = a[i + 1], id = sid.slice(0, 8);
  console.log("backgrounded · " + id + " · prd");
  fs.writeFileSync(rowFile, JSON.stringify({ pid: Number(process.env.STUB_PID), id, cwd: process.cwd(),
    kind: "background", startedAt: Date.now(), sessionId: sid, name: "prd", status: "busy", state: "working" }));
  process.exit(0);
}
if (process.env.STUB_WRITE) {
  fs.mkdirSync(M, { recursive: true });
  fs.writeFileSync(path.join(M, "written.md"), "written in the session\\n");
}
process.exit(Number(process.env.STUB_EXIT || 0));
`;

/** @type {string} */ let root;
/** @type {string} */ let tool;
/** @type {string} */ let project;
/** @type {string} */ let plain;
/** @type {string} */ let state;
/** @type {string} */ let storeRemote;
/** @type {string} */ let clones;
/** @type {NodeJS.ProcessEnv} */ let env;

/** A throwaway repo at DIR with the fixture config, named NAME, plus EXTRA keys. */
function repo(/** @type {string} */ dir, /** @type {string} */ name, extra = {}) {
  mkdirSync(dir, { recursive: true });
  execFileSync("git", ["init", "-q", "-b", "dev", dir]);
  setConfig(dir, name, extra);
  for (const f of ["tiers.json", "check-plan-rules.json", "brake-list.txt", "quarantine.txt"])
    if (existsSync(join(FIXTURE_CONFIG, "..", f))) copyFileSync(join(FIXTURE_CONFIG, "..", f), join(dir, f));
}
function setConfig(/** @type {string} */ dir, /** @type {string} */ name, extra = {}) {
  const config = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));
  writeFileSync(join(dir, "risa.json"), JSON.stringify({ ...config, name, ...extra }, null, 2));
}
/** The memory folder of DIR's main checkout under the machine config's Claude folder. */
const memoryOf = (/** @type {string} */ dir) => join(root, "acct", "projects", projectFolder(dir), "memory");
/** The store's memory files, read through a clone of its own. */
const stored = () =>
  JSON.parse(
    storeFor(storeRemote, { env: { ...env, RISA_INBOX_STORE: join(root, "reader") } }).read(FILE) ??
      '{"files":{}}',
  ).files;
const seen = () => JSON.parse(readFileSync(join(state, "seen.json"), "utf8"));
/** session.sh NAME in DIR, with EXTRA env and session.sh OPTS. */
const session = (/** @type {string} */ dir, extra = {}, /** @type {string[]} */ opts = []) =>
  runGroup("bash", [join(tool, "loops/sessions/session.sh"), "prd-quay", ...opts, "--", "a prompt"], {
    cwd: dir,
    encoding: "utf8",
    env: { ...env, STUB_MEMORY: memoryOf(dir), ...extra },
  });
const memoryLines = (/** @type {string} */ stderr) => stderr.split("\n").filter((l) => /^memory/.test(l));

const compileCache = useCompileCache();
beforeAll(() => {
  root = realpathSync(tempDir("session-memory-test-"));
  tool = join(root, "tool");
  project = join(root, "acme");
  plain = join(root, "acme-console");
  state = join(root, "state");
  storeRemote = join(root, "store.git");
  clones = join(root, "clones");
  repo(tool, "tool");
  copyLoops(tool, {
    roots: [...SESSION_SH.roots, "loops/sessions/headless.ts"],
    extra: [...SESSION_SH.extra, "backlog-config.sh"],
  });
  copyBacklog(tool);
  repo(project, "acme", { inbox: { repo: storeRemote } });
  repo(plain, "acme-console");
  const stub = join(root, "claude-stub");
  writeFileSync(stub, STUB);
  chmodSync(stub, 0o755);
  const machine = join(root, "machine.json");
  const acct = join(root, "acct");
  writeFileSync(
    machine,
    JSON.stringify({
      repos: [
        { path: tool },
        { path: project, claudeConfigDir: acct },
        { path: plain, claudeConfigDir: acct },
      ],
    }),
  );
  env = {
    ...process.env,
    ...compileCache(root),
    ...IDENTITY,
    RISA_MACHINE_CONFIG: machine,
    RISA_CLAUDE_BIN: stub,
    RISA_INBOX_STORE: clones,
    RISA_INBOX_STORE_BACKOFF_MS: "0",
    RISA_MACHINE_NAME: "harbor",
    RISA_HEADLESS_WAIT: "5",
    STUB_STATE: state,
  };
  for (const k of [
    "RISA_CONFIG",
    "RISA_CONFIG_FOUND",
    "RISA_MAIN",
    "RISA_SESSIONS_DIR",
    "CLAUDE_CONFIG_DIR",
    "RISA_MEMORY_SYNC",
    "RISA_CLAUDE_PROJECTS",
  ])
    delete env[k];
}, scaledWait(60_000));
afterAll(() => {
  if (root) removeTemp(root);
});
beforeEach(() => {
  for (const d of [state, clones, join(root, "acct"), join(root, "reader"), storeRemote])
    rmSync(d, { recursive: true, force: true });
  mkdirSync(state);
  execFileSync("git", ["init", "-q", "--bare", "-b", BRANCH, storeRemote]);
  setConfig(project, "acme", { inbox: { repo: storeRemote } });
  for (const r of [project, plain]) rmSync(join(r, ".loops"), { recursive: true, force: true });
  // The other machine's memory, already in the store.
  storeFor(storeRemote, { env: { ...env, RISA_INBOX_STORE: join(root, "seed") } }).write(
    FILE,
    () => `${JSON.stringify({ files: { "tabs.md": "tabs over spaces\n" } })}\n`,
    "seed",
    { log: () => {} },
  );
  rmSync(join(root, "seed"), { recursive: true, force: true });
});

describe("session.sh's memory sync", () => {
  it("a tab session takes the store's file before claude, sends what it wrote after, and exits with claude's code", () => {
    const r = session(project, { STUB_WRITE: "1", STUB_EXIT: "3" });
    expect(memoryLines(r.stderr)).toEqual([]);
    expect(r.status).toBe(3);
    expect(seen()).toEqual({ "tabs.md": "tabs over spaces\n" });
    expect(stored()).toEqual({ "tabs.md": "tabs over spaces\n", "written.md": "written in the session\n" });
  });

  it("a headless start syncs too", () => {
    // The background session's process: the row the stub lists names it.
    const bg = spawnGroup("sleep", ["600"], { stdio: "ignore" });
    const r = session(project, { STUB_PID: String(bg.pid) }, ["--headless"]);
    expect(r.status).toBe(0);
    expect(seen()).toEqual({ "tabs.md": "tabs over spaces\n" });
  });

  it("with the store unreachable, the session runs, one line says so, and claude's code stands", () => {
    setConfig(project, "acme", { inbox: { repo: join(root, "gone.git") } });
    const r = session(project, { STUB_EXIT: "4" });
    expect(r.status).toBe(4);
    expect(seen()).toEqual({});
    const lines = memoryLines(r.stderr);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/^memory: not synced \(.+\)$/);
  });

  it("a second start within ten minutes with nothing changed, and an end with nothing changed, read no store", () => {
    expect(session(project).status).toBe(0);
    expect(existsSync(clones)).toBe(true);
    rmSync(clones, { recursive: true, force: true });
    const r = session(project);
    expect(r.status).toBe(0);
    expect(memoryLines(r.stderr)).toEqual([]);
    expect(seen()).toEqual({ "tabs.md": "tabs over spaces\n" });
    expect(existsSync(clones)).toBe(false);
  });

  it("a start past ten minutes, or an end after a change, reads the store again", () => {
    expect(session(project).status).toBe(0);
    const config = { name: "acme", inbox: { repo: storeRemote } };
    const opts = { env, configDir: join(root, "acct"), sleep: () => {} };
    const later = () => new Date(Date.now() + 11 * 60_000);
    expect(syncMemory(config, project, { ...opts, when: "start" }).status).toBe("fresh");
    expect(syncMemory(config, project, { ...opts, when: "end" }).status).toBe("unchanged");
    expect(syncMemory(config, project, { ...opts, when: "start", now: later }).status).toBe("synced");
    writeFileSync(join(memoryOf(project), "late.md"), "a late change\n");
    expect(syncMemory(config, project, { ...opts, when: "end" }).status).toBe("synced");
    expect(stored()["late.md"]).toBe("a late change\n");
  });

  it(
    "a start sync past its bound is stopped with all it started, inside the session's group, and frees its lock (RISA-2007)",
    () => {
      // A tool copy whose `backlog memory sync` starts a child that takes the sync's lock,
      // records both pids and their process groups, and neither ever answers.
      const held = join(root, "held-tool");
      rmSync(held, { recursive: true, force: true });
      cpSync(tool, held, { recursive: true });
      const lockFile = join(dirname(memoryOf(project)), "memory.risa-lock");
      const pids = join(state, "pids.json");
      rmSync(pids, { force: true });
      const child = `const fs = require("fs"), { execFileSync } = require("child_process");
fs.mkdirSync(${JSON.stringify(dirname(lockFile))}, { recursive: true });
fs.writeFileSync(${JSON.stringify(lockFile)}, process.pid + "\\n", { flag: "wx" });
const both = [process.ppid, process.pid];
const pgids = both.map((p) => Number(execFileSync("ps", ["-o", "pgid=", "-p", String(p)], { encoding: "utf8" }).trim()));
fs.writeFileSync(${JSON.stringify(pids)}, JSON.stringify({ both, pgids }));
setInterval(() => {}, 1 << 30);`;
      writeFileSync(
        join(held, "loops/commands/backlog-front.ts"),
        `import { spawn } from "node:child_process";\nspawn(process.execPath, ["-e", ${JSON.stringify(child)}], { stdio: "ignore" });\nsetInterval(() => {}, 1 << 30);\n`,
      );
      const running = (/** @type {number} */ pid) => {
        try {
          process.kill(pid, 0);
        } catch {
          return false;
        }
        return !/^(Z|$)/.test(
          runGroup("ps", ["-o", "stat=", "-p", String(pid)], { encoding: "utf8" }).stdout.trim(),
        );
      };
      // The session's group is held to the end: a process left in it still counts. The
      // bound is wide (10 s) so the fixture's two node starts record their pids well
      // before it, even on a loaded runner: no barrier can hold the watchdog's clock.
      const r = runGroup("bash", [join(held, "loops/sessions/session.sh"), "prd-quay", "--", "a prompt"], {
        cwd: project,
        encoding: "utf8",
        hold: true,
        env: { ...env, STUB_MEMORY: memoryOf(project), RISA_START_STEP_TIMEOUT: "10" },
      });
      /** @type {number[]} */ let both = [];
      try {
        expect(r.stderr).toMatch(/start step memory gave no answer in 10s/);
        expect(r.status).toBe(0);
        if (!existsSync(pids))
          throw new Error(`the fixture recorded no pids before the 10 s bound: ${pids} is missing`);
        const got = JSON.parse(readFileSync(pids, "utf8"));
        both = got.both;
        // runGroup's command leads its group: the session's group is its pid.
        expect(got.pgids).toEqual([r.pid, r.pid]);
        expect(both.filter(running)).toEqual([]);
        const config = { name: "acme", inbox: { repo: storeRemote } };
        expect(
          syncMemory(config, project, { env, configDir: join(root, "acct"), sleep: () => {} }).status,
        ).toBe("synced");
      } finally {
        r.stopGroup();
        for (const pid of both) if (running(pid)) process.kill(pid, "SIGKILL");
      }
    },
    scaledWait(BASE.testTimeout * 2),
  );

  it("a project with no store, and RISA_MEMORY_SYNC=off, sync nothing and touch no store", () => {
    for (const [dir, extra] of /** @type {const} */ ([
      [plain, {}],
      [project, { RISA_MEMORY_SYNC: "off" }],
    ])) {
      const r = session(dir, { STUB_WRITE: "1", ...extra });
      expect(r.status).toBe(0);
      expect(memoryLines(r.stderr)).toEqual([]);
      expect(seen()).toEqual({});
      expect(existsSync(clones)).toBe(false);
    }
    expect(stored()).toEqual({ "tabs.md": "tabs over spaces\n" });
  });
});
