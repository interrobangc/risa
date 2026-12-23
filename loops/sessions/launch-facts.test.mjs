// A session's launch gathered from its role, the machine and the project (launch-facts.ts), and the words
// it is opened with (launch-words.ts). Every config and folder is a temp one; nothing is started.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { skepticAgents } from "../asks/skeptic-agents.ts";
import { adapterFor } from "../providers/door.ts";
import { FIXTURE_CONFIG } from "../test-support/config-fixture.mjs";
import { childEnv } from "../test-support/test-env.mjs";
import { removeTemp, tempDir } from "../test-support/test-temp.mjs";
import { launchOf } from "./launch-facts.ts";
import { launchWords } from "./launch-words.ts";

/** @type {string} */ let root;
/** @type {Record<string, string | undefined>} */ let env;
beforeAll(() => {
  root = tempDir("launch-facts-");
  const machine = join(root, "machine.json");
  writeFileSync(
    machine,
    JSON.stringify({
      repos: [],
      accounts: [
        { name: "harbor", dir: "/acct/harbor" },
        { name: "lantern", dir: "/acct/lantern" },
      ],
    }),
  );
  writeFileSync(join(root, "quay.json"), JSON.stringify({ account: "lantern" }));
  const raw = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));
  const config = join(root, "risa.json");
  writeFileSync(
    config,
    JSON.stringify({ ...raw, roles: { ...raw.roles, planner: { session: { keep: ["skills"] } } } }),
  );
  env = childEnv({
    PATH: "/usr/bin:/bin",
    HOME: root,
    RISA_MACHINE_CONFIG: machine,
    RISA_ACCOUNT_STATE: join(root, "account.json"),
    RISA_CONFIG: config,
    RISA_SESSIONS_DIR: root,
    RISA_FLEET_NOTE: "kept",
    RISA_SESSION_NAME: "another",
    RISA_NO_HAND_OVER: "1",
  });
});
afterAll(() => removeTemp(root));

const gather = (/** @type {string} */ kind, over = {}) =>
  launchOf({
    name: kind,
    kind,
    background: false,
    words: launchWords(["the work"]),
    display: "shown",
    launchId: "l1",
    sessions: root,
    main: null,
    cwd: root,
    env: /** @type {any} */ (env),
    ...over,
  });
/** A terminal session of KIND's settings, as its program is given them. */
const settings = (/** @type {string} */ kind) => {
  const { args } = adapterFor(null).terminal(gather(kind));
  return JSON.parse(args[args.indexOf("--settings") + 1] ?? "{}");
};
const commands = (/** @type {any} */ s, /** @type {string} */ event) =>
  (s.hooks[event] ?? []).flatMap((/** @type {any} */ m) => m.hooks.map((h) => h.command));

describe("a session's launch", () => {
  it("drops what its role does, less what the project's config keeps", () => {
    for (const kind of ["prd", "plan", "slice", "side", "backlog", "inbox", "tender"]) {
      expect(gather(kind).drops, kind).toContain("connectors");
      expect(gather(kind).drops?.includes("skills"), kind).toBe(kind !== "plan");
    }
    expect(gather("hotfix").drops).toEqual([]);
  });

  it("runs the context hook where its role has settings, else the recorder; a background slice its own", () => {
    const hook = (/** @type {any} */ l) => l.env.RISA_CONTEXT_HOOK.split("/").at(-1);
    expect(hook(gather("prd"))).toBe("context.ts");
    expect(hook(gather("hotfix"))).toBe("inbox-record.ts");
    expect(hook(gather("hotfix", { background: true }))).toBe("context.ts");
    expect(hook(gather("slice", { background: true }))).toBe("slice-context.ts");
  });

  it("a side agent in a terminal has the context hook beside its job result writer, and no permissions", () => {
    const s = settings("side");
    for (const event of ["PreToolUse", "PostToolUse", "Stop"])
      expect(
        commands(s, event).some((/** @type {string} */ c) => c.includes("RISA_CONTEXT_HOOK")),
        event,
      ).toBe(true);
    expect(commands(s, "Stop").at(-1)).toContain('agent-job-result.ts" stop-hook');
    expect(s).not.toHaveProperty("permissions");
  });

  it("a slice's hand-off writer goes with it in the background alone; a prd has none", () => {
    expect(gather("slice", { background: true }).hooks?.stop).toEqual([
      expect.stringMatching(/^node ".*\/slice-handoff\.ts" .*\|\| true$/),
    ]);
    expect(gather("slice").hooks?.stop).toEqual([]);
    expect(gather("prd", { background: true }).hooks?.stop).toEqual([]);
  });

  it("keeps Risa's own variables for the background's service, its pid emptied, none of the session that started it", () => {
    const { kept, env: own } = gather("plan", { background: true });
    expect(kept).toMatchObject({
      PATH: "/usr/bin:/bin",
      RISA_FLEET_NOTE: "kept",
      RISA_SESSION_NAME: "plan",
      RISA_SESSION_ID: "l1",
      RISA_SESSIONS_DIR: root,
      RISA_SESSION_PID: "",
    });
    expect(kept).not.toHaveProperty("HOME");
    expect(own).not.toHaveProperty("RISA_NO_HAND_OVER");
  });

  it("opens on its record's account, else the current one", () => {
    expect(gather("prd", { name: "quay" }).account?.dir).toBe("/acct/lantern");
    expect(gather("prd").account?.dir).toBe("/acct/harbor");
  });

  it("one of the machine's errands gets no skills, agents, tools or trust of a session's", () => {
    expect(gather("helper", { background: true })).toMatchObject({
      agents: undefined,
      plugin: undefined,
      tools: { allowed: undefined },
      trusted: false,
    });
    expect(gather("plan", { background: true })).toMatchObject({ agents: skepticAgents(), trusted: true });
  });
});

