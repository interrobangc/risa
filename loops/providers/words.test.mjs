// The words a session is opened with, read by its own program (claude/words.ts, codex/words.ts), and whether
// the Claude Code here is new enough (claude/version.ts). Nothing is started but a stand-in for `claude`.
import { chmodSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { testTempDir } from "../test-support/test-temp.mjs";
import { MIN_CLAUDE, claudeVersionOk } from "./claude/version.ts";
import { launchWords } from "./claude/words.ts";
import { adapterFor } from "./door.ts";

/** A launch of the words GIVEN. */
const launch = (/** @type {string[]} */ given) => {
  const { others, only, ...parts } = launchWords(given);
  return /** @type {any} */ ({
    name: "quay",
    launchId: "l1",
    cwd: "/",
    env: {},
    files: "/",
    ...parts,
    tools: { only },
    words: others,
  });
};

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
    const { args } = adapterFor(null).terminal(launch(["--effort", "high"]));
    expect(args[args.indexOf("--effort") + 1]).toBe("high");
  });

  it("goes on with a resume that names no conversation, and takes a remote control with no name, neither taking what follows", () => {
    const asks = launchWords(["--resume", "--model", "opus", "the work"]);
    expect(asks).toMatchObject({ conversation: { resume: "" }, others: [], prompt: "the work" });
    const { args } = adapterFor(null).terminal(launch(["--resume", "--model", "opus", "the work"]));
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
        copy: true,
        others: ["--session-id", "x1", "--fork-session"],
      });
    expect(launchWords(["--session-id", "x1"])).toMatchObject({ conversation: { id: "x1" }, others: [] });
  });

  it("takes an empty list of tools for none, a list to its end, and the last of any other flag given twice", () => {
    const none = launchWords(["--tools=", "the work"]);
    expect(none).toMatchObject({ only: [], prompt: "the work" });
    expect(adapterFor(null).terminal(launch(["--tools=", "the work"])).args).toContain("--tools=");
    expect(launchWords(["--tools", "Read,Bash", "--model", "opus", "the work"])).toMatchObject({
      only: ["Read", "Bash"],
      prompt: "the work",
    });
    // Its values run to the next flag, and each time it is given adds to them.
    expect(
      launchWords(["--tools", "Read", "Bash", "--model", "opus", "the work", "--tools=Edit"]),
    ).toMatchObject({
      only: ["Read", "Bash", "Edit"],
      model: "opus",
      others: [],
      prompt: "the work",
    });
    expect(launchWords(["--model", "haiku", "--model=opus"]).model).toBe("opus");
  });

  it("takes the one word after -- for the prompt, never a flag's value, and nothing else there", () => {
    expect(launchWords(["--effort", "high", "--", "the work"])).toMatchObject({
      others: ["--effort", "high"],
      prompt: "the work",
    });
    expect(() => launchWords(["--", "the work", "--effort"])).toThrow(/one prompt/);
  });

  it("refuses a flag with no value and agents that are no object", () => {
    expect(() => launchWords(["--model"])).toThrow(/--model needs a value/);
    expect(() => launchWords(["--agents", "[]"])).toThrow(/no JSON object/);
    expect(() => launchWords(["--agents", "{"])).toThrow(/no JSON/);
  });
});

describe("the words of a Codex session", () => {
  const { words } = adapterFor("codex");
  it("are a model and one prompt, any other refused by name", () => {
    expect(words(["--model", "gpt-test", "the work"])).toEqual({
      model: "gpt-test",
      prompt: "the work",
      others: [],
    });
    expect(words(["--model=gpt-test"])).toMatchObject({ model: "gpt-test", prompt: undefined });
    for (const [given, named] of [
      [["--name", "quay", "the work"], /--name/],
      [["-n", "quay"], /-n/],
      [["--agents", "{}"], /--agents/],
      [["the work", "more"], /more/],
      [["--model"], /--model needs a value/],
    ])
      expect(() => words(/** @type {string[]} */ (given)), String(given)).toThrow(
        /** @type {RegExp} */ (named),
      );
  });
});

describe("the program's version", () => {
  const [major, minor, patch] = /** @type {[number, number, number]} */ (MIN_CLAUDE.split(".").map(Number));
  const line = (/** @type {number[]} */ ...parts) => `${parts.join(".")} (Claude Code)`;
  const below = line(major, minor, patch - 1);

  it("passes the minimum Claude Code and later ones only", () => {
    for (const ok of [
      line(major, minor, patch),
      line(major, minor, patch + 1),
      line(major, minor + 1, 0),
      line(major + 1, 0, 0),
    ])
      expect(claudeVersionOk(ok), ok).toBe(true);
    for (const old of [below, line(major, minor - 1, patch + 1), "claude: command not found"])
      expect(claudeVersionOk(old), old).toBe(false);
  });

  it("is asked of the claude found, too old or failing said; a stand-in's never, and Codex's need only be there", () => {
    const bin = testTempDir("version-");
    const claude = (/** @type {string} */ body) => {
      writeFileSync(join(bin, "claude"), `#!/bin/sh\n${body}\n`);
      chmodSync(join(bin, "claude"), 0o755);
      return adapterFor(null).version({ PATH: `${bin}:/usr/bin:/bin` });
    };
    expect(claude(`echo "${line(major, minor, patch)}"`)).toEqual({});
    expect(claude(`echo "${below}"`).problem).toContain(MIN_CLAUDE);
    expect(claude("echo broken; exit 3").problem).toContain("broken");
    expect(adapterFor(null).version({ RISA_CLAUDE_BIN: "/x/stub" })).toMatchObject({
      skipped: expect.stringContaining("/x/stub"),
    });
    // Codex's need only run: a script whose interpreter is gone doesn't.
    expect(adapterFor("codex").version({ PATH: bin }).problem).toContain("isn't installed");
    writeFileSync(join(bin, "codex"), "#!/no/such/shell\n");
    chmodSync(join(bin, "codex"), 0o755);
    expect(adapterFor("codex").version({ PATH: bin }).problem).toBeTruthy();
    writeFileSync(join(bin, "codex"), "#!/bin/sh\nexit 3\n");
    expect(adapterFor("codex").version({ PATH: bin })).toEqual({});
  });
});
