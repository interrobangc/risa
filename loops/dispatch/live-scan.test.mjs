// The providers' oursIn and cwdsOf on a stub lsof, and what finish and tidy keep when it can't read a
// claude's folder (RISA-4588). Nothing here reads a real session.
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { lineWith } from "../test-support/line-with.ts";
import { delimiter, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { processCwds, worktreeFacts } from "../commands/tidy-sources-work.ts";
import { finishDecision } from "./finish.ts";
import { GitUnread, gatherFinish } from "./finish-facts.ts";
import { JournalDown } from "../landing/door.ts";
import { gitInit } from "../test-support/git-init.mjs";
import { runGroup, testTempDir } from "../test-support/test-temp.mjs";
import { cwdsOf } from "../shared/processes.ts";
import { heartbeatDirOf, writeRecord } from "../sessions/door.ts";
import { oursIn } from "../providers/door.ts";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

// Pids past every system's highest, so no /proc entry or process answers for them.
const [A, B, C] = [900000001, 900000002, 900000003];
const claudes = (...pids) => new Map(pids.map((pid) => [pid, { ppid: 1, args: "claude --resume s" }]));

/** A stub git first on the PATH: BODY for a `git … COMMAND`, the real git for all else. */
function stubGit(command, body) {
  const real = String(runGroup("sh", ["-c", "command -v git"]).stdout).trim();
  const root = realpathSync(testTempDir("live-scan-git"));
  writeFileSync(
    join(root, "git"),
    `#!/bin/sh\ncase " $* " in *" ${command} "*) ${body};; esac\nexec '${real}' "$@"\n`,
  );
  chmodSync(join(root, "git"), 0o755);
  vi.stubEnv("PATH", `${root}${delimiter}${process.env.PATH}`);
}

/** A stub lsof first on the PATH running BODY; its calls' arguments, one line each, from calls(). */
function stubLsof(body) {
  const root = realpathSync(testTempDir("live-scan"));
  const log = join(root, "calls");
  writeFileSync(log, "");
  writeFileSync(join(root, "lsof"), `#!/bin/sh\necho "$*" >>'${log}'\n${body}\n`);
  chmodSync(join(root, "lsof"), 0o755);
  vi.stubEnv("PATH", `${root}${delimiter}${process.env.PATH}`);
  return () => readFileSync(log, "utf8").split("\n").filter(Boolean);
}
const says = (cwds) =>
  Object.entries(cwds)
    .map(([pid, cwd]) => `printf 'p${pid}\\nfcwd\\nn${cwd}\\n'`)
    .join("\n");

describe("one lsof for every claude", () => {
  it("oursIn over three claudes starts one, and none starts none", () => {
    const calls = stubLsof(says({ [A]: "/r/.loops/t", [B]: "/r/.loops/t/web", [C]: "/r/.loops/t-2" }));
    expect(oursIn("/r/.loops/t", { table: claudes(A, B, C), env: {} }).live).toEqual([A, B]);
    expect(calls()).toHaveLength(1);
    expect(calls()[0]).toContain(`-p ${A},${B},${C} `);
    // lsof with an empty -p lists every process.
    expect(oursIn("/r/.loops/t", { table: new Map(), env: {} }).live).toEqual([]);
    expect(calls()).toHaveLength(1);
  });

  it("keeps what an exit 1 printed: a gone pid is left out, a live one it omits is unread", () => {
    stubLsof(`${says({ [A]: "/r/.loops/t" })}\nexit 1`);
    expect(oursIn("/r/.loops/t", { table: claudes(A, B, process.pid), env: {} })).toEqual(
      // Linux reads this process's folder from /proc, without lsof.
      { live: [A], unread: process.platform === "linux" ? [] : [process.pid] },
    );
  });
});

describe("a claude whose folder can't be read", () => {
  /** A topic landed with nothing left, its worktree clean: finish removes it once no claude is there. */
  function landed() {
    const main = join(realpathSync(testTempDir("live-scan-repo")), "repo");
    gitInit(["-q", "-b", "main", main]);
    const git = (...args) => {
      const r = runGroup("git", ["-C", main, "-c", "user.name=T", "-c", "user.email=t@example.com", ...args]);
      expect(r.status, String(r.stderr)).toBe(0);
    };
    git("commit", "-q", "--allow-empty", "-m", "chore: init");
    mkdirSync(join(main, ".loops/.sessions"), { recursive: true });
    git("worktree", "add", "-q", "-b", "prd/sample", join(main, ".loops/sample"));
    const decide = (cwds, limit, journal = /** @type {any} */ ({ list: () => [] }), live = {}) =>
      finishDecision({
        ...gatherFinish("sample", {
          limit,
          main,
          env: {
            ...process.env,
            TRUNK: "main",
            RISA_SESSIONS_DIR: join(main, ".loops/.sessions"),
            RISA_CLAUDE_BIN: "",
          },
          rows: [],
          items: () => [],
          table: claudes(process.pid),
          journal,
          cwds,
          live,
        }),
        landed: true,
        slicesLeft: [],
        itemsLeft: [],
      });
    return Object.assign(decide, { sessions: join(main, ".loops/.sessions") });
  }

  it("never judges a session its service restarted by what the process before it left (RISA-5882)", () => {
    const decide = landed();
    const long = new Date(Date.now() - 3_600_000).toISOString();
    const fields = { headless: true, bgId: "ab12cd34", launchId: "job", started: long };
    writeRecord(decide.sessions, "prd-sample", { kind: "prd", topic: "sample", pid: A, ...fields });
    const beats = join(heartbeatDirOf(decide.sessions), "prd-sample");
    mkdirSync(beats, { recursive: true });
    const beat = (/** @type {number} */ pid) =>
      writeFileSync(join(beats, `${pid}.json`), JSON.stringify({ pid, firstAt: long, lastEnd: long }));
    beat(A);
    let startedMs = Date.now() - 1_000;
    const live = {
      probe: (/** @type {number} */ pid) =>
        pid === A ? { state: "gone" } : { state: "running", proc: { pid, startedMs } },
      daemon: () => ({ state: "live", pid: process.pid, startedMs }),
    };
    const now = () => decide(() => new Map([[process.pid, "/elsewhere"]]), undefined, undefined, live);
    expect(now()).toMatchObject({ kind: "wait", why: expect.stringContaining("was restarted") });
    // A pid comes round again: this one's heartbeat is from before its process.
    beat(process.pid);
    expect(now()).toMatchObject({ kind: "wait", why: expect.stringContaining("was restarted") });
    // Nothing heard for hours: it is told of, where the wait had no end (RISA-5991).
    startedMs = Date.now() - 4 * 3_600_000;
    writeFileSync(join(beats, `${process.pid}.json`), JSON.stringify({ pid: process.pid }));
    expect(now()).toMatchObject({ kind: "report", why: expect.stringContaining("hours ago") });
    beat(process.pid);
    startedMs = Date.parse(long) - 1_000;
    expect(now()).toMatchObject({ kind: "act", judged: [`prd-sample:job.${A}:${process.pid}:0`] });
  });

  it.each([true, undefined])(
    "never judges a session by what was heard before it was last opened (headless: %s, RISA-5882)",
    (headless) => {
      const decide = landed();
      const at = (/** @type {number} */ mins) => new Date(Date.now() - mins * 60_000).toISOString();
      const beats = join(heartbeatDirOf(decide.sessions), "prd-sample");
      mkdirSync(beats, { recursive: true });
      const beat = { pid: A, firstAt: at(60), lastEnd: at(50) };
      writeFileSync(join(beats, "a.json"), JSON.stringify(beat));
      let startedMs = 0;
      const live = {
        probe: () => ({ state: "running", proc: { startedMs } }),
        daemon: () => ({ state: "live", pid: A, startedMs }),
      };
      const fields = { kind: "prd", topic: "sample", pid: A, started: at(60), headless, bgId: "ab12cd34" };
      const opened = (/** @type {string} */ time, started = at(60)) => {
        startedMs = Date.parse(started);
        const text = JSON.stringify({ ...fields, started, opened: time });
        writeFileSync(join(decide.sessions, "prd-sample.json"), text);
        return decide(() => new Map(), undefined, undefined, live);
      };
      expect(opened(at(1))).toMatchObject({ kind: "wait" });
      expect(opened(at(55))).toMatchObject({ kind: "act" });
      // Adopted by hand under a pid that came round again: only its process is new.
      expect(opened(at(55), at(1))).toMatchObject({ kind: "wait" });
    },
  );

  it("leaves finish removing nothing when lsof times out or omits it, and acts once it is read", () => {
    const decide = landed();
    const said = vi.spyOn(console, "error").mockImplementation(() => {});
    // On Linux this process's folder comes from /proc: ask for it under a pid only lsof can answer.
    const alive = vi.spyOn(process, "kill").mockReturnValue(true);
    const read =
      (timeoutMs) =>
      ([pid]) =>
        new Map([[pid, cwdsOf([A], { timeoutMs }).get(A) ?? null]]);

    stubLsof("exec sleep 30");
    expect(decide(read(200))).toMatchObject({ kind: "wait", why: expect.stringContaining(`${process.pid}`) });
    expect(said).toHaveBeenCalledWith(expect.stringContaining("ETIMEDOUT"));
    stubLsof("exit 1");
    expect(decide(read(20_000))?.kind).toBe("wait");
    expect(alive).toHaveBeenCalledWith(A, 0);
    stubLsof(says({ [A]: "/elsewhere" }));
    expect(decide(read(20_000))?.kind).toBe("act");
  });

  it("never takes a worktree whose state git can't tell for a clean one (RISA-5585)", () => {
    const decide = landed();
    const none = () => new Map([[process.pid, "/elsewhere"]]);
    const said = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(decide(none)?.kind).toBe("act");
    stubGit("status", "exit 128");
    expect(decide(none)).toMatchObject({ kind: "report", reasons: [{ reason: "unread" }] });
    expect(said).toHaveBeenCalledWith(expect.stringContaining("git status failed"));
    // One that hangs ends the read within the tick's limit, and nothing is decided on it.
    stubGit("status", "exec sleep 60");
    vi.stubEnv("RISA_DISPATCH_RUN_SECS", "3");
    expect(() => decide(none)).toThrow(lineWith(/\bgit status\b.*\b3 s\b/));
  });

  it("takes no more than the time given for one topic, all its git calls together (RISA-5694)", () => {
    const decide = landed();
    const none = () => new Map([[process.pid, "/elsewhere"]]);
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect(decide(none, 20_000)?.kind).toBe("act");
    stubGit("status", "exec sleep 60");
    // The worktrees' list before it takes all but half a second. Only that list moves the clock, so a loaded
    // machine's slower git calls use up none of the time (RISA-5997).
    const listed = join(testTempDir("live-scan-listed"), "listed");
    stubGit("worktree", `: >'${listed}'`);
    const start = Date.now();
    vi.spyOn(Date, "now").mockImplementation(() => start + (existsSync(listed) ? 59_500 : 0));
    /** @type {unknown} */
    let failed;
    try {
      decide(none, 60_000);
    } catch (e) {
      failed = e;
    }
    expect(failed).toBeInstanceOf(GitUnread);
    expect(String(failed)).toEqual(lineWith(/\bgit status\b.*\b0\.5 s\b/));
    expect(() => decide(none, 0)).toThrow(GitUnread);
  });

  it("is unread where its time ran out in the journal's own read, and waits on a journal that is down (RISA-5694)", () => {
    const decide = landed();
    const none = () => new Map([[process.pid, "/elsewhere"]]);
    const down = (/** @type {number} */ ms) => ({
      list: () => {
        const at = Date.now() + ms;
        vi.spyOn(Date, "now").mockReturnValue(at);
        throw new JournalDown("the store marker can't be read");
      },
    });
    expect(decide(none, 20_000, down(0))).toMatchObject({
      kind: "wait",
      why: expect.stringContaining("journal"),
    });
    vi.restoreAllMocks();
    expect(() => decide(none, 20_000, down(20_000))).toThrow(GitUnread);
  });

  it.each([
    ["rev-parse", "exit 128"],
    ["rev-list", "exit 128"],
    ["rev-list", "exec sleep 60"],
  ])(
    "waits on a branch git's %s can't tell of (%s), never taking it for one not landed (RISA-5585)",
    (command, body) => {
      const decide = landed();
      vi.spyOn(console, "error").mockImplementation(() => {});
      vi.stubEnv("RISA_DISPATCH_RUN_SECS", "3");
      stubGit(command, body);
      expect(() => decide(() => new Map([[process.pid, "/elsewhere"]]))).toThrow(GitUnread);
    },
  );

  it("keeps every worktree tidy would remove", () => {
    const main = realpathSync(testTempDir("live-scan-tidy"));
    gitInit(["-q", "-b", "main", main]);
    const base = /** @type {any} */ ({ locks: [], worktrees: [{ name: "t", branch: "prd/t", stack: null }] });
    const lsof = { status: 0, stdout: "p11\nfcwd\nn/a\n", stderr: "" };
    const facts = (cwd) =>
      worktreeFacts({ main, base, lsof, claudes: new Map([[12, cwd]]), outstanding: () => [] });
    expect(facts(null)).toMatchObject({
      worktrees: [{ busy: expect.stringContaining("pid 12") }],
      cwds: null,
    });
    expect(facts("/b").worktrees[0]?.busy).toBeUndefined();
    expect(facts(join(main, ".loops/t")).worktrees[0]?.busy).toContain("pid 12");
    // Linux's lsof prints the /proc link of a folder it may not read: left out, not "elsewhere".
    const denied = "p12\nfcwd\nn/proc/12/cwd (readlink: Permission denied)\n";
    expect(processCwds({ status: 1, stdout: denied, stderr: "" })).toEqual([]);
  });
});
