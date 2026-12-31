// The asks of the projects that share the main backlog chat (shared-asks.ts), by the commands that chat runs: `asks`
// and `answer` in this process, its own asks in a temp folder, the others' on a fake hub. All projects are fictional.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createAsk, getAsk } from "../attention/door.ts";
import { storeHooks } from "../attention/asks-store.ts";
import { waitAsk } from "../attention/listen.ts";
import { digestsNow } from "../fleet/door.ts";
import { FIXTURE_CONFIG } from "../test-support/config-fixture.mjs";
import { fakeAsksHub } from "../test-support/fake-asks-hub.ts";
import { testTempDir } from "../test-support/test-temp.mjs";
import { asks } from "./asks-front.ts";
import { answerAt, askAt } from "./shared-asks.ts";

/** @type {ReturnType<typeof fakeAsksHub>} */ let hub;
vi.mock("./held-hub.ts", () => ({
  onHeldHub: (/** @type {any} */ run) =>
    run((/** @type {string} */ op, /** @type {any} */ a) => hub.call(op, a)),
}));
vi.mock("../fleet/door.ts", async (real) => ({
  .../** @type {any} */ (await real()),
  digestsNow: vi.fn(),
}));

/** @type {string} */ let dir;
/** @type {string} */ let root;
const HOUR = 3_600_000;

const config = (tool = {}) => {
  const base = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));
  const inbox = { repo: "https://store.example.test/fleet.git" };
  writeFileSync(
    join(root, "risa.json"),
    JSON.stringify({ ...base, name: "oven", tool: { ...base.tool, ...tool }, inbox }),
  );
};
/** Run as session NAME, whose record has FIELDS. */
const as = (/** @type {string} */ name, fields = {}) => {
  const sessions = join(root, ".loops", ".sessions");
  mkdirSync(sessions, { recursive: true });
  const record = { topic: name, kind: "backlog", launchId: `launch-${name}`, ...fields };
  writeFileSync(join(sessions, `${name}.json`), JSON.stringify(record));
  vi.stubEnv("RISA_SESSION_NAME", name);
  vi.stubEnv("RISA_SESSION_ID", `launch-${name}`);
};
/** What `asks ARGS` prints. */
const said = async (/** @type {string[]} */ ...args) => {
  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  await asks(args);
  const out = log.mock.calls.map((c) => c.join(" ")).join("\n");
  log.mockRestore();
  return out;
};
/** `answer ARGS`, the command's own file run in this process; an exit is thrown with what it said. */
let runs = 0;
const answer = async (/** @type {string[]} */ ...args) => {
  /** @type {string[]} */ const told = [];
  const error = vi.spyOn(console, "error").mockImplementation((l) => void told.push(String(l)));
  const exit = vi.spyOn(process, "exit").mockImplementation((code) => {
    throw new Error(`exit ${code}: ${told.join(" ")}`);
  });
  const { argv } = process;
  process.argv = [...argv.slice(0, 2), "answer", ...args];
  try {
    await import(/* @vite-ignore */ `./ask-front.ts?run=${runs++}`);
  } finally {
    process.argv = argv;
    error.mockRestore();
    exit.mockRestore();
  }
};
const own = (fields = {}) =>
  createAsk(dir, {
    kind: "question",
    topic: "demo",
    text: "Ours?",
    session: "prd-demo",
    options: ["yes"],
    ...fields,
  });

