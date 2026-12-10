// A hotfix session's sends and reads by its worktree (RISA-2624): message.mjs callerSession,
// the reply it gets, and the refusal of a reply with no sending session. A temp main checkout
// with a linked worktree stands in for the hotfix's; its record is live as this test's own
// process. The project (sample) and machine (alpha) are fictional.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { FIXTURE_CONFIG } from "./test-support/config-fixture.mjs";
import { backlogMailbox, createMessage, listMessages, ownMailbox, sessionMailbox } from "./messages.mjs";
import { runGroup, testTempDir } from "./test-support/test-temp.mjs";

const CLI = fileURLToPath(new URL("./message.mjs", import.meta.url));
const IDENTITY = {
  GIT_AUTHOR_NAME: "Fleet Test",
  GIT_AUTHOR_EMAIL: "fleet@example.invalid",
  GIT_COMMITTER_NAME: "Fleet Test",
  GIT_COMMITTER_EMAIL: "fleet@example.invalid",
};

/**
 * Project sample on machine alpha, no store: a main checkout (a git repo) with a linked
 * worktree `hotfix-x`, and live records for the coordinator, the backlog and the hotfix (its
 * `dir` the worktree). Returns its env, folders and a CLI run from a folder.
 */
function project() {
  const dir = testTempDir("message-reply-session-");
  const main = join(dir, "sample");
  mkdirSync(main, { recursive: true });
  const fixture = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));
  writeFileSync(join(main, "risa.json"), JSON.stringify({ ...fixture, name: "sample" }));
  const machineFile = join(dir, "machine.json");
  writeFileSync(machineFile, JSON.stringify({ repos: [{ path: main }] }));
  const env = {
    ...process.env,
    ...IDENTITY,
    HOME: join(dir, "home"),
    RISA_CONFIG: join(main, "risa.json"),
    RISA_MACHINE_CONFIG: machineFile,
    RISA_MACHINE_NAME: "alpha",
    RISA_INBOX_STORE: join(dir, "clones"),
    RISA_MESSAGES_DIR: join(dir, "box"),
    RISA_SESSIONS_DIR: "",
    RISA_SESSION: "",
    // A hotfix session's env: session.sh unsets the name for kinds without hooks.
    RISA_SESSION_NAME: "",
  };
  const git = (/** @type {string[]} */ args) => {
    const r = runGroup("git", ["-C", main, ...args], { encoding: "utf8", env });
    expect(r.status, String(r.stderr)).toBe(0);
  };
  git(["init", "-q", "-b", "main"]);
  git(["commit", "-q", "--allow-empty", "-m", "start"]);
  const worktree = join(dir, "hotfix-x");
  git(["worktree", "add", "-q", "-b", "hotfix/x", worktree]);
  const sessions = join(main, ".loops", ".sessions");
  mkdirSync(sessions, { recursive: true });
  const started = new Date(Date.now() - process.uptime() * 1000).toISOString();
  const record = (/** @type {string} */ name, /** @type {object} */ fields) =>
    writeFileSync(join(sessions, `${name}.json`), JSON.stringify({ pid: process.pid, started, ...fields }));
  record("coordinator", { kind: "coordinator", dir: main });
  record("backlog", { kind: "backlog", dir: main });
  record("hotfix-x", { kind: "hotfix", dir: worktree });
  const cli = (/** @type {string} */ cwd, /** @type {string[]} */ args, extra = {}) =>
    runGroup(process.execPath, [CLI, ...args, "--main", main], {
      cwd,
      encoding: "utf8",
      env: { ...env, ...extra },
    });
  return { main, env, worktree, cli };
}

describe("a hotfix session's message and its reply", () => {
  it("names the hotfix by its worktree, so the coordinator's reply and its wait meet in its folder", () => {
    const p = project();
    const sent = p.cli(p.worktree, ["message", "sample", "the fictional fix is in"]);
    expect(sent.stderr).toBe("");
    expect(sent.status).toBe(0);
    const [m] = listMessages(ownMailbox(p.main, p.env));
    expect(m.from.session).toBe("hotfix-x");

    const r = p.cli(p.main, ["message", "--reply", m.id, "land it"], { RISA_SESSION_NAME: "coordinator" });
    expect(r.stderr).toBe("");
    expect(r.status).toBe(0);
    const box = sessionMailbox(p.main, "hotfix-x", p.env);
    expect(listMessages(box)).toMatchObject([{ session: "hotfix-x", inReplyTo: m.id, text: "land it" }]);
    expect(listMessages(backlogMailbox(p.main))).toEqual([]);

    const wait = p.cli(p.worktree, ["messages", "--wait"]);
    expect(wait.status).toBe(0);
    expect(wait.stdout).toMatch(/land it/);
    expect(listMessages(box)[0].shownTo).toMatchObject([{ session: "hotfix-x" }]);
  });

  it("names the hotfix by its RISA_SESSION_PID once its worktree is removed, and the reply reaches its folder", () => {
    const p = project();
    const r0 = runGroup("git", ["-C", p.main, "worktree", "remove", "--force", p.worktree], { env: p.env });
    expect(r0.status).toBe(0);
    const sent = p.cli(p.main, ["message", "sample", "landed; worktree removed"], {
      RISA_SESSION_PID: String(process.pid),
    });
    expect(sent.stderr).toBe("");
    expect(sent.status).toBe(0);
    const [m] = listMessages(ownMailbox(p.main, p.env));
    expect(m.from.session).toBe("hotfix-x");

    const r = p.cli(p.main, ["message", "--reply", m.id, "go ahead and bye"], {
      RISA_SESSION_NAME: "coordinator",
    });
    expect(r.stderr).toBe("");
    expect(r.status).toBe(0);
    expect(listMessages(sessionMailbox(p.main, "hotfix-x", p.env))).toMatchObject([
      { session: "hotfix-x", inReplyTo: m.id, text: "go ahead and bye" },
    ]);
    expect(listMessages(backlogMailbox(p.main))).toEqual([]);
  });

  it("refuses a reply to an own-project message with no sending session, filing nothing", () => {
    const p = project();
    const own = ownMailbox(p.main, p.env);
    const m = createMessage(own, {
      from: { project: "sample", machine: "alpha", session: null },
      to: "sample",
      text: "the fictional fix is in",
    });
    const r = p.cli(p.main, ["message", "--reply", m.id, "land it"], { RISA_SESSION_NAME: "coordinator" });
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/--to <session>/);
    expect(listMessages(backlogMailbox(p.main))).toEqual([]);
    expect(listMessages(own, { done: true })).toMatchObject([{ id: m.id, doneAt: null }]);
  });
});
