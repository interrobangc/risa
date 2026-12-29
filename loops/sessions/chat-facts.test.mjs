// What the courier is told of a launch nobody bound (chat-facts.ts takeIn), by what its driver left on the disk: a lock
// that stays held, and how long one that can't be read is kept. The session and its words are fictional.
import { chmodSync, existsSync, mkdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { testTempDir } from "../test-support/test-temp.mjs";
import { chatFacts } from "./chat-facts.ts";
import { noteStop } from "./chat-logs.ts";
import * as chat from "./chat-run.ts";

const DAY = 86_400_000;

afterEach(() => void vi.useRealTimers());

/** A records folder; `launch` is NAME's Codex launch there, never bound, which said one thing in the thread th-NAME. */
function project() {
  const sessions = join(testTempDir("chat-facts"), ".loops", ".sessions");
  mkdirSync(join(sessions, ".headless"), { recursive: true });
  const launch = (/** @type {string} */ name, /** @type {number} */ made = Date.now()) => {
    const run = { sessions, name, launch: "l1" };
    chat.reserveRun(run, { program: "codex", now: made });
    const file = join(sessions, ".headless", `${name}.codex.chat-l1.jsonl`);
    const line = {
      thread: `th-${name}`,
      turn: "t1",
      item: "a1",
      client: null,
      role: "assistant",
      text: "hot",
    };
    writeFileSync(file, `${JSON.stringify({ ...line, at: new Date().toISOString() })}\n`);
    const lock = join(dirname(sessions), chat.CHAT_FOLDER, name, "lock");
    return { run, file, lock, conversation: () => chat.readRun(run)?.conversation };
  };
  return { sessions, launch };
}

it("a lock a dead companion left delays no other session's replies, and is told only once it stays", async () => {
  const p = project();
  const stuck = p.launch("scout");
  const other = p.launch("baker");
  mkdirSync(stuck.lock);
  const facts = chatFacts();
  const before = Date.now();
  const { logs, faults } = facts.logs(p.sessions);
  // Waited for, it would be 5 seconds.
  expect(Date.now() - before).toBeLessThan(2_500);
  expect([logs.map((l) => l.conversation), faults]).toEqual([["th-baker"], []]);
  expect(other.conversation()).toBe("th-baker");
  // The look, in the same thread, waits no more, and keeps it.
  expect((await facts.look(p.sessions, Date.now() + DAY, () => true)).faults).toEqual([]);
  expect(stuck.conversation()).toBeNull();
  vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 6_000 });
  expect(facts.logs(p.sessions).faults).toEqual([expect.stringMatching(/^scout\/l1's .* is locked/)]);
  rmSync(stuck.lock, { recursive: true });
  expect(facts.logs(p.sessions)).toMatchObject({ faults: [] });
  expect(stuck.conversation()).toBe("th-scout");
});

it("one that can't be read is kept for 30 days since it was last written, however old the launch, then goes whole", async () => {
  const p = project();
  const { run, file } = p.launch("scout", Date.now() - 40 * DAY);
  chmodSync(file, 0o000);
  const look = () => chatFacts().look(p.sessions, Date.now(), () => false);
  expect((await look()).faults).toEqual([expect.stringContaining("EACCES")]);
  expect(chat.readRun(run)).not.toBeNull();
  const old = new Date(Date.now() - 31 * DAY);
  chmodSync(file, 0o600);
  utimesSync(file, old, old);
  chmodSync(file, 0o000);
  await look();
  expect([chat.readRun(run), existsSync(file)]).toEqual([null, false]);
});

it("a held lock costs only its own session: a take waits for it with the thread free, a look leaves it for later", async () => {
  const p = project();
  const stuck = p.launch("scout");
  const other = p.launch("baker");
  const facts = chatFacts();
  facts.logs(p.sessions);
  const take = (/** @type {typeof stuck} */ { run }) => ({
    folder: p.sessions,
    name: run.name,
    launch: run.launch,
    token: `k-${run.name}`,
  });
  for (const one of [stuck, other]) expect(await facts.beginTake(take(one))).toBe("ok");
  mkdirSync(stuck.lock);
  const settled = facts.settleTake(take(stuck), ["m-scout"]);
  await facts.settleTake(take(other), ["m-baker"]);
  expect(chat.readRun(stuck.run)?.claimed).toEqual([]);
  rmSync(stuck.lock, { recursive: true });
  await settled;
  expect(chat.readRun(stuck.run)?.claimed).toMatchObject([{ id: "m-scout" }]);

  mkdirSync(stuck.lock);
  const look = () => facts.look(p.sessions, Date.now() + DAY, () => true);
  expect(await look()).toMatchObject({ left: [{ name: "baker", ids: ["m-baker"] }], faults: [] });
  vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 6_000 });
  expect((await look()).faults).toEqual(["scout's chat stays locked"]);
  await expect(facts.clearLeft(p.sessions, "scout", ["m-scout"])).rejects.toThrow("locked");
  rmSync(stuck.lock, { recursive: true });
  const { left, faults } = await look();
  expect([left.map((l) => l.name).sort(), faults]).toEqual([["baker", "scout"], []]);
});

it("a lock held while a project switched off has what is to be read dropped is told once it stays", async () => {
  const p = project();
  const { run, lock } = p.launch("scout");
  chat.bindRun(run, { conversation: "th", transcript: "th.jsonl", socket: null }, "", {});
  noteStop(run, "th", { turn: "t1", said: "hot" });
  const facts = chatFacts();
  mkdirSync(lock);
  const pass = async () => {
    facts.forgetLogs(p.sessions);
    return (await facts.look(p.sessions, Date.now(), () => true)).faults;
  };
  expect(await pass()).toEqual([]);
  vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 6_000 });
  expect(await pass()).toContain("scout's chat stays locked");
  rmSync(lock, { recursive: true });
  expect(await pass()).toEqual([]);
  expect(chat.readRun(run)?.stops).toBeUndefined();
});
