// `messages --wait` wakes on the mailbox folder (message.mjs waitForMessages): a child
// waiting with a 60 s interval prints a message made in its mailbox within 3 s; with
// the watch made to throw (a preload replacing fs.watch) the interval still finds one;
// a message already undelivered when the wait starts is printed at once. Each child
// runs through runGroup on a temp mailbox; nothing reads ~/.risa or a real checkout.
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { createMessage, listMessages, sessionMailbox } from "./messages.mjs";
import { runGroup, testTempDir } from "./test-temp.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const CLI = join(HERE, "message.mjs");
const CONTEXT = join(HERE, "context.mjs");
const MESSAGES = pathToFileURL(join(HERE, "messages.mjs")).href;

const from = { project: "harbor", machine: "test-machine", session: null };

/** A temp main checkout, mailbox and console folder, and the env a waiter runs with. */
function setup(poll) {
  const root = testTempDir("message-wait-watch-");
  const box = join(root, "box");
  const env = {
    ...process.env,
    RISA_MESSAGES_DIR: box,
    RISA_CONSOLE_DIR: join(root, "console"),
    RISA_MESSAGES_POLL_MS: String(poll),
    RISA_MACHINE_NAME: "test-machine",
    WAIT_CLI: CLI,
    WAIT_MAIN: root,
    WAIT_BOX: box,
  };
  return { root, box, env };
}

// The waiter starts in the background; a second later a node child makes a message
// in its mailbox and prints the time; once the waiter exits, the time again.
const CREATE = `import { createMessage } from ${JSON.stringify(MESSAGES)};
createMessage(process.env.WAIT_BOX, { from: ${JSON.stringify(from)}, to: "lighthouse", text: "the tide is in" });
console.log("made " + Date.now());`;
const SCRIPT = `node $WAIT_PRELOAD "$WAIT_CLI" messages --wait --main "$WAIT_MAIN" &
w=$!
sleep 1
node --input-type=module -e "$WAIT_CREATE"
wait $w
echo "exit $?"
node -p '"done " + Date.now()'`;

/** Runs the script with ENV (and a preload, when given); returns its stdout, failing on a timeout. */
function waitAndSend(env, preload = "") {
  const r = runGroup("bash", ["-c", SCRIPT], {
    encoding: "utf8",
    limit: 15,
    env: { ...env, WAIT_CREATE: CREATE, WAIT_PRELOAD: preload },
  });
  expect(r.error).toBeUndefined();
  expect(r.stderr).toBe("");
  return String(r.stdout);
}

const timeOf = (out, word) => Number(out.match(new RegExp(`^${word} (\\d+)$`, "m"))?.[1]);

describe("messages --wait", () => {
  it("wakes on a message made in the mailbox, well before a 60 s interval", () => {
    const { box, env } = setup(60_000);
    const out = waitAndSend(env);
    expect(out).toMatch(/^m1 {2}harbor@test-machine {2}.* ago {2}the tide is in$/m);
    expect(out).toMatch(/^exit 0$/m);
    expect(timeOf(out, "done") - timeOf(out, "made")).toBeLessThan(3000);
    expect(listMessages(box)[0].deliveredAt).toBeTruthy();
  });

  it("falls back to the interval when the watch throws", () => {
    const { root, box, env } = setup(200);
    const preload = join(root, "no-watch.mjs");
    writeFileSync(
      preload,
      `import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
fs.watch = () => { throw new Error("no watch on this platform"); };
syncBuiltinESMExports();
`,
    );
    const out = waitAndSend(env, `--import=${pathToFileURL(preload).href}`);
    expect(out).toMatch(/^m1 {2}harbor@test-machine {2}.* ago {2}the tide is in$/m);
    expect(out).toMatch(/^exit 0$/m);
    expect(listMessages(box)[0].deliveredAt).toBeTruthy();
  });

  it("prints a message already undelivered when the wait starts at once", () => {
    const { root, box, env } = setup(60_000);
    createMessage(box, { from, to: "lighthouse", text: "already here" });
    const started = Date.now();
    const r = runGroup("node", [CLI, "messages", "--wait", "--main", root], {
      encoding: "utf8",
      limit: 15,
      env,
    });
    expect(r.status).toBe(0);
    expect(r.stdout).toMatch(/^m1 {2}harbor@test-machine {2}.* ago {2}already here$/m);
    expect(Date.now() - started).toBeLessThan(10_000);
    expect(listMessages(box)[0].deliveredAt).toBeTruthy();
  });
});

