// A hotfix session's sends and reads by its worktree (RISA-2624): message.ts callerSession,
// the reply it gets, and the refusal of a reply with no sending session. A temp main checkout
// with a linked worktree stands in for the hotfix's; its record is live as this test's own
// process. The project (sample) and machine (alpha) are fictional. Its checkout's mailboxes are
// on the file's one hub (hub-mailbox-fixture.ts, direct-messaging-4): a send is a row on the hub,
// its `session` the one it is addressed to; a wait reads mailboxes, so a send it reads is first
// filed as the machine's pickup files it (`sent`). The store and its fetched clone are written
// once, each case taking a copy (RISA-4433: its two writes were twenty git calls a case).
import { cpSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { cloneName } from "../store/private-store-read.ts";
import { storeFor } from "../store/private-store-write.ts";
import { FIXTURE_CONFIG } from "../test-support/config-fixture.mjs";
import { HOMES_FILE } from "../fleet/home.ts";
import { callerSession } from "../sessions/caller-session.ts";
import { ownMailbox, sessionMailbox } from "../messaging/messages.ts";
import {
  fileHere,
  hubMailbox,
  listHere,
  mailboxHub,
  pickupHere,
} from "../test-support/hub-mailbox-fixture.ts";
import { MARKER_FILE, markerText } from "../store/live-backend.ts";
import { removeTemp, runGroup, tempDir, testTempDir } from "../test-support/test-temp.mjs";
import { unnoticed } from "../test-support/hub-notice.ts";
import { useCompileCache } from "../test-support/compile-cache.ts";

const CLI = fileURLToPath(new URL("./message-front.ts", import.meta.url));
const IDENTITY = {
  GIT_AUTHOR_NAME: "Fleet Test",
  GIT_AUTHOR_EMAIL: "fleet@example.invalid",
  GIT_COMMITTER_NAME: "Fleet Test",
  GIT_COMMITTER_EMAIL: "fleet@example.invalid",
};

const compileCache = useCompileCache();

let projects = 0;

/** The store every case copies: its folder and bare repo, sample's home alpha and messages on the hub. */
/** @type {{ dir: string, remote: string }} */ let template;
/** @type {import("../test-support/hub-mailbox-fixture.ts").MailboxHub} */ let hub;
beforeAll(async () => {
  hub = await mailboxHub("message-reply-hub-");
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
afterAll(async () => {
  if (template) removeTemp(template.dir);
  await hub?.drop();
});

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
 * Project sample on machine alpha, its mailboxes on the hub: a main checkout (a git repo) with a linked
 * worktree `hotfix-x`, and live records for the coordinator, the backlog and the hotfix (its
 * `dir` the worktree). Returns its env, folders, a CLI run from a folder and the messages sent
 * (filed by the pickup, oldest first, each with the `session` whose folder holds it).
 */
function project() {
  const dir = testTempDir("message-reply-session-");
  const remote = copyStore(dir);
  const name = `sample-${process.pid}-${++projects}`;
  const main = join(dir, "sample");
  mkdirSync(main, { recursive: true });
  const fixture = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));
  writeFileSync(join(main, "risa.json"), JSON.stringify({ ...fixture, name, inbox: { repo: remote } }));
  const moved = hubMailbox(main, { ...hub, project: name, machine: "alpha" });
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
    RISA_MESSAGES_DIR: "",
    RISA_SESSIONS_DIR: "",
    RISA_SESSION: "",
    // A hotfix session's env: session.sh unsets the name for kinds without hooks.
    RISA_SESSION_NAME: "",
    ...moved.env,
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
  /** The messages the sessions' folders hold once the pickup filed them (done ones too), oldest first. */
  const sent = async () => {
    await pickupHere(main, env);
    const boxes = [
      [null, ownMailbox(main, env)],
      ...["hotfix-x", "prd-demo", "slice-demo-3"].map((name) => [name, sessionMailbox(main, name, env)]),
    ];
    const lists = await Promise.all(
      boxes.map(async ([session, box]) =>
        (await listHere(/** @type {string} */ (box), { done: true })).map((m) => ({ ...m, session })),
      ),
    );
    return lists.flat().sort((x, y) => x.sentAt.localeCompare(y.sentAt));
  };
  /** Files MESSAGE in the folder BOX as the pickup leaves it (a hub row, filed): the message listed. */
  const seed = async (/** @type {string} */ box, /** @type {any} */ message) => {
    const [id] = await fileHere(main, [{ dir: box, message }], env);
    return /** @type {any} */ ((await listHere(box)).find((m) => m.hubId === id || m.storeId === id));
  };
  return { name, main, env, worktree, record, cli, sent, seed };
}

describe("a hotfix session's message and its reply", () => {
  it("names the hotfix by its worktree, so the coordinator's reply and its wait meet in its folder", async () => {
    const p = project();
    const sent = p.cli(p.worktree, ["message", p.name, "the fictional fix is in"]);
    expect(unnoticed(sent.stderr)).toBe("");
    expect(sent.status).toBe(0);
    const [e] = await p.sent();
    expect(e.from.session).toBe("hotfix-x");

    const r = p.cli(p.main, ["message", "--reply", e.id, "land it"], { RISA_SESSION_NAME: "coordinator" });
    expect(unnoticed(r.stderr)).toBe("");
    expect(r.status).toBe(0);
    const [, answer, ...more] = await p.sent();
    expect(more).toEqual([]);
    expect(answer).toMatchObject({ to: p.name, session: "hotfix-x", inReplyTo: e.hubId, text: "land it" });
    const box = sessionMailbox(p.main, "hotfix-x", p.env);

    const wait = p.cli(p.worktree, ["messages", "--wait"]);
    expect(wait.status).toBe(0);
    expect(wait.stdout).toMatch(/land it/);
    expect((await listHere(box))[0].shownTo).toMatchObject([{ session: "hotfix-x" }]);
  });

  it("names the hotfix by its RISA_SESSION_PID once its worktree is removed, and the reply reaches its folder", async () => {
    const p = project();
    const r0 = runGroup("git", ["-C", p.main, "worktree", "remove", "--force", p.worktree], { env: p.env });
    expect(r0.status).toBe(0);
    const sent = p.cli(p.main, ["message", p.name, "landed; worktree removed"], {
      RISA_SESSION_PID: String(process.pid),
    });
    expect(unnoticed(sent.stderr)).toBe("");
    expect(sent.status).toBe(0);
    const [e] = await p.sent();
    expect(e.from.session).toBe("hotfix-x");

    const r = p.cli(p.main, ["message", "--reply", e.id, "go ahead and bye"], {
      RISA_SESSION_NAME: "coordinator",
    });
    expect(unnoticed(r.stderr)).toBe("");
    expect(r.status).toBe(0);
    expect((await p.sent()).slice(1)).toMatchObject([
      { to: p.name, session: "hotfix-x", inReplyTo: e.hubId, text: "go ahead and bye" },
    ]);
  });

  it("refuses a reply to an own-project message with no sending session, filing nothing", async () => {
    const p = project();
    const own = ownMailbox(p.main, p.env);
    const m = await p.seed(own, {
      from: { project: p.name, machine: "alpha", session: null },
      to: p.name,
      text: "the fictional fix is in",
    });
    const r = p.cli(p.main, ["message", "--reply", m.id, "land it"], { RISA_SESSION_NAME: "coordinator" });
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/--to <session>/);
    expect((await p.sent()).filter((x) => x.id !== m.id)).toEqual([]);
    expect(await listHere(own, { done: true })).toMatchObject([{ id: m.id, doneAt: null }]);
  });
});

