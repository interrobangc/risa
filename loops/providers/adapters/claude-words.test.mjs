// What the Claude adapter makes and reads with no claude to ask: a start's words, a one-off run's line, and
// the fields of a background start's output and its daemon row.
import { describe, expect, it } from "vitest";
import { adapterFor } from "../door.ts";
import { parseBg, recordFields, rowFor } from "./claude.ts";

const claude = adapterFor("claude");

const SESSION_ID = "cefb5bdd-937a-4c2e-9b1d-5f0a7e3c2d18";

describe("the words that ask for a start", () => {
  const all = { model: "opus", permissionMode: "auto", only: ["Bash", "Read"], remote: "prd-t" };

  it("are the model, the permission mode, the tools and the remote name, in that order, each only when given", () => {
    const words = "--model opus --permission-mode auto --tools Bash,Read --remote-control prd-t".split(" ");
    expect(claude.startWords(all)).toEqual(words);
    expect(claude.startWords({ model: "opus", remote: "backlog - tides" })).toEqual([
      "--model",
      "opus",
      "--remote-control",
      "backlog - tides",
    ]);
    expect(claude.startWords({ model: undefined, only: null, remote: "" })).toEqual([]);
  });

  it("read back as what was asked, the prompt after them", () => {
    expect(claude.words([...claude.startWords(all), "the prompt"])).toMatchObject({
      ...all,
      prompt: "the prompt",
      others: [],
    });
  });

  it("give the remote name on a process's line, to the line's end, in both spellings", () => {
    expect(claude.remoteName("claude --model opus --remote-control backlog - tides You are\nhere")).toBe(
      "backlog - tides You are\nhere",
    );
    expect(claude.remoteName("claude --remote-control=inbox")).toBe("inbox");
    expect(claude.remoteName("claude --model opus")).toBeNull();
    expect(claude.remoteName("claude say `--remote-control x`")).toBeNull();
  });
});

describe("parseBg", () => {
  it("reads the spike's line, and returns null on others", () => {
    const out = [
      "Starting background service…",
      "backgrounded · cefb5bdd · conversation recall check",
      "  claude agents   list",
      "  claude attach cefb5bdd",
    ].join("\n");
    expect(parseBg(out)).toBe("cefb5bdd");
    expect(parseBg("backgrounded · a027ba87 · spike-two\n")).toBe("a027ba87");
    expect(parseBg("stopped cefb5bdd")).toBeNull();
    expect(
      parseBg("Workspace not trusted. Run `claude` in /x once and accept the trust prompt, then retry."),
    ).toBeNull();
    expect(parseBg("")).toBeNull();
  });
});

describe("rowFor", () => {
  const bg = {
    pid: 501,
    id: "cefb5bdd",
    sessionId: SESSION_ID,
    name: "plan-T (project)",
    kind: "background",
  };
  const other = {
    pid: 502,
    id: "a027ba87",
    sessionId: "a027ba87-0000-4000-8000-000000000000",
    name: "x",
    kind: "background",
  };
  const interactive = {
    pid: 503,
    sessionId: "0f0e0d0c-0000-4000-8000-000000000000",
    name: "x",
    kind: "interactive",
  };

  it("prefers the background id, then the session id, then the name; ignores interactive rows", () => {
    expect(rowFor([other, bg], { bgId: "cefb5bdd", sessionId: other.sessionId, name: "x" })).toBe(bg);
    expect(rowFor([interactive, other, bg], { sessionId: SESSION_ID, name: "x" })).toBe(bg);
    expect(rowFor([interactive, other], { sessionId: SESSION_ID, name: "x" })).toBe(other);
    // An older session of the name, while the new one has no row yet (RISA-5727).
    expect(rowFor([{ ...other, id: "0a1b2c3d" }], { bgId: "cefb5bdd", name: "x" })).toBeNull();
    expect(rowFor([interactive], { sessionId: interactive.sessionId, name: "x" })).toBeNull();
    expect(rowFor([bg], { sessionId: "nope" })).toBeNull();
    expect(rowFor(null, { sessionId: SESSION_ID })).toBeNull();
  });
});

describe("recordFields", () => {
  it("takes the row's pid, ids and the ps start", () => {
    const row = {
      pid: 501,
      id: "cefb5bdd",
      sessionId: SESSION_ID,
      kind: "background",
      startedAt: 1_800_000_059_000,
    };
    expect(recordFields(row, 1_800_000_000_000, "/acct/project")).toEqual({
      pid: 501,
      started: new Date(1_800_000_000_000).toISOString(),
      sessionId: SESSION_ID,
      bgId: "cefb5bdd",
      configDir: "/acct/project",
    });
  });
});

describe("a one-off run", () => {
  const run = (/** @type {Record<string, unknown>} */ extra) =>
    claude.oneShot({
      prompt: "Do it.",
      cwd: "/work",
      turnLine: "",
      sandbox: "read-only",
      lastMessage: "/last",
      permissionMode: "acceptEdits",
      hook: "/hook.ts",
      hookLink: "/link.sh",
      env: { HOME: "/home/test" },
      ...extra,
    });

  it("is claude -p with the model and the permission mode, as an agent only when one is named", () => {
    const argv = run({ model: "opus" });
    expect(argv.slice(0, 2)).toEqual(["claude", "-p"]);
    expect(argv[argv.indexOf("--model") + 1]).toBe("opus");
    expect(argv[argv.indexOf("--permission-mode") + 1]).toBe("acceptEdits");
    expect(argv.at(-1)).toBe("Do it.");
    expect(argv).not.toContain("--agents");
    const as = run({ agents: { reader: { tools: ["Read"] } }, agent: "reader" });
    expect(as[as.indexOf("--agent") + 1]).toBe("reader");
    expect(JSON.parse(String(as[as.indexOf("--agents") + 1]))).toEqual({ reader: { tools: ["Read"] } });
  });

  it("starts the claude RISA_CLAUDE_BIN names, as every other launch does", () => {
    expect(run({ env: { RISA_CLAUDE_BIN: "/stub/claude" } })[0]).toBe("/stub/claude");
  });
});
