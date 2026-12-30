// `pnpm prd rotate --self`, against test-support/rotate-fixture.mjs's throwaway repo and stub claude;
// the hand-off's outcome and the inbox session are rotate-self-sessions.test.mjs's.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { leadOf, leadsProject, putLead } from "./sessions/door.ts";
import { leadRow } from "./test-support/lead-fixture.ts";
import { freshHub, linkHubClients } from "./test-support/test-hub.ts";
import { BASE, scaledWait } from "./test-support/test-limits.mjs";
import { runGroup } from "./test-support/test-temp.mjs";
import {
  ADMIRALS,
  BACKLOG_ALLOWED,
  finish,
  git,
  promptOf,
  rotateEvents,
  rotateSelfLane,
  rotateSelfLanes,
  settingsOf,
  shown,
} from "./test-support/rotate-fixture.mjs";

rotateSelfLanes();
/** The main backlog session's record fields, for seededSession. */
const BACKLOG = { kind: "backlog", model: "sonnet", remote: "backlog" };
/**
 * Until the calling describe ends, the lane's session.sh starts nothing and keeps what it is handed: its
 * arguments, the prompt last. The start itself is the cases' that run it.
 */
const handedOnly = ({ scripts, stateFile }) => {
  let real = "";
  beforeAll(() => {
    real = readFileSync(scripts("sessions/session.sh"), "utf8");
    writeFileSync(
      scripts("sessions/session.sh"),
      '#!/usr/bin/env bash\nprintf "%s\\0" "$@" >"$STUB_STATE/session-args"\n',
    );
  });
  afterAll(() => writeFileSync(scripts("sessions/session.sh"), real));
  return () => stateFile("session-args").split("\0").slice(0, -1);
};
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
    scripts,
    seededSession,
    selfSession,
    stateFile,
    wt,
  } = rotateSelfLane();

  describe("its rotation, its brief and its refusals", inOrder, () => {
    // The file's first rotation runs every script cold (about three times the others' start in a
    // full run): twice the scaled limits, for the test and for its wait on the session.
    it(
      "ends the main backlog session and opens one of the same name and model, as a new captain, with no brief",
      async () => {
        const log = join(root, "opened-run-log.jsonl");
        const old = await selfSession("backlog", {
          remote: "Archer",
          wait: 20_000,
          extra: { RISA_RUN_LOG: log },
        });
        expect(old.code, old.out).toBe("0");
        // Returned once rotate-into marked the record: the hand-off is under way (RISA-1082, RISA-1168).
        expect(old.out).toMatch(/hand-off started \(marked rotating\)/);
        expect(rotateEvents(log)).toEqual([["opened", null]]);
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
        expect(fresh.sessionId).toBe(args[args.indexOf("--session-id") + 1]);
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
      const pathRun = await seededSession("backlog", BACKLOG, { args: "--brief-path" });
      expect(pathRun.code).toBe("0");
      expect(pathRun.out.trim()).toBe(briefFile());
      expect(existsSync(briefs())).toBe(true);
      await finish(pathRun);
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

    // Which briefs it can't use is briefProblem's (sessions/rotate.test.mjs); rotate-into's own refusal,
    // the file gone bad after this check, rotate-self-sessions.test.mjs's.
    it("refuses a missing brief before anything ends", async () => {
      const file = join(root, "bad-brief.md");
      rmSync(file, { force: true });
      const old = await seededSession("backlog", BACKLOG, { args: `--brief ${file}` });
      expect(old.code).toBe("1");
      expect(old.out).toMatch(/can't read the brief/);
      expect(old.out).toContain("nothing was ended");
      expect(old.out).not.toContain("Started rotate-into");
      expect(spawnSync("kill", ["-0", String(old.pid)]).status).toBe(0);
      expect(record("backlog")).not.toHaveProperty("rotating");
      await finish(old);
      rmSync(file, { force: true });
    });

    // Its --self rotation as plain rotate: rotate-self-planner.test.mjs's prd-w one; its line and
    // its fresh session's name, plain rotate's (sessions/rotate.test.mjs).
    it("takes no brief for an orchestrator", async () => {
      const briefed = await seededSession(
        "prd-w",
        { kind: "prd", topic: "w" },
        { dir: wt, args: "--brief /nope" },
      );
      expect(briefed.code).toBe("1");
      expect(briefed.out).toContain("an orchestrator hands over through _Status_");
      await finish(briefed);
    });
  });
});

describe("lane: researchers, tasks and refusals", { concurrent: true }, () => {
  const {
    env,
    loops,
    main,
    newArgs,
    record,
    root,
    rotatedInto,
    run,
    runInto,
    scripts,
    seededSession,
    start,
    stateFile,
    stub,
  } = rotateSelfLane();

  describe("a researcher or a task, and the sessions rotate --self refuses", inOrder, () => {
    describe("a researcher or a task (session-roles, RISA-2082)", () => {
      /** A backlog-<name> session recorded with ROLE, on opus under its own Remote Control name. */
      const roleSession = (name, role, opts = {}) =>
        seededSession(
          `backlog-${name}`,
          { kind: "backlog", role, model: "opus", remote: `backlog - ${name}` },
          opts,
        );

      describe("to the fresh start", () => {
        const handed = handedOnly({ scripts, stateFile });

        // Its brief leading the prompt, and a whole rotation with a role: the lead's, below.
        it("keeps a researcher's role, model and prompt through the dispatcher's --no-brief hand-off", async () => {
          const old = await roleSession("lab", "researcher");
          const line = `cd ${main} && ${scripts("sessions/rotate-into.sh")} backlog-lab ${old.pid} --reason context --no-brief`;
          expect((await runInto(line, "backlog-lab")).status).toBe(0);
          await old.s.done;
          const args = handed();
          expect(args[args.indexOf("--role") + 1]).toBe("researcher");
          expect(args.slice(args.indexOf("--"), -1)).toEqual([
            ...["--", "--model", "opus", "--remote-control", "backlog - lab"],
          ]);
          expect(args.at(-1)).toContain('You are the researcher "lab"');
          expect(args.at(-1)).not.toContain("backlog/inbox planning agent");
        });
      });

      it("rotates a lead under its name, role, model and Remote Control, the brief leading its prompt, its open row on the hub left as it was (RISA-1427)", async ({
        onTestFinished,
      }) => {
        linkHubClients(main);
        const hub = await freshHub(join(root, "hub"));
        onTestFinished(hub.drop);
        // A home of its own: the cases beside it have no hub, which marks the shared home's as down for a while.
        const extra = { RISA_HUB_URL: hub.url, HOME: join(root, "lead-home") };
        const at = { env: { ...env, ...extra } };
        const project = leadsProject(at.env);
        expect(putLead(leadRow(project, "lab", { request: "r7" }), at)).toBe(true);
        const row = leadOf(project, "lab", at);
        const lead = {
          kind: "backlog",
          role: "lead",
          model: "opus",
          remote: "lead - lab",
          leadRequest: "r7",
        };
        const text = "Fictional hand-over: the lab topic's index is written. `$HOME` stays as typed.";
        // Relative to the session's folder: rotate --self passes it on as an absolute path.
        const file = join(main, "lab-brief.md");
        writeFileSync(file, `${text}\n`);
        const old = await seededSession("lead-lab", lead, { args: "--brief lab-brief.md", extra });
        expect(old.code, old.out).toBe("0");
        expect((await rotatedInto("lead-lab")).split("\n")[0]).toContain(`--brief ${file}`);
        expect((await old.s.done).code).toBe(143);
        // Its request too, by which its own sign-off and charter find the row.
        expect(record("lead-lab")).toMatchObject({ kind: "backlog", role: "lead", leadRequest: "r7" });
        expect(record("lead-lab").pid).not.toBe(old.pid);
        expect(record("lead-lab")).not.toHaveProperty("bye");
        expect(leadOf(project, "lab", at)).toEqual(row);
        const args = newArgs();
        expect(args).toEqual(expect.arrayContaining([BACKLOG_ALLOWED]));
        const model = args.indexOf("--model");
        expect(args.slice(model, model + 3)).toEqual(["--model", "opus", "--remote-control"]);
        expect(args[model + 3]).toContain("lead - lab");
        const prompt = promptOf(args);
        expect(prompt.indexOf(text)).toBeGreaterThan(-1);
        expect(prompt.indexOf(text)).toBeLessThan(prompt.indexOf("You are the lead"));
        expect(prompt).not.toContain("backlog/inbox planning agent");
        expect(existsSync(file)).toBe(false);
      });

      it("refuses a task's rotate --self and its rotate-into, ending nothing", async () => {
        const self = await roleSession("ship-v1", "task", { args: "" });
        expect(stateFile("rotate.code").trim()).toBe("1");
        expect(stateFile("rotate.out")).toContain("backlog-ship-v1 is a task session, which never rotates");
        expect(stateFile("rotate.out")).not.toContain("sessions/rotate-into.sh");

        // The same session: up still, and refused by rotate-into itself too.
        const r = await runInto(
          `cd ${main} && ${scripts("sessions/rotate-into.sh")} backlog-ship-v1 ${self.pid}`,
          "backlog-ship-v1",
        );
        expect(r.status).toBe(1);
        expect(r.stderr).toContain("backlog-ship-v1 is a task session, which never rotates");
        expect(spawnSync("kill", ["-0", String(self.pid)]).status).toBe(0);
        expect(record("backlog-ship-v1")).not.toHaveProperty("rotating");
        await finish(self);
      });
    });

    it.each([
      [
        "hotfix-x",
        "hotfix",
        /hotfix-x is a hotfix session: only backlog, inbox and plan sessions and orchestrators/,
      ],
      [
        "recover",
        "recovery",
        /recover is a recovery session: only backlog, inbox and plan sessions and orchestrators/,
      ],
    ])("refuses %s, saying why", async (name, kind, why) => {
      const old = await seededSession(name, { kind }, { args: "" });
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
        const old = await seededSession("prd-w", { kind: "prd", topic: "w" }, { dir, args: "" });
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
  const { env, main, newArgs, root, scripts, seededSession, start, stateFile } = rotateSelfLane();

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
      const backlogSession = () => seededSession("backlog", BACKLOG);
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

      // Up to the fresh start: the case above runs it whole.
      describe("what the fresh start is handed", () => {
        const handed = handedOnly({ scripts, stateFile });

        it("says at the top of the new prompt that no brief came with --no-brief, and never reads a leftover one another clone put", async () => {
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
          // Both flags: refused before anything ends.
          const both = await intoWith(
            `cd ${main} && ${scripts("sessions/rotate-into.sh")} backlog ${old.pid} --brief /x --no-brief`,
            {},
          );
          expect(both.status).not.toBe(0);
          expect(both.stderr + both.stdout).toContain("--brief or --no-brief, not both");
          expect(() => process.kill(old.pid, 0)).not.toThrow();
          const r = await intoWith(
            `cd ${main} && ${scripts("sessions/rotate-into.sh")} backlog ${old.pid} --no-brief`,
            storeEnv("clones-a"),
          );
          expect(r.status).toBe(0);
          await old.s.done;
          const args = handed();
          // A rotation given no --captain (an old opener's line) draws one itself.
          expect(ADMIRALS).toContain(args[args.indexOf("--remote-control") + 1]);
          const prompt = args.at(-1);
          expect(prompt.startsWith("## No brief from the session before")).toBe(true);
          expect(prompt).toContain("nothing was handed over");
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
          const prompt = handed().at(-1);
          expect(prompt.startsWith("## Brief from the session before")).toBe(true);
          expect(prompt).toContain(text);
          expect(existsSync(file)).toBe(false);
        });
      });
    });
  });
});
