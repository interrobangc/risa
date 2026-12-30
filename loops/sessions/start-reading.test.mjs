// A session's start reading (start-reading.ts, RISA-4703): which reads each role gets, in what
// order, what a failed or an overlong one prints, and who is refused; then the command itself.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { chatOf } from "../commands/shared-asks.ts";
import { sharedOf } from "../commands/shared-facts.ts";
import { SAMPLE_CONFIG } from "../sample-project/repo.mjs";
import { hubCall } from "../store/hub.ts";
import { freshHub } from "../test-support/test-hub.ts";
import { runGroup, runShort, testTempDir } from "../test-support/test-temp.mjs";
import { MAX_BYTES, readsOf, sessionStart, startReading } from "./start-reading.ts";

const RISA = new URL("../../bin/risa", import.meta.url).pathname;

/** The commands a session of KIND reads, in order. */
const commands = (/** @type {string} */ session, /** @type {string} */ kind, extra = {}) => {
  const got = readsOf({ session, record: { kind }, prefs: true, ...extra });
  if ("refused" in got) throw new Error(got.refused);
  return got.reads.map((words) => words.join(" "));
};
const refusal = (/** @type {string | null} */ session, /** @type {object | null} */ record) => {
  const got = readsOf({ session, record, prefs: true });
  return "refused" in got ? got.refused : "";
};

describe("readsOf", () => {
  it("each role's reads, in order", () => {
    expect(commands("coordinator", "coordinator")).toEqual([
      "coordinator --notes",
      "away",
      "messages",
      "job list --mine",
      "status --short",
      "backlog prd list --pending",
      "backlog prefs show",
    ]);
    const backlog = ["away", "asks --short", "backlog prefs show", "prompt backlog --guide"];
    expect(commands("backlog-trim", "backlog")).toEqual(backlog);
    expect(commands("backlog", "backlog")).toEqual([
      ...backlog.slice(0, 2),
      "asks --relay",
      ...backlog.slice(2),
    ]);
    expect(commands("hotfix-trim", "hotfix")).toEqual([
      "away",
      "messages",
      "job list --mine",
      "doc hotfix",
      "backlog prefs show",
    ]);
    expect(commands("plan-rows", "plan", { items: ["T-1", "T-2"] })).toEqual([
      "away",
      "messages",
      "job list --mine",
      "backlog prd show rows",
      "doc planner --start",
      "backlog prefs show",
      "backlog show T-1",
      "backlog show T-2",
    ]);
  });

  it("a project with no preferences gets no read of them", () => {
    expect(commands("hotfix-trim", "hotfix", { prefs: false })).not.toContain("backlog prefs show");
  });

  it("a task, an orchestrator and a shell with no session are refused with what to run", () => {
    expect(refusal("backlog-tidy", { kind: "backlog", role: "task" })).toMatch(/a task.*brief/);
    expect(refusal("prd-rows", { kind: "prd" })).toContain("orchestrator start");
    expect(refusal(null, null)).toContain("no session's");
    expect(refusal("tender", { kind: "tender" })).toContain("tender");
  });
});

describe("startReading", () => {
  /** @type {Map<string, string>} */
  const files = new Map();
  const spill = (/** @type {string} */ name, /** @type {string} */ text) => {
    files.set(name, text);
    return name;
  };
  /** Reads A, B and C, answered by SAID. */
  const read = (/** @type {Record<string, { out: string, failed?: string }>} */ said) =>
    startReading(
      Object.keys(said).map((k) => [k]),
      async ([k]) => ({ failed: null, ...said[String(k)] }),
      spill,
    );

  it("a failed read prints its error in its place, and the others still print", async () => {
    const { text, failed } = await read({
      a: { out: "first" },
      b: { out: "", failed: "exit 1: no hub" },
      c: { out: "third" },
    });
    expect(failed).toBe(true);
    expect(text.indexOf("first")).toBeLessThan(text.indexOf("no hub"));
    expect(text.indexOf("no hub")).toBeLessThan(text.indexOf("third"));
  });

  it("over the limit the longest goes whole to a file its place names, and the rest stay", async () => {
    const long = "é".repeat(MAX_BYTES / 2);
    const { text, failed } = await read({ a: { out: "first" }, b: { out: long }, c: { out: "third" } });
    expect(failed).toBe(false);
    expect(Buffer.byteLength(text)).toBeLessThanOrEqual(MAX_BYTES);
    const [name, body] = [...files][0] ?? ["", ""];
    expect(text).toContain(`read it in ${name}`);
    expect(body).toBe(`${long}\n`);
    expect(text).toContain("first");
    expect(text).toContain("third");
  });
});

it("a backlog session's start runs its own reads only, and names its jobs and notes for a helper", async () => {
  const main = testTempDir("session-start-");
  runShort("git", ["init", "-q", main]);
  const sessions = join(main, "sessions");
  mkdirSync(sessions);
  writeFileSync(join(sessions, "backlog.json"), JSON.stringify({ kind: "backlog", pid: process.pid }));
  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  onTestFinished(() => log.mockRestore());
  const env = { ...process.env, RISA_SESSION_NAME: "backlog", RISA_SESSIONS_DIR: sessions };
  /** @type {string[]} */
  const ran = [];
  const run = async (/** @type {string[]} */ words) => {
    ran.push(words.join(" "));
    return { out: "", failed: null };
  };
  expect(await sessionStart(env, main, run)).toBe(0);
  expect(ran).toContain("asks --short");
  expect(ran.filter((c) => /^(research|job|fleet|status)/.test(c))).toEqual([]);
  const said = log.mock.calls.join("\n");
  for (const helped of ["job list --mine", "research list", "backlog-notes"]) expect(said).toContain(helped);
});

