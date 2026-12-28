// The state tender's wake (tender-wake.ts): the wakeable sleep, the hook's touch, and the
// tender (state-tender.ts run, its default sleep) on a test hub taking a session's new turn to
// fleet_read.session_tails once woken. The machine, its repo and its session are fictional.
import { appendFileSync, chmodSync, mkdirSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it, onTestFinished, vi } from "vitest";
import { hookTurn } from "../sessions/context.ts";
import { connect } from "../store/hub-db.ts";
import { createReader } from "../../types/hub-read.mjs";
import { run } from "./state-tender.ts";
import { tenderFacts } from "./tender-facts.ts";
import { stubScanners } from "../test-support/stub-scanners.ts";
import { wakeFile, wakeSleep, wakeTender } from "./tender-wake.ts";
import { freshHub } from "../test-support/test-hub.ts";
import { testTempDir } from "../test-support/test-temp.mjs";

/** A fictional home with its machine dir and the wake file in it. */
function home() {
  const dir = testTempDir("tender-wake-");
  mkdirSync(join(dir, ".risa"));
  const env = { HOME: dir };
  writeFileSync(wakeFile(env), "");
  return env;
}

it("wakes on a touch, not before the floor after the scan began, and at ms with none", async () => {
  const env = home();
  const file = wakeFile(env);
  const since = Date.now();
  const woken = wakeSleep({ file, ms: 20_000, floorMs: 400, since });
  setTimeout(() => wakeTender(env), 50);
  expect(await woken).toBe(true);
  expect(Date.now() - since).toBeGreaterThanOrEqual(400);

  // A touch during the scan, before the sleep began, wakes it too.
  const scan = Date.now() - 10;
  wakeTender(env);
  expect(await wakeSleep({ file, ms: 20_000, floorMs: 0, since: scan })).toBe(true);

  expect(await wakeSleep({ file, ms: 100, floorMs: 0, since: Date.now() + 1 })).toBe(false);
});

it("on an unwritable machine dir, the touch neither throws nor writes stderr", () => {
  const dir = testTempDir("tender-wake-");
  mkdirSync(join(dir, ".risa"));
  chmodSync(join(dir, ".risa"), 0o500);
  onTestFinished(() => chmodSync(join(dir, ".risa"), 0o700));
  const err = vi.spyOn(process.stderr, "write");
  onTestFinished(() => err.mockRestore());
  expect(wakeTender({ HOME: dir })).toBe(false);
  expect(wakeTender({ HOME: join(dir, "nowhere") })).toBe(false);
  expect(err).not.toHaveBeenCalled();
});

it("a session's hook wakes the tender on Stop, UserPromptSubmit and PostToolUse only", () => {
  const env = home();
  const sessions = join(env.HOME, "sample", ".loops", ".sessions");
  mkdirSync(sessions, { recursive: true });
  writeFileSync(join(sessions, "backlog.json"), JSON.stringify({ pid: process.pid, kind: "backlog" }));
  const hookEnv = {
    ...env,
    RISA_SESSIONS_DIR: sessions,
    RISA_SESSION_NAME: "backlog",
    RISA_SESSION_PID: String(process.pid),
    RISA_MESSAGES_DIR: "",
  };
  const file = wakeFile(env);
  const woke = (event) => {
    utimesSync(file, new Date(0), new Date(0));
    hookTurn(JSON.stringify({ hook_event_name: event, session_id: "s-1" }), hookEnv);
    return statSync(file).mtimeMs > 0;
  };
  expect(["Stop", "UserPromptSubmit", "PostToolUse", "PreToolUse", "Notification"].map(woke)).toEqual([
    true,
    true,
    true,
    false,
    false,
  ]);
});

const line = (type, text, at) =>
  `${JSON.stringify(
    type === "user"
      ? { type, timestamp: at, message: { content: text } }
      : { type, timestamp: at, message: { id: `msg-${text}`, content: [{ type: "text", text }] } },
  )}\n`;

it("a woken tender has a session's new turn readable through session_tails in under 2 s", async () => {
  const env = home();
  const repo = join(env.HOME, "sample");
  mkdirSync(repo);
  const transcript = join(env.HOME, "backlog.jsonl");
  writeFileSync(transcript, line("user", "plot a course", "2026-12-01T09:00:00.000Z"));
  const { url, drop } = await freshHub(testTempDir("tender-wake-hub-"));
  const db = await connect(url);
  onTestFinished(async () => {
    await db.end();
    await drop();
  });
  const reader = createReader((text) => db.query(text));
  const texts = async () => (await reader.session_tails()).flatMap((r) => (r.turns ?? []).map((t) => t.text));
  const until = async (want, ms) => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      if ((await texts()).includes(want)) return true;
      await new Promise((r) => setTimeout(r, 25));
    }
    return false;
  };

  const tenderEnv = {
    ...env,
    RISA_HUB_URL: url,
    RISA_HUB_CONNECT_SECS: process.env.RISA_HUB_CONNECT_SECS, // stretched for the load (RISA-5674)
    RISA_MACHINE_CONFIG: "",
    RISA_MACHINE_NAME: "galley",
  };
  const cache = new Map();
  const tender = run(stubScanners(), {
    env: tenderEnv,
    connect: async () => ({ ...db, end: async () => {} }),
    collect: () =>
      tenderFacts(stubScanners({ activity: () => [{ name: "backlog", transcript }] }), {
        env: tenderEnv,
        machine: { path: join(env.HOME, "machine.json"), repos: [{ path: repo }] },
        cache,
        accounts: () => [],
        log: () => {},
      }),
    rounds: 2,
  });
  expect(await until("plot a course", 10_000)).toBe(true);

  const t0 = Date.now();
  appendFileSync(transcript, line("assistant", "course laid in", "2026-12-01T09:00:05.000Z"));
  wakeTender(env);
  expect(await until("course laid in", 4_000)).toBe(true);
  expect(Date.now() - t0).toBeLessThan(2_000);
  expect(await tender).toBe(0);
});
