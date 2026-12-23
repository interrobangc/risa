// The facts of the standing kinds' prompts (standing-prompt.ts, prompt-facts.ts, RISA-4803), read
// from real files and records on a throwaway repo, asked in this process. Which sections a fact
// turns on is roles/prompt.test.mjs's.
import { mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { standingGiven } from "../commands/prompt-given.ts";
import { flavorLine, personaFor } from "../roles/door.ts";
import { makeRepo, SAMPLE_CONFIG } from "../sample-project/repo.mjs";
import { processOf } from "../shared/processes.ts";
import { writeRecord as writeJob } from "../test-support/job-record.ts";
import { childEnv } from "../test-support/test-env.mjs";
import { removeTemp, tempDir } from "../test-support/test-temp.mjs";
import { writeRecord } from "./record.ts";
import { standingPrompt } from "./standing-prompt.ts";

/** @type {string} */ let root;
/** @type {string} */ let main;
beforeAll(() => {
  root = realpathSync(tempDir("standing-prompt-"));
  main = join(root, "main");
  makeRepo(main, { config: SAMPLE_CONFIG });
  mkdirSync(join(root, "jobs"));
});
afterAll(() => removeTemp(root));
afterEach(() => vi.unstubAllEnvs());

const env = (extra = {}) =>
  childEnv({
    PATH: process.env.PATH,
    HOME: join(root, "home"),
    RISA_MAIN: main,
    RISA_CONFIG: join(main, "risa.json"),
    RISA_MACHINE_CONFIG: "",
    RISA_JOBS_DIR: join(root, "jobs"),
    ...extra,
  });
const ask = (/** @type {any} */ kind, /** @type {string[]} */ args = [], extra = {}) =>
  standingPrompt(kind, args, env(extra), standingGiven);
const file = (/** @type {string} */ name, /** @type {string} */ text) => {
  const at = join(root, name);
  writeFileSync(at, text);
  return at;
};

describe("the persona", () => {
  const line = (/** @type {string[]} */ held = []) =>
    `${flavorLine("hotfix", personaFor("hotfix", "hotfix-login", "starfleet", held))}\n`;

  it("is the machine's flavor's, none under none, and the default's for a config that doesn't load", async () => {
    expect((await ask("hotfix", ["login"])).text.endsWith(line())).toBe(true);
    const none = file("none.json", JSON.stringify({ flavor: "none", repos: [] }));
    expect((await ask("hotfix", ["login"], { RISA_MACHINE_CONFIG: none })).sections).not.toContain("flavor");
    const said = vi.spyOn(console, "error").mockImplementation(() => {});
    const bad = file("bad.json", "{ not json");
    expect((await ask("hotfix", ["login"], { RISA_MACHINE_CONFIG: bad })).text.endsWith(line())).toBe(true);
    expect(said).toHaveBeenCalledWith(expect.stringMatching(/^machine config: /));
    said.mockRestore();
  });

  it("steps past the name another live session wears", async () => {
    const worn = personaFor("hotfix", "hotfix-login")?.name ?? "";
    const repo = join(root, "other");
    writeRecord(join(repo, ".loops/.sessions"), "hotfix-other", {
      kind: "hotfix",
      persona: worn,
      pid: process.pid,
      started: new Date(processOf(process.pid)?.startedMs ?? Date.now()).toISOString(),
    });
    const machine = file("machine.json", JSON.stringify({ repos: [{ path: repo }] }));
    const { text } = await ask("hotfix", ["login"], { RISA_MACHINE_CONFIG: machine });
    expect(text.endsWith(line([worn]))).toBe(true);
  });

  it("is the backlog's drawn admiral, and none for what isn't a name", async () => {
    expect((await ask("backlog", [], { RISA_CAPTAIN: "Morrow" })).text).toContain("Admiral Morrow");
    for (const captain of ["", "Pi card", "backlog"])
      expect((await ask("backlog", [], { RISA_CAPTAIN: captain })).sections, captain).not.toContain("flavor");
  });
});

describe("a hotfix's record", () => {
  it("says who started it and its item; the user's, or none, asks first", async () => {
    const dir = join(root, "sessions");
    vi.stubEnv("RISA_SESSIONS_DIR", dir);
    for (const [name, by] of [
      ["a", "orchestrator"],
      ["b", "user"],
    ])
      writeRecord(dir, `hotfix-${name}`, { kind: "hotfix", by, item: "SAM-7" });
    const theirs = await ask("hotfix", ["a", "Trim it"]);
    expect(theirs.sections).toEqual(expect.arrayContaining(["to-orchestrator", "item", "fix"]));
    expect(theirs.sections).not.toContain("flavor");
    expect(theirs.text).toContain("SAM-7");
    for (const name of ["b", "nobody", "a/b"])
      expect((await ask("hotfix", [name])).sections, name).toEqual(["hotfix", "ask-first", "bye", "flavor"]);
  });
});

describe("the dispatcher's lock", () => {
  it("names it while its process lives", async () => {
    const lock = join(main, ".loops/.dispatch.lock");
    mkdirSync(join(main, ".loops"), { recursive: true });
    for (const [text, runs] of /** @type {const} */ ([
      [`${process.pid}\n`, true],
      ["999999\n", false],
      ["soon\n", false],
    ])) {
      writeFileSync(lock, text);
      const { sections } = await ask("backlog", ["--guide"]);
      expect(sections.includes("dispatcher"), text).toBe(runs);
    }
    rmSync(lock);
    expect((await ask("backlog", ["--guide"])).sections).not.toContain("dispatcher");
  });
});

describe("the live waits", () => {
  it("are the backlog's own that still run, in its prompt and the coordinator's", async () => {
    const wait = (/** @type {string} */ id, /** @type {string} */ tell, extra = {}) =>
      writeJob(join(root, "jobs"), {
        id,
        label: "wait",
        state: "running",
        runnerPid: process.pid,
        started: new Date().toISOString(),
        cwd: main,
        watch: { condition: "time:2026-12-01T10:00:00.000Z" },
        data: { watch: { tell, note: "land it", since: null } },
        ...extra,
      });
    wait("w-mine", "backlog");
    wait("w-theirs", "orchestrator:sample");
    wait("w-over", "backlog", { state: "done" });
    for (const kind of ["backlog", "coordinator"]) {
      const { text, sections } = await ask(kind);
      expect(sections, kind).toContain("watches");
      expect(text.match(/job w-\w+/g), kind).toEqual(["job w-mine"]);
      expect(text).toContain("land it");
    }
    expect((await ask("backlog", ["--guide"])).sections).not.toContain("watches");
  });
});

describe("the peers", () => {
  it("leave out one whose config doesn't load, and say so", async () => {
    const broken = join(root, "broken");
    mkdirSync(broken);
    writeFileSync(join(broken, "risa.json"), "{");
    const machine = file("peers.json", JSON.stringify({ repos: [{ path: broken }] }));
    const said = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    const { sections } = await ask("backlog", [], { RISA_MACHINE_CONFIG: machine });
    const lines = said.mock.calls.map(([line]) => String(line)).join("");
    said.mockRestore();
    expect(sections).not.toContain("peers");
    expect(lines).toContain(`peers: ${broken} left out`);
  });
});

describe("the config and the session's program", () => {
  it("read the trunk, the program and the skeptic's program", async () => {
    expect((await ask("recover", [], { TRUNK: "other" })).text).toContain("other");
    expect((await ask("tidy", [], { RISA_AGENT_CLI: "codex" })).sections).toContain("no-agent-tool");
    const skeptic = file(
      "sk.json",
      JSON.stringify({ repos: [], agents: { skeptic: { cli: "codex", model: "m" } } }),
    );
    expect((await ask("tidy", [], { RISA_MACHINE_CONFIG: skeptic })).sections).toContain("skeptic-run");
  });

  it("run the inbox's commands on the main checkout, a pnpm script through -C", async () => {
    expect((await ask("inbox")).text).toContain(`cd ${main} && risa backlog inbox add`);
    const raw = JSON.parse((await import("node:fs")).readFileSync(SAMPLE_CONFIG, "utf8"));
    const pnpm = file(
      "pnpm.json",
      JSON.stringify({ ...raw, tool: { ...raw.tool, prd: "pnpm prd", backlog: "pnpm backlog" } }),
    );
    expect((await ask("inbox", [], { RISA_CONFIG: pnpm })).text).toContain(
      `pnpm -s -C ${main} backlog inbox add`,
    );
  });
});

describe("what a kind refuses", () => {
  const empty = () => file("empty.md", " \n\n");
  it.each([
    ["backlog", () => ["--bogus"], /takes only/],
    ["backlog", () => ["--brief"], /--brief <file>/],
    ["backlog", () => ["--brief", empty()], /is empty/],
    ["backlog", () => ["--brief", join(root, "nowhere.md")], /can't read the brief .*ENOENT/],
    ["backlog", () => ["--guide", "bogus"], /not bogus/],
    ["backlog", () => ["--guide", "prd", "run"], /at most one task/],
    ["backlog", () => ["--guide", "handoff"], /doc handoff/],
    ["backlog", () => ["--guide", "session"], /doc sessions/],
    ["researcher", () => ["Bad Name"], /lowercase words and dashes/],
    ["researcher", () => ["flows", "--brief", empty()], /is empty/],
    ["task", () => ["ship-v1"], /a task is its brief/],
    ["inbox", () => ["x"], /takes no topic/],
    ["tender", () => ["x"], /takes no topic/],
    ["coordinator", () => ["x"], /takes no topic/],
    ["hotfix", () => [], /hotfix <name>/],
  ])("%s, case %#", async (kind, args, why) => {
    await expect(ask(kind, args())).rejects.toThrow(why);
  });

  it("the inbox store that can't list its projects; and the recovery agent takes a topic it ignores", async () => {
    const raw = JSON.parse((await import("node:fs")).readFileSync(SAMPLE_CONFIG, "utf8"));
    const gone = file("gone.json", JSON.stringify({ ...raw, inbox: { repo: join(root, "gone.git") } }));
    const err = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    await expect(
      ask("inbox", [], { RISA_CONFIG: gone, RISA_INBOX_STORE: join(root, "clones") }),
    ).rejects.toThrow(/couldn't list/);
    err.mockRestore();
    expect((await ask("recover", ["ignored"])).text).toBe((await ask("recover")).text);
  });
});