// RISA-3743: the reply to slice-fixes-bug-later-83's question was filed in its folder, but a
// wait the slice had started detached took it, printing where no one reads, and the wait the
// slice would have woken on waited on.
describe("a headless slice's question and its orchestrator's reply", () => {
  const SLICE = { RISA_SESSION_NAME: "slice-demo-3" };
  const ORCH = { RISA_SESSION_NAME: "prd-demo" };

  /** The project with the slice and its orchestrator live, and the slice's question filed for the orchestrator. */
  async function asked() {
    const p = project();
    p.record("prd-demo", { kind: "prd", topic: "demo", dir: p.main });
    p.record("slice-demo-3", { kind: "slice", topic: "demo", headless: "true", dir: p.worktree });
    const q = p.cli(p.worktree, ["message", p.name, "--to", "prd-demo", "A or B?"], SLICE);
    expect(unnoticed(q.stderr)).toBe("");
    expect(q.status).toBe(0);
    const [question] = await p.sent();
    expect(question).toMatchObject({ session: "prd-demo", from: { session: "slice-demo-3" } });
    const { id } = question;
    const replyArgs = ["message", "--reply", id, "A, the fictional one"];
    return { ...p, question, replyArgs, box: sessionMailbox(p.main, "slice-demo-3", p.env) };
  }

  it("the reply lands in the slice's own folder and ends its running wait, which prints it", async () => {
    const p = await asked();
    // Once the wait has watched its folder and made its first pass: the orchestrator's reply,
    // filed as the pickup does, then the watch's notice.
    const preload = join(p.main, "reply-while-waiting.mjs");
    const url = (/** @type {string} */ file) => JSON.stringify(new URL(file, import.meta.url).href);
    writeFileSync(
      preload,
      `import fs from "node:fs";
import { execFileSync } from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
fs.watch = (dir, notice) => {
  setTimeout(() => {
    const { NODE_OPTIONS, ...env } = { ...process.env, ...${JSON.stringify(ORCH)} };
    execFileSync(process.execPath, ${JSON.stringify([CLI, ...p.replyArgs, "--main", p.main])}, { env });
    // The orchestrator's reply, filed as this machine's pickup does: in a process of its own
    // (the fixture imports message.ts, which this preload would run before the wait it stands in for).
    execFileSync(process.execPath, ["--input-type=module", "-e", ${JSON.stringify(
      `import { pickupHere } from ${url("../test-support/hub-mailbox-fixture.ts")}; await pickupHere(process.argv[1], process.env);`,
    )}, ${JSON.stringify(p.main)}], { env });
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
    expect(await listHere(p.box)).toMatchObject([
      { inReplyTo: p.question.hubId, shownTo: [{ session: "slice-demo-3" }] },
    ]);
  });

  it("a wait the slice started detached leaves the reply for the one it wakes on", async () => {
    const p = await asked();
    const r = p.cli(p.main, p.replyArgs, ORCH);
    expect(r.status, String(r.stderr)).toBe(0);
    await p.sent();
    const env = { ...p.env, ...SLICE, RISA_MESSAGES_WATCH: "off" };
    // Its output is this pipe, so the run returns once the detached wait has ended.
    const detached = runGroup(
      "bash",
      ["-c", '("$@" &)', "detached", process.execPath, CLI, "messages", "--wait", "--main", p.main],
      { cwd: p.worktree, encoding: "utf8", env, limit: 30 },
    );
    expect(detached.stdout).toBe("");
    expect(detached.stderr).toMatch(/run_in_background/);
    expect(await listHere(p.box)).toMatchObject([{ deliveredAt: null }]);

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
