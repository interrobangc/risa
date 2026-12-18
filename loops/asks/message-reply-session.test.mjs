// A hotfix session's sends and reads by its worktree (RISA-2624): message.ts callerSession,
// the reply it gets, and the refusal of a reply with no sending session. A temp main checkout
// with a linked worktree stands in for the hotfix's; its record is live as this test's own
// process. The project (sample) and machine (alpha) are fictional. Its inbox store has
// `messages` on the hub and no hub is reachable: a send is the signed envelope in the
// machine's outbox, its `session` the one it is addressed to; a wait reads mailboxes, so a
// send it reads is then filed as the pickup files it. The store and its fetched clone are written
// once, each case taking a copy (RISA-4433: its two writes were twenty git calls a case).
import { cpSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { cloneName } from "../../backlog/inbox-store-read.ts";
import { storeFor } from "../../backlog/inbox-store-write.ts";
import { FIXTURE_CONFIG } from "../test-support/config-fixture.mjs";
import { HOMES_FILE } from "../fleet/home.ts";
import { callerSession } from "./message.ts";
import { createMessage, listMessages, ownMailbox, sessionMailbox } from "./messages.ts";
import { entries, outboxDir } from "./outbox.ts";
import { MARKER_FILE, markerText } from "../store/live-backend.ts";
import { removeTemp, runGroup, tempDir, testTempDir } from "../test-support/test-temp.mjs";
import { unnoticed } from "../test-support/hub-notice.ts";
import { useCompileCache } from "../test-support/compile-cache.ts";

const CLI = fileURLToPath(new URL("./message.ts", import.meta.url));
// Nothing listens on port 1: every send queues in the outbox.
const DEAD = "postgres://fleet:secret@127.0.0.1:1/fleet";
const IDENTITY = {
  GIT_AUTHOR_NAME: "Fleet Test",
  GIT_AUTHOR_EMAIL: "fleet@example.invalid",
  GIT_COMMITTER_NAME: "Fleet Test",
  GIT_COMMITTER_EMAIL: "fleet@example.invalid",
};

const compileCache = useCompileCache();

/** The store every case copies: its folder and bare repo, sample's home alpha and messages on the hub. */
/** @type {{ dir: string, remote: string }} */ let template;
beforeAll(() => {
  const dir = tempDir("message-reply-store-");
  const remote = join(dir, "store.git");
  expect(runGroup("git", ["init", "-q", "--bare", "-b", "main", remote], { limit: 30 }).status).toBe(0);
  const store = storeFor(remote, {
    env: { ...process.env, ...IDENTITY, RISA_INBOX_STORE: join(dir, "clones") },
  });
  const home = { machine: "alpha", since: "2026-11-28T10:00:00Z" };
  store.write(HOMES_FILE, () => `${JSON.stringify({ sample: home })}\n`, "homes", { log: () => {} });
  store.write(MARKER_FILE, () => markerText(["messages"]), "fixture marker", { log: () => {} });
  template = { dir, remote };
});
afterAll(() => template && removeTemp(template.dir));

/** The template's store copied into DIR (store.git), its clone into DIR/clones as the copy's: its URL. */
function copyStore(/** @type {string} */ dir) {
  const remote = join(dir, "store.git");
  cpSync(template.remote, remote, { recursive: true });
  const clone = join(dir, "clones", cloneName(remote));
  cpSync(join(template.dir, "clones", cloneName(template.remote)), clone, { recursive: true });
  const config = join(clone, "config");
  writeFileSync(config, readFileSync(config, "utf8").replaceAll(template.remote, remote));
  return remote;
}

/**
 * Project sample on machine alpha, its inbox store's messages on the hub: a main checkout (a git repo) with a linked
 * worktree `hotfix-x`, and live records for the coordinator, the backlog and the hotfix (its
 * `dir` the worktree). Returns its env, folders, a CLI run from a folder, the outbox's sends
 * and the pickup's filing of a send.
 */
function project() {
  const dir = testTempDir("message-reply-session-");
  const remote = copyStore(dir);
  const main = join(dir, "sample");
  mkdirSync(main, { recursive: true });
  const fixture = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));
  writeFileSync(
    join(main, "risa.json"),
    JSON.stringify({ ...fixture, name: "sample", inbox: { repo: remote } }),
  );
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
    RISA_HUB_URL: DEAD,
    RISA_MACHINE_KEY: join(dir, "alpha.key"),
    ...compileCache(dir),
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
  /** The signed envelopes in the outbox, oldest first. */
  const sent = () => entries({ dir: outboxDir(env) }).sort((a, b) => a.sentAt.localeCompare(b.sentAt));
  /** Files the envelope E as the pickup does: its session's folder, else the project mailbox. */
  const pickedUp = (/** @type {any} */ e) =>
    createMessage(e.session ? sessionMailbox(main, e.session, env) : ownMailbox(main, env), {
      from: e.from,
      to: e.to,
      text: e.text,
      sentAt: e.sentAt,
      storeId: e.id,
      hubId: e.id,
      session: e.session,
      inReplyTo: e.inReplyTo ?? null,
    });
  return { main, env, worktree, record, cli, sent, pickedUp };
}

