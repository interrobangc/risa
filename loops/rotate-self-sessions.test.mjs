// `pnpm prd rotate --self`'s hand-off once its tab is open, and the inbox session, against
// test-support/rotate-fixture.mjs's throwaway repo and stub claude (split from rotate-self.test.mjs).
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import {
  ADMIRALS,
  SETTINGS,
  env,
  finish,
  git,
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
  sessions,
  shown,
  start,
  state,
  stateFile,
  stubPid,
  tabEnv,
  until,
  useRotateSelf,
  wt,
} from "./test-support/rotate-fixture.mjs";

useRotateSelf();

describe("pnpm prd rotate --self", () => {
  describe("says whether the hand-off took once its tab is open (RISA-1082)", () => {
    const alive = (pid) => spawnSync("kill", ["-0", String(pid)]).status === 0;
    /** A run log of the test's own, and its rotate events' outcomes and lines (RISA-1168). */
    const runLog = () => {
      const file = join(root, `run-log-${Math.random().toString(36).slice(2)}.jsonl`);
      return {
        env: { RISA_RUN_LOG: file },
        outcomes: () =>
          existsSync(file)
            ? readFileSync(file, "utf8")
                .split("\n")
                .filter(Boolean)
                .map((l) => JSON.parse(l))
                .filter((e) => e.kind === "rotate")
                .map((e) => [e.outcome, e.line ?? null])
            : [],
      };
    };

    it.each([
      ["backlog", main],
      ["prd-w", null],
    ])(
      "%s: rotate-into never runs in the tab: not started, exit 1, the session carries on",
      async (name, cwd) => {
        const log = runLog();
        const old = await selfSession(name, {
          cwd: cwd ?? wt,
          claude: name === "backlog" ? ["--model", "sonnet"] : [],
          extra: { ...tabEnv, ...log.env, FAKE_TAB: "none", RISA_ROTATE_START_WAIT: "1" },
        });
        expect(log.outcomes()).toEqual([["failed", "the hand-off did not start within 1s"]]);
        expect(old.code).toBe("1");
        expect(old.out).toMatch(/^Opened .* in a new background iTerm2 tab/m);
        expect(old.out).toContain(`the hand-off did not start: no sign of rotate-into on ${name} within 1s`);
        expect(old.out).toContain(`This session carries on (pid ${old.pid})`);
        expect(old.out).not.toContain("The hand-off started");
        expect(alive(old.pid)).toBe(true);
        expect(record(name)).not.toHaveProperty("rotating");
        await finish(old);
      },
    );

    it("rotate-into refuses in the tab: not started, with its reason, and the reason's file is gone", async () => {
      const file = join(root, "gone-brief.md");
      writeFileSync(file, "Fictional notes.\n");
      const log = runLog();
      const old = await selfSession("backlog", {
        args: `--brief ${file}`,
        extra: { ...tabEnv, ...log.env, FAKE_TAB: "run", FAKE_RM: file },
      });
      expect(old.code).toBe("1");
      expect(log.outcomes()).toEqual([
        [
          "failed",
          `the hand-off did not start: rotate-into: can't read the brief ${file}; nothing was ended`,
        ],
      ]);
      expect(old.out).toContain(
        `rotate --self: the hand-off did not start: rotate-into: can't read the brief ${file}; nothing was ended. This session carries on (pid ${old.pid})`,
      );
      expect(old.out).not.toContain("The hand-off started");
      expect(existsSync(join(sessions, "backlog.refused"))).toBe(false);
      expect(alive(old.pid)).toBe(true);
      expect(record("backlog")).not.toHaveProperty("rotating");
      await finish(old);
    });

    it("the opener fails: failed, never opened, exit 1, the session carries on (RISA-1168)", async () => {
      const log = runLog();
      const old = await selfSession("backlog", { extra: { ...tabEnv, ...log.env, FAKE_TAB: "fail" } });
      expect(old.code).toBe("1");
      expect(old.out).not.toContain("Opened");
      expect(log.outcomes()).toEqual([["failed", "the opener failed (exit 1)"]]);
      expect(alive(old.pid)).toBe(true);
      expect(record("backlog")).not.toHaveProperty("rotating");
      await finish(old);
    });

    it("the record is marked rotating within the wait: the hand-off is under way, exit 0", async () => {
      const log = runLog();
      const old = await selfSession("backlog", { extra: { ...tabEnv, ...log.env, FAKE_TAB: "rotating" } });
      expect(old.code).toBe("0");
      expect(log.outcomes()).toEqual([["opened", null]]);
      // The tab is titled with the new captain; the line names its session as the phone shows it (RISA-1131).
      const captain = /^Opened ([A-Za-z]+) in /m.exec(old.out)?.[1];
      expect(ADMIRALS).toContain(captain);
      expect(old.out).toContain(
        `The hand-off started (marked rotating): this session (pid ${old.pid}) is about to be ended; a fresh session opens in that tab as "${shown("backlog", "backlog", captain)}" on Remote Control.`,
      );
      expect(old.out).not.toContain("did not start");
      expect(record("backlog")).toMatchObject({ pid: old.pid, rotating: true });
      // The tab's line names this rotate --self as its waiter, alive as the tab opened (RISA-2216).
      expect(stateFile("waiter.args")).toMatch(/rotate\.sh/);
      await finish(old);
    });
  });

  describe("the inbox session", () => {
    const inboxDir = () => join(root, "home/.risa/inbox");
    const inboxEnv = () => ({ RISA_INBOX_DIR: join(root, "elsewhere") });
    const startInbox = async (extraArgs = "") => {
      mkdirSync(inboxDir(), { recursive: true });
      const s = start(
        "bash",
        [
          scripts("sessions/session.sh"),
          "inbox",
          "--kind",
          "inbox",
          "--managed",
          "--",
          // Recorded on the old default: the new session must come up on the front door's Sonnet.
          "--model",
          "opus",
          "--remote-control",
          "inbox",
          "x",
        ],
        { STUB_MODE: "self", STUB_STAY: "1", STUB_NAME: "inbox", STUB_ARGS: extraArgs },
        inboxDir(),
      );
      await until(() => existsSync(join(state, "ready")));
      return { s, pid: stubPid(), out: stateFile("rotate.out"), code: stateFile("rotate.code").trim() };
    };
    /** The new session: in the recorded directory, on Sonnet with the low-effort settings, managed. */
    const expectFresh = (oldPid) => {
      const atStart = JSON.parse(stateFile("record-at-start"));
      expect(atStart).toMatchObject({
        kind: "inbox",
        model: "sonnet",
        remote: "inbox",
        managed: true,
        dir: inboxDir(),
      });
      expect(atStart.pid).not.toBe(oldPid);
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
        shown("inbox", "inbox", "inbox"),
      ]);
      expect(promptOf(args).startsWith("You are the inbox agent.")).toBe(true);
    };
    beforeEach(() => rmSync(join(root, "home"), { recursive: true, force: true }));

    it("rotates itself into a fresh one in its own directory, on Sonnet at low effort though recorded on Opus", async () => {
      const old = await startInbox();
      expect(old.code).toBe("0");
      expect(JSON.parse(stateFile("record-at-start")).model).toBe("opus");
      expect(old.out).toContain(
        `Rotating inbox: pid ${old.pid} (the calling session): the fresh session opens as "${shown("inbox", "inbox", "inbox")}" on Remote Control.`,
      );
      const line = printedLine(old.out);
      expect(line).toBe(`cd ${main} && ${scripts("sessions/rotate-into.sh")} inbox ${old.pid}`);
      const r = spawnSync("bash", ["-c", line], {
        cwd: root,
        encoding: "utf8",
        env: { ...env, ...inboxEnv(), STUB_MODE: "exit", STUB_NAME: "inbox" },
      });
      expect(r.status).toBe(0);
      expect(r.stdout).toContain("a fresh session with the inbox prompt");
      expect((await old.s.done).code).toBe(143);
      expect(JSON.parse(stateFile("record-at-term"))).toMatchObject({ pid: old.pid, rotating: true });
      expectFresh(old.pid);
    });

    describe("under a project that installs Risa from a release (RISA-1178)", () => {
      // The tool runs from a clone in HOME's .risa/releases, as `risa install` makes one: a git
      // repo of its own, with a config, that a shell outside any repo once took for the project.
      const home = () => join(root, "rhome");
      const release = () => join(home(), ".risa/releases/v9.9.9");
      const rel = (f) => join(release(), "loops", f);
      // A session's environment as session.sh leaves it: no pinned config, the project in
      // RISA_MAIN (the front door's inbox), the records under it in RISA_SESSIONS_DIR (session.sh's).
      const relEnv = (extra = {}) => ({
        HOME: home(),
        RISA_CONFIG: undefined,
        RISA_CONFIG_FOUND: undefined,
        FRONT: rel("commands/cli.ts"),
        SESSIONS_MJS: rel("sessions/sessions.mjs"),
        ...extra,
      });
      beforeEach(() => {
        if (!existsSync(release())) {
          mkdirSync(join(home(), ".risa/releases"), { recursive: true });
          git(root, "clone", "-q", main, release());
        }
      });
      const startRelInbox = async (extra = {}) => {
        mkdirSync(inboxDir(), { recursive: true });
        const s = start(
          "bash",
          [
            rel("sessions/session.sh"),
            "inbox",
            "--kind",
            "inbox",
            "--managed",
            "--",
            "--remote-control",
            "inbox",
            "x",
          ],
          relEnv({ RISA_MAIN: main, STUB_MODE: "self", STUB_STAY: "1", STUB_NAME: "inbox", ...extra }),
          inboxDir(),
        );
        await until(() => existsSync(join(state, "ready")), 20_000);
        return { s, pid: stubPid(), out: stateFile("rotate.out"), code: stateFile("rotate.code").trim() };
      };

      it("opens a fresh session that takes over: the tab's line goes to the project, not the release", async () => {
        const old = await startRelInbox();
        expect(old.code).toBe("0");
        expect(record("inbox")).toMatchObject({ kind: "inbox", pid: old.pid, dir: inboxDir() });
        const line = printedLine(old.out);
        // The case that failed: `cd <the release>`, whose rotate-into found no inbox record there.
        expect(line).toBe(`cd ${main} && ${rel("sessions/rotate-into.sh")} inbox ${old.pid}`);
        // The tab is a fresh shell: none of the session's RISA_ variables.
        const r = spawnSync("bash", ["-c", line], {
          cwd: home(),
          encoding: "utf8",
          env: {
            ...env,
            ...relEnv({ RISA_MAIN: undefined, RISA_SESSIONS_DIR: undefined }),
            STUB_MODE: "exit",
            STUB_NAME: "inbox",
          },
        });
        expect(r.stderr).not.toContain("nothing was ended");
        expect(r.status).toBe(0);
        expect((await old.s.done).code).toBe(143);
        expect(JSON.parse(stateFile("record-at-term"))).toMatchObject({ pid: old.pid, rotating: true });
        const atStart = JSON.parse(stateFile("record-at-start"));
        expect(atStart).toMatchObject({ kind: "inbox", model: "sonnet", remote: "inbox", managed: true });
        expect(atStart.dir).toBe(inboxDir());
        expect(atStart.pid).not.toBe(old.pid);
        expect(atStart).not.toHaveProperty("rotating");
        expect(promptOf(newArgs()).startsWith("You are the inbox agent.")).toBe(true);
        expect(existsSync(join(release(), ".loops/.sessions/inbox.json"))).toBe(false);
      });

      it("a tab where the fresh session never starts: exit 1, a line saying so, the session carries on", async () => {
        const old = await startRelInbox({ ...tabEnv, FAKE_TAB: "none", RISA_ROTATE_START_WAIT: "1" });
        expect(old.code).toBe("1");
        expect(old.out).toContain("the hand-off did not start: no sign of rotate-into on inbox within 1s");
        expect(old.out).toContain(`This session carries on (pid ${old.pid})`);
        expect(spawnSync("kill", ["-0", String(old.pid)]).status).toBe(0);
        expect(record("inbox")).not.toHaveProperty("rotating");
        await finish(old);
      });

      it("records kept elsewhere than the line's repo: refused before the tab, the session carries on", async () => {
        const other = join(root, "other-sessions");
        rmSync(other, { recursive: true, force: true });
        const old = await startRelInbox({ ...tabEnv, FAKE_TAB: "rotating", RISA_SESSIONS_DIR: other });
        expect(old.code).toBe("1");
        expect(old.out).toContain(
          `the fresh inbox's tab would look for its record in ${join(main, ".loops/.sessions")}`,
        );
        expect(old.out).toContain(`nothing was ended. This session carries on (pid ${old.pid})`);
        expect(old.out).not.toContain("Opened");
        expect(spawnSync("kill", ["-0", String(old.pid)]).status).toBe(0);
        await finish(old);
        rmSync(other, { recursive: true, force: true });
      });
    });

    it("refuses a brief or --mid-wave before anything ends", async () => {
      const old = await startInbox("--brief-path");
      expect(old.code).toBe("1");
      expect(old.out).toContain("the inbox session hands off with no brief");
      expect(spawnSync("kill", ["-0", String(old.pid)]).status).toBe(0);
      await finish(old);
      const r = runInto(
        `cd ${main} && ${scripts("sessions/rotate-into.sh")} inbox ${old.pid} --no-brief`,
        "inbox",
      );
      expect(r.status).not.toBe(0);
      expect(r.stderr).toContain("the inbox session hands off with no brief");
    });

    it("the keep-alive's opener reopens a dead Opus one the same way: its directory, Sonnet low, managed", async () => {
      const old = await startInbox();
      await finish(old);
      expect(record("inbox").model).toBe("opus");
      rmSync(join(state, "record-at-start"), { force: true });
      const r = run("sessions/open-session.sh", ["inbox", "--print"], inboxEnv());
      expect(r.status).toBe(0);
      const line = r.stdout.split("\n")[1].trim();
      expect(line).toBe(
        `cd ${main} && ${join(main, "bin/risa")} --no-pin inbox --dir ${inboxDir()} --managed`,
      );
      const opened = spawnSync("bash", ["-c", line], {
        cwd: root,
        encoding: "utf8",
        env: { ...env, ...inboxEnv(), STUB_MODE: "exit", STUB_NAME: "inbox" },
      });
      expect(opened.status).toBe(0);
      expectFresh(old.pid);
    });
  });
});
