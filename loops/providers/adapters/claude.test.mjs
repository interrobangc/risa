// The Claude adapter, through the door, against a stub claude (RISA_CLAUDE_BIN) that logs each call
// with the config folder it ran under. The row's pid is a real sleeping process of the test's, so
// `ps` has a start.
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { adapterFor } from "../door.ts";
import { parseBg, recordFields, rowFor } from "./claude.ts";
import { standIn } from "../../test-support/stand-in.ts";
import { BASE, scaledWait } from "../../test-support/test-limits.mjs";
import { removeTemp, tempDir } from "../../test-support/test-temp.mjs";

vi.setConfig({ hookTimeout: scaledWait(BASE.hookTimeout) });

// The id the stub's fresh `--bg` picks (fictional).
const CHOSEN = "d4c3b2a1-5e6f-4a7b-8c9d-0e1f2a3b4c5d";

// The stub claude: one row file a config folder; STUB_AGENTS=fail fails `agents --json`.
const STUB = `#!/usr/bin/env node
const fs = require("fs"), path = require("path");
const S = process.env.STUB_STATE, a = process.argv.slice(2), dir = process.env.CLAUDE_CONFIG_DIR ?? "";
fs.appendFileSync(path.join(S, "calls"), JSON.stringify({ args: a, configDir: dir || null }) + "\\n");
const rowFile = path.join(S, "row-" + Buffer.from(dir).toString("hex") + ".json");
const v = (f) => { const i = a.indexOf(f); return i < 0 ? undefined : a[i + 1]; };
if (a[0] === "--bg") {
  const sid = v("--resume") ?? "${CHOSEN}", id = sid.slice(0, 8);
  console.log("backgrounded · " + id + " · " + (v("--name") ?? "woken"));
  fs.writeFileSync(rowFile, JSON.stringify({ pid: Number(process.env.STUB_PID), id, kind: "background",
    sessionId: sid, name: v("--name"), status: "idle", waitingFor: "input" }));
} else if (a[0] === "agents") {
  if (process.env.STUB_AGENTS === "fail") { console.error("daemon unreachable"); process.exit(1); }
  console.log(JSON.stringify(fs.existsSync(rowFile) ? [JSON.parse(fs.readFileSync(rowFile, "utf8"))] : []));
} else if (a[0] === "stop") {
  fs.rmSync(rowFile, { force: true });
  console.log("stopped " + a[1]);
}
`;

let root, state, stub, sleeperPid;
let n = 0;

/** A fresh config folder, so no kept read of another test's serves this one. */
const configDir = () => {
  const dir = join(root, `config-${++n}`);
  mkdirSync(dir, { recursive: true });
  return dir;
};
const calls = () =>
  existsSync(join(state, "calls"))
    ? readFileSync(join(state, "calls"), "utf8")
        .split("\n")
        .filter(Boolean)
        .map((l) => JSON.parse(l))
    : [];
const launchEnv = (dir) => ({ ...process.env, CLAUDE_CONFIG_DIR: dir });
const launchSpec = (dir) => ({
  name: "plan-T",
  display: "plan-T (project)",
  launchId: "11111111-2222-4333-8444-555555555555",
  cwd: root,
  files: root,
  built: { settingsFile: join(root, "plan-T.settings.json"), args: ["--model", "opus", "a prompt"] },
  env: launchEnv(dir),
});

beforeAll(() => {
  root = realpathSync(tempDir("runner-test-"));
  state = join(root, "state");
  mkdirSync(state);
  stub = join(root, "claude-stub");
  writeFileSync(stub, STUB);
  chmodSync(stub, 0o755);
  sleeperPid = standIn().pid;
});

afterAll(() => {
  removeTemp(root);
});

beforeEach(() => {
  writeFileSync(join(state, "calls"), "");
  vi.stubEnv("RISA_CLAUDE_BIN", stub);
  vi.stubEnv("STUB_STATE", state);
  vi.stubEnv("STUB_PID", String(sleeperPid));
  vi.stubEnv("STUB_AGENTS", "");
  vi.stubEnv("RISA_HEADLESS_WAIT", "5");
  return () => vi.unstubAllEnvs();
});