describe("a hotfix session's message and its reply", () => {
  it("names the hotfix by its worktree, so the coordinator's reply and its wait meet in its folder", () => {
    const p = project();
    const sent = p.cli(p.worktree, ["message", "sample", "the fictional fix is in"]);
    expect(unnoticed(sent.stderr)).toBe("");
    expect(sent.status).toBe(0);
    const [e] = p.sent();
    expect(e.from.session).toBe("hotfix-x");
    const m = /** @type {any} */ (p.pickedUp(e));

    const r = p.cli(p.main, ["message", "--reply", m.id, "land it"], { RISA_SESSION_NAME: "coordinator" });
    expect(unnoticed(r.stderr)).toBe("");
    expect(r.status).toBe(0);
    const [, answer, ...more] = p.sent();
    expect(more).toEqual([]);
    expect(answer).toMatchObject({ to: "sample", session: "hotfix-x", inReplyTo: e.id, text: "land it" });
    p.pickedUp(answer);
    const box = sessionMailbox(p.main, "hotfix-x", p.env);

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
    expect(unnoticed(sent.stderr)).toBe("");
    expect(sent.status).toBe(0);
    const [e] = p.sent();
    expect(e.from.session).toBe("hotfix-x");
    const m = /** @type {any} */ (p.pickedUp(e));

    const r = p.cli(p.main, ["message", "--reply", m.id, "go ahead and bye"], {
      RISA_SESSION_NAME: "coordinator",
    });
    expect(unnoticed(r.stderr)).toBe("");
    expect(r.status).toBe(0);
    expect(p.sent().slice(1)).toMatchObject([
      { to: "sample", session: "hotfix-x", inReplyTo: e.id, text: "go ahead and bye" },
    ]);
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
    expect(p.sent()).toEqual([]);
    expect(listMessages(own, { done: true })).toMatchObject([{ id: m.id, doneAt: null }]);
  });
});

