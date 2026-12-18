// sessions/rotate-into.sh, the line rotate starts in the background, against
// test-support/rotate-fixture.mjs's throwaway repo and stub claude.
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { claimSlot, readClaims, slicePath } from "../dispatch/slice-claims.ts";
import { BASE, scaledWait } from "../test-support/test-limits.mjs";
import { runGroup, spawnGroup, stopGroupsUnder } from "../test-support/test-temp.mjs";
import {
  shown,
  git,
  loops,
  main,
  plan,
  MERGED,
  root,
  sessions,
  state,
  stub,
  env,
  wt,
  scripts,
  record,
  stubPid,
  stateFile,
  run,
  start,
  until,
  waitSecs,
  liveSession,
  newArgs,
  promptOf,
  rotatedInto,
  settingsOf,
  useRotateRepo,
  stopBackground,
} from "../test-support/rotate-fixture.mjs";

// The limits follow the load as this file starts, not only as the run did (RISA-994).
vi.setConfig({ testTimeout: scaledWait(BASE.testTimeout), hookTimeout: scaledWait(BASE.hookTimeout) });
useRotateRepo();

describe("rotate-into.sh", () => {
  /** Runs a rotate-into line as rotate starts it; the new session is the stub's background one. */
  const runLine = (line, extra = {}) =>
    spawnSync("bash", ["-c", line], {
      cwd: root,
      encoding: "utf8",
      env: { ...env, STUB_MODE: "exit", STUB_NAME: "prd-w", ...extra },
    });
  /**
   * Rotates the live session as rotate's line would (the first case has rotate itself start
   * it), skipping rotate's own two seconds of checks: these cases test what
   * rotate-into carries over, one rotation each, so a loaded machine stays inside the limit.
   */
  const rotateInto = (/** @type {number} */ pid) =>
    runLine(`cd ${wt} && ${scripts("sessions/rotate-into.sh")} prd-w ${pid}`);

  const SEEDED = `code=0; "$1" x || code=$?
sed '$ s/}$/,"ended":"'"$(date -u +%Y-%m-%dT%H:%M:%SZ)"'","exit":'"$code"'}/' "$2" >"$2.part" && mv "$2.part" "$2"
exit "$code"`;
  /**
   * A live session of NAME with its record, as session.sh in the foreground leaves them, without
   * that start's own node starts (RISA-4551; the first case runs the real one): the stub waiting
   * in DIR, its record FIELDS at its pid, and a wrapper that adds the end to the record, the rest of
   * it (rotating) kept, once the stub is gone.
   */
  const seeded = async (
    /** @type {string} */ name,
    /** @type {Record<string, unknown>} */ fields,
    /** @type {string} */ dir,
  ) => {
    const started = new Date().toISOString();
    const file = join(sessions, `${name}.json`);
    const s = start(
      "bash",
      ["-c", SEEDED, "_", stub, file],
      { STUB_MODE: "wait", STUB_NAME: name, RISA_SESSIONS_DIR: sessions },
      dir,
    );
    await until(() => existsSync(join(state, "ready")));
    const pid = stubPid();
    const rec = { pid, started, command: "claude-stub x", auto: false, managed: false, dir, ...fields };
    mkdirSync(sessions, { recursive: true });
    writeFileSync(file, JSON.stringify(rec));
    return { s, pid };
  };
  const seededPrd = (/** @type {Record<string, unknown>} */ fields = {}) =>
    seeded("prd-w", { kind: "prd", topic: "w", ...fields }, wt);
  const seededBacklog = () =>
    seeded("backlog", { kind: "backlog", model: "sonnet", remote: "backlog" }, main);
  /**
   * Stubs two starts no case of the calling describe reads (RISA-4551): prompt.sh prints its
   * arguments (the real one is half a dozen node starts, its words are prompt.test.mjs's, and the
   * first case runs it), and the standing cost sweep session.sh starts does nothing.
   */
  const stubStarts = () => {
    /** @type {[string, string][]} */ let real;
    beforeAll(() => {
      const stubs = {
        "prompt.sh": '#!/usr/bin/env bash\necho "prompt.sh $*"\n',
        "cost/cost.ts": "export {};\n",
      };
      real = Object.keys(stubs).map((f) => [f, readFileSync(scripts(f), "utf8")]);
      for (const [f, text] of Object.entries(stubs)) writeFileSync(scripts(f), text);
    });
    afterAll(() => {
      for (const [f, text] of real) writeFileSync(scripts(f), text);
    });
  };

  // A case that fails or times out mid-rotation leaves rotate's detached rotate-into running,
  // and it writes the next case's record and stub state (RISA-4464): end whatever still runs
  // from the repo before the next case starts.
  afterEach(async () => {
    await stopGroupsUnder(root);
  });

  // Two scripts' work, rotate's checks and then rotate-into's rotation with the real session.sh and
  // prompt, and the case that fills the file's compile cache (rotate-fixture.mjs): a dozen cold
  // node starts (RISA-4464). A hook's minute, rotatedInto's wait inside it.
  it(
    "marks rotating, ends the old session, and starts the fresh resume prompt under the same name",
    async () => {
      const { s, pid } = await liveSession();
      expect(run("commands/cli.ts", ["rotate", "w"]).status).toBe(0);
      const out = await rotatedInto("prd-w", 50_000);
      expect(out.split("\n")[0]).toBe(
        `rotate-into line: cd ${wt} && ${scripts("sessions/rotate-into.sh")} prd-w ${pid}`,
      );
      expect(out).toContain(
        `Rotating prd-w: ending pid ${pid}, then a fresh headless session with the resume prompt.`,
      );
      expect((await s.done).code).toBe(143);
      // rotating was set before the kill, and the new session cleared it.
      expect(JSON.parse(stateFile("record-at-term"))).toMatchObject({ pid, rotating: true });
      const fresh = record("prd-w");
      expect(fresh.pid).not.toBe(pid);
      expect(fresh).not.toHaveProperty("rotating");
      // The old wrapper's end landed before the new start, never on top of it.
      expect(fresh).not.toHaveProperty("ended");
      expect(fresh).not.toHaveProperty("exit");
      // A by-hand session stays by hand.
      expect(fresh).toMatchObject({ kind: "prd", topic: "w", auto: false, managed: false, headless: "true" });
      // Fresh, the same name, the resume prompt; not run-through.
      const args = newArgs();
      expect(settingsOf(args)).toMatchObject({ disableClaudeAiConnectors: true });
      const at = args.indexOf("--permission-mode");
      expect(args.slice(at, at + 6)).toEqual([
        "--permission-mode",
        "auto",
        "--model",
        "opus",
        "--remote-control",
        shown("prd-w", "prd", "prd-w"),
      ]);
      expect(args).not.toContain("--continue");
      const prompt = promptOf(args);
      expect(prompt).toContain('You are the PRD orchestrator for "w".');
      expect(prompt).toContain("**You're taking over after an interruption**");
      expect(prompt).not.toContain("**Landing mode: run everything through.**");
    },
    scaledWait(BASE.hookTimeout),
  );

  describe("what carries over", () => {
    stubStarts();

    it("carries run-through over from _Status_", async () => {
      const { s, pid } = await seededPrd();
      // _Status_ says run-through (an edit after rotate's own check, as rotate-into may see it).
      writeFileSync(join(wt, "plans/w-plan.md"), plan(MERGED, "run everything through"));
      try {
        const r = rotateInto(pid);
        expect(r.stdout).toContain(`ending pid ${pid}`);
        expect(r.stdout).toContain("(run-through)");
        await s.done;
        expect(record("prd-w")).toMatchObject({ auto: true, managed: false });
        expect(record("prd-w").pid).not.toBe(pid);
        expect(promptOf(newArgs())).toContain("prompt.sh orchestrator w --resume --auto");
      } finally {
        git(wt, "checkout", "--", "plans/w-plan.md");
      }
    });

    // A by-hand session staying by hand, and opus when no model was recorded: the first case.
    it("carries managed and the model (RISA-1109) over from the record, not run-through", async () => {
      const { s, pid } = await seededPrd({ managed: true, model: "fable" });
      expect(rotateInto(pid).status).toBe(0);
      await s.done;
      expect(record("prd-w")).toMatchObject({ managed: true, auto: false, model: "fable" });
      expect(record("prd-w").pid).not.toBe(pid);
      const args = newArgs();
      const at = args.indexOf("--permission-mode");
      expect(args.slice(at, at + 6)).toEqual([
        "--permission-mode",
        "auto",
        "--model",
        "fable",
        "--remote-control",
        shown("prd-w", "prd", "prd-w"),
      ]);
    });

    // RISA-3719: a node start per record field (field()), one per 0.2 s of the wait for the old
    // wrapper's end, and their own starts for the live pid and run-through cost 2.4-3.7 s a rotation.
    // This rotation took 11 before: sessions get, five fields, run-through, set, the end wait's get and
    // field, the model's field. Now: the record's facts, set, the end wait. prompt.sh's are its own.
    it("carries run-through over from the record, starting node at most three times itself (RISA-3719)", async () => {
      const { s, pid } = await seededPrd({ auto: true });
      const shim = join(root, "count-bin");
      const log = join(root, "node-starts.log");
      mkdirSync(shim, { recursive: true });
      rmSync(log, { force: true });
      writeFileSync(
        join(shim, "node"),
        `#!/usr/bin/env bash\nps -o command= -p $PPID >>"${log}"\nexec "${process.execPath}" "$@"\n`,
      );
      chmodSync(join(shim, "node"), 0o755);
      const r = runLine(`cd ${wt} && ${scripts("sessions/rotate-into.sh")} prd-w ${pid}`, {
        PATH: `${shim}:${env.PATH}`,
      });
      expect(r.status, r.stderr).toBe(0);
      await s.done;
      const own = readFileSync(log, "utf8")
        .split("\n")
        .filter((l) => l.includes("rotate-into.sh"));
      expect(own.length).toBeGreaterThan(0);
      expect(own.length).toBeLessThanOrEqual(3);
      expect(record("prd-w")).toMatchObject({ auto: true, managed: false });
      expect(record("prd-w").pid).not.toBe(pid);
      expect(promptOf(newArgs())).toContain("prompt.sh orchestrator w --resume --auto");
    });

    it("kills a session that ignores TERM after the wait, making a record when there was none", async () => {
      const s = start(stub, [], { STUB_MODE: "stubborn" }, wt);
      await until(() => existsSync(join(state, "ready")));
      const pid = stubPid();
      const r = runLine(`cd ${wt} && ${scripts("sessions/rotate-into.sh")} prd-w ${pid}`, {
        RISA_ROTATE_WAIT: "1",
      });
      expect(r.status).toBe(0);
      expect(r.stdout).toContain(`pid ${pid} ignored TERM for 1s: killed it.`);
      expect((await s.done).signal).toBe("SIGKILL");
      expect(record("prd-w")).toMatchObject({ kind: "prd", topic: "w", headless: "true" });
      expect(record("prd-w").pid).not.toBe(pid);
      expect(newArgs()).not.toEqual([]);
    });
  });

  it("--waiter gone (RISA-2216): ends nothing, leaves the record unmarked, writes the refusal and exits 0", async () => {
    const { s, pid } = await seededBacklog();
    const dead = /** @type {number} */ (runGroup("true").pid);
    const r = runLine(`cd ${main} && ${scripts("sessions/rotate-into.sh")} backlog ${pid} --waiter ${dead}`, {
      STUB_NAME: "backlog",
    });
    expect(r.status, r.stderr).toBe(0);
    expect(r.stderr).toContain(`(pid ${dead}) has stopped; nothing was ended`);
    expect(readFileSync(join(sessions, "backlog.refused"), "utf8")).toMatch(
      new RegExp(`^${pid}\t.*\\(pid ${dead}\\) has stopped; nothing was ended`),
    );
    expect(record("backlog")).toMatchObject({ pid });
    expect(record("backlog")).not.toHaveProperty("rotating");
    expect(process.kill(pid, 0)).toBe(true);
    process.kill(pid, "SIGTERM");
    await s.done;
  });

  it("refuses a name it doesn't rotate, a planner with no worktree, or no pid", () => {
    expect(run("sessions/rotate-into.sh", ["hotfix-w", "123"]).stderr).toMatch(
      /usage: rotate-into\.sh prd-<topic>/,
    );
    expect(run("sessions/rotate-into.sh", ["plan-w", "123"]).stderr).toMatch(
      /no worktree plan-w in .*; nothing was ended/,
    );
    expect(run("sessions/rotate-into.sh", ["prd-w"]).status).toBe(1);
    expect(run("sessions/rotate-into.sh", ["prd-nope", "123"]).stderr).toMatch(/no worktree nope/);
  });

  // RISA-3646: a rotation's successor waited in its --continue prompt for a slot, the budget full
  // of others, though its predecessor held one until the rotation ended it.
  describe("a slice rotation's slot", () => {
    // A stub claude: --bg starts a sleeping process as the session (in the caller's process group,
    // which runGroup kills when it returns), agents lists them, stop ends one.
    const CLAUDE = `#!/usr/bin/env node
const fs = require("fs"), path = require("path"), cp = require("child_process");
const S = process.env.SLICE_STATE, a = process.argv.slice(2);
fs.mkdirSync(S, { recursive: true });
const file = path.join(S, "rows.json");
const rows = () => (fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : []);
const v = (f) => { const i = a.indexOf(f); return i < 0 ? undefined : a[i + 1]; };
if (a[0] === "--bg") {
  const sid = v("--session-id"), id = sid.slice(0, 8), name = v("--name") ?? "slice";
  const p = cp.spawn(process.execPath, ["-e", "setTimeout(() => {}, 120000)", S], { stdio: "ignore" });
  p.unref();
  console.log("backgrounded · " + id + " · " + name);
  fs.writeFileSync(file, JSON.stringify([...rows(), { pid: p.pid, id, cwd: process.cwd(), kind: "background",
    startedAt: Date.now(), sessionId: sid, name, status: "busy", state: "working" }]));
} else if (a[0] === "agents") {
  console.log(JSON.stringify(rows()));
} else if (a[0] === "stop") {
  const all = rows();
  for (const r of all.filter((r) => r.id === a[1])) try { process.kill(r.pid); } catch {}
  fs.writeFileSync(file, JSON.stringify(all.filter((r) => r.id !== a[1])));
}
`;
    const NAME = "slice-w-2";
    const BG = "5d1c2b3a";
    /** @type {string} */ let dir;
    /** @type {string} */ let slState;
    /** @type {string} */ let queue;
    /** @type {NodeJS.ProcessEnv} */ let slEnv;

    beforeAll(() => {
      dir = join(loops, "w-2");
      slState = join(root, "slot-state");
      queue = join(root, "slot-queue");
      const claude = join(root, "slot-claude-stub");
      writeFileSync(claude, CLAUDE);
      chmodSync(claude, 0o755);
      // The settings files a headless start reads (the fixture copies only scripts).
      const here = new URL("..", import.meta.url).pathname;
      const settings = readdirSync(here).filter((f) => f.endsWith(".json"));
      for (const f of settings) copyFileSync(join(here, f), scripts(f));
      const machine = join(root, "machine-slot.json");
      writeFileSync(machine, JSON.stringify({ repos: [{ path: main }], headless: ["slice"] }));
      git(main, "worktree", "add", "-q", "-b", "slice/w/2", dir, "prd/w");
      writeFileSync(
        join(dir, "plans/w-plan.md"),
        "# Plan: W\n\n## Slice 2: Two\n\nStack: no · Reads: none · Tests: unit · Model: opus\n",
      );
      slEnv = {
        RISA_CLAUDE_BIN: claude,
        SLICE_STATE: slState,
        RISA_MACHINE_CONFIG: machine,
        RISA_HEADLESS_WAIT: waitSecs(5),
        RISA_ROTATE_WAIT: waitSecs(5),
        RISA_USAGE_DIR: join(root, "usage"),
        RISA_SESSION_NAME: "",
        RISA_SESSION_ID: "",
        RISA_SESSION_PID: "",
        RISA_CONTEXT_HOOK: "",
        CLAUDE_CONFIG_DIR: "",
        RISA_MAIN: "",
        // The slice budget on, one slot, held by another slice's claim; the load gate open.
        RISA_LOAD_GATE: "",
        RISA_LEASES: "",
        RISA_LOAD_BUSY: "100000",
        RISA_MAX_SLICES: "1",
        RISA_SLICE_WAIT: "2",
        RISA_LOAD_POLL: "0.1",
        RISA_SLICE_QUEUE: queue,
      };
    });
    afterAll(() => {
      git(main, "worktree", "remove", "--force", dir);
      git(main, "branch", "-D", "slice/w/2");
    });
    afterEach(() => {
      rmSync(slState, { recursive: true, force: true });
      rmSync(queue, { recursive: true, force: true });
    });

    /** Another slice's claim in force: the one slot is taken. */
    const fillBudget = () => {
      claimSlot(queue, join(loops, "x-9"), () => ({ state: "ok", budget: 1, held: [] }));
      return [slicePath(join(loops, "x-9"))];
    };
    /** A script of the fixture's, in a process group runGroup kills when it returns. */
    const runIn = (
      /** @type {string} */ script,
      /** @type {string[]} */ args,
      /** @type {Record<string, string>} */ extra = {},
      cwd = main,
    ) =>
      runGroup(script.endsWith(".ts") ? process.execPath : "bash", [scripts(script), ...args], {
        cwd,
        encoding: "utf8",
        env: { ...env, ...slEnv, ...extra },
      });
    /** The claims in force once a claim's reading has dropped the spent ones. */
    const claimsNow = () => {
      runIn("dispatch/slice-budget.ts", ["--main", main, "--claim", join(loops, "x-9"), "--state", queue]);
      return readClaims(queue).map((c) => c.path);
    };
    /** The old session: a sleeping process, its stub row, and its live headless record. */
    const oldSession = () => {
      mkdirSync(slState, { recursive: true });
      const p = spawnGroup(process.execPath, ["-e", "setTimeout(() => {}, 120000)", slState], {
        stdio: "ignore",
      });
      const pid = /** @type {number} */ (p.pid);
      writeFileSync(
        join(slState, "rows.json"),
        JSON.stringify([{ pid, id: BG, kind: "background", sessionId: `${BG}-0000` }]),
      );
      mkdirSync(sessions, { recursive: true });
      writeFileSync(
        join(sessions, `${NAME}.json`),
        JSON.stringify({
          kind: "slice",
          topic: "w",
          pid,
          started: new Date().toISOString(),
          model: "opus",
          dir,
          headless: "true",
          sessionId: `${BG}-0000`,
          bgId: BG,
        }),
      );
      return pid;
    };

    it("starts the successor on the predecessor's slot, with no wait, the claims as they were", () => {
      const others = fillBudget();
      const old = oldSession();
      expect(readClaims(queue).map((c) => c.path)).toEqual(others);
      const r = runIn("sessions/rotate-into.sh", [NAME, String(old)]);
      expect(r.status, r.stdout + r.stderr).toBe(0);
      expect(r.stdout).toContain(`started headless: ${NAME}`);
      expect(r.stdout + r.stderr).not.toMatch(/slice slot/);
      expect(record(NAME).pid).not.toBe(old);
      // The rotation's claim is spent by the successor's start: the machine's claims are the others'.
      expect(claimsNow()).toEqual(others);
    });

    // Codex on PR #885: the claim can wait on the slot lock past rotate --self's own wait, so the
    // waiter is read after it, and a refusal gives the claim back.
    it("gives the claim back when the rotate --self that asked is gone", () => {
      const others = fillBudget();
      const old = oldSession();
      const dead = /** @type {number} */ (runGroup("true").pid);
      const r = runIn("sessions/rotate-into.sh", [NAME, String(old), "--waiter", String(dead)]);
      expect(r.status, r.stdout + r.stderr).toBe(0);
      expect(r.stderr).toContain(`(pid ${dead}) has stopped; nothing was ended`);
      expect(record(NAME)).toMatchObject({ pid: old });
      expect(record(NAME)).not.toHaveProperty("rotating");
      expect(readClaims(queue).map((c) => c.path)).toEqual(others);
    });

    // The --continue prompt alone: what waits, and all a claim changes (RISA-4551).
    it("a plain --continue's prompt with no claim still waits for a slot", () => {
      fillBudget();
      const r = runIn("prompt.sh", ["slice", "w", "2", "--continue"], { RISA_SLICE_WAIT: "1" }, dir);
      expect(r.status, r.stdout + r.stderr).toBe(0);
      expect(r.stderr).toMatch(/slice w-2: waiting up to 1s for a slice slot/);
    });
  });

  // RISA-4100: the inbox successor started through session.sh itself, skipping the inbox arm's
  // checks (sessions/start-arms.ts) and its hop to the inbox keeper's checkout.
  describe("an inbox rotation through the inbox arm (RISA-4100)", () => {
    stubStarts();
    const keeper = () => join(root, "keeper");
    const configFile = () => join(main, "risa.json");
    /** @type {string} */ let saved;
    beforeAll(() => {
      saved = readFileSync(configFile(), "utf8");
      // The keeper: a repo of its own with an inbox group, first in the machine config.
      const k = keeper();
      mkdirSync(k, { recursive: true });
      runGroup("git", ["init", "-q", "-b", "dev", k]);
      const config = JSON.parse(saved);
      writeFileSync(
        join(k, "risa.json"),
        `${JSON.stringify({ ...config, name: "keeper", inbox: { repo: join(root, "store.git") } }, null, 2)}\n`,
      );
    });
    afterEach(() => writeFileSync(configFile(), saved));

    /** A live inbox session in DIR, made first. */
    const liveInbox = (/** @type {string} */ dir) => {
      mkdirSync(dir, { recursive: true });
      return seeded("inbox", { kind: "inbox", model: "sonnet" }, dir);
    };
    const rotateInbox = (/** @type {number} */ pid, /** @type {Record<string, string>} */ extra = {}) =>
      runGroup("bash", [scripts("sessions/rotate-into.sh"), "inbox", String(pid)], {
        cwd: main,
        encoding: "utf8",
        env: { ...env, STUB_MODE: "exit", STUB_NAME: "inbox", RISA_MEMORY_SYNC: "off", ...extra },
      });
    /** A refused rotation: nothing ended, nothing started, the reason left for rotate --self. */
    const expectRefused = async (/** @type {string} */ dir) => {
      const { s, pid } = await liveInbox(dir);
      try {
        const r = rotateInbox(pid);
        expect(r.status, r.stdout + r.stderr).toBe(1);
        expect(process.kill(pid, 0)).toBe(true);
        expect(newArgs()).toEqual([]);
        expect(record("inbox")).toMatchObject({ pid });
        expect(record("inbox")).not.toHaveProperty("rotating");
        expect(readFileSync(join(sessions, "inbox.refused"), "utf8").split("\t")[0]).toBe(String(pid));
      } finally {
        process.kill(pid, "SIGTERM");
        await s.done;
        rmSync(join(sessions, "inbox.refused"), { force: true });
      }
    };

    it("refuses an inbox folder inside a git repository, ending and starting nothing", async () => {
      await expectRefused(join(main, "inbox-here"));
    });

    it("refuses an inbox folder under a CLAUDE.md, ending and starting nothing", async () => {
      mkdirSync(join(root, "held"), { recursive: true });
      writeFileSync(join(root, "held", "CLAUDE.md"), "# rules\n");
      await expectRefused(join(root, "held", "in"));
    });

    it("starts a valid inbox folder's successor from the inbox keeper's checkout", async () => {
      writeFileSync(
        configFile(),
        `${JSON.stringify({ ...JSON.parse(saved), inbox: { repo: join(root, "store.git") } }, null, 2)}\n`,
      );
      const machine = join(root, "machine-inbox.json");
      writeFileSync(machine, JSON.stringify({ repos: [{ path: keeper() }, { path: main }] }));
      const dir = join(root, "inbox-box");
      const { s, pid } = await liveInbox(dir);
      const r = rotateInbox(pid, { RISA_MACHINE_CONFIG: machine });
      expect(r.status, r.stdout + r.stderr).toBe(0);
      expect((await s.done).code).toBe(143);
      // The successor's record is the keeper's (the hop), its folder the recorded one.
      const fresh = JSON.parse(readFileSync(join(keeper(), ".loops/.sessions/inbox.json"), "utf8"));
      expect(fresh).toMatchObject({ kind: "inbox", headless: "true" });
      expect(fresh.pid).not.toBe(pid);
      expect(realpathSync(fresh.dir)).toBe(realpathSync(dir));
      expect(newArgs()).not.toEqual([]);
      // The old record here is not left marked rotating.
      expect(record("inbox")).not.toHaveProperty("rotating");
      stopBackground(state);
    });
  });

  describe("the brief and a failed launch (RISA-4104, RISA-4103)", () => {
    stubStarts();
    const briefsDir = () => join(loops, ".briefs");
    const putBrief = (/** @type {string} */ name) => {
      mkdirSync(briefsDir(), { recursive: true });
      const file = join(briefsDir(), `${name}.md`);
      writeFileSync(file, "Brief: the notes are in the store.\n");
      return file;
    };
    const strays = () => readdirSync(briefsDir()).filter((f) => f.endsWith(".rotating"));
    /** session.sh's headless start of backlog-lab, in the main checkout. */
    const headless = (/** @type {Record<string, string>} */ extra = {}) =>
      runGroup(
        "bash",
        [
          scripts("sessions/session.sh"),
          "backlog-lab",
          "--kind",
          "backlog",
          "--headless",
          "--",
          "--model",
          "sonnet",
          "--remote-control",
          "backlog-lab",
          "x",
        ],
        { cwd: main, encoding: "utf8", env: { ...env, ...extra } },
      );

    it("a headless launch that fails keeps the brief; one that succeeds drops it", () => {
      const brief = putBrief("backlog-lab");
      const failed = headless({ STUB_BG: "fail" });
      expect(failed.status).not.toBe(0);
      expect(existsSync(brief)).toBe(true);
      const ok = headless();
      expect(ok.status, ok.stderr).toBe(0);
      expect(existsSync(brief)).toBe(false);
    });

    it("a tab start drops the brief once its record is written", async () => {
      const brief = putBrief("backlog");
      const s = start(
        "bash",
        [
          scripts("sessions/session.sh"),
          "backlog",
          "--",
          "--model",
          "sonnet",
          "--remote-control",
          "backlog",
          "x",
        ],
        { STUB_MODE: "wait", STUB_NAME: "backlog" },
      );
      await until(() => existsSync(join(state, "ready")));
      expect(existsSync(brief)).toBe(false);
      process.kill(stubPid(), "SIGTERM");
      await s.done;
    });

    for (const failing of [true, false]) {
      it(`a rotate-into whose start ${failing ? "fails keeps" : "succeeds, its --waiter alive (RISA-2216), drops"} the brief and leaves no .rotating copy`, async () => {
        const { s, pid } = await seededBacklog();
        const brief = putBrief("backlog");
        const r = runLine(
          `cd ${main} && ${scripts("sessions/rotate-into.sh")} backlog ${pid} --captain Vane --brief ${brief}${failing ? "" : ` --waiter ${process.pid}`}`,
          {
            STUB_NAME: "backlog",
            ...(failing ? { STUB_BG: "fail" } : {}),
          },
        );
        await s.done;
        expect(r.status, r.stderr).toBe(failing ? 1 : 0);
        expect(existsSync(brief)).toBe(failing);
        expect(strays()).toEqual([]);
        if (failing) return;
        expect(record("backlog").pid).not.toBe(pid);
        expect(newArgs()).not.toEqual([]);
        expect(existsSync(join(sessions, "backlog.refused"))).toBe(false);
      });
    }
  });
});