// The caller's mailbox (message.mjs readerOf) and a watch's once-per-session rule
// (messages.mjs isShownTo, markShown): a session record in a temp records folder names
// the session and its start.
describe("the caller's mailbox", () => {
  /** setup's, as session NAME of KIND started at STARTED (its record written). */
  function asSession(name, started, kind = "prd") {
    const s = setup(60_000);
    const sessions = join(s.root, "sessions");
    mkdirSync(sessions, { recursive: true });
    writeFileSync(join(sessions, `${name}.json`), JSON.stringify({ kind, started, pid: 1 }));
    const env = { ...s.env, RISA_SESSION_NAME: name, RISA_SESSIONS_DIR: sessions };
    return { ...s, sessions, env, mine: sessionMailbox(s.root, name, env) };
  }
  const run = (env, root, args, limit = 15) =>
    runGroup("node", [CLI, "messages", ...args, "--main", root], { encoding: "utf8", limit, env });

  it("a named session reads its own mailbox, never the project's, and --done marks there", () => {
    const { root, box, env, mine } = asSession("prd-alpha", "2026-12-01T10:00:00.000Z");
    createMessage(box, { from, to: "sample", text: "for the project" });
    createMessage(mine, { from, to: "sample", text: "for prd-alpha", session: "prd-alpha" });
    const r = run(env, root, ["--wait"]);
    expect(r.status).toBe(0);
    expect(r.stdout).toMatch(/for prd-alpha$/m);
    expect(r.stdout).not.toMatch(/for the project/);
    expect(listMessages(box)[0].deliveredAt).toBeNull();
    expect(run(env, root, ["--done", "m1"]).status).toBe(0);
    expect(listMessages(mine)).toEqual([]);
    expect(listMessages(box)).toHaveLength(1);
  });

  it("a message the hook showed is not shown again by the same session's watch; a later session sees it", () => {
    const { root, box, env, sessions } = asSession("backlog", "2026-12-01T10:00:00.000Z", "backlog");
    createMessage(box, { from, to: "sample", text: "older mail" });
    const transcript = join(root, "s1.jsonl");
    writeFileSync(
      transcript,
      JSON.stringify({ type: "assistant", message: { usage: { input_tokens: 1 } } }) + "\n",
    );
    const hookEnv = {
      ...env,
      HOME: root,
      RISA_MACHINE_CONFIG: "",
      RISA_ACCOUNT_STATE: "",
      RISA_SESSION_PID: "1",
    };
    const shown = runGroup("node", [CONTEXT, "hook"], {
      input: JSON.stringify({ transcript_path: transcript }),
      encoding: "utf8",
      limit: 15,
      env: hookEnv,
    });
    expect(shown.stdout).toMatch(/older mail/);
    expect(listMessages(box)[0]).toMatchObject({ doneAt: null, deliveredAt: expect.any(String) });

    const again = run(env, root, ["--wait"], 1);
    expect(again.error?.code).toBe("ETIMEDOUT");
    expect(again.stdout).toBe("");

    writeFileSync(
      join(sessions, "backlog.json"),
      JSON.stringify({ kind: "backlog", started: "2026-12-02T10:00:00.000Z", pid: 1 }),
    );
    const later = run(env, root, ["--wait"]);
    expect(later.status).toBe(0);
    expect(later.stdout).toMatch(/older mail$/m);
  });

  it("the tender marks a report done in the project mailbox", () => {
    const { root, box, env } = asSession("tender", "2026-12-01T10:00:00.000Z", "tender");
    createMessage(box, { from, to: "sample", text: "Report (fault) from other: a check hung" });
    expect(run(env, root, ["--done", "m1"]).status).toBe(0);
    expect(listMessages(box)).toEqual([]);
  });
});