beforeEach(() => {
  root = testTempDir("shared-asks-");
  dir = join(root, ".loops", ".asks");
  mkdirSync(dir, { recursive: true });
  config({ self: true });
  vi.stubEnv("RISA_CONFIG", join(root, "risa.json"));
  vi.stubEnv("RISA_ASKS_DIR", dir);
  vi.stubEnv("RISA_SESSIONS_DIR", join(root, ".loops", ".sessions"));
  hub = fakeAsksHub();
  storeHooks.hub = hub.call;
  vi.mocked(digestsNow).mockReturnValue(
    /** @type {any} */ ({ bakery: { shared: true }, mill: { shared: true }, well: {}, oven: {} }),
  );
  as("backlog");
});
afterEach(() => {
  delete storeHooks.hub;
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("the main chat, with two projects that share it", () => {
  const three = () => [own().id, hub.file("bakery"), hub.file("mill")];

  it("lists each a1 with its project, and marks and dismisses them apart", async () => {
    expect(three()).toEqual(["a1", "a1", "a1"]);
    hub.file("well");
    const listed = JSON.parse(await said("--relay", "--json")).questions;
    expect(listed.map((/** @type {any} */ a) => [a.project, a.id])).toEqual(
      expect.arrayContaining([
        [undefined, "a1"],
        ["bakery", "a1"],
        ["mill", "a1"],
      ]),
    );
    expect(listed).toHaveLength(3);
    const text = await said("--relay");
    for (const id of [/^a1 {2}/m, /^bakery\/a1 {2}/m, /^mill\/a1 {2}/m]) expect(text).toMatch(id);

    expect(await said("--relayed", "bakery/a1")).toContain("bakery/a1 relayed");
    expect(hub.ask("bakery", "a1").relayedAt).toBeTruthy();
    expect(hub.ask("mill", "a1").relayedAt ?? getAsk(dir, "a1")?.relayedAt ?? null).toBeNull();

    const judged = await said("--now", "bakery/a1", "--later", "a1,mill/a9,mill/a1");
    expect(judged.split("\n")).toEqual([
      expect.stringMatching(/^bakery\/a1: needs the user now/),
      "a1: can wait",
      expect.stringMatching(/^mill\/a9 not judged: no ask/),
      "mill/a1: can wait",
    ]);
    expect(process.exitCode).toBe(1);
    process.exitCode = undefined;
    expect(hub.ask("bakery", "a1")).toMatchObject({ verdict: "now", verdictAt: expect.any(String) });
    expect([getAsk(dir, "a1")?.verdict, hub.ask("mill", "a1").verdict]).toEqual(["later", "later"]);
    await said("--now", "a1");
    expect(getAsk(dir, "a1")?.verdict).toBe("now");

    expect((await said("--done", "a1,mill/a1,mill/a9,well/a1")).split("\n")).toEqual([
      "a1 dismissed",
      "mill/a1 dismissed",
      expect.stringMatching(/^mill\/a9 not dismissed: no ask/),
      expect.stringMatching(/^well\/a1 not dismissed: .*doesn't share/),
    ]);
    expect(hub.ask("bakery", "a1").doneAt).toBeNull();
    expect(hub.ask("well", "a1").doneAt).toBeNull();
  });

  it("answers one by its project's name, which ends its asker's wait, and refuses a second answer", async () => {
    three();
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    // Its digest shows no release that keeps an order: it would read there as the user's own answer.
    await expect(answer("bakery/a1", "yes", "--order", "p1")).rejects.toThrow(/exit 1: .*order isn't enough/);
    expect(hub.ask("bakery", "a1").answeredAt).toBeNull();
    await answer("bakery/a1", "yes", "--said", "yes, do");
    expect(hub.ask("bakery", "a1").answer).toBe("yes");
    expect([hub.ask("mill", "a1").answer, getAsk(dir, "a1")?.answer ?? null]).toEqual([null, null]);
    /** @type {string[]} */ const heard = [];
    const code = await waitAsk(/** @type {any} */ ({ project: "bakery" }), "a1", {
      print: (l) => heard.push(l),
      fail: (m) => expect.fail(m),
      headless: () => true,
      label: () => "",
      waitLine: () => "",
      store: () => ({ form: "hub" }),
    });
    expect([code, heard]).toEqual([0, ["yes"]]);
    await expect(answer("bakery/a1", "wait", "--said", "wait")).rejects.toThrow(/exit 1: .*answered/);
    expect(hub.ask("bakery", "a1").answer).toBe("yes");
    log.mockRestore();
  });

  it("--short names an open one marked relayed, and leaves its mark as it was", async () => {
    const relayedAt = new Date(Date.now() - HOUR).toISOString();
    hub.file("bakery", { relayedAt });
    expect(await said("--short")).toMatch(/^1 open question \(bakery\/a1 /);
    expect(hub.ask("bakery", "a1").relayedAt).toBe(relayedAt);
    expect(JSON.parse(await said("--relay", "--json")).questions).toEqual([]);
  });

  it("holds a question for its project's coordinator until its time ends", async () => {
    const held = { for: "coordinator", push: "go-between" };
    hub.file("bakery", held);
    hub.file("mill", { ...held, askedAt: new Date(Date.now() - 9 * HOUR).toISOString() });
    const listed = JSON.parse(await said("--relay", "--json")).questions;
    expect(listed.map((/** @type {any} */ a) => a.project)).toEqual(["mill"]);
  });

  it("says which project couldn't be read, and still lists the rest", async () => {
    three();
    hub.down.add("bakery");
    const text = await said("--relay");
    expect(text).toMatch(/^bakery: questions couldn't be read/m);
    expect(text).toMatch(/^mill\/a1 {2}/m);
    const { questions, unread } = JSON.parse(await said("--relay", "--json"));
    expect(questions).toHaveLength(2);
    expect(unread).toEqual([{ project: "bakery", unread: expect.any(String) }]);
  });

  it("still lists the others' where its own can't be read, and fails", async () => {
    hub.file("mill");
    writeFileSync(join(dir, "a1.json"), "{");
    const before = process.exitCode;
    for (const flag of ["--relay", "--short"]) {
      process.exitCode = undefined;
      const text = await said(flag);
      expect(text).toContain("mill/a1 ");
      expect(text).toMatch(/^oven: questions couldn't be read/m);
      expect(process.exitCode).toBe(1);
    }
    process.exitCode = before;
  });

  it("keeps its own list where the projects can't be listed", async () => {
    own();
    vi.mocked(digestsNow).mockImplementation(() => {
      throw new Error("no digests");
    });
    const { questions, unread } = JSON.parse(await said("--relay", "--json"));
    expect(questions).toHaveLength(1);
    expect(unread).toEqual([{ project: expect.any(String), unread: "no digests" }]);
  });

  it("--show prints a shared project's report whole, whatever this project knows of its topic", async () => {
    const text = "demo wave 1 landed in main through PR #4.\nEvery check passed.";
    hub.file("bakery", { kind: "report", options: [], text });
    hub.file("bakery", { kind: "report", options: [], text: "demo wave 2 landed in main through PR #5." });
    const shown = await said("--show", "bakery/a1");
    expect(shown).toContain("bakery/a1");
    expect(shown).toContain("Every check passed.");
  });
});

describe("who may name another project's ask", () => {
  const at = { at: { project: "bakery" }, id: "a1" };

  it("is a backlog chat of the main project, its own name for itself read as its own", () => {
    expect(askAt("bakery/a1", { dir })).toEqual(at);
    expect(askAt("oven/a1", { dir })).toEqual({ at: dir, id: "a1" });
    as("backlog-2");
    expect(askAt("bakery/a1", { dir })).toEqual(at);
  });

  it("is no session another launch's name is on, as another project's backlog session run here", () => {
    vi.stubEnv("RISA_SESSION_ID", "launch-elsewhere");
    expect(() => askAt("bakery/a1", { dir })).toThrow(/only by a backlog session/);
  });

  it("is one opened in a terminal too, known by its pid", () => {
    as("backlog", { launchId: undefined, pid: 4242 });
    vi.stubEnv("RISA_SESSION_ID", "");
    vi.stubEnv("RISA_SESSION_PID", "4242");
    expect(askAt("bakery/a1", { dir })).toEqual(at);
    vi.stubEnv("RISA_SESSION_PID", "77");
    expect(() => askAt("bakery/a1", { dir })).toThrow(/only by a backlog session/);
  });

  it("an extra chat marks none relayed: the main one would never show it", async () => {
    hub.file("bakery");
    as("backlog-2");
    await expect(said("--relayed", "bakery/a1")).rejects.toThrow(/only the main backlog session/);
    expect(hub.ask("bakery", "a1").relayedAt ?? null).toBeNull();
  });

  it("an extra chat judges none, its own project's neither", async () => {
    own();
    as("backlog-2");
    const exit = vi.spyOn(process, "exit").mockImplementation((code) => {
      throw new Error(`exit ${code}`);
    });
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(said("--now", "a1")).rejects.toThrow("exit 1");
    exit.mockRestore();
    error.mockRestore();
    expect(getAsk(dir, "a1")?.verdict).toBeUndefined();
  });

  it("an extra chat's list is its own project's alone", async () => {
    as("backlog-2");
    own();
    hub.file("bakery");
    const { questions } = JSON.parse(await said("--relay", "--json"));
    expect(questions.map((/** @type {any} */ a) => a.project)).toEqual([undefined]);
    expect(await said("--short")).not.toContain("bakery");
  });

  it("is no researcher, no task, no builder, and no session of another project", () => {
    const refused = () => expect(() => askAt("bakery/a1", { dir })).toThrow(/only by a backlog session/);
    for (const [name, fields] of /** @type {[string, any][]} */ ([
      ["researcher-rye", { role: "researcher" }],
      ["task-rye", { role: "task" }],
      ["prd-rye", { kind: "prd" }],
    ])) {
      as(name, fields);
      refused();
    }
    as("backlog");
    config();
    refused();
  });

  it("is refused for a project that doesn't share, and to settle one names its coordinator", () => {
    expect(() => askAt("well/a1", { dir })).toThrow(/doesn't share/);
    expect(answerAt("bakery/a1", false, { dir })).toEqual(at);
    expect(() => answerAt("bakery/a1", true, { dir })).toThrow(/bakery's coordinator settles/);
    expect(answerAt("a1", true, { dir })).toEqual({ at: dir, id: "a1" });
  });
});