it("a backlog session's start finds out nothing of a project that shares its chat, on the hub or by a command", async () => {
  let asked = 0;
  const hub = createServer((socket) => {
    asked++;
    socket.destroy();
  });
  await new Promise((done) => hub.listen(0, "127.0.0.1", () => done(null)));
  onTestFinished(() => void hub.close());
  const { port } = /** @type {import("node:net").AddressInfo} */ (hub.address());
  const root = testTempDir("session-start-");
  const sample = JSON.parse(readFileSync(SAMPLE_CONFIG, "utf8"));
  const store = { repo: join(root, "store.git") };
  /** The checkout of project NAME, its asks and mail on the hub, its config with MORE. */
  const project = (/** @type {string} */ name, /** @type {object} */ more) => {
    const main = join(root, name);
    mkdirSync(join(main, ".loops", ".asks"), { recursive: true });
    runShort("git", ["init", "-q", main]);
    writeFileSync(join(main, ".loops", ".asks", ".on-hub"), "");
    mkdirSync(join(main, ".loops", ".messages"));
    const moved = { v: 1, project: name, machine: "galley" };
    writeFileSync(join(main, ".loops", ".messages", ".on-hub"), JSON.stringify(moved));
    writeFileSync(join(main, "risa.json"), JSON.stringify({ ...sample, name, inbox: store, ...more }));
    return main;
  };
  const main = project("bakery", { tool: { ...sample.tool, self: true } });
  const mill = project("mill", { backlog: { ...sample.backlog, shared: true } });
  const machine = join(root, "machine.json");
  writeFileSync(machine, JSON.stringify({ repos: [{ path: main }, { path: mill }] }));
  const sessions = join(main, ".loops", ".sessions");
  mkdirSync(sessions);
  writeFileSync(join(sessions, "backlog.json"), JSON.stringify({ kind: "backlog", pid: process.pid }));
  for (const [name, value] of Object.entries({
    ...{ RISA_SESSION_NAME: "backlog", RISA_SESSIONS_DIR: sessions, RISA_MACHINE_CONFIG: machine },
    ...{ RISA_CONFIG: join(main, "risa.json"), RISA_HUB_CONNECT_SECS: "1" },
    ...{ RISA_SESSION_PID: String(process.pid), RISA_ASKS_DIR: "" },
    RISA_HUB_URL: `postgres://u:p@127.0.0.1:${port}/none`,
  }))
    vi.stubEnv(name, value);
  onTestFinished(() => void vi.unstubAllEnvs());
  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  onTestFinished(() => log.mockRestore());
  // Mill does share the chat, and this session is that chat: there is something to find out.
  expect(sharedOf(mill)).toEqual({ on: true, main: "bakery" });
  expect(chatOf({ dir: main })).toBe("main");
  /** @type {string[][]} */
  const ran = [];
  const run = async (/** @type {string[]} */ words) => {
    ran.push(words);
    return { out: "", failed: null };
  };
  expect(await sessionStart(process.env, main, run)).toBe(0);
  const got = readsOf({ session: "backlog", record: { kind: "backlog" }, prefs: true });
  expect(ran).toEqual("reads" in got && got.reads);
  // The hub's client is a child process, so its connection is taken once this one is free.
  const taken = () => new Promise((done) => setTimeout(done, 100));
  await taken();
  expect(asked).toBe(0);
  // A digest read would have been seen there.
  expect(() => hubCall("records.list", { kind: "digest" })).toThrow();
  await taken();
  expect(asked).toBeGreaterThan(0);
});

it("the command reads for the session its shell belongs to", async () => {
  const main = testTempDir("session-start-");
  runShort("git", ["init", "-q", main]);
  writeFileSync(join(main, "risa.json"), readFileSync(SAMPLE_CONFIG, "utf8"));
  mkdirSync(join(main, "handbook/roles"), { recursive: true });
  writeFileSync(join(main, "handbook/roles/hotfix.md"), "# Hotfix\n");
  writeFileSync(join(main, "handbook/taste.md"), "Short answers first.\n");
  const { url, drop } = await freshHub(join(main, "hub"));
  onTestFinished(drop);
  const sessions = join(main, ".loops/.sessions");
  mkdirSync(sessions, { recursive: true });
  const started = new Date().toISOString();
  writeFileSync(
    join(sessions, "hotfix-trim.json"),
    JSON.stringify({ pid: process.pid, kind: "hotfix", started }),
  );
  const start = (/** @type {string} */ name) =>
    runGroup(RISA, ["session", "start"], {
      cwd: main,
      encoding: "utf8",
      env: {
        ...process.env,
        ...{
          HOME: join(main, "home"),
          RISA_CONFIG: join(main, "risa.json"),
          RISA_SESSION_NAME: name,
          RISA_SESSION: "",
        },
        ...{ RISA_SESSIONS_DIR: sessions, RISA_ASKS_DIR: "", RISA_JOBS_DIR: "", RISA_REQUESTS_DIR: "" },
        ...{ RISA_HUB_URL: url, RISA_MACHINE_CONFIG: join(main, "machine.json"), RISA_MACHINE_NAME: "alpha" },
      },
    });
  const hotfix = start("hotfix-trim");
  expect(hotfix.status, `${hotfix.stderr}${hotfix.stdout}`).toBe(0);
  expect(String(hotfix.stdout)).toMatch(
    /== \S+ messages\n[^]*== \S+ job list --mine\n[^]*== \S+ doc hotfix\n/,
  );
  expect(String(hotfix.stdout)).toContain("Short answers first.");
  const none = start("");
  expect(none.status).toBe(2);
  expect(String(none.stderr)).toContain("no session's");
});
