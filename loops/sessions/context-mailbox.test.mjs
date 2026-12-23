// The session hook in a moved checkout gives no mail (offload-last-hop-4 slice 7): the inbox sweep
// posts it. Mail waiting is neither shown nor claimed, and the hook makes no hub call for it; the
// size reminder and the watcher start stay. One freshHub; the hook's own calls go through hubCall,
// counted here, a test's through OPS on one connection. Each test has a project, checkout and hub
// state folder (HOME) of its own. Projects, machines and sessions are fictional.
import { generateKeyPairSync } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { storeFor } from "../store/private-store-write.ts";
import { publicKeyOf, signEnvelope } from "../messaging/envelope.ts";
import { liveHolder, watchLockOf } from "../messaging/watch-lock.ts";
import { HOMES_FILE } from "../fleet/home.ts";
import { NOTE_STALE_MS, ON_HUB, mailboxDir, readNote, writeNote } from "../messaging/messages.ts";
import { connect } from "../store/hub-db.ts";
import { OPS } from "../store/hub-ops.ts";
import { hubCall } from "../store/hub.ts";
import { FIXTURE_CONFIG } from "../test-support/config-fixture.mjs";
import { freshHub } from "../test-support/test-hub.ts";
import { scaledWait } from "../test-support/test-limits.mjs";
import { removeTemp, runGroup, tempDir } from "../test-support/test-temp.mjs";
import { hookTurn } from "./context.ts";
import { processOf } from "../shared/processes.ts";

const spawned = vi.hoisted(() => vi.fn());
vi.mock("node:child_process", async (load) => {
  const real = /** @type {typeof import("node:child_process")} */ (await load());
  return { ...real, spawn: spawned.mockImplementation(real.spawn) };
});
vi.mock("../store/hub.ts", async (load) => {
  const real = /** @type {typeof import("../store/hub.ts")} */ (await load());
  return { ...real, hubCall: vi.fn(real.hubCall) };
});
/** The real call under the counter. */
const { hubCall: realCall } = /** @type {typeof import("../store/hub.ts")} */ (
  await vi.importActual("../store/hub.ts")
);

const KEY = generateKeyPairSync("ed25519").privateKey;
const FROM = { project: "bakery", machine: "beta", session: "backlog" };
/** When this test process started: a record with its pid is a live session's. */
const STARTED = new Date(/** @type {any} */ (processOf(process.pid)).startedMs).toISOString();

/** @type {string} */ let root;
/** @type {{ url: string, drop: () => Promise<void> }} */ let fresh;
/** @type {any} */ let db;
/** @type {string} */ let project;
/** @type {string} */ let main;
/** @type {string} */ let box;
let n = 0;

beforeAll(async () => {
  root = tempDir("context-mailbox-");
  fresh = await freshHub(join(root, "hub"));
  db = await connect(fresh.url);
  await OPS["keys.publish"](db, { machine: "beta", publicKey: publicKeyOf(KEY) });
}, scaledWait(60_000));
afterAll(async () => {
  await db?.end();
  await fresh?.drop();
  removeTemp(root);
});
beforeEach(() => {
  project = `pantry-${n++}`;
  main = join(root, project);
  box = mailboxDir(main);
  mkdirSync(box, { recursive: true });
  mkdirSync(join(main, ".loops", ".sessions"));
  writeFileSync(join(box, ON_HUB), JSON.stringify({ v: 1, project, machine: "alpha", at: STARTED }));
  vi.stubEnv("HOME", join(main, "home"));
  vi.stubEnv("RISA_HUB_URL", fresh.url);
  vi.mocked(hubCall).mockClear();
  spawned.mockClear();
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.mocked(process.stderr.write).mockRestore?.();
  vi.mocked(hubCall).mockReset().mockImplementation(realCall);
});

/** Record NAME, live with PID this process's. */
const record = (/** @type {string} */ name, /** @type {string} */ kind, pid = process.pid) =>
  writeFileSync(
    join(main, ".loops", ".sessions", `${name}.json`),
    JSON.stringify({ pid, kind, started: STARTED }),
  );
/** The hub operations the hook called since this was last asked. */
function calls() {
  const ops = vi.mocked(hubCall).mock.calls.map(([op]) => op);
  vi.mocked(hubCall).mockClear();
  return ops;
}
/** File RECORDS in the box NAME. */
async function fileRecords(/** @type {string} */ name, /** @type {any[]} */ ...records) {
  await OPS["messages.sync"](db, { entries: records });
  const entries = records.map(({ id }) => ({ id, box: name, verified: true }));
  await OPS["mailbox.file"](db, { project, machine: "alpha", entries });
}
/** File messages of TEXTS in the box NAME, then write the note. */
async function file(/** @type {string} */ name, /** @type {string[]} */ ...texts) {
  const sentAt = new Date().toISOString();
  const of = (/** @type {string} */ text) => ({
    id: `${project}-${n++}`,
    from: FROM,
    to: project,
    text,
    sentAt,
  });
  await fileRecords(name, ...texts.map(of));
  await note();
}
/** Write the note as the pickup does, at the time AT. */
const note = async (at = Date.now()) =>
  writeNote(box, await OPS["mailbox.summary"](db, { project, machine: "alpha" }), at);
