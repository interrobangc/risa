// The facts of the standing kinds' prompts (standing-prompt.ts, prompt-facts.ts, RISA-4803), read
// from real files and records on a throwaway repo, asked in this process. Which sections a fact
// turns on is roles/prompt.test.mjs's.
import { mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ON_HUB } from "../attention/asks-store.ts";
import { standingGiven } from "../commands/prompt-given.ts";
import { loadConfig, storeNameOf } from "../config/config.ts";
import { ON_HUB as MAIL_ON_HUB, mailboxDir } from "../messaging/messages.ts";
import { flavorLine, personaFor } from "../roles/door.ts";
import { SKILLS } from "../roles/docs.ts";
import { sectionOf } from "../shared/headings.ts";
import { makeRepo, SAMPLE_CONFIG } from "../sample-project/repo.mjs";
import { processOf } from "../shared/processes.ts";
import { writeRecord as writeJob } from "../test-support/job-record.ts";
import { runAsync } from "../test-support/run-async.ts";
import { childEnv } from "../test-support/test-env.mjs";
import { removeTemp, tempDir } from "../test-support/test-temp.mjs";
import { leadNotes } from "./area-leads.ts";
import { writeRecord } from "./record.ts";
import { GUIDE_MOVED, standingPrompt } from "./standing-prompt.ts";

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

  beforeAll(() => {
    // The user's hotfix: an agent's wears none.
    writeRecord(join(root, "worn"), "hotfix-login", { kind: "hotfix", by: "user" });
  });
  beforeEach(() => void vi.stubEnv("RISA_SESSIONS_DIR", join(root, "worn")));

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
      by: "user",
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
  it("says who started it and its item; only the user's asks first, and nobody recorded is an agent's", async () => {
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
    expect((await ask("hotfix", ["b"])).sections).toEqual(["hotfix", "ask-first", "bye", "flavor"]);
    for (const name of ["nobody", "a/b"])
      expect((await ask("hotfix", [name])).sections, name).toEqual(["hotfix", "run-through", "close", "bye"]);
  });
});