// RISA-3743: the reply to slice-fixes-bug-later-83's question was filed in its folder, but a
// wait the slice had started detached took it, printing where no one reads, and the wait the
// slice would have woken on waited on.
describe("a headless slice's question and its orchestrator's reply", () => {
  const SLICE = { RISA_SESSION_NAME: "slice-demo-3" };
  const ORCH = { RISA_SESSION_NAME: "prd-demo" };

  /** The project with the slice and its orchestrator live, and the slice's question filed for the orchestrator. */
  function asked() {
    const p = project();
    p.record("prd-demo", { kind: "prd", topic: "demo", dir: p.main });
    p.record("slice-demo-3", { kind: "slice", topic: "demo", headless: "true", dir: p.worktree });
    const q = p.cli(p.worktree, ["message", "sample", "--to", "prd-demo", "A or B?"], SLICE);
    expect(unnoticed(q.stderr)).toBe("");
    expect(q.status).toBe(0);
    const [question] = p.sent();
    expect(question).toMatchObject({ session: "prd-demo", from: { session: "slice-demo-3" } });
    const { id } = /** @type {any} */ (p.pickedUp(question));
    const replyArgs = ["message", "--reply", id, "A, the fictional one"];
    return { ...p, question, replyArgs, box: sessionMailbox(p.main, "slice-demo-3", p.env) };
  }

  it("the reply lands in the slice's own folder and ends its running wait, which prints it", () => {
    const p = asked();
    // Once the wait has watched its folder and made its first pass: the orchestrator's reply,
    // filed as the pickup does, then the watch's notice.
    const preload = join(p.main, "reply-while-waiting.mjs");
    const url = (/** @type {string} */ file) => JSON.stringify(new URL(file, import.meta.url).href);
    writeFileSync(
      preload,
      `import fs from "node:fs";
import { execFileSync } from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import { createMessage, sessionMailbox } from ${url("./messages.ts")};
import { entries, outboxDir } from ${url("./outbox.ts")};
fs.watch = (dir, notice) => {
  setTimeout(() => {
    const { NODE_OPTIONS, ...env } = { ...process.env, ...${JSON.stringify(ORCH)} };
    execFileSync(process.execPath, ${JSON.stringify([CLI, ...p.replyArgs, "--main", p.main])}, { env });
    const e = entries({ dir: outboxDir(env) }).find((x) => x.inReplyTo);
    createMessage(sessionMailbox(${JSON.stringify(p.main)}, e.session, env), { ...e, storeId: e.id });
    notice();
  }, 0);
  return { on() {}, close() {} };
};
syncBuiltinESMExports();
`,
    );
    const wait = p.cli(p.worktree, ["messages", "--wait"], {
      ...SLICE,
      NODE_OPTIONS: `--import=${pathToFileURL(preload).href}`,
      // No pickup pass over the dead hub, and no poll that could stand in for the notice.
      RISA_MESSAGES_WATCH: "off",
      RISA_MESSAGES_POLL_MS: "60000",
    });
    expect(wait.status, String(wait.stderr)).toBe(0);
    expect(wait.stdout).toMatch(/A, the fictional one/);
    expect(listMessages(p.box)).toMatchObject([
      { inReplyTo: p.question.id, shownTo: [{ session: "slice-demo-3" }] },
    ]);
  });

  it("a wait the slice started detached leaves the reply for the one it wakes on", () => {
    const p = asked();
    const r = p.cli(p.main, p.replyArgs, ORCH);
    expect(r.status, String(r.stderr)).toBe(0);
    p.pickedUp(p.sent()[1]);
    const env = { ...p.env, ...SLICE, RISA_MESSAGES_WATCH: "off" };
    // Its output is this pipe, so the run returns once the detached wait has ended.
    const detached = runGroup(
      "bash",
      ["-c", '("$@" &)', "detached", process.execPath, CLI, "messages", "--wait", "--main", p.main],
      { cwd: p.worktree, encoding: "utf8", env, limit: 30 },
    );
    expect(detached.stdout).toBe("");
    expect(detached.stderr).toMatch(/run_in_background/);
    expect(listMessages(p.box)).toMatchObject([{ deliveredAt: null }]);

    const wait = p.cli(p.worktree, ["messages", "--wait"], { ...SLICE, RISA_MESSAGES_WATCH: "off" });
    expect(wait.status).toBe(0);
    expect(wait.stdout).toMatch(/A, the fictional one/);
  });
});

describe("callerSession and a process that is no session (RISA-3760)", () => {
  it("takes the checkout's one live session unmarked, none with RISA_NO_SESSION, the name either way", () => {
    const dir = testTempDir("caller-no-session-");
    const main = join(dir, "sample");
    mkdirSync(main, { recursive: true });
    const r = runGroup("git", ["init", "-q", "-b", "main", main], { encoding: "utf8" });
    expect(r.status, String(r.stderr)).toBe(0);
    const sessions = join(dir, "sessions");
    mkdirSync(sessions, { recursive: true });
    const started = new Date(Date.now() - process.uptime() * 1000).toISOString();
    writeFileSync(
      join(sessions, "prd-demo.json"),
      JSON.stringify({ pid: process.pid, started, kind: "prd", dir: main }),
    );
    const env = { RISA_SESSIONS_DIR: sessions };
    expect(callerSession(main, env, main)).toBe("prd-demo");
    expect(callerSession(main, { ...env, RISA_NO_SESSION: "1" }, main)).toBeNull();
    expect(callerSession(main, { ...env, RISA_NO_SESSION: "1", RISA_SESSION_NAME: "slice-7" }, main)).toBe(
      "slice-7",
    );
  });
});