/** The box NAME's open messages on the hub. */
const open = (/** @type {string} */ name) =>
  /** @type {Promise<any[]>} */ (OPS["mailbox.list"](db, { project, machine: "alpha", box: name }));

describe("the hook in a moved checkout gives no mail (the inbox sweep posts it)", () => {
  const input = JSON.stringify({ hook_event_name: "PostToolUse" });
  const hookOf = (/** @type {string} */ name) =>
    hookTurn(input, {
      ...process.env,
      RISA_SESSIONS_DIR: join(main, ".loops", ".sessions"),
      RISA_SESSION_NAME: name,
      RISA_SESSION_PID: String(process.pid),
      RISA_MESSAGES_DIR: "",
    });

  it.each([
    ["a session", "prd-tarts", "prd", "prd-tarts"],
    ["the backlog session", "backlog", "backlog", "backlog"],
    ["the coordinator", "coordinator", "coordinator", ""],
  ])(
    "%s: mail waiting is neither shown nor claimed, and the hub isn't called",
    async (_who, name, kind, boxName) => {
      record(name, kind);
      await file(boxName, "one");
      vi.mocked(hubCall).mockClear();
      const t = hookOf(name);
      expect(t.output).toBe("");
      expect(calls()).toEqual([]);
      expect((await open(boxName)).map((m) => m.deliveredAt ?? null)).toEqual([null]);
    },
  );

  it("past the size limit still gives the size reminder", async () => {
    record("prd-tarts", "prd");
    await file("prd-tarts", "one");
    const transcript = join(main, "s.jsonl");
    writeFileSync(
      transcript,
      JSON.stringify({
        type: "assistant",
        message: { usage: { input_tokens: 1, cache_read_input_tokens: 400_000 } },
      }),
    );
    const t = hookTurn(JSON.stringify({ hook_event_name: "PostToolUse", transcript_path: transcript }), {
      ...process.env,
      RISA_SESSIONS_DIR: join(main, ".loops", ".sessions"),
      RISA_SESSION_NAME: "prd-tarts",
      RISA_SESSION_PID: String(process.pid),
      RISA_MESSAGES_DIR: "",
      RISA_CONTEXT_DIR: join(main, "context"),
    });
    expect(t.told).not.toBeNull();
    expect(JSON.parse(t.output).hookSpecificOutput.additionalContext).not.toContain("one");
    expect((await open("prd-tarts")).map((m) => m.deliveredAt ?? null)).toEqual([null]);
  });

  it(
    "starts one watcher with none running, not two in a minute",
    async () => {
      record("prd-tarts", "prd");
      onTestFinished(async () => {
        const pid = liveHolder(watchLockOf(main));
        if (pid) process.kill(pid, "SIGTERM");
        await vi.waitFor(() => expect(liveHolder(watchLockOf(main))).toBeNull(), {
          timeout: scaledWait(10_000),
        });
      });
      for (const [k, v] of Object.entries({
        GIT_AUTHOR_NAME: "Fleet Test",
        GIT_AUTHOR_EMAIL: "fleet@example.invalid",
        GIT_COMMITTER_NAME: "Fleet Test",
        GIT_COMMITTER_EMAIL: "fleet@example.invalid",
        RISA_MACHINE_NAME: "alpha",
        RISA_MESSAGES_WATCH: "",
        RISA_WATCH_START: "",
        RISA_INBOX_STORE: join(main, "clones"),
      }))
        vi.stubEnv(k, v);
      const repo = join(main, "store.git");
      runGroup("git", ["init", "-q", "--bare", "-b", "main", repo]);
      const fixture = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));
      const config = { ...fixture, name: project, inbox: { repo, file: `${project}.md` } };
      writeFileSync(join(main, "risa.json"), JSON.stringify(config));
      const homes = `${JSON.stringify({ [project]: { machine: "alpha" } })}\n`;
      storeFor(repo).write(HOMES_FILE, () => homes, "homes", { log: () => {} });

      await note(Date.now() - 2 * NOTE_STALE_MS);
      const before = readNote(box)?.at;
      const sent = { id: `${project}-${n++}`, from: FROM, to: project, session: "prd-tarts", text: "one" };
      const signed = signEnvelope({ ...sent, sentAt: new Date().toISOString() }, KEY);
      await OPS["messages.sync"](db, { entries: [signed] });
      hookOf("prd-tarts");
      hookOf("prd-tarts");
      expect(spawned).toHaveBeenCalledTimes(1);
      await vi.waitFor(() => expect(readNote(box)?.at).not.toBe(before), {
        timeout: scaledWait(30_000),
        interval: 50,
      });
      hookOf("prd-tarts");
      expect(spawned).toHaveBeenCalledTimes(1);
    },
    scaledWait(60_000),
  );
});