const claude = adapterFor("claude");

describe("the Claude adapter", () => {
  it("launches with --bg --name under the launch's config folder and returns the daemon row's ids", () => {
    const dir = configDir();
    const fields = claude.launch(launchSpec(dir));
    expect(fields).toMatchObject({
      pid: sleeperPid,
      sessionId: CHOSEN,
      bgId: CHOSEN.slice(0, 8),
      configDir: dir,
    });
    const bg = calls().find((c) => c.args[0] === "--bg");
    expect(bg.configDir).toBe(dir);
    expect(bg.args.slice(0, 3)).toEqual(["--bg", "--name", "plan-T (project)"]);
    expect(bg.args).toContain(join(root, "plan-T.settings.json"));
    expect(bg.args.slice(-3)).toEqual(["--model", "opus", "a prompt"]);
  });

  it("resumes with --bg --resume <sessionId> and the prompt alone, under the record's config folder", () => {
    const dir = configDir();
    const sessionId = "abcdef01-2345-4678-9abc-def012345678";
    const fields = claude.resume({ sessionId, configDir: dir }, "wake up", "plan-T");
    expect(calls().find((c) => c.args[0] === "--bg")).toEqual({
      args: ["--bg", "--resume", sessionId, "wake up"],
      configDir: dir,
    });
    expect(fields).toMatchObject({ pid: sleeperPid, sessionId, bgId: sessionId.slice(0, 8) });
  });

  it("stops with stop <bgId> under the record's config folder", () => {
    const dir = configDir();
    expect(claude.stop({ bgId: "d4c3b2a1", configDir: dir })).toEqual({ ok: true, said: "" });
    expect(calls()).toEqual([{ args: ["stop", "d4c3b2a1"], configDir: dir }]);
  });

  it("answers live with the row's pid and status, gone with no row, unknown when the call fails", () => {
    const dir = configDir();
    const { bgId, sessionId } = claude.launch(launchSpec(dir));
    expect(claude.state({ bgId, sessionId, configDir: dir }, { since: Date.now() })).toEqual({
      state: "live",
      pid: sleeperPid,
      status: "idle",
      waitingFor: "input",
    });
    claude.stop({ bgId, configDir: dir });
    expect(claude.state({ bgId, sessionId, configDir: dir }, { since: Date.now() })).toEqual({
      state: "gone",
    });
    vi.stubEnv("STUB_AGENTS", "fail");
    const failed = claude.state({ bgId, configDir: configDir() });
    expect(failed.state).toBe("unknown");
    expect(failed.cause).toMatch(/daemon unreachable/);
  });

  it("reads agents --json once per config folder per pass", () => {
    const [a, b] = [configDir(), configDir()];
    const pass = Date.now();
    for (const dir of [a, a, b, a, b]) claude.state({ bgId: "d4c3b2a1", configDir: dir }, { pass });
    claude.rows(a, { pass });
    const reads = calls().filter((c) => c.args[0] === "agents");
    expect(reads.map((c) => c.configDir).sort()).toEqual([a, b].sort());
  });

  it("keeps a filtered read apart from an unfiltered one of the same config folder (RISA-4090)", () => {
    const dir = configDir();
    const { bgId, sessionId } = claude.launch(launchSpec(dir));
    const pass = Date.now();
    // The gone-pid filter's stand-in: every row's pid reads gone.
    const goneFilter = (rows) => rows.map((r) => ({ ...r, pid: undefined }));
    expect(claude.rows(dir, { pass })[0].pid).toBe(sleeperPid);
    expect(claude.rows(dir, { pass, filter: goneFilter })[0].pid).toBeUndefined();
    expect(claude.state({ bgId, sessionId, configDir: dir }, { pass, filter: goneFilter })).toEqual({
      state: "gone",
    });
  });

  it("gives the attach line under the record's config folder", () => {
    const dir = configDir();
    expect(claude.attachLine({ bgId: "d4c3b2a1", configDir: dir })).toBe(
      `CLAUDE_CONFIG_DIR=${dir} ${stub} attach d4c3b2a1`,
    );
  });
});

const SESSION_ID = "cefb5bdd-937a-4c2e-9b1d-5f0a7e3c2d18";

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
