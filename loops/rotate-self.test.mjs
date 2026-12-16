// `pnpm prd rotate --self`, against test-support/rotate-fixture.mjs's throwaway repo and stub claude;
// the hand-off's outcome and the inbox session are rotate-self-sessions.test.mjs's.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { BASE, scaledWait } from "./test-support/test-limits.mjs";
import { runGroup } from "./test-support/test-temp.mjs";
import {
  ADMIRALS,
  BACKLOG_ALLOWED,
  finish,
  git,
  promptOf,
  rotateSelfLane,
  rotateSelfLanes,
  settingsOf,
  shown,
  until,
} from "./test-support/rotate-fixture.mjs";

rotateSelfLanes();
// A lane's tests run in order, beside the other lanes (rotateSelfLane), each with twice the usual limit.
const inOrder = { concurrent: false, timeout: scaledWait(BASE.testTimeout * 2) };

describe("lane: the main backlog session", { concurrent: true }, () => {
  const {
    briefFile,
    briefs,
    main,
    newArgs,
    record,
    root,
    rotatedInto,
    run,
    runInto,
    scripts,
    selfSession,
    start,
    state,
    stateFile,
    stubPid,
    wt,
  } = rotateSelfLane();

  describe("its rotation, its brief and its refusals", inOrder, () => {
    // The file's first rotation runs every script cold (about three times the others' start in a
    // full run): twice the scaled limits, for the test and for its wait on the session.
    it(
      "ends the main backlog session and opens one of the same name and model, as a new captain, with no brief",
      async () => {
        const old = await selfSession("backlog", { remote: "Archer", wait: 20_000 });
        expect(old.code).toBe("0");
        const out = await rotatedInto("backlog");
        const line = out.split("\n")[0] ?? "";
        const captain = / --captain ([A-Za-z]+) --waiter \d+$/.exec(line)?.[1];
        expect(ADMIRALS).toContain(captain);
        expect(captain).not.toBe("Archer");
        expect(
          line.startsWith(
            `rotate-into line: cd ${main} && ${scripts("sessions/rotate-into.sh")} backlog ${old.pid} --captain ${captain} --waiter `,
          ),
        ).toBe(true);
        // The lines name the new captain's session as the phone shows it (RISA-1131).
        const as = `as "${shown("backlog", "backlog", captain)}" on Remote Control`;
        expect(as).toMatch(new RegExp(`${captain} · backlog \\(.+\\)" on`));
        expect(old.out).toContain(
          `Rotating backlog: pid ${old.pid} (the calling session): the fresh session opens ${as}.`,
        );
        expect(old.out).toContain(
          `this session (pid ${old.pid}) is about to be ended; a fresh headless backlog starts ${as}.`,
        );
        expect((await old.s.done).code).toBe(143);
        expect(JSON.parse(stateFile("record-at-term"))).toMatchObject({ pid: old.pid, rotating: true });
        const fresh = record("backlog");
        // The record (backlog.json) stays backlog; only the display name is the captain's.
        expect(fresh).toMatchObject({ kind: "backlog", model: "sonnet", remote: captain, headless: "true" });
        expect(fresh.pid).not.toBe(old.pid);
        expect(fresh).not.toHaveProperty("rotating");
        const args = newArgs();
        expect(args).toEqual(expect.arrayContaining([BACKLOG_ALLOWED]));
        expect(settingsOf(args)).toMatchObject({ disableClaudeAiConnectors: true });
        const at = args.indexOf("--permission-mode");
        expect(args.slice(at, at + 6)).toEqual([
          "--permission-mode",
          "auto",
          "--model",
          "sonnet",
          "--remote-control",
          shown("backlog", "backlog", captain),
        ]);
        const prompt = promptOf(args);
        expect(prompt.startsWith("You are the new backlog/inbox planning agent.")).toBe(true);
        expect(prompt).not.toContain("Brief from the session before");
      },
      scaledWait(BASE.testTimeout * 2),
    );

    it("prints where to write a brief", async () => {
      const pathRun = await selfSession("backlog", { args: "--brief-path" });
      expect(pathRun.code).toBe("0");
      expect(pathRun.out.trim()).toBe(briefFile());
      expect(existsSync(briefs())).toBe(true);
      await finish(pathRun);
    });

    it("says at the top of the new prompt that no brief came with --no-brief", async () => {
      // A live backlog session, as the dispatcher finds one (rotate --self would start its own rotate-into).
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
      const old = { s, pid: stubPid() };
      // Both flags: refused before anything ends.
      const both = await runInto(
        `cd ${main} && ${scripts("sessions/rotate-into.sh")} backlog ${old.pid} --brief /x --no-brief`,
      );
      expect(both.status).not.toBe(0);
      expect(both.stderr + both.stdout).toContain("--brief or --no-brief, not both");
      expect(() => process.kill(old.pid, 0)).not.toThrow();
      const line = `cd ${main} && ${scripts("sessions/rotate-into.sh")} backlog ${old.pid} --reason context --no-brief`;
      expect((await runInto(line)).status).toBe(0);
      await old.s.done;
      const args = newArgs();
      // A rotation given no --captain (an old opener's line) draws one itself.
      expect(ADMIRALS.map((a) => shown("backlog", "backlog", a))).toContain(
        args[args.indexOf("--remote-control") + 1],
      );
      const prompt = promptOf(args);
      expect(prompt.startsWith("## No brief from the session before")).toBe(true);
      expect(prompt).toContain("nothing was handed over");
      expect(prompt).not.toContain("Brief from the session before\n\nThe last session wrote");
    });

    it("deletes a stale brief when a session of that name starts, and doesn't use it", async () => {
      mkdirSync(briefs(), { recursive: true });
      writeFileSync(briefFile(), "Fictional stale brief.\n");
      const r = await run("sessions/session.sh", ["backlog", "--", "--remote-control", "backlog", "x"], {
        STUB_MODE: "exit",
        STUB_NAME: "backlog",
      });
      expect(r.status).toBe(0);
      expect(existsSync(briefFile())).toBe(false);
      expect(stateFile("args")).not.toContain("Fictional stale brief.");
    });

    // Which briefs it can't use is briefProblem's (sessions/rotate.test.mjs): one, through both scripts.
    it("refuses a missing brief before anything ends", async () => {
      const file = join(root, "bad-brief.md");
      rmSync(file, { force: true });
      const old = await selfSession("backlog", { args: `--brief ${file}` });
      expect(old.code).toBe("1");
      expect(old.out).toMatch(/can't read the brief/);
      expect(old.out).toContain("nothing was ended");
      expect(old.out).not.toContain("Started rotate-into");
      expect(spawnSync("kill", ["-0", String(old.pid)]).status).toBe(0);
      expect(record("backlog")).not.toHaveProperty("rotating");

      // rotate-into refuses it too, if the file went bad after rotate's own check.
      const r = await runInto(
        `cd ${main} && ${scripts("sessions/rotate-into.sh")} backlog ${old.pid} --brief ${file}`,
      );
      expect(r.status).toBe(1);
      expect(r.stderr).toContain("nothing was ended");
      expect(spawnSync("kill", ["-0", String(old.pid)]).status).toBe(0);
      expect(record("backlog")).not.toHaveProperty("rotating");
      await finish(old);
      rmSync(file, { force: true });
    });

    // Its --self rotation as plain rotate: rotate-self-sessions.test.mjs's prd-w hand-off; its line and
    // its fresh session's name, plain rotate's (sessions/rotate.test.mjs).
    it("takes no brief for an orchestrator", async () => {
      const briefed = await selfSession("prd-w", { cwd: wt, claude: [], args: "--brief /nope" });
      expect(briefed.code).toBe("1");
      expect(briefed.out).toContain("an orchestrator hands over through _Status_");
      await finish(briefed);
    });
  });
});

describe("lane: researchers, tasks and refusals", { concurrent: true }, () => {
  const {
    loops,
    main,
    newArgs,
    record,
    rotatedInto,
    run,
    runInto,
    scripts,
    selfSession,
    start,
    state,
    stateFile,
    stub,
    stubPid,
  } = rotateSelfLane();

  describe("a researcher or a task, and the sessions rotate --self refuses", inOrder, () => {
    describe("a researcher or a task (session-roles, RISA-2082)", () => {
      /** A backlog-<name> session recorded with ROLE, on opus under its own Remote Control name. */
      const roleSession = async (name, role, mode = "wait", args = "") => {
        const s = start(
          "bash",
          [
            scripts("sessions/session.sh"),
            `backlog-${name}`,
            "--role",
            role,
            "--",
            "--model",
            "opus",
            "--remote-control",
            `backlog - ${name}`,
            "x",
          ],
          { STUB_MODE: mode, STUB_STAY: "1", STUB_NAME: `backlog-${name}`, STUB_ARGS: args },
        );
        // Up, or (rotate --self) ended by the rotate-into it started once it returned.
        let ended = false;
        void s.done.then(() => (ended = true));
        await until(
          () => existsSync(join(state, "ready")) || (ended && existsSync(join(state, "rotate.code"))),
        );
        return { s, pid: stubPid() };
      };

      it("reopens a researcher with its role, model, Remote Control and prompt, the brief leading it", async () => {
        const text = "Fictional hand-over: the lab topic's index is written. `$HOME` stays as typed.";
        // Relative to the session's folder: rotate --self passes it on as an absolute path.
        const file = join(main, "lab-brief.md");
        writeFileSync(file, `${text}\n`);
        const old = await roleSession("lab", "researcher", "self", "--brief lab-brief.md");
        expect(stateFile("rotate.code").trim()).toBe("0");
        const line = (await rotatedInto("backlog-lab")).split("\n")[0];
        expect(line).toContain(`--brief ${file}`);
        expect((await old.s.done).code).toBe(143);
        expect(record("backlog-lab")).toMatchObject({ kind: "backlog", role: "researcher" });
        expect(record("backlog-lab").pid).not.toBe(old.pid);
        const args = newArgs();
        expect(args).toEqual(expect.arrayContaining([BACKLOG_ALLOWED]));
        const at = args.indexOf("--model");
        expect(args.slice(at, at + 3)).toEqual(["--model", "opus", "--remote-control"]);
        expect(args[at + 3]).toContain("backlog - lab");
        const prompt = promptOf(args);
        expect(prompt.indexOf(text)).toBeGreaterThan(-1);
        expect(prompt.indexOf(text)).toBeLessThan(prompt.indexOf('You are the researcher "lab"'));
        expect(prompt).not.toContain("backlog/inbox planning agent");
        expect(existsSync(file)).toBe(false);
      });

      it("keeps a researcher's role through the dispatcher's --no-brief hand-off", async () => {
        const old = await roleSession("lab", "researcher");
        const line = `cd ${main} && ${scripts("sessions/rotate-into.sh")} backlog-lab ${old.pid} --reason context --no-brief`;
        expect((await runInto(line, "backlog-lab")).status).toBe(0);
        await old.s.done;
        expect(record("backlog-lab")).toMatchObject({ role: "researcher" });
        expect(record("backlog-lab").pid).not.toBe(old.pid);
        expect(promptOf(newArgs())).toContain('You are the researcher "lab"');
      });

      it("refuses a task's rotate --self and its rotate-into, ending nothing", async () => {
        const self = await roleSession("ship-v1", "task", "self");
        expect(stateFile("rotate.code").trim()).toBe("1");
        expect(stateFile("rotate.out")).toContain("backlog-ship-v1 is a task session, which never rotates");
        expect(stateFile("rotate.out")).not.toContain("sessions/rotate-into.sh");
        await finish(self);

        rmSync(state, { recursive: true, force: true });
        const old = await roleSession("ship-v1", "task");
        const r = await runInto(
          `cd ${main} && ${scripts("sessions/rotate-into.sh")} backlog-ship-v1 ${old.pid}`,
          "backlog-ship-v1",
        );
        expect(r.status).toBe(1);
        expect(r.stderr).toContain("backlog-ship-v1 is a task session, which never rotates");
        expect(spawnSync("kill", ["-0", String(old.pid)]).status).toBe(0);
        expect(record("backlog-ship-v1")).not.toHaveProperty("rotating");
        await finish(old);
      });
    });

    it.each([
      ["hotfix-x", /hotfix-x is a hotfix session: only backlog, inbox and plan sessions and orchestrators/],
      ["recover", /recover is a recovery session: only backlog, inbox and plan sessions and orchestrators/],
    ])("refuses %s, saying why", async (name, why) => {
      const old = await selfSession(name);
      expect(old.code).toBe("1");
      expect(old.out).toMatch(why);
      expect(spawnSync("kill", ["-0", String(old.pid)]).status).toBe(0);
      await finish(old);
    });

    it("refuses an unrecorded caller, and a shell under no claude", async () => {
      expect((await start(stub, [], { STUB_MODE: "self" }).done).code).toBe(0);
      expect(stateFile("rotate.code").trim()).toBe("1");
      expect(stateFile("rotate.out")).toMatch(/its claude \(pid \d+\) has no live session record/);
      const r = await run("commands/cli.ts", ["rotate", "--self"]);
      expect(r.status).toBe(1);
      expect(r.stderr).toMatch(/this shell isn't under a claude process/);
    });

    it("refuses on a slice branch, whose shell carries its orchestrator's session", async () => {
      const dir = join(loops, "w-9");
      git(main, "worktree", "add", "-q", "-b", "slice/w/9", dir, "prd/w");
      try {
        const old = await selfSession("prd-w", { cwd: dir, claude: [] });
        expect(old.code).toBe("1");
        expect(old.out).toContain("refused on a slice branch");
        await finish(old);
      } finally {
        git(main, "worktree", "remove", "--force", dir);
        git(main, "branch", "-D", "slice/w/9");
      }
    });

    it("refuses the brief flags without --self, and a pid that isn't the live backlog session", async () => {
      expect((await run("commands/cli.ts", ["rotate", "w", "--brief", "x"])).stderr).toContain(
        "go with --self",
      );
      const r = await runInto(`cd ${main} && ${scripts("sessions/rotate-into.sh")} backlog 999999`);
      expect(r.status).toBe(1);
      expect(r.stderr).toContain("has no backlog record; nothing was ended");
    });
  });
});

describe("lane: the inbox store", { concurrent: true }, () => {
  const { env, main, newArgs, root, scripts, start, state, stubPid } = rotateSelfLane();

  describe("rotate-into through a private store", inOrder, () => {
    describe("with an inbox store (private-briefs)", () => {
      /** A temp bare repo as the private store, the fixture config with it as `inbox`, and clones of the test's own. */
      const store = () => {
        const dir = join(root, `store-${Math.random().toString(36).slice(2)}`);
        mkdirSync(dir);
        const remote = join(dir, "store.git");
        expect(runGroup("git", ["init", "-q", "--bare", remote], { limit: 30 }).status).toBe(0);
        const raw = JSON.parse(readFileSync(env.RISA_CONFIG, "utf8"));
        const withStore = (repo) => {
          const path = join(dir, `config-${Math.random().toString(36).slice(2)}.json`);
          writeFileSync(path, JSON.stringify({ ...raw, inbox: { repo } }));
          return path;
        };
        const storeEnv = (clones, repo = remote) => ({
          RISA_CONFIG: withStore(repo),
          RISA_INBOX_STORE: join(dir, clones),
          RISA_MACHINE_NAME: "m1",
          RISA_INBOX_STORE_BACKOFF_MS: "1",
          GIT_AUTHOR_NAME: "T",
          GIT_AUTHOR_EMAIL: "t@example.com",
          GIT_COMMITTER_NAME: "T",
          GIT_COMMITTER_EMAIL: "t@example.com",
        });
        /** The store's commits, newest first: subject, then each file's status and path. */
        const log = () => {
          const r = runGroup("git", ["-C", remote, "log", "--format=%s", "--name-status", "main"], {
            encoding: "utf8",
            limit: 30,
          });
          return r.status === 0 ? String(r.stdout).split("\n").filter(Boolean).join("\n") : "";
        };
        return { dir, remote, storeEnv, log };
      };
      const backlogSession = async () => {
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
        return { s, pid: stubPid() };
      };
      // Started, not spawnSync'd: the other lanes go on while it runs.
      const intoWith = async (line, extra) => {
        const r = await start(
          "bash",
          ["-c", line],
          { STUB_MODE: "exit", STUB_NAME: "backlog", ...extra },
          root,
        ).done;
        return { status: r.code, stdout: r.stdout, stderr: r.stderr };
      };

      it("puts the brief to the store, leads the prompt with it, then empties the store's copy", async () => {
        const { storeEnv, log } = store();
        const text = "Fictional hand-over through the store.\nNext: sort the inbox.";
        const file = join(root, "store brief.md");
        writeFileSync(file, `${text}\n`);
        const old = await backlogSession();
        const r = await intoWith(
          `cd ${main} && ${scripts("sessions/rotate-into.sh")} backlog ${old.pid} --brief '${file}'`,
          storeEnv("clones-a"),
        );
        expect(r.status).toBe(0);
        expect(String(r.stderr)).not.toContain("private store");
        await old.s.done;
        const prompt = promptOf(newArgs());
        expect(prompt.startsWith("## Brief from the session before")).toBe(true);
        expect(prompt).toContain(text);
        expect(existsSync(file)).toBe(false);
        const key = `${JSON.parse(readFileSync(env.RISA_CONFIG, "utf8")).name}/brief-backlog.md`;
        // Newest first: the drop (emptying the file), then the put (adding it).
        expect(log()).toBe(`brief: drop backlog\nM\t${key}\nbrief: put backlog (m1)\nA\t${key}`);
      });

      it("never reads a leftover brief another clone put into a --no-brief rotation", async () => {
        const { storeEnv, log } = store();
        const left = join(root, "left.md");
        writeFileSync(left, "Fictional leftover from another machine.\n");
        const put = runGroup(
          process.execPath,
          [scripts("store/brief-home.ts"), "put", "backlog", "--file", left],
          {
            cwd: main,
            encoding: "utf8",
            env: { ...env, ...storeEnv("clones-b") },
            limit: 60,
          },
        );
        expect(put.status).toBe(0);
        const before = log();
        const old = await backlogSession();
        const r = await intoWith(
          `cd ${main} && ${scripts("sessions/rotate-into.sh")} backlog ${old.pid} --no-brief`,
          storeEnv("clones-a"),
        );
        expect(r.status).toBe(0);
        await old.s.done;
        const prompt = promptOf(newArgs());
        expect(prompt.startsWith("## No brief from the session before")).toBe(true);
        expect(prompt).not.toContain("Fictional leftover");
        expect(log()).toBe(before);
      });

      it("hands off with the local brief and one warning when the store can't be reached", async () => {
        const { dir, storeEnv } = store();
        const text = "Fictional hand-over while the store is down.";
        const file = join(root, "down brief.md");
        writeFileSync(file, `${text}\n`);
        const old = await backlogSession();
        const r = await intoWith(
          `cd ${main} && ${scripts("sessions/rotate-into.sh")} backlog ${old.pid} --brief '${file}'`,
          storeEnv("clones-a", join(dir, "gone.git")),
        );
        expect(r.status).toBe(0);
        await old.s.done;
        const warnings = String(r.stderr)
          .split("\n")
          .filter((l) => l.includes("private store"));
        expect(warnings).toHaveLength(1);
        expect(warnings[0]).toMatch(
          /^rotate-into: the brief didn't reach the private store \(brief-home: .+\)/,
        );
        const prompt = promptOf(newArgs());
        expect(prompt.startsWith("## Brief from the session before")).toBe(true);
        expect(prompt).toContain(text);
        expect(existsSync(file)).toBe(false);
      });
    });
  });
});

describe("lane: planners and an unnamed session", { concurrent: true }, () => {
  const {
    briefFile,
    loops,
    main,
    newArgs,
    record,
    root,
    rotatedInto,
    scripts,
    selfSession,
    start,
    state,
    stateFile,
    stubPid,
    wt,
  } = rotateSelfLane();

  describe("a planner, and a session whose name can't be worked out", inOrder, () => {
    describe("a planner (RISA-1395)", () => {
      const planDir = () => join(loops, "plan-w");
      beforeEach(() => {
        if (!existsSync(planDir())) git(main, "worktree", "add", "-q", "-b", "plan/w", planDir(), "dev");
      });

      it("ends the plan session and opens a fresh (not resumed) planner of the same topic", async () => {
        const old = await selfSession("plan-w", { cwd: planDir() });
        expect(old.code).toBe("0");
        expect(old.out).toContain(
          `Rotating plan-w: pid ${old.pid} (the calling session): a new planner of w opens`,
        );
        const line = (await rotatedInto("plan-w")).split("\n")[0] ?? "";
        expect(line).toMatch(
          new RegExp(
            `^rotate-into line: cd ${planDir()} && ${scripts("sessions/rotate-into.sh")} plan-w ${old.pid} --waiter \\d+$`,
          ),
        );
        expect((await old.s.done).code).toBe(143);
        expect(JSON.parse(stateFile("record-at-term"))).toMatchObject({ pid: old.pid, rotating: true });
        const fresh = record("plan-w");
        expect(fresh).toMatchObject({
          kind: "plan",
          topic: "w",
          model: "sonnet",
          dir: planDir(),
          headless: "true",
        });
        expect(fresh.pid).not.toBe(old.pid);
        expect(fresh).not.toHaveProperty("rotating");
        const args = newArgs();
        expect(settingsOf(args)).toMatchObject({ disableClaudeAiConnectors: true });
        const at = args.indexOf("--permission-mode");
        expect(args.slice(at, at + 6)).toEqual([
          "--permission-mode",
          "auto",
          "--model",
          "sonnet",
          "--remote-control",
          shown("plan-w", "plan", "plan-w"),
        ]);
        // Fresh: the planning prompt, never a resume of the old conversation.
        expect(args).not.toContain("--continue");
        expect(args).not.toContain("--resume");
        const prompt = promptOf(args);
        expect(prompt.startsWith('You are the planning agent for "w".')).toBe(true);
        expect(prompt).not.toContain("Brief from the session before");
      });

      // Each rotation here is a dozen cold node starts (RISA-2510: three in one case outran 20 s in
      // CI): one per case, and every wait ends on its event within a load-scaled bound.
      /** P's value, or a failure naming WHAT once a scaled bound passes. */
      const within = (what, p, ms = 10_000) => {
        let timer;
        const late = new Promise((_, fail) => {
          timer = setTimeout(() => fail(new Error(`timed out waiting for ${what}`)), scaledWait(ms));
        });
        return Promise.race([p, late]).finally(() => clearTimeout(timer));
      };

      it("names the planner's own brief file for --brief-path", async () => {
        const pathRun = await selfSession("plan-w", { cwd: planDir(), args: "--brief-path" });
        expect(pathRun.out.trim()).toBe(briefFile("plan-w"));
        await within("the session's end", finish(pathRun));
      });

      it("leads the fresh planner's prompt with the brief", async () => {
        const text = "Fictional hand-over: the slice split is decided.";
        // Beside the repo: session.sh deletes a stale brief at the session's own path as it starts.
        const file = join(root, "plan-brief.md");
        writeFileSync(file, `${text}\n`);
        const old = await selfSession("plan-w", { cwd: planDir(), args: `--brief ${file}` });
        expect(old.code).toBe("0");
        // The rotate-into it started, on its own bound.
        await rotatedInto("plan-w", 20_000);
        await within("the old session's end", old.s.done);
        const prompt = promptOf(newArgs());
        expect(prompt.startsWith("## Brief from the session before")).toBe(true);
        expect(prompt.indexOf(text)).toBeLessThan(prompt.indexOf('You are the planning agent for "w".'));
        expect(existsSync(file)).toBe(false);
      });

      it("refuses --mid-wave before anything ends", async () => {
        const mid = await selfSession("plan-w", { cwd: planDir(), args: "--mid-wave" });
        expect(mid.code).toBe("1");
        expect(mid.out).toContain("--mid-wave is for an orchestrator; plan-w is a planner");
        expect(() => process.kill(mid.pid, 0)).not.toThrow();
        await within("the session's end", finish(mid));
      });
    });

    it("goes ahead with the old wording when the fresh session's name can't be worked out (RISA-1131)", async () => {
      // The namer broken in the throwaway repo; the session starts with no Remote Control name, so its
      // own start never asks it.
      const namer = scripts("sessions/session-names.ts");
      const kept = readFileSync(namer, "utf8");
      writeFileSync(namer, "process.exit(1);\n");
      try {
        const s = start(
          "bash",
          [scripts("sessions/session.sh"), "prd-w", "--", "x"],
          { STUB_MODE: "self", STUB_STAY: "1", STUB_NAME: "prd-w" },
          wt,
        );
        // Ended by the rotate-into it started, once rotate --self returned.
        await until(() => existsSync(join(state, "rotate.code")));
        const old = {
          s,
          pid: stubPid(),
          out: stateFile("rotate.out"),
          code: stateFile("rotate.code").trim(),
        };
        expect(old.code, old.out).toBe("0");
        expect(old.out).toContain(`Rotating prd-w: pid ${old.pid} (from its record).`);
        expect(old.out).not.toContain("Remote Control");
        // The namer is restored only once the rotate-into it started is done, however it ends.
        const log = join(loops, ".sessions/prd-w.rotate.log");
        const out = () => (existsSync(log) ? readFileSync(log, "utf8") : "");
        await until(() => /rotated into a fresh headless session|^rotate-into: /m.test(out()), 30_000);
        expect(out().split("\n")[0]).toMatch(
          new RegExp(
            `^rotate-into line: cd ${wt} && ${scripts("sessions/rotate-into.sh")} prd-w ${old.pid} --waiter \\d+$`,
          ),
        );
        expect((await old.s.done).code).toBe(143);
      } finally {
        writeFileSync(namer, kept);
      }
    });
  });
});