describe("the words a session is opened with", () => {
  it("reads each flag in either form and the prompt last, the rest kept in order", () => {
    expect(
      launchWords(["--effort", "high", "--model=opus", "--remote-control", "quay", "-n", "Quay", "the work"]),
    ).toMatchObject({
      model: "opus",
      remote: "quay",
      name: "Quay",
      others: ["--effort", "high"],
      prompt: "the work",
    });
    expect(launchWords(["-c", "go on"])).toMatchObject({ conversation: { last: true }, prompt: "go on" });
    expect(launchWords(["--resume", "abc"]).conversation).toEqual({ resume: "abc" });
    expect(launchWords(["--continue", "--fork-session"])).toMatchObject({
      others: ["--fork-session"],
      prompt: undefined,
    });
  });

  it("keeps a flag it doesn't know beside what may be its value, and the prompt apart where nothing may take it", () => {
    const model = ["--model", "opus"];
    /** @type {[string[], string[], string | undefined][]} */
    const cases = [
      [["--effort", "high"], ["--effort", "high"], undefined],
      [["--effort", "high", ...model], ["--effort", "high"], undefined],
      [[...model, "--effort", "high", "the work"], ["--effort", "high", "the work"], undefined],
      [["the work", ...model], [], "the work"],
      [["the work", "--add-dir", "/quay"], ["--add-dir", "/quay"], "the work"],
      [
        ["--add-dir", "/quay", ...model, "the work", "--effort", "high"],
        ["--add-dir", "/quay", "--effort", "high"],
        "the work",
      ],
    ];
    for (const [given, others, prompt] of cases) {
      const got = launchWords(given);
      expect([got.others, got.prompt], given.join(" ")).toEqual([others, prompt]);
    }
    const { args } = adapterFor(null).terminal(gather("prd", { words: launchWords(["--effort", "high"]) }));
    expect(args[args.indexOf("--effort") + 1]).toBe("high");
  });

  it("goes on with a resume that names no conversation, and takes a remote control with no name, neither taking what follows", () => {
    const asks = launchWords(["--resume", "--model", "opus", "the work"]);
    expect(asks).toMatchObject({ conversation: { resume: "" }, others: [], prompt: "the work" });
    const { args } = adapterFor(null).terminal(gather("prd", { words: asks }));
    expect(args[args.indexOf("--resume") + 1]).toMatch(/^--/);
    expect(args).toContain("the work");
    expect(launchWords(["-r", "--fork-session"])).toMatchObject({
      conversation: { resume: "" },
      others: ["--fork-session"],
    });
    expect(launchWords(["--remote-control"])).toMatchObject({
      others: ["--remote-control"],
      remote: undefined,
    });
    expect(launchWords(["--remote-control", "--model", "opus"])).toMatchObject({
      others: ["--remote-control"],
      model: "opus",
      prompt: undefined,
    });
  });

  it("keeps the id given for a copy of the conversation gone on with", () => {
    for (const [flag, conversation] of /** @type {const} */ ([
      ["--continue", { last: true }],
      ["--resume", { resume: "" }],
      ["--resume=abc", { resume: "abc" }],
    ]))
      expect(launchWords([flag, "--session-id", "x1", "--fork-session"]), flag).toMatchObject({
        conversation,
        id: "x1",
        others: ["--session-id", "x1", "--fork-session"],
      });
    expect(launchWords(["--session-id", "x1"])).toMatchObject({ conversation: { id: "x1" }, others: [] });
  });

  it("takes an empty list of tools for none, leaves one of several words as given, and the last of a flag given twice", () => {
    const none = launchWords(["--tools=", "the work"]);
    expect(none).toMatchObject({ only: [], prompt: "the work" });
    expect(adapterFor(null).terminal(gather("prd", { words: none })).args).toContain("--tools=");
    expect(launchWords(["--tools", "Read,Bash", "--model", "opus", "the work"])).toMatchObject({
      only: ["Read", "Bash"],
      prompt: "the work",
    });
    expect(launchWords(["--tools", "Read", "Bash", "--model", "opus"])).toMatchObject({
      only: undefined,
      others: ["--tools", "Read", "Bash"],
      prompt: undefined,
    });
    expect(launchWords(["--model", "haiku", "--model=opus"]).model).toBe("opus");
  });

  it("refuses a flag with no value and agents that are no object", () => {
    expect(() => launchWords(["--model"])).toThrow(/--model needs a value/);
    expect(() => launchWords(["--agents", "[]"])).toThrow(/no JSON object/);
    expect(() => launchWords(["--agents", "{"])).toThrow(/no JSON/);
  });
});
