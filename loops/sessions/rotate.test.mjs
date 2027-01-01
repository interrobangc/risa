// Rotation's pure part (sessions/rotate.ts, rotate-facts.ts) and `pnpm prd rotate` (rotate.sh), against
// test-support/rotate-fixture.mjs's throwaway repo and stub claude. One case runs a whole rotation;
// the others stop at the rotate-into line rotate starts (stubStarts). The rest of rotation's
// tests: commands/close-verdict (whether a hand-over closes), rotate-standing (a standing topic's run), rotate-into (rotate-into.sh),
// rotate-self (--self and the inbox session) and rm-done (`pnpm prd rm`'s done
// flag), split so Vitest's workers spread them.
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { briefProblem, handoffOutcome, rotateInto } from "./rotate-facts.ts";
import { contextHold } from "./rotate.ts";
import { doneFlags } from "../landing/door.ts";
import { adapterFor, oursAbove } from "../providers/door.ts";
import { namedTarget, resumedRecord } from "./record-target.ts";
import { START_ROUNDING_MS } from "../shared/processes.ts";
import { runGroup, testTempDir } from "../test-support/test-temp.mjs";
import { BASE, scaledWait } from "../test-support/test-limits.mjs";
import { BRANCH } from "../store/private-store-read.ts";
import {
  git,
  plan,
  MERGED,
  root,
  main,
  loops,
  stub,
  env,
  state,
  backlog,
  wt,
  scripts,
  record,
  stubPid,
  stateFile,
  run,
  liveSession,
  seededSession,
  stubStarts,
  rotatedInto,
  sessions,
  shown,
  finish,
  useRotateRepo,
} from "../test-support/rotate-fixture.mjs";
import { lineWith } from "../test-support/line-with.ts";

// The limits follow the load as this file starts, not only as the run did (RISA-994).
vi.setConfig({ hookTimeout: scaledWait(BASE.hookTimeout) });
useRotateRepo();

/** A run log of the test's own (RISA_RUN_LOG), and the rotate events in it. */
const runLog = () => {
  const file = join(root, `run-log-${Math.random().toString(36).slice(2)}.jsonl`);
  return {
    env: { RISA_RUN_LOG: file },
    rotations: () =>
      existsSync(file)
        ? readFileSync(file, "utf8")
            .split("\n")
            .filter(Boolean)
            .map((l) => JSON.parse(l))
            .filter((e) => e.kind === "rotate")
        : [],
  };
};

/** prd-w's live session, its record as session.sh leaves it. */
const seededPrd = () => seededSession("prd-w", { kind: "prd", topic: "w" }, { dir: wt });