describe("a marked and an unmarked session (RISA-5728)", () => {
  const HUB = { RISA_HUB_URL: "postgres://fleet:secret@127.0.0.1:1/fleet" };
  const TO_MAIN = /message \S+ --to backlog "/;
  const DIALOG = "AskUserQuestion";

  it.each([
    ["a marked researcher", "researcher", ["tides", "--interactive"]],
    ["the main backlog session", "backlog", []],
    ["a marked extra one", "backlog", ["--name", "tides", "--interactive"]],
  ])("%s asks the user itself", async (_who, kind, args) => {
    const { sections, text } = await ask(kind, args, HUB);
    expect(sections).not.toContain("unmarked");
    expect(text).not.toMatch(/reach the user through the main backlog session/);
    expect(sections.includes("extra")).toBe(args.includes("--name"));
  });

  it.each([
    ["researcher", ["tides"]],
    ["backlog", ["--name", "tides"]],
  ])("an unmarked %s goes through the main backlog session", async (kind, args) => {
    const { sections, text } = await ask(kind, args, HUB);
    expect(sections).toContain("unmarked");
    expect(sections).not.toContain("flavor");
    expect(text).toMatch(TO_MAIN);
    expect(text).toContain(`no ${DIALOG}`);
    // No poll or dialog of its own: the only mention forbids it.
    expect(text.split(DIALOG)).toHaveLength(2);
  });

  it("with no hub, asks through `ask`, which the main one relays, never by message", async () => {
    for (const [kind, args] of /** @type {const} */ ([
      ["researcher", ["tides"]],
      ["backlog", ["--name", "tides"]],
    ])) {
      const rule = (await ask(kind, [...args])).text
        .split("\n")
        .find((l) => l.includes("You reach the user"));
      expect(rule, kind).toMatch(/ask --report/);
      expect(rule, kind).not.toMatch(/ message /);
    }
    const { text } = await ask("researcher", ["tides"]);
    expect(text).not.toMatch(/`\S+ messages?\b/);
    expect((await ask("researcher", ["tides"], HUB)).text).toMatch(/`\S+ messages\b/);
  });

  it("an unmarked hotfix's question goes by message, and with no hub by `ask`", async () => {
    const rule = async (/** @type {Record<string, string>} */ env) =>
      (await ask("hotfix", ["nobody"], env)).text
        .split("\n")
        .find((l) => l.includes("started this hotfix, not the user"));
    expect(await rule(HUB)).toMatch(/--to coordinator/);
    const alone = await rule({});
    expect(alone).toMatch(/the main backlog session by `\S+ ask`/);
    expect(alone).not.toMatch(/`\S+ message |--to /);
  });

  it("only a marked one wears a persona, and a mark without a name is refused", async () => {
    expect((await ask("researcher", ["tides", "--interactive"])).sections).toContain("flavor");
    expect((await ask("backlog", ["--name", "tides", "--interactive"])).sections).toContain("flavor");
    await expect(ask("backlog", ["--interactive"])).rejects.toThrow(/--name/);
    await expect(ask("backlog", ["--name", "Bad Name"])).rejects.toThrow(/lowercase words and dashes/);
  });
});

describe("a lead's prompt, by the prompt command (RISA-1427)", () => {
  const FRONT = new URL("../commands/prompt-front.ts", import.meta.url).pathname;
  /** \`risa prompt lead ARGS\` as a child: its exit code, its text and what it said. */
  const lead = (/** @type {string[]} */ args, extra = {}) =>
    runAsync(process.execPath, [FRONT, "lead", ...args], { cwd: main, env: env(extra) });
  /** The project a lead writes to the backlog session of, by the prompt TEXT. */
  const writesTo = (/** @type {string} */ text) => /message (\S+) --to backlog "/.exec(text)?.[1];

  it("names the area's two notes and its own project's backlog session", async () => {
    const { status, stdout, stderr } = await lead(["tides"]);
    expect(status, stderr).toBe(0);
    const project = storeNameOf(loadConfig({ env: env() }).config);
    const { charter, record } = leadNotes(project, "tides");
    expect(stdout.match(/research show [\w-]+/g)).toEqual([
      `research show ${charter}`,
      `research show ${record}`,
    ]);
    expect(writesTo(stdout)).toBe(project);
  });

  it("in a project that shares the main backlog chat writes to that one, its notes its own project's", async () => {
    const raw = JSON.parse(readFileSync(SAMPLE_CONFIG, "utf8"));
    const repo = join(root, "store.git");
    /** @param {string} name @param {object} more */
    const project = (name, more) => {
      const at = join(root, name);
      mkdirSync(join(at, ".loops", ".asks"), { recursive: true });
      const config = { ...raw, name, inbox: { repo, file: `${name}.md` }, ...more };
      writeFileSync(join(at, "risa.json"), JSON.stringify(config));
      return at;
    };
    const quay = project("quay", { tool: { ...raw.tool, self: true } });
    const cove = project("cove", { backlog: { ...raw.backlog, shared: true } });
    // Its questions and its mail are both on the hub, which sharing needs.
    writeFileSync(join(cove, ".loops", ".asks", ON_HUB), "{}");
    mkdirSync(mailboxDir(cove), { recursive: true });
    const moved = { v: 1, project: "cove", machine: "galley" };
    writeFileSync(join(mailboxDir(cove), MAIL_ON_HUB), JSON.stringify(moved));
    const machine = file("shared.json", JSON.stringify({ repos: [{ path: quay }, { path: cove }] }));
    const { status, stdout, stderr } = await lead(["tides"], {
      RISA_MAIN: cove,
      RISA_CONFIG: join(cove, "risa.json"),
      RISA_MACHINE_CONFIG: machine,
      RISA_HUB_URL: "postgres://fleet:secret@127.0.0.1:1/fleet",
    });
    expect(status, stderr).toBe(0);
    expect(writesTo(stdout)).toBe("quay");
    expect(stdout).toContain(leadNotes("cove", "tides").charter);
    expect(stdout).toContain('message cove --to coordinator "');
  });

  it("opens with a rotation's brief, and goes on from it", async () => {
    const text = "Fictional hand-over: the east pier's table is drawn.";
    const { status, stdout, stderr } = await lead(["tides", "--brief", file("lead-brief.md", `${text}\n`)]);
    expect(status, stderr).toBe(0);
    expect(stdout.indexOf(text)).toBeGreaterThan(-1);
    expect(stdout.indexOf(text)).toBeLessThan(stdout.indexOf("research show"));
  });

  it("refuses to be interactive or wear a persona, and a brief that isn't there", async () => {
    const tried = await Promise.all([
      lead(["tides", "--interactive"]),
      lead(["tides", "--persona", "Morrow"]),
      lead(["tides", "--brief", join(root, "nowhere.md")]),
      lead([]),
    ]);
    for (const { status, stdout } of tried) expect([status, stdout]).toEqual([1, ""]);
    expect(tried.map((r) => r.stderr)).toEqual([
      expect.stringContaining("takes only --brief"),
      expect.stringContaining("takes only --brief"),
      expect.stringContaining("can't read the brief"),
      expect.stringContaining("lead <area>"),
    ]);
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
  it("read the trunk and the program", async () => {
    expect((await ask("recover", [], { TRUNK: "other" })).text).toContain("other");
    expect((await ask("tidy", [], { RISA_AGENT_CLI: "codex" })).sections).toContain("no-agent-tool");
  });

  it("run the inbox's commands on the main checkout, a pnpm script through -C", async () => {
    expect((await ask("inbox")).text).toContain(`cd ${main} && risa backlog inbox add`);
    const raw = JSON.parse(readFileSync(SAMPLE_CONFIG, "utf8"));
    const pnpm = file(
      "pnpm.json",
      JSON.stringify({ ...raw, tool: { ...raw.tool, prd: "pnpm prd", backlog: "pnpm backlog" } }),
    );
    expect((await ask("inbox", [], { RISA_CONFIG: pnpm })).text).toContain(
      `pnpm -s -C ${main} backlog inbox add`,
    );
  });
});

describe("a guide task that is a skill now (RISA-5736)", () => {
  it.each(Object.keys(GUIDE_MOVED))(
    "--guide %s refuses, naming a doc and a section that exist",
    async (task) => {
      const said = await ask("backlog", ["--guide", task]).then(
        () => "",
        (e) => e.message,
      );
      const [, name, section] = /run `[^`]* doc ([a-z]+)`(?: .*_([^_]+)_)?$/.exec(said) ?? [];
      expect(SKILLS).toContain(name);
      if (!section) return;
      const text = readFileSync(new URL(`../plugin/skills/${name}/SKILL.md`, import.meta.url), "utf8");
      expect(sectionOf(text, section), said).toBeDefined();
    },
  );
});

describe("what a kind refuses", () => {
  const empty = () => file("empty.md", " \n\n");
  it.each([
    ["backlog", () => ["--bogus"], /takes only/],
    ["backlog", () => ["--brief"], /--brief <file>/],
    ["backlog", () => ["--brief", empty()], /is empty/],
    ["backlog", () => ["--brief", join(root, "nowhere.md")], /can't read the brief .*ENOENT/],
    ["backlog", () => ["--guide", "bogus"], /not bogus/],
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
    const raw = JSON.parse(readFileSync(SAMPLE_CONFIG, "utf8"));
    const gone = file("gone.json", JSON.stringify({ ...raw, inbox: { repo: join(root, "gone.git") } }));
    const err = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    await expect(
      ask("inbox", [], { RISA_CONFIG: gone, RISA_INBOX_STORE: join(root, "clones") }),
    ).rejects.toThrow(/couldn't list/);
    err.mockRestore();
    expect((await ask("recover", ["ignored"])).text).toBe((await ask("recover")).text);
  });
});
