// sessions/rotate-into.sh, the line rotate starts in the background, against
// test-support/rotate-fixture.mjs's throwaway repo and stub claude.
import { spawnSync } from "node:child_process";
import {
  chmodSync,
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
import { processOf } from "../shared/processes.ts";
import { claimSlot, readClaims, slicePath } from "../scheduling/slice-claims.ts";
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
  newArgs,
  promptOf,
  settingsOf,
  useRotateRepo,
} from "../test-support/rotate-fixture.mjs";

// The limits follow the load as this file starts, not only as the run did (RISA-994).
vi.setConfig({ hookTimeout: scaledWait(BASE.hookTimeout) });
useRotateRepo();

describe("rotate-into.sh", () => {
  /** Runs a rotate-into line as rotate starts it; the new session is the stub's background one. */
  const runLine = (line, extra = {}) =>
    spawnSync("bash", ["-c", line], {
      cwd: root,
      encoding: "utf8",
      // SHLVL: without it bash -c sources ~/.bashrc, which can put another node before countNode's (RISA-1415).
      env: { ...env, SHLVL: "1", STUB_MODE: "exit", STUB_NAME: "prd-w", ...extra },
    });
  /**
   * Rotates the live session as rotate's line would, without rotate's own starts (rotate.test.mjs
   * runs the two together): these cases test what rotate-into carries over, one rotation each,
   * so a loaded machine stays inside the limit.
   */
  const rotateInto = (/** @type {number} */ pid, more = "") =>
    runLine(`cd ${wt} && ${scripts("sessions/rotate-into.sh")} prd-w ${pid}${more}`);

  const SEEDED = `code=0; "$1" x || code=$?
sed '$ s/}$/,"ended":"'"$(date -u +%Y-%m-%dT%H:%M:%SZ)"'","exit":'"$code"'}/' "$2" >"$2.part" && mv "$2.part" "$2"
exit "$code"`;
  /**
   * A live session of NAME with its record, as session.sh in the foreground leaves them, without
   * that start's own node starts (RISA-4551; rotate.test.mjs ends a real one): the stub waiting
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
   * Stubs the starts no case of the calling describe reads (RISA-4551): prompt.sh prints its
   * arguments, after PROMPT's lines (the real one is half a dozen node starts, its words are
   * prompt.test.mjs's); the standing cost sweep session.sh starts does nothing; and with SESSION,
   * session.sh (seven more) runs its lines instead.
   */
  const stubStarts = ({ prompt = "", session = "" } = {}) => {
    /** @type {[string, string][]} */ let real;
    beforeAll(() => {
      const stubs = {
        "prompt.sh": `#!/usr/bin/env bash\n${prompt}echo "prompt.sh $*"\n`,
        "commands/cost-front.ts": "export {};\n",
        "commands/session-front.ts":
          'import { appendFileSync } from "node:fs";\nappendFileSync(`${process.env.STUB_STATE}/told`, `${process.argv.slice(2).join(" ")}\\n`);\n',
        ...(session ? { "sessions/session.sh": `#!/usr/bin/env bash\n${session}` } : {}),
      };
      real = Object.keys(stubs).map((f) => [f, readFileSync(scripts(f), "utf8")]);
      for (const [f, text] of Object.entries(stubs)) writeFileSync(scripts(f), text);
    });
    afterAll(() => {
      for (const [f, text] of real) writeFileSync(scripts(f), text);
    });
  };

  /** A `node` first on PATH that logs LINE (a bash word) a start: the PATH, and the lines so far. */
  const countNode = (/** @type {string} */ line) => {
    const shim = join(root, "count-bin");
    const log = join(root, "node-starts.log");
    mkdirSync(shim, { recursive: true });
    rmSync(log, { force: true });
    writeFileSync(
      join(shim, "node"),
      `#!/usr/bin/env bash\necho "${line}" >>"${log}"\nexec "${process.execPath}" "$@"\n`,
    );
    chmodSync(join(shim, "node"), 0o755);
    return {
      path: `${shim}:${env.PATH}`,
      starts: () => readFileSync(log, "utf8").split("\n").filter(Boolean),
    };
  };

  /** A session.sh that keeps what it is handed (its arguments, folders), and fails with STUB_BG=fail. */
  const HANDED = `printf '%s\\n' "$@" >"$STUB_STATE/session-args"
printf '%s\\n' "$PWD" "$RISA_SESSIONS_DIR" >"$STUB_STATE/session-at"
printf '%s' "\${RISA_ROTATES:-}" >"$STUB_STATE/rotates"
[[ \${STUB_BG:-} != fail ]] || { echo "the launch failed" >&2; exit 1; }
`;
  /** The fresh start HANDED was handed (its flags into the record: sessions.test.mjs). */
  const handed = () => stateFile("session-args").trimEnd().split("\n");

  // A case that fails or times out mid-rotation leaves rotate's detached rotate-into running,
  // and it writes the next case's record and stub state (RISA-4464): end whatever still runs
  // from the repo before the next case starts.
  afterEach(async () => {
    await stopGroupsUnder(root);
  });

  describe("a whole rotation", () => {
    stubStarts();

    // With the real session.sh; the cases after it read what it is handed. rotate starting this line is
    // rotate.test.mjs's, the resume prompt's words prompt.test.mjs's (RISA-4551). It fills the
    // file's compile cache (rotate-fixture.mjs), so its starts are cold. A managed session here: a by-hand
    // one staying so, on opus with no model recorded, is the cases' after it.
    it("marks rotating, ends the old session, and starts the fresh resume prompt under the same name, managed and the model (RISA-1109) carried over, not run-through; the launch drops the name's brief (RISA-4104)", async () => {
      const { s, pid } = await seededPrd({ managed: true, model: "fable", modelBy: "asked" });
      // Left from before: rotate-into never touches an orchestrator's, session.sh's launch drops it.
      const brief = join(loops, ".briefs", "prd-w.md");
      mkdirSync(join(loops, ".briefs"), { recursive: true });
      writeFileSync(brief, "Brief: the notes are in the store.\n");
      const r = rotateInto(pid);
      expect(r.status, r.stderr).toBe(0);
      expect(r.stdout).toContain(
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
      expect(fresh).toMatchObject({ kind: "prd", topic: "w", auto: false, managed: true, headless: "true" });
      // The model it was asked for stays so at the next hand-over too.
      expect(fresh).toMatchObject({ model: "fable", modelBy: "asked" });
      expect(existsSync(brief)).toBe(false);
      // Fresh, the same name, the resume prompt; not run-through.
      const args = newArgs();
      expect(settingsOf(args)).toMatchObject({ disableClaudeAiConnectors: true });
      const at = args.indexOf("--permission-mode");
      expect(args.slice(at, at + 6)).toEqual([
        "--permission-mode",
        "auto",
        "--model",
        "fable",
        "--remote-control",
        shown("prd-w", "prd", "prd-w"),
      ]);
      expect(args).not.toContain("--continue");
      expect(promptOf(args).split("\n")[0]).toBe("prompt.sh orchestrator w --resume");
    });
  });

  describe("what carries over", () => {
    stubStarts({ session: HANDED });
    /** prd-w's fresh start with FLAGS, on MODEL. */
    const startOf = (/** @type {string[]} */ flags, model = "opus") => [
      ...["prd-w", "--headless", ...flags, "--", "--model", model, "--remote-control", "prd-w"],
      `prompt.sh orchestrator w --resume${flags.includes("--auto") ? " --auto" : ""}`,
    ];

    it("carries run-through over from _Status_", async () => {
      const { s, pid } = await seededPrd();
      // _Status_ says run-through (an edit after rotate's own check, as rotate-into may see it).
      writeFileSync(join(wt, "plans/w-plan.md"), plan(MERGED, "run everything through"));
      try {
        const r = rotateInto(pid);
        expect(r.stdout).toContain(`ending pid ${pid}`);
        expect(r.stdout).toContain("(run-through)");
        await s.done;
        expect(handed()).toEqual(startOf(["--auto"]));
        // What takes its start past a removal's hold since (removal-hold.test.mjs, RISA-5882).
        expect(stateFile("rotates")).toBe("prd-w");
      } finally {
        git(wt, "checkout", "--", "plans/w-plan.md");
      }
    });

    it("ends nothing in a worktree that is being removed, and leaves no mark (RISA-5882)", async () => {
      const { s, pid } = await seededPrd();
      const hold = join(sessions, "w.removing");
      const started = new Date(processOf(process.pid)?.startedMs ?? 0).toISOString();
      writeFileSync(hold, JSON.stringify({ pid: process.pid, started, dir: realpathSync(wt) }));
      const r = rotateInto(pid);
      rmSync(hold);
      expect(r.status).toBe(1);
      expect(r.stderr).toMatch(/worktree w is being removed .*nothing was ended/);
      expect(record("prd-w").rotating).toBeUndefined();
      expect(() => process.kill(pid, 0)).not.toThrow();
      process.kill(pid, "SIGTERM");
      await s.done;
    });

    it("starts on the model named, over the one the old session was asked for; one nothing runs ends nothing", async () => {
      const { s, pid } = await seededPrd({ model: "sonnet", modelBy: "asked" });
      const bad = rotateInto(pid, " --model warble-3");
      expect(bad.status).toBe(1);
      expect(bad.stderr).toMatch(/warble-3.*nothing was ended/);
      expect(record("prd-w").rotating).toBeUndefined();
      const r = rotateInto(pid, " --model haiku");
      expect(r.status, r.stderr).toBe(0);
      await s.done;
      expect(handed()).toEqual(
        expect.arrayContaining(["--model-by", "asked", "--headless", "--model", "haiku"]),
      );
      expect(handed()).not.toContain("sonnet");
    });

    it("reads _Status_ in the folder the config's paths.plans names", () => {
      const at = join(root, "elsewhere.json");
      const config = JSON.parse(readFileSync(join(main, "risa.json"), "utf8"));
      writeFileSync(at, JSON.stringify({ ...config, paths: { ...config.paths, plans: "work/plans" } }));
      mkdirSync(join(wt, "work/plans"), { recursive: true });
      writeFileSync(join(wt, "work/plans/w-plan.md"), plan(MERGED, "run everything through"));
      const facts = () =>
        runLine(`node ${scripts("commands/rotate-front.ts")} facts ${main} ${join(wt, "..")} prd-w 1`, {
          RISA_CONFIG: at,
        }).stdout;
      try {
        expect(facts()).toMatch(/^plan_auto='?1'?$/m);
        rmSync(join(wt, "work"), { recursive: true });
        expect(facts()).toMatch(/^plan_auto=('')?$/m);
      } finally {
        rmSync(join(wt, "work"), { recursive: true, force: true });
      }
    });

    // RISA-3719: a node start per record field (field()), one per 0.2 s of the wait for the old
    // wrapper's end, and their own starts for the live pid and run-through cost 2.4-3.7 s a rotation.
    // This rotation took 11 before: sessions get, five fields, run-through, set, the end wait's get and
    // field, the model's field. Now: the record's facts, set, the end wait. prompt.sh's are its own.
    it("carries run-through over from the record, starting node at most three times itself (RISA-3719)", async () => {
      const { s, pid } = await seededPrd({ auto: true });
      // No phone chat, whose close is one start more (RISA-5548): an earlier case's launch leaves its run file.
      rmSync(join(main, ".loops", ".chat"), { recursive: true, force: true });
      const counted = countNode("$(ps -o command= -p $PPID)");
      const r = runLine(`cd ${wt} && ${scripts("sessions/rotate-into.sh")} prd-w ${pid}`, {
        PATH: counted.path,
      });
      expect(r.status, r.stderr).toBe(0);
      await s.done;
      const own = counted.starts().filter((l) => l.includes("rotate-into.sh"));
      expect(own.length).toBeGreaterThan(0);
      expect(own.length).toBeLessThanOrEqual(3);
      expect(handed()).toEqual(startOf(["--auto"]));
    });

    // RISA-4615: the configs and the facts come from one start, beside lib.sh's cache of the last answer.
    it("reads a machine config changed since the last rotation's, in one start with its facts", async () => {
      const machine = join(root, "machine-changed.json");
      const write = (/** @type {string} */ model) =>
        writeFileSync(
          machine,
          JSON.stringify({ repos: [{ path: main }], agents: { orchestrator: { cli: "codex", model } } }),
        );
      const env2 = { RISA_MACHINE_CONFIG: machine };
      write("gpt-before");
      // lib.sh's cache filled from the old text, as the rotation before leaves it.
      expect(runLine(`cd ${wt} && source ${scripts("shared/lib.sh")}`, env2).status).toBe(0);
      const { s, pid } = await seededPrd({ cli: "codex", model: "gpt-record" });
      write("gpt-after");
      const counted = countNode("$*");
      // Only looked for: this suite's session.sh is a stub.
      const codex = join(root, "codex-there");
      mkdirSync(codex, { recursive: true });
      writeFileSync(join(codex, "codex"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
      const r = runLine(`cd ${wt} && ${scripts("sessions/rotate-into.sh")} prd-w ${pid}`, {
        ...env2,
        PATH: `${counted.path}:${codex}`,
      });
      expect(r.status, r.stderr).toBe(0);
      await s.done;
      expect(handed()).toContain("gpt-after");
      const reads = counted
        .starts()
        .filter((l) => /(machine|config)\.ts |rotate-front\.ts (start|facts) /.test(l));
      expect(reads).toHaveLength(1);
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
      expect(record("prd-w")).toMatchObject({ kind: "prd", topic: "w", rotating: true });
      expect(handed()).toEqual(startOf([]));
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
    // A stub claude: agents lists the sessions, stop ends the one there is. No node start each.
    const CLAUDE = `#!/usr/bin/env bash
rows=$SLICE_STATE/rows.json
case $1 in
  agents) cat "$rows" 2>/dev/null || echo "[]" ;;
  stop) kill "$(sed -E 's/.*"pid":([0-9]+).*/\\1/' "$rows")"; echo "[]" >"$rows" ;;
  *) echo "the stub claude has no $1" >&2; exit 1 ;;
esac
`;
    const NAME = "slice-w-2";
    const BG = "5d1c2b3a";
    /** @type {string} */ let dir;
    /** @type {string} */ let slState;
    /** The claims' folder the cases name, and the one beside the machine config, used with none named. @type {string} */ let named;
    /** @type {string} */ let unnamed;
    /** The one a case uses. @type {string} */ let queue;
    /** @type {NodeJS.ProcessEnv} */ let slEnv;

    beforeAll(() => {
      dir = join(loops, "w-2");
      slState = join(root, "slot-state");
      named = join(root, "slot-queue");
      unnamed = join(root, "slot", ".slice-queue");
      queue = named;
      const claude = join(root, "slot-claude-stub");
      writeFileSync(claude, CLAUDE);
      chmodSync(claude, 0o755);
      const machine = join(root, "slot", "machine.json");
      mkdirSync(join(root, "slot"), { recursive: true });
      writeFileSync(machine, JSON.stringify({ repos: [{ path: main }], headless: ["slice"] }));
      writeFileSync(join(root, "slot", "load"), "1 1 1\n");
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
        RISA_LOAD_FILE: join(root, "slot", "load"),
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
      runIn("scheduling/slice-budget.ts", ["--main", main, "--claim", join(loops, "x-9"), "--state", queue]);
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

    // The rotation's half: the claim its successor's prompt finds, and the fresh record that spends it.
    // The prompt's half is the next case but one (RISA-4551: the two in one were 25 node starts).
    describe("up to the successor's prompt", () => {
      afterEach(() => {
        rmSync(queue, { recursive: true, force: true });
        queue = named;
      });
      stubStarts({
        prompt: `for f in "$SLOT_QUEUE"/.claims/*.json; do cat "$f"; echo; done >"$SLICE_STATE/claims-at-prompt"
echo "$*" >"$SLICE_STATE/prompt-args"
`,
        session: `printf '{"kind":"slice","topic":"w","pid":%s,"started":"%s","dir":"%s","headless":"true"}' \\
  "$$" "$(date -u +%Y-%m-%dT%H:%M:%S.999Z)" "$PWD" >"$RISA_SESSIONS_DIR/$1.json"
`,
      });

      // The folder RISA_SLICE_QUEUE names, and the one beside the machine config with none set (RISA-5099).
      it.each(["named", "not named"])(
        "starts the successor on the predecessor's slot, with no wait, the claims as they were, their folder %s",
        (how) => {
          const other = how === "named" ? unnamed : named;
          queue = how === "named" ? named : unnamed;
          const others = fillBudget();
          const old = oldSession();
          expect(readClaims(queue).map((c) => c.path)).toEqual(others);
          const counted = countNode("$*");
          const r = runIn("sessions/rotate-into.sh", [NAME, String(old)], {
            PATH: counted.path,
            RISA_SLICE_QUEUE: how === "named" ? queue : "",
            SLOT_QUEUE: queue,
          });
          expect(r.status, r.stdout + r.stderr).toBe(0);
          // RISA-4615: 9 with neither config in lib.sh's cache (this repo's first rotation): a start each
          // for the machine config, the project config and the record's facts, now one.
          expect(counted.starts().length, counted.starts().join("\n")).toBeLessThanOrEqual(7);
          expect(r.stdout).toContain(`started headless: ${NAME}`);
          expect(r.stdout + r.stderr).not.toMatch(/slice slot/);
          expect(record(NAME).pid).not.toBe(old);
          // The --continue prompt was asked for with the slice's claim in force beside the others'.
          const asked = readFileSync(join(slState, "claims-at-prompt"), "utf8").trim().split("\n");
          expect(asked.map((l) => JSON.parse(l).path).sort()).toEqual([...others, slicePath(dir)].sort());
          expect(readFileSync(join(slState, "prompt-args"), "utf8")).toBe("slice w 2 --continue\n");
          // The rotation's claim is spent by the successor's start: the machine's claims are the others'.
          expect(claimsNow()).toEqual(others);
          expect(existsSync(other)).toBe(false);
        },
      );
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

    it("the --continue prompt with its slice's claim in force waits for no slot, the budget full", () => {
      fillBudget();
      claimSlot(queue, dir, () => ({ state: "ok", budget: 2, held: [] }));
      const r = runIn("prompt.sh", ["slice", "w", "2", "--continue"], { RISA_SLICE_WAIT: "1" }, dir);
      expect(r.status, r.stdout + r.stderr).toBe(0);
      expect(r.stderr).not.toMatch(/slice slot/);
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
  // checks (commands/start-arms.ts) and its hop to the inbox keeper's checkout.
  describe("an inbox rotation through the inbox arm (RISA-4100)", () => {
    stubStarts({ session: HANDED });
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
        expect(existsSync(join(state, "session-args"))).toBe(false);
        expect(record("inbox")).toMatchObject({ pid });
        expect(record("inbox")).not.toHaveProperty("rotating");
        expect(readFileSync(join(sessions, "inbox.refused"), "utf8").split("\t")[0]).toBe(String(pid));
      } finally {
        process.kill(pid, "SIGTERM");
        await s.done;
        rmSync(join(sessions, "inbox.refused"), { force: true });
      }
    };

    it("refuses an inbox folder the inbox arm refuses (one inside a git repository), ending and starting nothing", async () => {
      await expectRefused(join(main, "inbox-here"));
    });

    // RISA-4573: its check and its start each read the keeper, the model and, twice a front door,
    // `node -v`: eight in all.
    it("starts a valid inbox folder's successor from the inbox keeper's checkout, reading each setting once", async () => {
      writeFileSync(
        configFile(),
        `${JSON.stringify({ ...JSON.parse(saved), inbox: { repo: join(root, "store.git") } }, null, 2)}\n`,
      );
      const machine = join(root, "machine-inbox.json");
      const repos = [{ path: keeper() }, { path: main }];
      writeFileSync(machine, JSON.stringify({ repos, sessions: { inboxModel: "haiku" } }));
      const dir = join(root, "inbox-box");
      const { s, pid } = await liveInbox(dir);
      const counted = countNode("$1 $2");
      const r = rotateInbox(pid, { RISA_MACHINE_CONFIG: machine, PATH: counted.path });
      expect(r.status, r.stdout + r.stderr).toBe(0);
      expect((await s.done).code).toBe(143);
      expect(handed().slice(0, 7)).toEqual([
        "inbox",
        "--kind",
        "inbox",
        "--headless",
        "--",
        "--model",
        "haiku",
      ]);
      const starts = (/** @type {string} */ end) => counted.starts().filter((l) => l.trim().endsWith(end));
      expect(starts("-v").length).toBeLessThanOrEqual(1);
      expect(starts("inbox-keeper.ts inbox-repo")).toHaveLength(1);
      // The successor's record goes to the keeper's sessions (the hop), its folder the recorded one.
      const [at, recordsIn] = stateFile("session-at").split("\n");
      expect(realpathSync(at)).toBe(realpathSync(dir));
      expect(recordsIn).toBe(join(keeper(), ".loops/.sessions"));
      // The old record here is not left marked rotating.
      expect(record("inbox")).not.toHaveProperty("rotating");
    });
  });

  describe("the brief and a failed launch (RISA-4104, RISA-4103)", () => {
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

    describe("session.sh's own", () => {
      stubStarts();

      it("a headless launch that fails keeps the brief", () => {
        const brief = putBrief("backlog-lab");
        const failed = headless({ STUB_BG: "fail" });
        expect(failed.status).not.toBe(0);
        expect(failed.stderr).toContain("Workspace not trusted");
        expect(existsSync(brief)).toBe(true);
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
    });

    describe("rotate-into's", () => {
      stubStarts({ session: HANDED });

      // The mark goes with a researcher and an extra backlog session; none recorded, from before the
      // marks, comes out unmarked (RISA-5728).
      it.each([
        ["researcher-tides", "researcher", true, "prompt.sh researcher tides --interactive"],
        ["researcher-tides", "researcher", false, "prompt.sh researcher tides"],
        ["backlog-tides", undefined, true, "prompt.sh backlog --name tides --interactive"],
        ["backlog-tides", undefined, undefined, "prompt.sh backlog --name tides"],
      ])("%s, role %s, its mark %s, hands over as it is", async (name, role, interactive, prompt) => {
        const fields = { kind: "backlog", model: "sonnet", remote: name, role, interactive };
        const { s, pid } = await seeded(name, fields, main);
        const r = runLine(`cd ${main} && ${scripts("sessions/rotate-into.sh")} ${name} ${pid}`, {
          STUB_NAME: name,
        });
        await s.done;
        expect(r.status, r.stderr).toBe(0);
        const args = handed();
        expect(args.slice(0, args.indexOf("--")).includes("--interactive")).toBe(interactive === true);
        const rendered = args.at(-1) ?? "";
        expect(rendered.startsWith(prompt), rendered).toBe(true);
        expect(rendered.includes("--interactive")).toBe(interactive === true);
        // Only one that had no mark could talk to the user until now, and no longer does (RISA-5749).
        const told = join(state, "told");
        expect(existsSync(told) ? readFileSync(told, "utf8") : "").toBe(
          interactive === undefined ? `unmarked ${name}\n` : "",
        );
        // Its start writes it in the fresh record, so no session comes out unmarked with nobody to tell (RISA-5756).
        expect(args.includes("--came-unmarked")).toBe(interactive === undefined);
      });

      it.each([
        ["goes on, the main backlog session told", false],
        ["ends with a mark given since", true],
      ])(
        "one nobody was told came out unmarked: a next hand-over's %s (RISA-5756)",
        async (_what, interactive) => {
          const name = "researcher-tides";
          const at = "2026-12-30T09:00:00Z";
          const fields = { kind: "backlog", model: "sonnet", remote: name, role: "researcher" };
          const { s, pid } = await seeded(name, { ...fields, interactive, cameUnmarked: at }, main);
          const r = runLine(`cd ${main} && ${scripts("sessions/rotate-into.sh")} ${name} ${pid}`, {
            STUB_NAME: name,
          });
          await s.done;
          expect(r.status, r.stderr).toBe(0);
          const args = handed();
          const i = args.indexOf("--came-unmarked");
          expect(i < 0 ? null : args[i + 1]).toBe(interactive ? null : at);
          expect(existsSync(join(state, "told"))).toBe(!interactive);
        },
      );

      it("says so when the record can't be read again, and goes by what it said before (RISA-6007)", async () => {
        const name = "researcher-tides";
        const fields = { kind: "backlog", model: "sonnet", remote: name, role: "researcher" };
        const { s, pid } = await seeded(name, { ...fields, interactive: true }, main);
        const r = runLine(
          `cd ${main} && node() { case "$*" in *"sessions.ts get ${name} interactive") return 1;; esac; command node "$@"; }; export -f node; ${scripts("sessions/rotate-into.sh")} ${name} ${pid}`,
          { STUB_NAME: name },
        );
        await s.done;
        expect(r.status, r.stderr).toBe(0);
        expect(r.stderr).toMatch(/couldn't be read again for interactive.*\(true\)/);
        const args = handed();
        expect(args.slice(0, args.indexOf("--"))).toContain("--interactive");
      });

      it("keeps a mark given while the old session was still ending (RISA-5749)", async () => {
        const name = "researcher-tides";
        const fields = { kind: "backlog", model: "sonnet", remote: name, role: "researcher" };
        const { s, pid } = await seeded(name, { ...fields, interactive: false }, main);
        // The user's word lands as this run begins, its facts read already.
        const ahead = scripts("sessions/sessions.ts");
        const r = runLine(
          `cd ${main} && node() { case "$*" in *"sessions.ts set ${name} rotating=true"*) command node ${ahead} set ${name} interactive=true;; esac; command node "$@"; }; export -f node; ${scripts("sessions/rotate-into.sh")} ${name} ${pid}`,
          { STUB_NAME: name },
        );
        await s.done;
        expect(r.status, r.stderr).toBe(0);
        const args = handed();
        expect(args.slice(0, args.indexOf("--"))).toContain("--interactive");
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
          expect(handed().slice(0, 4)).toEqual(["backlog", "--kind", "backlog", "--headless"]);
          if (failing) return;
          expect(existsSync(join(sessions, "backlog.refused"))).toBe(false);
        });
      }
    });
  });
});
