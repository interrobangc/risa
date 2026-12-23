// `pnpm prd rotate --self`'s hand-off once rotate-into is started, and the inbox session, against
// test-support/rotate-fixture.mjs's throwaway repo and stub claude (split from rotate-self.test.mjs).
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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
  promptOf,
  record,
  root,
  rotatedInto,
  runInto,
  scripts,
  selfSession,
  sessions,
  settingsOf,
  shown,
  start,
  state,
  stateFile,
  stubPid,
  until,
  useRotateSelf,
} from "./test-support/rotate-fixture.mjs";

useRotateSelf();

describe("pnpm prd rotate --self", () => {
  describe("says whether the hand-off took once rotate-into is started (RISA-1082)", () => {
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

    it("rotate-into refuses: not started, with its reason, and the reason's file is gone", async () => {
      const file = join(root, "gone-brief.md");
      writeFileSync(file, "Fictional notes.\n");
      // A node that removes the brief as rotate-into reads its facts: after rotate's own check.
      const shim = join(root, "brief-gone-bin");
      mkdirSync(shim, { recursive: true });
      writeFileSync(
        join(shim, "node"),
        `#!/usr/bin/env bash\n[[ " $* " != *"rotate-front.ts facts "* ]] || rm -f "$FAKE_RM"\nexec ${JSON.stringify(process.execPath)} "$@"\n`,
      );
      chmodSync(join(shim, "node"), 0o755);
      const log = runLog();
      const old = await selfSession("backlog", {
        args: `--brief ${file}`,
        extra: { ...log.env, PATH: `${shim}:${env.PATH}`, FAKE_RM: file },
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

    it("the record is marked rotating within the wait: the hand-off is under way, exit 0", async () => {
      const log = runLog();
      const old = await selfSession("backlog", { extra: log.env });
      expect(old.code, old.out).toBe("0");
      expect(log.outcomes()).toEqual([["opened", null]]);
      // rotate-into's line names this rotate --self as its waiter (RISA-2216), and the new captain.
      const out = await rotatedInto("backlog");
      const [, captain] = / --captain ([A-Za-z]+) --waiter \d+$/.exec(out.split("\n")[0] ?? "") ?? [];
      expect(ADMIRALS).toContain(captain);
      // The line names the fresh session as the phone shows it (RISA-1131).
      expect(old.out).toContain(
        `The hand-off started (marked rotating): this session (pid ${old.pid}) is about to be ended; a fresh headless backlog starts as "${shown("backlog", "backlog", captain)}" on Remote Control.`,
      );
      expect(old.out).not.toContain("did not start");
      // Marked rotating as it ended.
      expect((await old.s.done).code).toBe(143);
      expect(JSON.parse(stateFile("record-at-term"))).toMatchObject({ pid: old.pid, rotating: true });
      expect(record("backlog").pid).not.toBe(old.pid);
    });
  });

  describe("the inbox session", () => {
    const inboxDir = () => join(root, "home/.risa/inbox");
    const inboxEnv = () => ({ RISA_INBOX_DIR: join(root, "elsewhere") });
    const startInbox = async (extraArgs = "", mode = "self") => {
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
        { STUB_MODE: mode, STUB_STAY: "1", STUB_NAME: "inbox", STUB_ARGS: extraArgs },
        inboxDir(),
      );
      await until(() => existsSync(join(state, "ready")));
      if (mode !== "self") return { s, pid: stubPid() };
      return { s, pid: stubPid(), out: stateFile("rotate.out"), code: stateFile("rotate.code").trim() };
    };
    /**
     * The new session: in the recorded directory, on Sonnet with the low-effort settings, managed.
     * Its record and args: a rotation's headless one (the record, its `--bg` launch), else the
     * stub's in the foreground (the record it saw at start, its args).
     */
    const expectFresh = (oldPid, headless = true) => {
      const atStart = headless ? record("inbox") : JSON.parse(stateFile("record-at-start"));
      expect(atStart).toMatchObject({
        kind: "inbox",
        model: "sonnet",
        remote: "inbox",
        managed: true,
        dir: inboxDir(),
      });
      expect(atStart.pid).not.toBe(oldPid);
      expect(atStart).not.toHaveProperty("rotating");
      const args = headless ? newArgs() : stateFile("args").split("\n");
      const settings = args[args.indexOf("--settings") + 1] ?? "";
      if (headless) expect(settingsOf(args)).toMatchObject({ disableClaudeAiConnectors: true });
      else expect(settings).toEqual(SETTINGS);
      const at = args.indexOf("--permission-mode");
      expect(args.slice(at, at + 6)).toEqual([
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
        SESSIONS_MJS: rel("sessions/sessions.ts"),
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
            // Recorded on the old default: the new session must come up on the front door's Sonnet.
            "--model",
            "opus",
            "--remote-control",
            "inbox",
            "x",
          ],
          relEnv({ RISA_MAIN: main, STUB_MODE: "self", STUB_STAY: "1", STUB_NAME: "inbox", ...extra }),
          inboxDir(),
        );
        // Up once rotate --self returned: staying (a refusal), or ended by the rotate-into it started.
        let ended = false;
        void s.done.then(() => (ended = true));
        await until(
          () => existsSync(join(state, "rotate.code")) && (ended || existsSync(join(state, "ready"))),
          20_000,
        );
        return { s, pid: stubPid(), out: stateFile("rotate.out"), code: stateFile("rotate.code").trim() };
      };

      it("opens a fresh session that takes over: rotate-into's line goes to the project, not the release", async () => {
        const old = await startRelInbox();
        expect(old.code).toBe("0");
        expect(old.out).toContain(
          `Rotating inbox: pid ${old.pid} (the calling session): the fresh session opens as "${shown("inbox", "inbox", "inbox")}" on Remote Control.`,
        );
        const out = await rotatedInto("inbox");
        // The case that failed: `cd <the release>`, whose rotate-into found no inbox record there.
        expect(out.split("\n")[0]).toMatch(
          new RegExp(
            `^rotate-into line: cd ${main} && ${rel("sessions/rotate-into.sh")} inbox ${old.pid} --waiter \\d+$`,
          ),
        );
        expect(out).not.toContain("nothing was ended");
        expect(out).toContain("a fresh headless session with the inbox prompt");
        expect((await old.s.done).code).toBe(143);
        // Its record as rotate-into ended it: under the project's sessions, marked rotating.
        expect(JSON.parse(stateFile("record-at-term"))).toMatchObject({
          kind: "inbox",
          pid: old.pid,
          dir: inboxDir(),
          model: "opus",
          rotating: true,
        });
        expectFresh(old.pid);
        expect(existsSync(join(release(), ".loops/.sessions/inbox.json"))).toBe(false);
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
      const old = await startInbox("", "wait");
      await finish(old);
      expect(record("inbox").model).toBe("opus");
      rmSync(join(state, "record-at-start"), { force: true });
      // The opener's choice (open-session.sh launches it in the background, RISA-4083).
      const r = spawnSync(process.execPath, [scripts("sessions/open-session.ts"), "--main", "inbox", main], {
        cwd: main,
        encoding: "utf8",
        env: { ...env, ...inboxEnv() },
      });
      expect(r.status, r.stderr).toBe(0);
      const choice = JSON.parse(r.stdout);
      expect(choice.headless).toBe(true);
      const line = choice.command;
      expect(line).toBe(
        `cd ${main} && ${join(main, "bin/risa")} --no-pin inbox --dir ${inboxDir()} --managed --headless`,
      );
      const opened = spawnSync("bash", ["-c", line], {
        cwd: root,
        encoding: "utf8",
        env: { ...env, ...inboxEnv(), STUB_MODE: "exit", STUB_NAME: "inbox" },
      });
      expect(opened.status, opened.stderr).toBe(0);
      expectFresh(old.pid);
    });
  });
});