describe("the pure part", () => {
  it("marks done with the row's flags, never a standing or missing row", () => {
    const rows = [
      { topic: "a", flags: [] },
      { topic: "b", flags: ["hold", "alone"] },
      { topic: "c", flags: ["standing"] },
      { topic: "d", flags: ["done"] },
      { topic: "r", flags: ["replan", "alone"] },
    ];
    expect(doneFlags(rows, "a")).toEqual({ flags: ["done"] });
    expect(doneFlags(rows, "b")).toEqual({ flags: ["alone", "done"] });
    expect(doneFlags(rows, "c")).toEqual({ skip: lineWith(/^c .*standing/) });
    expect(doneFlags(rows, "d")).toEqual({ skip: lineWith(/^d .*done/) });
    expect(doneFlags(rows, "e")).toEqual({ skip: lineWith("no row e") });
    // Done wins over a replan: the flag goes with it.
    expect(doneFlags(rows, "r")).toEqual({ flags: ["alone", "done"] });
  });

  it("finds a brief file it can't use: missing, empty, or over 64 KB", () => {
    const file = join(root, `brief-${Math.random().toString(36).slice(2)}.md`);
    expect(briefProblem(file)).toMatch(/can't read\b/);
    writeFileSync(file, " \n");
    expect(briefProblem(file)).toMatch(/is empty/);
    writeFileSync(file, "x".repeat(64 * 1024 + 1));
    expect(briefProblem(file)).toMatch(/is over 64 KB/);
    writeFileSync(file, "x".repeat(64 * 1024));
    expect(briefProblem(file)).toBeNull();
    rmSync(file);
  });

  it("holds a context rotation for the slices still at work, until the hard limit", () => {
    const rows = [
      { n: 1, state: "merged (opus)" },
      { n: 3, state: "handed off d4e5" },
      { n: 4, state: "running (opus)" },
    ];
    // 1 merged, 3 handed off: done with; 4 running and 5 with no row: at work.
    expect(contextHold({ rows, slices: ["1", "3", "4", "5"], hard: 225_000 })).toEqual(["4", "5"]);
    expect(contextHold({ rows, slices: ["1", "3"], hard: 225_000 })).toEqual([]);
    // Under the hard limit (B-877: 166k) it holds; past it, or once marked over, it doesn't.
    expect(contextHold({ rows, slices: ["4"], record: { size: 166_000 }, hard: 225_000 })).toEqual(["4"]);
    expect(contextHold({ rows, slices: ["4"], record: { size: 230_000 }, hard: 225_000 })).toEqual([]);
    expect(
      contextHold({ rows, slices: ["4"], record: { size: 200_000, hardOverAt: "x" }, hard: 225_000 }),
    ).toEqual([]);
    // No table to read: every slice counts as at work.
    expect(contextHold({ rows: [], slices: ["2"], hard: 225_000 })).toEqual(["2"]);
  });
});

// The first case runs a whole rotation (a live session, rotate, rotate-into's background start and
// its wait for the old session to end): seconds on a loaded machine, past the 20 s default in a run
// of many such files, whose own load rises well past the reading (RISA-4314). The rest are rotate's
// own checks and the line it starts. The replan cases below carry the same limit.
describe("pnpm prd rotate", { timeout: scaledWait(60_000) }, () => {
  it("starts rotate-into in the background with the record's pid, which ends the session, in under half the node starts it took (RISA-3710)", async () => {
    const { s, pid } = await liveSession();
    const events = runLog();
    // A node on PATH that counts its starts. Before the fold a plain rotate ran twelve: plans
    // status, outstanding, held, sessions live, prd list, sessions get, run-through, session-names
    // display, the opener's two (dispatch/run.ts, host.ts) and the run log's one. The rotate-into
    // it starts in the background (its own, rotate-into.test.mjs) counts for none: a start under it
    // goes uncounted.
    const shim = join(root, "node-count");
    const starts = join(state, "node-starts");
    mkdirSync(shim, { recursive: true });
    writeFileSync(
      join(shim, "node"),
      [
        "#!/usr/bin/env bash",
        "p=$PPID",
        `while ((p > 1 && p != ${process.pid})); do`,
        '  read -r up line < <(ps -o ppid=,command= -p "$p") || break',
        `  [[ $line != *rotate-into.sh* ]] || exec ${JSON.stringify(process.execPath)} "$@"`,
        "  p=$up",
        "done",
        'echo x >> "$NODE_STARTS"',
        `exec ${JSON.stringify(process.execPath)} "$@"`,
        "",
      ].join("\n"),
    );
    chmodSync(join(shim, "node"), 0o755);
    const r = run("sessions/rotate.sh", ["w", "--reason", "slow now"], {
      ...events.env,
      PATH: `${shim}:${env.PATH}`,
      NODE_STARTS: starts,
    });
    expect(r.status, r.stderr).toBe(0);
    expect(readFileSync(starts, "utf8").trim().split("\n").length).toBeLessThanOrEqual(6);
    // An orchestrator's fresh session wears its own name, no persona (RISA-1688).
    const as = `"${shown("prd-w", "prd", "prd-w")}"`;
    expect(as).toMatch(/"prd-w \(.+\)"/);
    expect(r.stdout).toEqual(lineWith("prd-w", `pid ${pid}`, "record", as));
    // One rotate event (RISA-1040).
    expect(events.rotations()).toEqual([
      expect.objectContaining({
        kind: "rotate",
        topic: "w",
        name: "prd-w",
        outcome: "opened",
        midWave: false,
        reason: "slow now",
      }),
    ]);
    const log = join(sessions, "prd-w.rotate.log");
    expect(r.stdout).toEqual(lineWith("prd-w", log));
    const out = await rotatedInto("prd-w");
    expect(out.split("\n")[0]).toBe(
      `rotate-into line: cd ${wt} && ${scripts("sessions/rotate-into.sh")} prd-w ${pid} --reason slow\\ now`,
    );
    expect((await s.done).code).toBe(143);
    expect(record("prd-w").pid).not.toBe(pid);
  });

  describe("what it checks, and the line it starts", () => {
    stubStarts({ into: true });

    it("takes the calling shell's ancestor claude when there's no record", async () => {
      expect(
        spawnSync(stub, [], { cwd: wt, encoding: "utf8", env: { ...env, STUB_MODE: "rotate" } }).status,
      ).toBe(0);
      const out = stateFile("rotate.out");
      expect(stateFile("rotate.code").trim()).toBe("0");
      expect(out).toEqual(lineWith("prd-w", `pid ${stubPid()}`, "ancestor"));
      expect(out).toEqual(lineWith("rotate-into", "background"));
      expect((await rotatedInto("prd-w")).split("\n")[0]).toBe(
        `rotate-into line: cd ${wt} && ${scripts("sessions/rotate-into.sh")} prd-w ${stubPid()}`,
      );
    });

    it("refuses while a requested run has no verdict, naming it, and passes with --mid-wave", async () => {
      const bare = join(root, "origin.git");
      execFileSync("git", ["init", "-q", "--bare", bare]);
      git(main, "remote", "add", "origin", bare);
      const sha = git(main, "rev-parse", "dev");
      git(main, "push", "-q", "origin", `${sha}:refs/heads/ci/integration/prd-w`);
      const ghBin = join(root, "gh-bin");
      mkdirSync(ghBin, { recursive: true });
      const runs = JSON.stringify([
        {
          databaseId: 77,
          headSha: sha,
          status: "in_progress",
          url: "https://ci.example/77",
          workflowName: "CI",
        },
      ]);
      writeFileSync(join(ghBin, "gh"), `#!/usr/bin/env bash\ncat <<'J'\n${runs}\nJ\n`);
      chmodSync(join(ghBin, "gh"), 0o755);
      const withGh = { PATH: `${ghBin}:${env.PATH}` };
      try {
        const { pid } = await seededPrd();
        let r = run("sessions/rotate.sh", ["w"], withGh);
        expect(r.status).toBe(1);
        expect(r.stderr).toEqual(lineWith("ci/integration/prd-w", "https://ci.example/77"));
        r = run("sessions/rotate.sh", ["w", "--mid-wave"], withGh);
        expect(r.status, r.stderr).toBe(0);
        expect(await rotatedInto("prd-w")).toContain(` prd-w ${pid}\n`);
      } finally {
        git(main, "remote", "remove", "origin");
      }
    });

    it("refuses an uncommitted plan, and no session to end", () => {
      const planFile = join(wt, "plans/w-plan.md");
      writeFileSync(planFile, `${readFileSync(planFile, "utf8")}\nmore\n`);
      const log = runLog();
      let r = run("sessions/rotate.sh", ["w"], log.env);
      expect(r.status).toBe(1);
      expect(r.stderr).toEqual(lineWith("plans/w-plan.md", "uncommitted"));
      expect(log.rotations()).toEqual([
        expect.objectContaining({ topic: "w", name: "prd-w", outcome: "refused", line: r.stderr.trim() }),
      ]);
      git(wt, "checkout", "--", "plans/w-plan.md");

      // No record, from the main checkout: the ancestor doesn't count here.
      r = run("sessions/rotate.sh", ["w"]);
      expect(r.status).toBe(1);
      expect(r.stderr).toEqual(lineWith("prd-w", "record"));
      // From the worktree, with no claude above the shell.
      r = run("sessions/rotate.sh", [], {}, wt);
      expect(r.status).toBe(1);
      expect(r.stderr).toEqual(lineWith("prd-w", "claude"));
    });

    it("holds on a store topic's unsaved pulled plan, and goes ahead once saved", async () => {
      // A temp bare store holding fixture/s-{prd,plan}.md, a config with inbox.planning on it, and
      // a PRD worktree of s with no plan in the repo: the pull fills it, excluded from git.
      const remote = join(root, "plan-store.git");
      const seed = join(root, "plan-store-seed");
      const id = ["-c", "user.email=test@example.com", "-c", "user.name=Test", "-c", "commit.gpgsign=false"];
      execFileSync("git", ["init", "-q", "--bare", remote]);
      execFileSync("git", ["init", "-q", seed]);
      mkdirSync(join(seed, "fixture"));
      writeFileSync(join(seed, "fixture/s-prd.md"), "# PRD: s\n");
      writeFileSync(join(seed, "fixture/s-plan.md"), plan(`${MERGED}\n| 3 | 2 | not started | |`));
      git(seed, "add", ".");
      execFileSync("git", ["-C", seed, ...id, "commit", "-q", "-m", "seed"]);
      git(seed, "push", "-q", remote, `HEAD:${BRANCH}`);
      const config = join(root, "store-config.json");
      const raw = JSON.parse(readFileSync(env.RISA_CONFIG, "utf8"));
      writeFileSync(config, JSON.stringify({ ...raw, inbox: { repo: remote, planning: true } }, null, 2));
      const storeEnv = {
        RISA_CONFIG: config,
        RISA_INBOX_STORE: join(root, "plan-store-clones"),
        RISA_MACHINE_CONFIG: join(root, "no-machine.json"),
        GIT_AUTHOR_NAME: "Test",
        GIT_AUTHOR_EMAIL: "test@example.com",
        GIT_COMMITTER_NAME: "Test",
        GIT_COMMITTER_EMAIL: "test@example.com",
      };
      const swt = join(loops, "s");
      git(main, "worktree", "add", "-q", "-b", "prd/s", swt, "dev");
      const plans = (...args) =>
        spawnSync("node", [join(main, "loops/commands/backlog-front.ts"), "plans", ...args], {
          cwd: swt,
          encoding: "utf8",
          env: { ...env, ...storeEnv },
        });
      try {
        expect(plans("pull", "s").status).toBe(0);
        const planFile = join(swt, "plans/s-plan.md");
        writeFileSync(planFile, `${readFileSync(planFile, "utf8")}\nmore\n`);
        expect(git(swt, "status", "--porcelain")).toBe("");
        const log = runLog();
        let r = run("sessions/rotate.sh", ["s"], { ...storeEnv, ...log.env });
        expect(r.status).toBe(1);
        expect(r.stderr).toEqual(lineWith("rotate: ", "unsaved", "pnpm backlog plans save s"));
        expect(log.rotations()).toEqual([
          expect.objectContaining({ topic: "s", name: "prd-s", outcome: "refused", line: r.stderr.trim() }),
        ]);
        r = run("sessions/rotate.sh", ["s", "--mid-wave"], storeEnv);
        expect(r.status).toBe(1);
        expect(r.stderr).toEqual(lineWith("rotate: ", "unsaved", "(plan)"));

        expect(plans("save", "s").status).toBe(0);
        const { pid } = await seededSession("prd-s", { kind: "prd", topic: "s" }, { dir: swt });
        r = run("sessions/rotate.sh", ["s"], storeEnv);
        expect([r.status, r.stderr]).toEqual([0, ""]);
        expect(await rotatedInto("prd-s")).toContain(` prd-s ${pid}\n`);
      } finally {
        git(main, "worktree", "remove", "--force", swt);
        git(main, "branch", "-D", "prd/s");
      }
    });

    it("hands the model named on to an orchestrator's and a planner's hand-over, and refuses one nothing runs, ending nothing", async () => {
      const planDir = join(loops, "plan-w");
      git(main, "worktree", "add", "-q", "--detach", planDir, "dev");
      try {
        for (const [name, kind, dir] of [
          ["prd-w", "prd", wt],
          ["plan-w", "plan", planDir],
        ]) {
          rmSync(join(state, "ready"), { force: true });
          const live = await seededSession(name, { kind, topic: "w" }, { dir });
          try {
            if (kind === "plan") {
              const bad = run("sessions/rotate.sh", [name, "--model", "warble-3"]);
              expect(bad.status).toBe(1);
              expect(bad.stderr).toMatch(/warble-3.*nothing was ended/);
              expect(existsSync(join(sessions, `${name}.rotate.log`))).toBe(false);
            }
            const r = run("sessions/rotate.sh", [name, "--model=haiku"]);
            expect([r.status, r.stderr]).toEqual([0, ""]);
            expect(await rotatedInto(name)).toContain(` ${name} ${live.pid} --model haiku\n`);
          } finally {
            await finish(live);
          }
        }
      } finally {
        git(main, "worktree", "remove", "--force", planDir);
      }
    });

    // Slice 3's row is "not started": its agent would be cut off (B-877).
    describe("a mid-wave rotation with a slice still at work", () => {
      const slice = () => join(loops, "w-3");
      const sizeFile = () => join(loops, ".context/prd-w.json");
      beforeEach(() => {
        git(main, "worktree", "add", "-q", "-b", "slice/w/3", slice(), "prd/w");
      });
      afterEach(() => {
        rmSync(sizeFile(), { force: true });
        git(main, "worktree", "remove", "--force", slice());
        git(main, "branch", "-D", "slice/w/3");
      });

      it("holds a context rotation, not a swap's hand-off, until the hard limit", async () => {
        const { pid } = await seededPrd();
        const context = ["w", "--mid-wave", "--reason", "context"];
        let r = run("sessions/rotate.sh", context);
        expect(r.status).toBe(1);
        expect(r.stderr).toContain("(3)");
        expect(existsSync(join(sessions, "prd-w.rotate.log"))).toBe(false);
        // Any other reason goes ahead: an account swap's hand-off (handOffLine).
        r = run("commands/cli.ts", ["rotate", "w", "--mid-wave", "--reason", "swap"]);
        expect([r.status, r.stderr]).toEqual([0, ""]);
        expect(r.stdout).toEqual(lineWith(`pid ${pid}`, "record"));
        expect(r.stdout).toEqual(lineWith("mid-wave", "w-3"));
        expect(await rotatedInto("prd-w")).toContain(` prd-w ${pid} --reason swap\n`);
        // Past the hard limit, a context rotation goes ahead.
        mkdirSync(join(loops, ".context"), { recursive: true });
        writeFileSync(
          sizeFile(),
          JSON.stringify({ pid, size: 230_000, hardOverAt: new Date().toISOString() }),
        );
        r = run("sessions/rotate.sh", context);
        expect(r.status, r.stderr).toBe(0);
        expect(r.stdout).toEqual(lineWith("mid-wave", "w-3"));
        expect(await rotatedInto("prd-w")).toContain(` prd-w ${pid} --reason context\n`);
      });
    });
  });
});

describe("which claude rotate ends (RISA-4268, RISA-4366)", () => {
  const live = () => true;

  it("takes the named record's pid over the calling shell's ancestor, another session's claude", () => {
    const records = [{ name: "coordinator", record: { pid: 49775, kind: "backlog" } }];
    expect(namedTarget("prd-w", { recordPid: 45566, ancestor: 49775, records, live })).toEqual({
      pid: 45566,
      how: "record",
    });
  });

  it("with no record for the name, refuses an ancestor that has its own record, else takes it", () => {
    const records = [{ name: "coordinator", record: { pid: 49775, kind: "backlog" } }];
    expect(namedTarget("prd-w", { recordPid: null, ancestor: 49775, records, live })).toHaveProperty(
      "refuse",
    );
    expect(namedTarget("prd-w", { recordPid: null, ancestor: 49775, records, live: () => false })).toEqual({
      pid: 49775,
      how: "ancestor",
    });
    expect(namedTarget("prd-w", { recordPid: null, ancestor: null, records, live })).toEqual({ none: true });
  });

  it("counts a background session's versioned claude binary with --resume as claude, never the daemon", () => {
    const table = new Map([
      [300, { ppid: 200, args: "node loops/sessions/sessions.ts caller" }],
      [200, { ppid: 100, args: "/bin/zsh -c risa rotate --self" }],
      [100, { ppid: 50, args: "/Users/x/.local/share/claude/versions/2.1.90 --resume 0d5c.jsonl" }],
      [50, { ppid: 1, args: "/Users/x/.local/share/claude/versions/2.1.90 daemon run" }],
    ]);
    expect(oursAbove(300, table, { env: {}, background: true })).toBe(100);
    // A walk whose answer is signalled never takes it (RISA-4249).
    expect(oursAbove(300, table, { env: {} })).toBeNull();
    table.set(200, { ppid: 50, args: "/bin/zsh -c risa rotate --self" });
    expect(oursAbove(300, table, { env: {}, background: true })).toBeNull();
  });
});

describe("rotate --self's caller resumed under a new pid (RISA-4166)", () => {
  const ID = "0d5c1f6e-7a2b-4c3d-9e8f-112233445566";
  const claude = adapterFor("claude");
  const SESSIONS = fileURLToPath(new URL("./sessions.ts", import.meta.url));

  it("finds the record of the live claude's session id, never another's", () => {
    expect(claude.conversationOf(`claude --resume ${ID} --bg`, {})).toBe(ID);
    expect(claude.conversationOf("claude --bg", { CLAUDE_CODE_SESSION_ID: ID })).toBe(ID);
    const records = [
      { name: "backlog", record: { pid: 10, kind: "backlog", sessionId: ID } },
      { name: "inbox", record: { pid: 11, kind: "inbox", sessionId: "other" } },
    ];
    const live = (/** @type {{ pid?: number }} */ r) => r.pid === 11 || r.pid === 99;
    expect(resumedRecord(99, ID, records, live)).toEqual({ name: "backlog" });
    expect(resumedRecord(99, "another", records, live)).toEqual({ none: true });
  });

  /** `sessions.ts caller` from a stub claude run as `--resume ID`, with SESSIONS_DIR's records. */
  const caller = (/** @type {Record<string, unknown>} */ record) => {
    const tmp = realpathSync(testTempDir("caller-resumed-"));
    const work = join(tmp, "work");
    const sessionsDir = join(tmp, ".loops", ".sessions");
    mkdirSync(work, { recursive: true });
    mkdirSync(sessionsDir, { recursive: true });
    const file = join(sessionsDir, "backlog.json");
    // The record's dir is elsewhere, so only the session id can tie it to the claude.
    const base = {
      pid: 1,
      kind: "backlog",
      topic: "t",
      dir: join(tmp, "elsewhere"),
      started: "2026-11-29T10:00:00Z",
    };
    writeFileSync(file, JSON.stringify({ ...base, ...record }));
    const stub = join(tmp, "claude-stub");
    // Not the script's last command, so bash forks node and stays its parent: the ancestor claude.
    writeFileSync(stub, `#!/bin/bash\ncd "$1" && node "$2" caller\ns=$?\necho "pid $$" >&2\nexit $s\n`);
    chmodSync(stub, 0o755);
    const r = runGroup("bash", [stub, work, SESSIONS, "--resume", ID], {
      encoding: "utf8",
      env: {
        ...process.env,
        RISA_CLAUDE_BIN: stub,
        RISA_SESSIONS_DIR: sessionsDir,
        CLAUDE_CODE_SESSION_ID: "",
      },
      limit: 60,
    });
    const pid = Number(/pid (\d+)/.exec(String(r.stderr))?.[1]);
    return { status: r.status, pid, after: JSON.parse(readFileSync(file, "utf8")) };
  };

  it("takes the record of its session id, its pid updated to the live claude's", () => {
    const r = caller({ sessionId: ID });
    expect(r.status).toBe(0);
    expect(r.pid).toBeGreaterThan(1);
    expect(r.after.pid).toBe(r.pid);
  });

  it("reads the id from a resumed transcript's path (RISA-4608)", () => {
    expect(
      claude.conversationOf(`/x/claude/versions/2.1.353 --resume /p/projects/-w/${ID}.jsonl --name c`, {}),
    ).toBe(ID);
  });

  it("rotate --self reads its kind on the call that adopts the record (RISA-4608)", () => {
    const file = join(sessions, "backlog.json");
    mkdirSync(sessions, { recursive: true });
    const started = "2026-11-29T10:00:00Z";
    writeFileSync(
      file,
      JSON.stringify({ pid: 1, kind: "backlog", sessionId: ID, dir: "/elsewhere", started }),
    );
    const own = join(testTempDir("rotate-adopts-"), "claude-stub");
    writeFileSync(own, `#!/bin/bash\nbash "$1" --self --brief-path\ns=$?\nexit $s\n`);
    chmodSync(own, 0o755);
    const r = runGroup("bash", [own, scripts("sessions/rotate.sh"), "--resume", ID], {
      cwd: main,
      encoding: "utf8",
      env: { ...env, RISA_CLAUDE_BIN: own },
      limit: 60,
    });
    expect(r.status, String(r.stderr)).toBe(0);
    expect(String(r.stdout).trim()).toBe(join(loops, ".briefs", "backlog.md"));
    expect(JSON.parse(readFileSync(file, "utf8")).pid).not.toBe(1);
  });

  it("still refuses when the record names another session", () => {
    const r = caller({ sessionId: "1d5c1f6e-7a2b-4c3d-9e8f-112233445566" });
    expect(r.status).toBe(1);
    expect(r.after.pid).toBe(1);
  });
});

describe("whether rotate --self's hand-off started (RISA-1082)", () => {
  const rec = { pid: 42, kind: "backlog" };
  it("started once the record is marked rotating, or replaced by another pid", () => {
    expect(handoffOutcome({ record: { ...rec, rotating: true }, pid: 42 }).state).toBe("started");
    expect(handoffOutcome({ record: { ...rec, pid: 43 }, pid: 42 })).toEqual({
      state: "started",
      why: lineWith("pid 43"),
    });
  });
  it("refused when rotate-into left its reason for this pid; a stale one for another pid doesn't count", () => {
    const why = "rotate-into: the reason it left";
    const refusal = `42\t${why}\n`;
    expect(handoffOutcome({ record: rec, pid: 42, refusal })).toEqual({
      state: "refused",
      why,
    });
    expect(handoffOutcome({ record: rec, pid: 42, refusal: refusal.replace(/^42/, "41") }).state).toBe(
      "waiting",
    );
  });
  it("still waiting with the record as it was, or none", () => {
    expect(handoffOutcome({ record: rec, pid: 42 })).toEqual({ state: "waiting" });
    expect(handoffOutcome({ record: null, pid: 42 })).toEqual({ state: "waiting" });
  });
});

describe("pnpm prd rotate on a topic flagged replan (RISA-998)", () => {
  stubStarts({ into: true });
  const rpDir = () => join(loops, "rp");
  const registry = (flags) => `# Backlog tracker

Intro.

## PRDs

| PRD | Flags | After | Hot files | Doc and notes |
| --- | ----- | ----- | --------- | ------------- |
| \`w\` | — | — | — | a PRD |
| \`rp\` | ${flags} | — | — | a PRD to plan again |

## Items
`;
  const LEFT = `${MERGED}\n| 3 | 2 | planned | |`;
  /** rp's registry and plan on dev, its branch with one slice's code, landed in dev (the wave). */
  const landed = ({ flags = "replan", rows = LEFT } = {}) => {
    writeFileSync(join(main, "plans/backlog.md"), registry(flags));
    writeFileSync(join(main, "plans/rp-plan.md"), plan(rows));
    git(main, "add", "plans");
    git(main, "commit", "-q", "-m", "chore: rp's registry and plan");
    git(main, "worktree", "add", "-q", "-b", "prd/rp", rpDir(), "dev");
    writeFileSync(join(rpDir(), "slice.mjs"), "export const one = 1;\n");
    git(rpDir(), "add", "slice.mjs");
    git(rpDir(), "commit", "-q", "-m", "feat(rp): slice 1");
    git(main, "merge", "-q", "--no-ff", "-m", "feat(rp): wave 1", "prd/rp");
  };
  /** A commit on prd/rp past the landing. */
  const commit = (file, text, msg) => {
    mkdirSync(join(rpDir(), file, ".."), { recursive: true });
    writeFileSync(join(rpDir(), file), text);
    git(rpDir(), "add", file);
    git(rpDir(), "commit", "-q", "-m", msg);
  };
  const STATUS = plan(`${LEFT}\n\nWave 1 landed: slice 3 next, replanned.`);
  const rpSession = () => seededSession("prd-rp", { kind: "prd", topic: "rp" }, { dir: rpDir() });
  const rows = () => JSON.parse(backlog("prd", "list", "--json"));
  afterEach(() => {
    if (git(main, "symbolic-ref", "--short", "HEAD") !== "dev") git(main, "checkout", "-q", "dev");
    if (existsSync(rpDir())) git(main, "worktree", "remove", "--force", rpDir());
    if (git(main, "branch", "--list", "prd/rp")) git(main, "branch", "-D", "prd/rp");
    git(main, "rm", "-q", "plans/backlog.md", "plans/rp-plan.md", "slice.mjs");
    if (existsSync(join(main, "docs/rp-notes.md"))) git(main, "rm", "-q", "docs/rp-notes.md");
    git(main, "commit", "-q", "-m", "chore: no rp");
  });

  /**
   * The replan close: its line, the worktree and the branch gone, the session ended, one replan
   * event. With no branch left the next start cuts one from the trunk (commands/new-origin.test.mjs).
   */
  const closes = async () => {
    const { s } = await rpSession();
    const log = runLog();
    const r = run("sessions/rotate.sh", ["rp", "--model", "haiku"], log.env);
    expect([r.status, r.stderr]).toEqual([0, ""]);
    expect(r.stdout).toContain("haiku");
    expect(r.stdout).toContain("Closing prd-rp");
    expect(r.stdout).not.toContain("Rotating prd-rp");
    expect((await s.done).code).toBe(143);
    expect(existsSync(rpDir())).toBe(false);
    expect(git(main, "branch", "--list", "prd/rp")).toBe("");
    expect(log.rotations()).toEqual([
      expect.objectContaining({ topic: "rp", name: "prd-rp", outcome: "replan", midWave: false }),
    ]);
    // Not done: the flag stays for the planner to clear.
    expect(rows().find((x) => x.topic === "rp").flags).toEqual(["replan"]);
    return r;
  };

  it(
    "lands a _Status_ and docs tail in the trunk, deletes the merged branch and ends the session",
    async () => {
      landed();
      commit("plans/rp-plan.md", STATUS, "docs(rp): status: wave 1 landed");
      commit("docs/rp-notes.md", "# Notes\n", "docs(rp): notes");
      const r = await closes();
      expect(r.stdout).toMatch(/\bprd\/rp\b.*\b2\b.*\bdev\b/);
      // The tail lands before the teardown (RISA-1167).
      expect(r.stdout.indexOf("Landed prd/rp's")).toBeLessThan(r.stdout.indexOf("Removed rp"));
      expect(git(main, "show", "dev:plans/rp-plan.md")).toBe(STATUS.trimEnd());
      expect(git(main, "show", "dev:docs/rp-notes.md")).toBe("# Notes");
      expect(git(main, "log", "-1", "--format=%s", "dev")).toMatch(/^docs\(rp\): /);
    },
    scaledWait(60_000),
  );

  /** Rotates as now: rotate-into's line for the live session, the worktree and the branch as they were, one opened event. */
  const rotatesAsNow = async (args = [], says = /** @type {string[]} */ ([])) => {
    const pid = record("prd-rp").pid;
    const tip = git(main, "rev-parse", "prd/rp");
    const log = runLog();
    const r = run("sessions/rotate.sh", ["rp", ...args], log.env);
    expect([r.status, r.stderr]).toEqual([0, ""]);
    expect(r.stdout).toEqual(lineWith("Rotating prd-rp", `pid ${pid}`));
    expect(r.stdout).not.toContain("Closing");
    if (says.length) expect(r.stdout).toEqual(lineWith("waits", ...says));
    else expect(r.stdout).not.toEqual(lineWith("waits"));
    expect(existsSync(rpDir())).toBe(true);
    expect(git(main, "rev-parse", "prd/rp")).toBe(tip);
    expect(log.rotations()).toEqual([
      expect.objectContaining({ topic: "rp", outcome: "opened", midWave: args.includes("--mid-wave") }),
    ]);
    expect(await rotatedInto("prd-rp")).toContain(` prd-rp ${pid}\n`);
  };

  /** The replan's own merge fails: refused, everything as it was (RISA-1167). */
  const refusesFailedMerge = (/** @type {number} */ pid) => {
    // merge-tree passes, but the main checkout's own edit to the plan stops the real merge.
    const planFile = join(main, "plans/rp-plan.md");
    const before = readFileSync(planFile, "utf8");
    writeFileSync(planFile, `${before}\nA local edit.\n`);
    const trunk = git(main, "rev-parse", "dev");
    try {
      const log = runLog();
      const r = run("sessions/rotate.sh", ["rp"], log.env);
      expect(r.status).toBe(1);
      expect(r.stderr).toEqual(lineWith(/\bprd\/rp\b.*\b1\b.*\bdev\b/, "would be overwritten by merge"));
      expect(r.stderr).toEqual(lineWith("rotate: ", "failed", "prd-rp"));
      expect(r.stdout).not.toEqual(lineWith("Closing prd-rp"));
      expect(r.stdout).not.toContain("Ending prd-rp");
      expect(existsSync(rpDir())).toBe(true);
      expect(record("prd-rp").pid).toBe(pid);
      expect(spawnSync("kill", ["-0", String(pid)]).status).toBe(0);
      expect(git(main, "rev-parse", "dev")).toBe(trunk);
      expect(git(main, "branch", "--list", "prd/rp")).not.toBe("");
      expect(readFileSync(planFile, "utf8")).toBe(`${before}\nA local edit.\n`);
      expect(log.rotations()).toEqual([
        expect.objectContaining({
          topic: "rp",
          outcome: "refused",
          line: expect.stringMatching(/replan failed/),
        }),
      ]);
    } finally {
      writeFileSync(planFile, before);
    }
  };

  // One session sees each way it rotates as now, and the refusal that leaves it running.
  it(
    "refuses, keeping the worktree, the record and the session, when the tail merge fails (RISA-1167); rotates as now mid-wave; saying why, off the trunk or with a tail that conflicts; and with code past the last landing, which rm --replan refuses",
    async () => {
      landed();
      commit("plans/rp-plan.md", STATUS, "docs(rp): status");
      const { s, pid } = await rpSession();
      try {
        refusesFailedMerge(pid);
        await rotatesAsNow(["--mid-wave"]);
        git(main, "checkout", "-q", "-b", "side");
        try {
          await rotatesAsNow([], [" rp ", "main checkout", "side", "dev"]);
        } finally {
          git(main, "checkout", "-q", "dev");
          git(main, "branch", "-D", "side");
        }
        writeFileSync(join(main, "plans/rp-plan.md"), plan(`${LEFT}\n\nChanged on the trunk.`));
        git(main, "commit", "-q", "-am", "docs(rp): a trunk edit");
        await rotatesAsNow([], [" rp ", "prd/rp", "merge", "dev"]);
        // A code tail: no replan close is tried at all.
        commit("slice.mjs", "export const two = 2;\n", "feat(rp): slice 2, merged, not landed");
        await rotatesAsNow();
        // rm keeps a worktree whose session started up to START_ROUNDING_MS before it did, by ps's whole seconds: a
        // fast machine gets here that soon (RISA-6114).
        const old = Date.parse(record("prd-rp").started) + START_ROUNDING_MS + 1000;
        await new Promise((res) => setTimeout(res, Math.max(0, old - Date.now())));
        const r = run("commands/rm.sh", ["rp", "--replan"]);
        // Read together: the exit code alone doesn't say which of rm's refusals it was (RISA-6114).
        expect([r.status, r.stderr]).toEqual([1, lineWith("rm --replan: ", /\bprd\/rp\b.*\b2\b/)]);
        expect(existsSync(rpDir())).toBe(true);
      } finally {
        process.kill(pid, "SIGTERM");
        await s.done;
      }
    },
    scaledWait(60_000),
  );

  it(
    "drops the replan when every slice landed and every item is done: rm marks it done",
    async () => {
      landed({ rows: MERGED });
      commit("plans/rp-plan.md", plan(`${MERGED}\n\nLanded.`), "docs(rp): status: landed");
      const { s } = await rpSession();
      const log = runLog();
      const r = run("sessions/rotate.sh", ["rp"], log.env);
      expect([r.status, r.stderr]).toEqual([0, ""]);
      expect(r.stdout).toEqual(lineWith("dropped", /\brp\b/));
      expect(r.stdout).toContain("Marked rp done");
      expect(r.stdout).not.toEqual(lineWith("Closing prd-rp"));
      expect((await s.done).code).toBe(143);
      expect(existsSync(rpDir())).toBe(false);
      expect(rows().find((x) => x.topic === "rp").flags).toEqual(["done"]);
      expect(log.rotations()).toEqual([expect.objectContaining({ topic: "rp", outcome: "replan" })]);
    },
    scaledWait(60_000),
  );
});

// RISA-4382, RISA-4367, RISA-4340: Claude Code's job host resumes a `claude --bg` session whose
// process ends without its job stopped, so an ended or rotated session's conversation came back.
describe("a background session ends through its job, and a resumed retired one stands down", () => {
  const HEADLESS_TS = fileURLToPath(new URL("./headless.ts", import.meta.url));

  it("stops the record's job by its id under the machine's other account folder before any signal", () => {
    const tmp = testTempDir("bg-stop-");
    const [personal, work, sessionsDir] = ["personal", "work", "sessions"].map((d) => join(tmp, d));
    mkdirSync(sessionsDir, { recursive: true });
    const machine = join(tmp, "machine.json");
    writeFileSync(
      machine,
      JSON.stringify({
        repos: [],
        accounts: [
          { name: "main", dir: personal },
          { name: "work", dir: work },
        ],
      }),
    );
    // Its record names the personal folder; its job runs under the work one (RISA-4379).
    writeFileSync(
      join(sessionsDir, "prd-w.json"),
      JSON.stringify({
        kind: "prd",
        headless: true,
        bgId: "c50cd7df",
        pid: 999999,
        started: new Date().toISOString(),
        configDir: personal,
      }),
    );
    const calls = join(tmp, "calls");
    const stub = join(tmp, "claude-stub");
    writeFileSync(
      stub,
      `#!/bin/bash\necho "\${CLAUDE_CONFIG_DIR:-default} $*" >> "${calls}"\n[[ $CLAUDE_CONFIG_DIR == "${work}" ]]\n`,
    );
    chmodSync(stub, 0o755);
    const r = runGroup(process.execPath, [HEADLESS_TS, "stop", "prd-w"], {
      env: {
        ...process.env,
        RISA_CLAUDE_BIN: stub,
        RISA_SESSIONS_DIR: sessionsDir,
        RISA_MACHINE_CONFIG: machine,
      },
      encoding: "utf8",
    });
    expect(r.status).toBe(0);
    expect(readFileSync(calls, "utf8").trim().split("\n")).toEqual([
      `${personal} stop c50cd7df`,
      `${work} stop c50cd7df`,
    ]);
    expect(JSON.parse(readFileSync(join(sessionsDir, "prd-w.json"), "utf8")).ended).toBeTruthy();
  });

  /** standDown on a record and hook input, its acts recorded; OWN is the hook's claude. */
  const standDownWith = async (record, input, { own = 500, live = true, pending = false, env = {} } = {}) => {
    const { standDown } = await import("./stand-down.ts");
    const dir = testTempDir("stand-down-");
    const acts = { stops: [], reports: [], walked: 0 };
    const output = standDown(
      input,
      record,
      "prd-w",
      dir,
      { CLAUDE_JOB_DIR: "/jobs/e4664182", ...env },
      {
        ownPid: () => (acts.walked++, own),
        recordLive: () => live,
        pending: () => pending,
        stop: (job) => acts.stops.push(job),
        report: (what) => acts.reports.push(what),
      },
    );
    return {
      output,
      ...acts,
      again: () =>
        standDown(
          input,
          record,
          "prd-w",
          dir,
          {},
          {
            ownPid: () => own,
            recordLive: () => live,
            pending: () => pending,
            stop: () => {},
            report: (w) => acts.reports.push(w),
          },
        ),
    };
  };
  const successor = { kind: "prd", headless: true, pid: 700, sessionId: "9edcf564", launchId: "l-new" };
  const prompt = { hook_event_name: "UserPromptSubmit", session_id: "e4664182" };

  it("a resumed conversation whose role has a live successor stands down: refused, its own job stopped, one report", async () => {
    const r = await standDownWith(successor, prompt);
    expect(JSON.parse(r.output).decision).toBe("block");
    expect(r.stops).toEqual(["e4664182"]);
    expect(r.reports).toHaveLength(1);
    r.again();
    expect(r.reports).toHaveLength(1);
    const tool = await standDownWith(successor, { ...prompt, hook_event_name: "PreToolUse" });
    expect(JSON.parse(tool.output).hookSpecificOutput.permissionDecision).toBe("deny");
  });

  it("a resume of a signed-off or ended record's own conversation under a new pid stands down", async () => {
    const own = { kind: "coordinator", headless: true, pid: 67331, sessionId: "efa481a0" };
    const input = { hook_event_name: "PreToolUse", session_id: "efa481a0" };
    for (const mark of [{ bye: "2026-12-17T15:14:00Z" }, { ended: "2026-12-17T15:14:00Z" }]) {
      const r = await standDownWith({ ...own, ...mark }, input, { own: 71467, live: false });
      expect(r.output).not.toBeNull();
      expect(r.stops).toEqual(["e4664182"]);
    }
  });

  it("the live session itself, a start in flight, a dead record or an unknown claude carry on, stopping nothing", async () => {
    const cases = [
      // Its own conversation, not retired: no walk at all.
      [{ ...successor, sessionId: "e4664182" }, {}],
      // A /clear in the live session: another id, the record's pid its own.
      [successor, { own: 700 }],
      // Risa's own reopen: session.sh's claim holds until it writes the record.
      [{ ...successor, sessionId: "e4664182", ended: "x" }, { pending: true }],
      // Another conversation, the record's session dead: no successor.
      [successor, { live: false }],
      // No claude found above the hook: never a guess.
      [successor, { own: null }],
      // A Codex record or one not headless.
      [{ ...successor, cli: "codex" }, {}],
      [{ ...successor, headless: false }, {}],
    ];
    for (const [record, opts] of cases) {
      const r = await standDownWith(record, prompt, opts);
      expect(r.output).toBeNull();
      expect(r.stops).toEqual([]);
      expect(r.reports).toEqual([]);
    }
    const quiet = await standDownWith({ ...successor, sessionId: "e4664182" }, prompt);
    expect(quiet.walked).toBe(0);
    // CLAUDE_PID names another claude: the job isn't this one's, so the call is refused, nothing stopped.
    const other = await standDownWith(successor, prompt, { env: { CLAUDE_PID: "501" } });
    expect(other.output).not.toBeNull();
    expect(other.stops).toEqual([]);
  });

  it("a coordinator's bye with hand-off opens one successor after its pid has gone; no other role", async () => {
    const { startSuccessor } = await import("./bye.ts");
    const tmp = testTempDir("bye-hand-off-");
    const spawned = [];
    const spawnFn = (cmd, args, opts) => (spawned.push({ cmd, args, opts }), { unref: () => {} });
    const opts = { main: tmp, log: join(tmp, "coordinator.hand-off.log"), spawnFn };
    expect(startSuccessor({ role: "coordinator", sessionPid: 71467 }, opts)).toBe(true);
    expect(startSuccessor({ role: "prd", sessionPid: 71467 }, opts)).toBe(false);
    expect(startSuccessor({ role: "coordinator", sessionPid: null }, opts)).toBe(false);
    expect(spawned).toHaveLength(1);
    const [{ args, opts: o }] = spawned;
    expect(args.at(-2)).toBe("71467");
    expect(args.at(-1)).toBe(fileURLToPath(new URL("./open-session.sh", import.meta.url)));
    expect(args[1]).toMatch(/kill -0 "\$1"[\s\S]*exec bash "\$2" coordinator/);
    expect(o).toMatchObject({ cwd: tmp, detached: true });
  });
});

describe("the model a rotation goes on with (rotateInto, RISA-5141, RISA-5259)", () => {
  beforeEach(() => {
    vi.stubEnv("RISA_CLAUDE_BIN", "/x/stub");
    vi.stubEnv("RISA_LOGIN_CHECK", "off");
  });
  afterEach(() => vi.unstubAllEnvs());
  /** The facts of NAME's rotation, its record RECORD, its row's flags FLAGS (null: unread) and the machine's AGENTS. */
  const rotated = async (
    /** @type {string} */ name,
    /** @type {any} */ rec,
    /** @type {string[] | null} */ flags,
    /** @type {any} */ agents = {},
    /** @type {string[]} */ more = [],
  ) => {
    let reads = 0;
    const dir = testTempDir("rotate-model-");
    vi.stubEnv("RISA_SESSIONS_DIR", dir);
    writeFileSync(join(dir, `${name}.json`), JSON.stringify(rec));
    const { text } = await rotateInto("/m", "/m/.loops", [name, "1", ...more], {
      runsThrough: async () => false,
      rowFacts: async ({ record }) => {
        reads++;
        return { flags, record };
      },
      machine: () => /** @type {any} */ ({ repos: [], path: "", agents }),
    });
    const of = (/** @type {string} */ f) => new RegExp(`^${f}=(.*)$`, "m").exec(text)?.[1] ?? "";
    const bare = (/** @type {string} */ f) => of(f).replace(/^'|'$/g, "");
    return {
      words: of("start_words"),
      cli: bare("agent_cli"),
      by: bare("model_by"),
      why: bare("start_why"),
      reads,
    };
  };

  it("goes on with the row's model and says so, and leaves it once the row's flag is taken off", async () => {
    const ran = { model: "opus" };
    expect(await rotated("prd-crust", ran, ["builder-fable"])).toMatchObject({
      words: expect.stringContaining("'--model' 'fable'"),
      by: "row",
    });
    const off = await rotated("prd-crust", { model: "fable", modelBy: "row" }, []);
    expect(off).toMatchObject({ words: expect.stringContaining("'--model' 'opus'"), by: "" });
    // A row that didn't read took nothing off.
    const unread = await rotated("prd-crust", { model: "fable", modelBy: "row" }, null);
    expect(unread).toMatchObject({ words: expect.stringContaining("'--model' 'fable'"), by: "row" });
  });

  it("keeps the model it was asked for, over the row's, for an orchestrator, a planner and a backlog session", async () => {
    for (const [name, kind] of [
      ["prd-crust", "prd"],
      ["plan-crust", "plan"],
      ["backlog-crust", "backlog"],
    ])
      expect(
        await rotated(name, { kind, model: "sonnet", modelBy: "asked" }, ["builder-fable", "design-fable"]),
      ).toMatchObject({ words: expect.stringContaining("'--model' 'sonnet'"), by: "asked", reads: 0 });
  });

  it("keeps the model it ran on, unmarked, for a planner and a backlog session", async () => {
    for (const [name, kind] of [
      ["plan-crust", "plan"],
      ["backlog-crust", "backlog"],
    ])
      expect(await rotated(name, { kind, model: "sonnet" }, [])).toMatchObject({
        words: expect.stringContaining("'--model' 'sonnet'"),
        by: "",
      });
  });

  describe("whether the next session can start, asked before anything is ended", () => {
    /** @type {string} */ let bin;
    /** The accounts asked about. @type {(string | null)[]} */
    let askedOf;
    beforeEach(() => {
      bin = testTempDir("rotate-codex-bin-");
      writeFileSync(join(bin, "codex"), "#!/bin/sh\n");
      chmodSync(join(bin, "codex"), 0o755);
      vi.stubEnv("PATH", bin);
      vi.stubEnv("RISA_CLAUDE_CONFIG_DIR", "");
      vi.stubEnv("CLAUDE_CONFIG_DIR", "/homes/inherited");
      askedOf = [];
      for (const id of ["codex", "claude"])
        vi.spyOn(adapterFor(id).account, "refusal").mockImplementation((dir) => {
          askedOf.push(dir);
          return `${id} is logged out`;
        });
    });
    afterEach(() => void vi.restoreAllMocks());

    it("names a logged-out program, whichever it goes on with and whoever chose the model", async () => {
      const over = await rotated("plan-crust", { model: "opus" }, [], {}, ["--model", "gpt-test"]);
      expect(over).toMatchObject({ cli: "codex", why: "codex is logged out" });
      const named = await rotated("plan-crust", { model: "opus" }, [], {}, ["--model", "haiku"]);
      expect(named.why).toBe("claude is logged out");
      const byRow = await rotated("plan-crust", { model: "opus" }, ["design-fable"]);
      expect(byRow.why).toBe("claude is logged out");
      // Nothing names a folder here, so the launch keeps the one it inherits.
      expect(askedOf.slice(1)).toEqual(["/homes/inherited", "/homes/inherited"]);
    });

    it("names a program that can't be run, a folder of its name being none", async () => {
      rmSync(join(bin, "codex"));
      mkdirSync(join(bin, "codex"));
      const over = await rotated("plan-crust", { model: "opus" }, [], {}, ["--model", "gpt-test"]);
      expect(over.why).toContain("t be run (EACCES)");
    });

    it("asks about the account its record names, not the current one", async () => {
      const homes = testTempDir("rotate-accounts-");
      const [first, second] = ["first", "second"].map((n) => join(homes, n));
      for (const dir of [first, second]) mkdirSync(dir);
      const machine = join(homes, "machine.json");
      const accounts = [
        { name: "first", dir: first },
        { name: "second", dir: second },
      ];
      writeFileSync(machine, JSON.stringify({ repos: [], accounts }));
      vi.stubEnv("RISA_MACHINE_CONFIG", machine);
      const ran = { cli: "codex", model: "gpt-old" };
      const back = ["--model", "sonnet"];
      for (const account of ["second", "first"])
        expect((await rotated("prd-crust", { ...ran, account }, [], {}, back)).why).toBe(
          "claude is logged out",
        );
      expect(askedOf).toEqual([second, first]);
    });

    it("leaves the inbox, whose own start chooses, unasked", async () => {
      expect((await rotated("inbox", { kind: "inbox", cli: "codex" }, [])).why).toBe("");
      expect(askedOf).toEqual([]);
    });
  });

  it("goes to the program of the row's model, whatever it ran on, and back to the machine's when the flag goes", async () => {
    const agents = { orchestrator: { cli: "codex", model: "gpt-role" } };
    const on = await rotated("prd-crust", { cli: "codex", model: "gpt-old" }, ["builder-fable"], agents);
    expect(on).toMatchObject({ cli: "", words: expect.stringContaining("'--model' 'fable'") });
    const off = await rotated("prd-crust", { model: "fable", modelBy: "row" }, [], agents);
    expect(off).toMatchObject({ cli: "codex", words: expect.stringContaining("'--model' 'gpt-role'") });
  });

  it("names a machine entry no program runs, before anything is ended", async () => {
    const agents = { orchestrator: { model: "warble-3" } };
    const { why } = await rotated("prd-crust", { model: "fable", modelBy: "row" }, [], agents);
    expect(why).toContain("warble-3");
  });
});

describe(
  "pnpm prd rotate on a topic whose worktree folder is gone (RISA-4171)",
  { timeout: scaledWait(120_000) },
  () => {
    it("makes the worktree again at origin's tip when origin has the branch, and refuses as before when it has none", () => {
      const origin = join(root, "origin.git");
      expect(runGroup("git", ["init", "-q", "--bare", "-b", "dev", origin]).status).toBe(0);
      git(main, "remote", "add", "origin", origin);
      // Whatever the tests before left: prd/w may be all in the trunk by now, and is made again at its own tip.
      git(main, "push", "-q", "origin", "dev", "prd/w");
      const tipOf = (/** @type {string} */ dir, /** @type {string} */ ref) =>
        String(runGroup("git", ["-C", dir, "rev-parse", ref], { encoding: "utf8" }).stdout).trim();
      const tip = tipOf(main, "prd/w");
      try {
        // A topic origin doesn't have: no worktree is made.
        let r = run("sessions/rotate.sh", ["gone"]);
        expect(r.status).toBe(1);
        expect(r.stderr).toMatch(/no PRD worktree\b.*\bgone\b/);
        expect(existsSync(join(loops, "gone"))).toBe(false);

        // The folder and the local branch lost, the branch on origin.
        git(main, "worktree", "remove", "--force", wt);
        git(main, "branch", "-D", "prd/w");
        // On a machine that lacks what the topic needs nothing is made; on one that offers it, it is (RISA-6299).
        const registry = join(main, "plans/backlog.md");
        writeFileSync(
          registry,
          "# Backlog\n\n## PRDs\n\n| PRD | Flags | After | Hot files | Doc and notes |\n| --- | --- | --- | --- | --- |\n| `w` | needs-safari | — | — | a PRD |\n\n## Items\n",
        );
        r = run("sessions/rotate.sh", ["w"]);
        expect(r.status).toBe(1);
        expect(r.stderr).toContain("safari");
        expect(existsSync(wt)).toBe(false);
        rmSync(registry);
        r = run("sessions/rotate.sh", ["w"]);
        expect(r.stdout + r.stderr).toContain("worktree again");
        expect(existsSync(wt)).toBe(true);
        expect(tipOf(wt, "HEAD")).toBe(tip);
        // From there it is any rotation, whatever that one then meets: the missing worktree refuses it no more.
        expect(r.stderr).not.toMatch(/no PRD worktree/);
      } finally {
        git(main, "remote", "remove", "origin");
      }
    });
  },
);
