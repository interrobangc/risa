// `pnpm prd rotate --self`, against test-support/rotate-fixture.mjs's throwaway repo and stub claude;
// the hand-off's outcome in its tab and the inbox session are rotate-self-sessions.test.mjs's.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { BASE, scaledWait } from "./test-support/test-limits.mjs";
import { runGroup } from "./test-support/test-temp.mjs";
import {
  ADMIRALS,
  BACKLOG_ALLOWED,
  SETTINGS,
  briefFile,
  briefs,
  finish,
  git,
  loops,
  main,
  newArgs,
  printedLine,
  promptOf,
  record,
  root,
  run,
  runInto,
  scripts,
  selfSession,
  shown,
  start,
  state,
  stateFile,
  stub,
  stubPid,
  until,
  useRotateSelf,
  env,
  wt,
} from "./test-support/rotate-fixture.mjs";

useRotateSelf();

describe("pnpm prd rotate --self", () => {
  // The file's first rotation runs every script cold (about three times the others' start in a
  // full run): twice the scaled limits, for the test and for its wait on the session.
  it(
    "ends the main backlog session and opens one of the same name and model, as a new captain, with no brief",
    async () => {
      const old = await selfSession("backlog", { remote: "Archer", wait: 20_000 });
      expect(old.code).toBe("0");
      const captain = / --captain ([A-Za-z]+)$/m.exec(old.out)?.[1];
      expect(ADMIRALS).toContain(captain);
      expect(captain).not.toBe("Archer");
      // The lines name the new captain's session as the phone shows it (RISA-1131).
      const as = `as "${shown("backlog", "backlog", captain)}" on Remote Control`;
      expect(as).toMatch(new RegExp(`${captain} · backlog \\(.+\\)" on`));
      expect(old.out).toContain(
        `Rotating backlog: pid ${old.pid} (the calling session): the fresh session opens ${as}.`,
      );
      expect(old.out).toContain(`Once that runs, the fresh session opens ${as}.`);
      // The tab is titled with the captain.
      expect(old.out).toContain(`to open ${captain} (its command):`);
      const line = printedLine(old.out);
      expect(line).toBe(
        `cd ${main} && ${scripts("sessions/rotate-into.sh")} backlog ${old.pid} --captain ${captain}`,
      );
      expect(runInto(line).status).toBe(0);
      expect((await old.s.done).code).toBe(143);
      expect(JSON.parse(stateFile("record-at-term"))).toMatchObject({ pid: old.pid, rotating: true });
      const atStart = JSON.parse(stateFile("record-at-start"));
      // The record (backlog.json, read at start) stays backlog; only the display name is the captain's.
      expect(atStart).toMatchObject({ kind: "backlog", model: "sonnet", remote: captain });
      expect(atStart.pid).not.toBe(old.pid);
      expect(atStart).not.toHaveProperty("rotating");
      const args = newArgs();
      expect(args.slice(0, 9)).toEqual([
        BACKLOG_ALLOWED,
        "--settings",
        SETTINGS,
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

  it("keeps a Remote Control name that differs from the record's", async () => {
    const s = start(
      "bash",
      [scripts("sessions/session.sh"), "backlog-tax", "--", "--remote-control", "backlog - tax", "x"],
      { STUB_MODE: "self", STUB_STAY: "1", STUB_NAME: "backlog-tax" },
    );
    await until(() => existsSync(join(state, "ready")));
    const pid = stubPid();
    expect(runInto(printedLine(stateFile("rotate.out")), "backlog-tax").status).toBe(0);
    await s.done;
    expect(stubPid()).not.toBe(pid);
    const args = newArgs();
    expect(args[0]).toEqual(BACKLOG_ALLOWED);
    expect(args.slice(3, 7)).toEqual([
      "--permission-mode",
      "auto",
      "--remote-control",
      shown("backlog-tax", "backlog", "backlog - tax"),
    ]);
  });

  it("leads the new prompt with the brief and deletes the file", async () => {
    const text = "Fictional hand-over: `$HOME` stays as typed.\nNext: sort the inbox.";
    const file = join(root, "my brief.md");
    writeFileSync(file, `${text}\n`);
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
    const pid = stubPid();
    const line = `cd ${main} && ${scripts("sessions/rotate-into.sh")} backlog ${pid} --brief '${file}'`;
    expect(runInto(line).status).toBe(0);
    await s.done;
    // A rotation given no --captain (an old opener's line) draws one itself.
    const args = newArgs();
    expect(ADMIRALS.map((a) => shown("backlog", "backlog", a))).toContain(
      args[args.indexOf("--remote-control") + 1],
    );
    const prompt = promptOf(args);
    expect(prompt.startsWith("## Brief from the session before")).toBe(true);
    expect(prompt).toContain(text);
    expect(prompt.indexOf(text)).toBeLessThan(
      prompt.indexOf("You are the new backlog/inbox planning agent."),
    );
    expect(existsSync(file)).toBe(false);
  });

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
      await until(() => existsSync(join(state, "ready")));
      return { s, pid: stubPid() };
    };

    it("reopens a researcher with its role, model, Remote Control and prompt, the brief leading it", async () => {
      const text = "Fictional hand-over: the lab topic's index is written.";
      const file = join(root, "lab-brief.md");
      writeFileSync(file, `${text}\n`);
      const old = await roleSession("lab", "researcher", "self", `--brief ${file}`);
      expect(stateFile("rotate.code").trim()).toBe("0");
      const line = printedLine(stateFile("rotate.out"));
      expect(runInto(line, "backlog-lab").status).toBe(0);
      expect((await old.s.done).code).toBe(143);
      expect(JSON.parse(stateFile("record-at-start"))).toMatchObject({ kind: "backlog", role: "researcher" });
      const args = newArgs();
      expect(args[0]).toEqual(BACKLOG_ALLOWED);
      expect(args.slice(5, 8)).toEqual(["--model", "opus", "--remote-control"]);
      expect(args[8]).toContain("backlog - lab");
      const prompt = promptOf(args);
      expect(prompt.indexOf(text)).toBeGreaterThan(-1);
      expect(prompt.indexOf(text)).toBeLessThan(prompt.indexOf('You are the researcher "lab"'));
      expect(prompt).not.toContain("backlog/inbox planning agent");
      expect(existsSync(file)).toBe(false);
    });

    it("keeps a researcher's role through the dispatcher's --no-brief hand-off", async () => {
      const old = await roleSession("lab", "researcher");
      const line = `cd ${main} && ${scripts("sessions/rotate-into.sh")} backlog-lab ${old.pid} --reason context --no-brief`;
      expect(runInto(line, "backlog-lab").status).toBe(0);
      await old.s.done;
      expect(JSON.parse(stateFile("record-at-start"))).toMatchObject({ role: "researcher" });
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
      const r = runInto(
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
    const intoWith = (line, extra) =>
      runGroup("bash", ["-c", line], {
        cwd: root,
        encoding: "utf8",
        env: { ...env, STUB_MODE: "exit", STUB_NAME: "backlog", ...extra },
        limit: 90,
      });

    it("puts the brief to the store, leads the prompt with it, then empties the store's copy", async () => {
      const { storeEnv, log } = store();
      const text = "Fictional hand-over through the store.\nNext: sort the inbox.";
      const file = join(root, "store brief.md");
      writeFileSync(file, `${text}\n`);
      const old = await backlogSession();
      const r = intoWith(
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
      const r = intoWith(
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
      const r = intoWith(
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

  it("passes --brief on as an absolute path and prints where to write one", async () => {
    const pathRun = await selfSession("backlog", { args: "--brief-path" });
    expect(pathRun.code).toBe("0");
    expect(pathRun.out.trim()).toBe(briefFile());
    expect(existsSync(briefs())).toBe(true);
    await finish(pathRun);

    rmSync(state, { recursive: true, force: true });
    writeFileSync(join(main, "rel-brief.md"), "Fictional notes.\n");
    try {
      const old = await selfSession("backlog", { args: "--brief rel-brief.md" });
      expect(old.code).toBe("0");
      expect(printedLine(old.out)).toContain(`--brief ${join(main, "rel-brief.md")}`);
      await finish(old);
    } finally {
      rmSync(join(main, "rel-brief.md"), { force: true });
    }
  });

  it("says at the top of the new prompt that no brief came with --no-brief", async () => {
    const old = await selfSession("backlog");
    const line = `cd ${main} && ${scripts("sessions/rotate-into.sh")} backlog ${old.pid} --reason context --no-brief`;
    expect(runInto(line).status).toBe(0);
    await old.s.done;
    const prompt = promptOf(newArgs());
    expect(prompt.startsWith("## No brief from the session before")).toBe(true);
    expect(prompt).toContain("nothing was handed over");
    expect(prompt).not.toContain("Brief from the session before\n\nThe last session wrote");
  });

  it("refuses --brief with --no-brief before anything ends", async () => {
    const old = await selfSession("backlog");
    const line = `cd ${main} && ${scripts("sessions/rotate-into.sh")} backlog ${old.pid} --brief /x --no-brief`;
    const r = runInto(line);
    expect(r.status).not.toBe(0);
    expect(r.stderr + r.stdout).toContain("--brief or --no-brief, not both");
    expect(() => process.kill(old.pid, 0)).not.toThrow();
    await finish(old);
  });

  it("deletes a stale brief when a session of that name starts, and doesn't use it", async () => {
    mkdirSync(briefs(), { recursive: true });
    writeFileSync(briefFile(), "Fictional stale brief.\n");
    const r = run("sessions/session.sh", ["backlog", "--", "--remote-control", "backlog", "x"], {
      STUB_MODE: "exit",
      STUB_NAME: "backlog",
    });
    expect(r.status).toBe(0);
    expect(existsSync(briefFile())).toBe(false);
    expect(stateFile("args")).not.toContain("Fictional stale brief.");
  });

  it.each([
    ["missing", null, /can't read the brief/],
    ["empty", " \n", /is empty/],
    ["too long", "x".repeat(64 * 1024 + 1), /is over 64 KB/],
  ])("refuses a %s brief before anything ends", async (_what, content, why) => {
    const file = join(root, "bad-brief.md");
    rmSync(file, { force: true });
    if (content !== null) writeFileSync(file, content);
    const old = await selfSession("backlog", { args: `--brief ${file}` });
    expect(old.code).toBe("1");
    expect(old.out).toMatch(why);
    expect(old.out).toContain("nothing was ended");
    expect(old.out).not.toContain("No terminal tab here");
    expect(spawnSync("kill", ["-0", String(old.pid)]).status).toBe(0);
    expect(record("backlog")).not.toHaveProperty("rotating");

    // The tab refuses it too, if the file went bad after rotate's own check.
    const r = runInto(
      `cd ${main} && ${scripts("sessions/rotate-into.sh")} backlog ${old.pid} --brief ${file}`,
    );
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("nothing was ended");
    expect(spawnSync("kill", ["-0", String(old.pid)]).status).toBe(0);
    expect(record("backlog")).not.toHaveProperty("rotating");
    await finish(old);
    rmSync(file, { force: true });
  });

  it("behaves as plain rotate for an orchestrator, and takes no brief", async () => {
    const old = await selfSession("prd-w", { cwd: wt, claude: [] });
    expect(old.code).toBe("0");
    const as = `as "${shown("prd-w", "prd", "prd-w")}" on Remote Control`;
    // No persona: the user doesn't talk to an orchestrator (RISA-1688).
    expect(as).toMatch(/"prd-w \(.+\)" on/);
    expect(old.out).toContain(
      `Rotating prd-w: pid ${old.pid} (from its record): the fresh session opens ${as}.`,
    );
    expect(old.out).toContain(`Once that runs, the fresh session opens ${as}.`);
    expect(printedLine(old.out)).toBe(`cd ${wt} && ${scripts("sessions/rotate-into.sh")} prd-w ${old.pid}`);
    await finish(old);

    rmSync(state, { recursive: true, force: true });
    const briefed = await selfSession("prd-w", { cwd: wt, claude: [], args: "--brief /nope" });
    expect(briefed.code).toBe("1");
    expect(briefed.out).toContain("an orchestrator hands over through _Status_");
    await finish(briefed);
  });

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
      const line = printedLine(old.out);
      expect(line).toBe(`cd ${planDir()} && ${scripts("sessions/rotate-into.sh")} plan-w ${old.pid}`);
      expect(runInto(line, "plan-w").status).toBe(0);
      expect((await old.s.done).code).toBe(143);
      expect(JSON.parse(stateFile("record-at-term"))).toMatchObject({ pid: old.pid, rotating: true });
      const atStart = JSON.parse(stateFile("record-at-start"));
      expect(atStart).toMatchObject({ kind: "plan", topic: "w", model: "sonnet", dir: planDir() });
      expect(atStart.pid).not.toBe(old.pid);
      expect(atStart).not.toHaveProperty("rotating");
      const args = newArgs();
      expect(args.slice(0, 8)).toEqual([
        "--settings",
        SETTINGS,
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

    it("leads the fresh planner's prompt with the brief, and refuses --mid-wave before anything ends", async () => {
      const pathRun = await selfSession("plan-w", { cwd: planDir(), args: "--brief-path" });
      expect(pathRun.out.trim()).toBe(briefFile("plan-w"));
      await finish(pathRun);

      rmSync(state, { recursive: true, force: true });
      const text = "Fictional hand-over: the slice split is decided.";
      // Beside the repo: session.sh deletes a stale brief at the session's own path as it starts.
      const file = join(root, "plan-brief.md");
      writeFileSync(file, `${text}\n`);
      const old = await selfSession("plan-w", { cwd: planDir(), args: `--brief ${file}` });
      expect(old.code).toBe("0");
      expect(runInto(printedLine(old.out), "plan-w").status).toBe(0);
      await old.s.done;
      const prompt = promptOf(newArgs());
      expect(prompt.startsWith("## Brief from the session before")).toBe(true);
      expect(prompt.indexOf(text)).toBeLessThan(prompt.indexOf('You are the planning agent for "w".'));
      expect(existsSync(file)).toBe(false);

      rmSync(state, { recursive: true, force: true });
      const mid = await selfSession("plan-w", { cwd: planDir(), args: "--mid-wave" });
      expect(mid.code).toBe("1");
      expect(mid.out).toContain("--mid-wave is for an orchestrator; plan-w is a planner");
      await finish(mid);
    });
  });

  it("goes ahead with the old wording when the fresh session's name can't be worked out (RISA-1131)", async () => {
    // The namer broken in the throwaway repo; the session starts with no Remote Control name, so its
    // own start never asks it.
    const namer = scripts("sessions/session-names.mjs");
    const kept = readFileSync(namer, "utf8");
    writeFileSync(namer, "process.exit(1);\n");
    try {
      const s = start(
        "bash",
        [scripts("sessions/session.sh"), "prd-w", "--", "x"],
        { STUB_MODE: "self", STUB_STAY: "1", STUB_NAME: "prd-w" },
        wt,
      );
      await until(() => existsSync(join(state, "ready")));
      const old = { s, pid: stubPid(), out: stateFile("rotate.out"), code: stateFile("rotate.code").trim() };
      expect(old.code).toBe("0");
      expect(old.out).toContain(`Rotating prd-w: pid ${old.pid} (from its record).`);
      expect(old.out).not.toContain("Remote Control");
      expect(printedLine(old.out)).toBe(`cd ${wt} && ${scripts("sessions/rotate-into.sh")} prd-w ${old.pid}`);
      await finish(old);
    } finally {
      writeFileSync(namer, kept);
    }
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

  it("refuses an unrecorded caller, and a shell under no claude", () => {
    expect(
      spawnSync(stub, [], { cwd: main, encoding: "utf8", env: { ...env, STUB_MODE: "self" } }).status,
    ).toBe(0);
    expect(stateFile("rotate.code").trim()).toBe("1");
    expect(stateFile("rotate.out")).toMatch(/its claude \(pid \d+\) has no live session record/);
    const r = run("commands/cli.ts", ["rotate", "--self"]);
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
    expect(run("commands/cli.ts", ["rotate", "w", "--brief", "x"]).stderr).toContain("go with --self");
    const r = runInto(`cd ${main} && ${scripts("sessions/rotate-into.sh")} backlog 999999`);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("has no backlog record; nothing was ended");
  });
});
