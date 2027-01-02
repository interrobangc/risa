// Which project session.sh finds (RISA-1038): a session opened outside any
// repository (the inbox, in its own directory) takes its project from RISA_MAIN,
// which `risa inbox` passes; inside a repo it goes by the current directory as
// before. Against two throwaway repos, a tool's (these scripts copied in) and a
// project's (the later cases start in the project with no RISA_MAIN), both listed in a throwaway machine config, and a stub claude that
// writes down the config folder it was given.
import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { FIXTURE_CONFIG } from "../test-support/config-fixture.mjs";
import { personaFor } from "../roles/persona.ts";
import { MIN_CLAUDE } from "../providers/claude/version.ts";
import { processOf } from "../shared/processes.ts";
import { promptMark } from "./prompt-mark.ts";
import { writeRecord } from "./record.ts";
import { BASE, scaledWait } from "../test-support/test-limits.mjs";
import { useCompileCache } from "../test-support/compile-cache.ts";
import { SESSION_SH, copyLoops } from "../test-support/test-loops-files.mjs";
import { runGroup, tempDir } from "../test-support/test-temp.mjs";
import { lineWith } from "../test-support/line-with.ts";

vi.setConfig({ hookTimeout: scaledWait(BASE.hookTimeout) });

// Every start shares one compile cache, but where a case is about the cache a session gets.
const compileCache = useCompileCache();

const STUB = `#!/usr/bin/env bash
printf '%s\\n' "\${CLAUDE_CONFIG_DIR-unset}" > "$STUB_STATE/config-dir"
printf '%s\\n' "$@" > "$STUB_STATE/args"
env > "$STUB_STATE/env"
`;

let root, tool, project, outside, state, env;

/** A throwaway repo at DIR with the fixture project's config, named NAME. */
function repo(dir, name) {
  mkdirSync(dir, { recursive: true });
  execFileSync("git", ["init", "-q", "-b", "dev", dir]);
  const config = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));
  writeFileSync(join(dir, "risa.json"), JSON.stringify({ ...config, name }, null, 2));
  for (const f of ["tiers.json", "check-plan-rules.json", "brake-list.txt", "quarantine.txt"])
    if (existsSync(join(FIXTURE_CONFIG, "..", f))) copyFileSync(join(FIXTURE_CONFIG, "..", f), join(dir, f));
}

const record = (main) => JSON.parse(readFileSync(join(main, ".loops/.sessions/inbox.json"), "utf8"));
const session = (cwd, extra = {}) =>
  spawnSync("bash", [join(tool, "loops/sessions/session.sh"), "inbox", "--", "a prompt"], {
    cwd,
    encoding: "utf8",
    env: { ...env, ...extra },
  });

/** The environment the stub claude was given. */
const stubEnv = () =>
  Object.fromEntries(
    readFileSync(join(state, "env"), "utf8")
      .split("\n")
      .map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]),
  );
/**
 * The stub claude, started last as NAME with the prompt "a prompt", got Risa's skills from this release, and may run
 * `risa doc` alone without a prompt, a backlog session Risa's and read-only git's commands (RISA-4683).
 */
const expectSkills = (/** @type {string} */ name) => {
  const given = readFileSync(join(state, "args"), "utf8").split("\n");
  expect(given[given.indexOf("--plugin-dir") + 1], name).toBe(join(tool, "loops/plugin"));
  const flags = given.filter((a) => a.startsWith("--allowedTools="));
  expect(flags, name).toHaveLength(1);
  // The prompt is still claude's own argument, not swallowed by the list.
  expect(given, name).toContain("a prompt");
  if (!name.startsWith("backlog")) expect(flags, name).toEqual(["--allowedTools=Bash(risa doc *)"]);
  else
    expect(flags[0]?.split("=").slice(1).join("=").split(",")).toEqual(
      expect.arrayContaining(["Bash(risa *)", "Bash(git status *)", "Bash(git log *)"]),
    );
};

beforeAll(() => {
  root = realpathSync(tempDir("session-test-"));
  tool = join(root, "tool");
  project = join(root, "project");
  outside = join(root, "inbox");
  state = join(root, "state");
  repo(tool, "tool");
  repo(project, "project");
  mkdirSync(join(tool, "loops"));
  copyLoops(tool, SESSION_SH);
  mkdirSync(outside);
  const stub = join(root, "claude-stub");
  writeFileSync(stub, STUB);
  chmodSync(stub, 0o755);
  const machine = join(root, "machine.json");
  writeFileSync(
    machine,
    JSON.stringify({
      repos: [
        { path: tool, claudeConfigDir: "/acct/tool" },
        { path: project, claudeConfigDir: "/acct/project" },
      ],
    }),
  );
  env = {
    ...process.env,
    ...compileCache(root),
    RISA_MACHINE_CONFIG: machine,
    RISA_CLAUDE_BIN: stub,
    STUB_STATE: state,
  };
  // The config each repo's own: found by find_repo, never the tests' pin.
  delete env.RISA_CONFIG;
  delete env.RISA_CONFIG_FOUND;
  delete env.RISA_MAIN;
  delete env.RISA_SESSIONS_DIR;
  delete env.CLAUDE_CONFIG_DIR;
}, scaledWait(60_000));
afterAll(() => rmSync(root, { recursive: true, force: true }));
beforeEach(() => {
  rmSync(state, { recursive: true, force: true });
  mkdirSync(state);
  for (const r of [tool, project]) rmSync(join(r, ".loops"), { recursive: true, force: true });
});

describe("session.sh's project", () => {
  it("outside any repo, takes RISA_MAIN's: its claude config folder and its sessions; an inbox gets this release's skills folder, and the allow rule for `risa doc` alone", () => {
    const r = session(outside, { RISA_MAIN: project });
    expect(r.stderr).toBe("");
    expect(r.status).toBe(0);
    expect(readFileSync(join(state, "config-dir"), "utf8").trim()).toBe("/acct/project");
    expect(record(project)).toMatchObject({ kind: "inbox", dir: outside, exit: 0 });
    expectSkills("inbox");
    expect(existsSync(join(tool, ".loops/.sessions/inbox.json"))).toBe(false);
  });

  it("inside a repo, the current directory wins over an inherited RISA_MAIN; by a relative path with CDPATH set, it finds its own folder, not CDPATH's match, and gets past sourcing lib.sh (RISA-1052)", () => {
    // A decoy folder that also holds a loops/sessions/: CDPATH's match for `cd loops/sessions/..`.
    const decoy = join(root, "decoy");
    mkdirSync(join(decoy, "loops", "sessions"), { recursive: true });
    const r = spawnSync("bash", ["loops/sessions/session.sh", "inbox", "--", "a prompt"], {
      cwd: tool,
      encoding: "utf8",
      env: { ...env, RISA_MAIN: project, CDPATH: decoy },
    });
    expect(r.stderr).toBe("");
    expect(r.status).toBe(0);
    expect(readFileSync(join(state, "config-dir"), "utf8").trim()).toBe("/acct/tool");
    expect(record(tool)).toMatchObject({ kind: "inbox", dir: tool, exit: 0 });
    expect(existsSync(join(project, ".loops/.sessions/inbox.json"))).toBe(false);
  });

  // The machine config's permission mode too (RISA-1391); auto when it names none is the node starts' case.
  it("goes on with the account its record names, not the current one; one with none gets the current one; it gets the config's sessions.permissionMode, and keeps one the args give, as it keeps their agent definitions, never doubled (RISA-2324)", () => {
    const machine = join(root, "machine-accounts.json");
    writeFileSync(
      machine,
      JSON.stringify({
        repos: [{ path: project }],
        sessions: { permissionMode: "acceptEdits" },
        accounts: [
          { name: "harbor", dir: "/acct/harbor" },
          { name: "lantern", dir: "/acct/lantern" },
        ],
      }),
    );
    const extra = { RISA_MACHINE_CONFIG: machine, RISA_ACCOUNT_STATE: join(root, "no-account.json") };
    const folder = () => readFileSync(join(state, "config-dir"), "utf8").trim();
    const start = (/** @type {string[]} */ ...given) =>
      spawnSync("bash", [join(tool, "loops/sessions/session.sh"), "inbox", "--", ...given, "a prompt"], {
        cwd: project,
        encoding: "utf8",
        env: { ...env, ...extra },
      });
    /** The modes claude was given. */
    const modes = () => {
      const args = readFileSync(join(state, "args"), "utf8").split("\n");
      return args.filter((_, i) => args[i - 1] === "--permission-mode");
    };
    const agents = '{"mine":{}}';
    /** claude got the caller's agents alone, however they were spelled. */
    const expectAgents = () => {
      const args = readFileSync(join(state, "args"), "utf8").trimEnd().split("\n");
      expect(args.slice(-3)).toEqual(["a prompt", "--agents", agents]);
      expect(args.filter((a) => a.startsWith("--agents"))).toHaveLength(1);
    };
    expect(start("--agents", agents).status).toBe(0);
    expect([folder(), modes()]).toEqual(["/acct/harbor", ["acceptEdits"]]);
    expectAgents();
    writeRecord(join(project, ".loops/.sessions"), "inbox", { kind: "inbox", account: "lantern" });
    expect(start("--permission-mode", "plan", `--agents=${agents}`).status).toBe(0);
    expect([folder(), modes()]).toEqual(["/acct/lantern", ["plan"]]);
    expectAgents();
  });

  it("outside any repo without RISA_MAIN, falls back to the tool's own checkout", () => {
    expect(session(outside).status).toBe(0);
    expect(readFileSync(join(state, "config-dir"), "utf8").trim()).toBe("/acct/tool");
    expect(record(tool)).toMatchObject({ kind: "inbox", dir: outside, openedWith: promptMark("a prompt") });
  });
});

describe("session.sh's first record (RISA-1064)", () => {
  // One on its hash keeps no persona: the node starts' case.
  it("a user-started hotfix carries the persona its display name wears when stepped off its hash", () => {
    const name = "hotfix-harbor-docks";
    const hashed = /** @type {{ name: string }} */ (personaFor("hotfix", name)).name;
    // The tool repo's live session of the same name holds the hashed officer.
    const self = processOf(process.pid);
    const started = new Date(self?.startedMs ?? Date.now()).toISOString();
    writeRecord(join(tool, ".loops/.sessions"), name, {
      ...{ kind: "hotfix", by: "user" },
      ...{ pid: process.pid, started },
    });
    // Its own, as hotfix-arm.ts leaves it before the start.
    writeRecord(join(project, ".loops/.sessions"), name, { kind: "hotfix", by: "user" });
    const run = (/** @type {string} */ n) =>
      spawnSync(
        "bash",
        [join(tool, "loops/sessions/session.sh"), n, "--", "--remote-control", n, "a prompt"],
        {
          cwd: project,
          encoding: "utf8",
          env,
        },
      );
    const r = run(name);
    expect(r.stderr).toBe("");
    expect(r.status).toBe(0);
    const rec = JSON.parse(readFileSync(join(project, ".loops/.sessions", `${name}.json`), "utf8"));
    expect(rec.persona).toBeTruthy();
    expect(rec.persona).not.toBe(hashed);
    expect(readFileSync(join(state, "args"), "utf8")).toContain(`Lcdr ${rec.persona} · ${name} (project)`);
  });
});

describe("session.sh and the last session's conversation id (RISA-1186) and hand-off (RISA-1635)", () => {
  const sessions = () => join(project, ".loops/.sessions");
  const run = (/** @type {string} */ name, /** @type {string[]} */ args) =>
    runGroup("bash", [join(tool, "loops/sessions/session.sh"), name, "--", ...args], {
      cwd: project,
      encoding: "utf8",
      env,
    });
  const rec = (/** @type {string} */ name) =>
    JSON.parse(readFileSync(join(sessions(), `${name}.json`), "utf8"));
  const handed = ["/r/.loops/quay-3", "slice/quay/4"];

  // A fresh start's: a new id, recorded, in the node starts' case; the hand-off cleared in the next one.
  it("--continue keeps a hotfix's id, --resume <id> records that one, and both keep handedOff", () => {
    const args = () => readFileSync(join(state, "args"), "utf8").split("\n");
    const id = "7d1b0c5e-3f2a-4c8d-9e6b-5a4f3e2d1c0b";
    const other = "2c9f1e7a-4b3d-4e6f-8a1c-9d0b7e5f3a21";
    writeRecord(sessions(), "hotfix-trim", { kind: "hotfix", session: id, handedOff: handed });
    for (const [given, session] of [
      [["--model", "opus", "--continue"], id],
      [["--resume", other], other],
    ]) {
      expect(run("hotfix-trim", given).status).toBe(0);
      expect(args()).not.toContain("--session-id");
      expect(rec("hotfix-trim")).toMatchObject({ session, handedOff: handed });
    }
  });

  it("a fresh tab start over a former headless record clears handedOff, drops its headless fields and records its own pid (RISA-3745), and the mark its row has, a later one clearing a mark taken off (RISA-4686)", () => {
    const config = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));
    const backlog = join(project, config.paths.backlog);
    mkdirSync(join(backlog, ".."), { recursive: true });
    const start = (/** @type {string} */ flags) => {
      writeFileSync(
        backlog,
        `# Backlog\n\n${config.backlog?.registryHeading ?? "## PRDs"}\n\n| PRD | Flags | After | Hot files | Doc and notes |\n| --- | --- | --- | --- | --- |\n| \`quay\` | ${flags} | — | — | — |\n\n## Items\n`,
      );
      expect(run("prd-quay", ["a prompt"]).status).toBe(0);
      return rec("prd-quay");
    };
    const old = {
      kind: "prd",
      handedOff: handed,
      pid: 9_999_999,
      headless: "true",
      sessionId: "2c9f1e7a-4b3d-4e6f-8a1c-9d0b7e5f3a21",
      bgId: "bg-fixture",
      launchId: "launch-fixture",
      configDir: "/acct/former",
      settingsFile: "/acct/former/settings.json",
    };
    writeRecord(sessions(), "prd-quay", old);
    const r = start("builder");
    for (const key of ["handedOff", "headless", "sessionId", "bgId", "launchId", "configDir", "settingsFile"])
      expect(r).not.toHaveProperty(key);
    expect(r.pid).toEqual(expect.any(Number));
    expect(r.pid).not.toBe(old.pid);
    expect(r.builder).toBe(true);
    // A Claude session of another kind than the backlog's: Risa's skills, and `risa doc` alone allowed.
    expectSkills("prd-quay");
    expect(start("—").builder).toBeUndefined();
    rmSync(backlog);
  });
});

describe("session.sh started from inside a Claude Code session (RISA-1187)", () => {
  it("starts claude without the parent's session identity, keeping the account and Risa's own", () => {
    const parent = {
      CLAUDECODE: "1",
      CLAUDE_CODE_CHILD_SESSION: "1",
      CLAUDE_CODE_SESSION_ID: "5b1e9c3a-7d2f-4a6e-9c8b-1f0e2d3c4b5a",
      CLAUDE_CODE_SESSION_ATTENDED: "1",
      CLAUDE_CODE_CHILD_NOTES_DIR: "/tmp/notes/",
      CLAUDE_PID: "4242",
      CLAUDE_CODE_MESSAGING_TOKEN: "fictional-token",
      CLAUDE_CONFIG_DIR: "/acct/inherited",
      CLAUDE_CODE_USE_BEDROCK: "1",
      RISA_FLEET_NOTE: "kept",
      RISA_NO_HAND_OVER: "1",
    };
    const r = spawnSync("bash", [join(tool, "loops/sessions/session.sh"), "hotfix-trim", "--", "a prompt"], {
      cwd: project,
      encoding: "utf8",
      env: { ...env, ...parent },
    });
    expect(r.stderr).toBe("");
    expect(r.status).toBe(0);
    const seen = Object.fromEntries(
      readFileSync(join(state, "env"), "utf8")
        .split("\n")
        .filter((l) => l.includes("="))
        .map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]),
    );
    for (const gone of [
      "CLAUDECODE",
      "CLAUDE_CODE_CHILD_SESSION",
      "CLAUDE_CODE_SESSION_ID",
      "CLAUDE_CODE_SESSION_ATTENDED",
      "CLAUDE_CODE_CHILD_NOTES_DIR",
      "CLAUDE_PID",
      "CLAUDE_CODE_MESSAGING_TOKEN",
      // Risa's own call's mark (hand-over.ts): the session's own requests are handed over.
      "RISA_NO_HAND_OVER",
    ])
      expect(seen[gone], gone).toBeUndefined();
    // The project's account (host.ts), not the parent's; settings and RISA_* pass through.
    expect(seen.CLAUDE_CONFIG_DIR).toBe("/acct/project");
    expect(seen.CLAUDE_CODE_USE_BEDROCK).toBe("1");
    expect(seen.RISA_FLEET_NOTE).toBe("kept");
    expect(seen.RISA_SESSION_PID).toMatch(/^\d+$/);
  });
});

describe("session.sh's temp folder (RISA-2522)", () => {
  it("gives claude TMPDIR and CLAUDE_CODE_TMPDIR at <RISA_TMP_ROOT>/<name>, made 0700, and a compile cache of its own, never another session's or the caller's default, begun afresh once it holds too many files (RISA-5234); one set on purpose is kept (RISA-3915)", async () => {
    /** The cache claude got under the temp root TMP, its session's own holding at most MAX files. */
    const cacheFrom = (
      /** @type {string} */ tmp,
      /** @type {string | undefined} */ NODE_COMPILE_CACHE,
      max = "3",
    ) => {
      const extra = { RISA_TMP_ROOT: tmp, NODE_COMPILE_CACHE, RISA_COMPILE_CACHE_MAX: max };
      const r = session(project, extra);
      expect([r.status, r.stderr]).toEqual([0, ""]);
      return stubEnv().NODE_COMPILE_CACHE;
    };
    const ownIn = (/** @type {string} */ tmp) => join(tmp, "inbox", "node-compile-cache");
    const tmpRoot = join(root, "tmp-root");
    const dir = join(tmpRoot, "inbox");
    expect(cacheFrom(tmpRoot, join(tmpRoot, "prd-ended", "node-compile-cache"))).toBe(ownIn(tmpRoot));
    expect(stubEnv()).toMatchObject({ TMPDIR: dir, CLAUDE_CODE_TMPDIR: dir });
    expect(statSync(dir).mode & 0o777).toBe(0o700);
    // One that holds three files already.
    const full = join(root, "tmp-root-full");
    const own = ownIn(full);
    mkdirSync(join(own, "v24"), { recursive: true });
    for (const n of [1, 2, 3]) writeFileSync(join(own, "v24", `entry-${n}`), "x");
    const kept = () => existsSync(join(own, "v24/entry-1"));
    expect([cacheFrom(full, `${env.TMPDIR}/node-compile-cache`), kept()]).toEqual([own, true]);
    expect([cacheFrom(full, undefined, "2"), kept()]).toEqual([own, false]);
    const old = () => readdirSync(join(full, "inbox")).filter((f) => f.includes(".old-"));
    await vi.waitFor(() => expect(old()).toEqual([]), 10_000);
    const chosen = join(root, "chosen", "node-compile-cache");
    expect(cacheFrom(tmpRoot, chosen)).toBe(chosen);
  });
});

describe("session.sh's start steps (RISA-1963)", () => {
  /** Runs FN with the tool copy's session-names.ts replaced by SOURCE (its startNamed, the start's answer), then puts the real one back. */
  const withNames = (/** @type {string} */ source, /** @type {() => ReturnType<typeof runGroup>} */ fn) => {
    const names = join(tool, "loops/sessions/session-names.ts");
    const real = readFileSync(names, "utf8");
    writeFileSync(names, source);
    try {
      return fn();
    } finally {
      writeFileSync(names, real);
    }
  };

  it("a start step that never answers ends at its bound, says so, and the session still starts; the trace times each step", () => {
    // The tool's session-names.ts marks that it was entered, then never answers. The bound
    // covers the whole answers step (one node start of session-start.ts), which a busy machine
    // stretches past a fixed second before session-names is entered; the record's write, a second
    // node start under the same bound, past 5 s at a load of 30 on 8 cores (RISA-4470): so 2 s, scaled.
    const mark = join(state, "names-entered");
    const bound = Math.ceil(scaledWait(2000) / 1000);
    const r = withNames(
      `import { writeFileSync } from "node:fs";\nexport function startNamed() {\n  writeFileSync(${JSON.stringify(mark)}, "");\n  return new Promise(() => setInterval(() => {}, 1 << 30));\n}\n`,
      () =>
        runGroup(
          "bash",
          [join(tool, "loops/sessions/session.sh"), "prd-quay", "--", "--remote-control", "quay", "a prompt"],
          { cwd: project, encoding: "utf8", env: { ...env, RISA_START_STEP_TIMEOUT: String(bound) } },
        ),
    );
    expect(existsSync(mark)).toBe(true);
    expect(r.stderr).toEqual(lineWith("session-names", `${bound}s`));
    expect(r.status).toBe(0);
    // The exec came: claude got the plain qualified name.
    expect(readFileSync(join(state, "args"), "utf8")).toContain("quay (project)");
    const log = readFileSync(join(project, ".loops/.sessions/prd-quay.log"), "utf8");
    expect(log).toMatch(/start: session-names gave no answer/);
    for (const step of ["lib.sh", "answers", "claim", "permission-mode", "launch", "record"])
      expect(log).toMatch(new RegExp(`start: ${step.replace(".", "\\.")} \\d+ms$`, "m"));
    expect(log).toMatch(/^.*start: .*exec \d+ms/m);
  });

  it("a start step that fails keeps its stderr in the trace, and the start says it stopped (RISA-2308)", () => {
    // The tool's session-names.ts fails with a reason.
    const r = withNames(
      `export function startNamed() {\n  throw new Error("names: the flavor file is gone");\n}\n`,
      () =>
        runGroup(
          "bash",
          [join(tool, "loops/sessions/session.sh"), "prd-quay", "--", "--remote-control", "quay", "a prompt"],
          { cwd: project, encoding: "utf8", env },
        ),
    );
    expect(r.status).toBe(1);
    expect(existsSync(join(state, "args"))).toBe(false);
    // The step's stderr still reaches the terminal, and the trace keeps it.
    expect(r.stderr).toContain("flavor file");
    const log = readFileSync(join(project, ".loops/.sessions/prd-quay.log"), "utf8");
    expect(log).toEqual(lineWith("start: session-names failed", "exit 1", "flavor file"));
    expect(log).toEqual(lineWith("start: stopped", "exit 1"));
  });

  it("a stop of the script's own (die) names its reason in the trace (RISA-2311)", () => {
    // The tool's session-names.ts answers nothing: no name to go by, so the start stops.
    const r = withNames(`export const startNamed = () => ({ display: "", persona: "" });\n`, () =>
      runGroup(
        "bash",
        [join(tool, "loops/sessions/session.sh"), "prd-quay", "--", "--remote-control", "quay", "a prompt"],
        { cwd: project, encoding: "utf8", env },
      ),
    );
    expect(r.status).toBe(1);
    expect(existsSync(join(state, "args"))).toBe(false);
    expect(r.stderr).toContain("prd-quay");
    const log = readFileSync(join(project, ".loops/.sessions/prd-quay.log"), "utf8");
    expect(log).toEqual(lineWith("start: session.sh: ", "prd-quay"));
    expect(log).toEqual(lineWith("start: stopped", "exit 1"));
  });

  it("starts nothing in a folder whose worktree is being removed, whatever its name, and keeps no claim (RISA-5882)", () => {
    const records = join(project, ".loops/.sessions");
    mkdirSync(records, { recursive: true });
    const hold = join(records, "quay.removing");
    const started = new Date(processOf(process.pid)?.startedMs ?? 0).toISOString();
    const held = { pid: process.pid, started, dir: realpathSync(project) };
    writeFileSync(hold, JSON.stringify(held));
    const r = runGroup("bash", [join(tool, "loops/sessions/session.sh"), "side-tides", "--", "a prompt"], {
      ...{ cwd: project, encoding: "utf8", env },
    });
    rmSync(hold);
    expect(r.status).toBe(1);
    expect(r.stderr).toEqual(lineWith(/\bquay\b/, `pid ${process.pid}`));
    expect([existsSync(join(state, "args")), existsSync(join(records, "side-tides.pending"))]).toEqual([
      false,
      false,
    ]);
  });

  it("a node on PATH older than 24 stops the start at once, naming it, and never switches it (RISA-2311)", () => {
    // A Node 20 ahead of the PATH (as mmm's tab default was): lib.sh's .mjs steps run, but it
    // can't load the start's TypeScript answers (session-start.ts), as a real Node 20 can't.
    const old = join(root, "old-node");
    mkdirSync(old, { recursive: true });
    writeFileSync(
      join(old, "node"),
      `#!/usr/bin/env bash\ncase "$*" in -v) echo v20.14.0 ;; *.ts*) echo 'TypeError [ERR_UNKNOWN_FILE_EXTENSION]: Unknown file extension ".ts"' >&2; exit 1 ;; *) exec ${JSON.stringify(process.execPath)} "$@" ;; esac\n`,
    );
    chmodSync(join(old, "node"), 0o755);
    const r = runGroup(
      "bash",
      [join(tool, "loops/sessions/session.sh"), "prd-quay", "--", "--remote-control", "quay", "a prompt"],
      { cwd: project, encoding: "utf8", env: { ...env, PATH: `${old}:${env.PATH}` } },
    );
    expect(r.status).toBe(1);
    expect(existsSync(join(state, "args"))).toBe(false);
    const found = `needs Node 24 or newer, found v20.14.0 (${join(old, "node")})`;
    expect(r.stderr).toContain(found);
    expect(r.stderr).toContain("nvm alias default 24");
    const log = readFileSync(join(project, ".loops/.sessions/prd-quay.log"), "utf8");
    expect(log).toContain("start: session.sh: ");
    expect(log).toContain(found);
  });

  it("with no Node 24 to read the machine config either, stops with the same line, in the project's log", () => {
    const old = join(root, "older-node");
    const fresh = join(root, "older-tmp"); // no cached machine or project read
    for (const d of [old, fresh]) mkdirSync(d, { recursive: true });
    writeFileSync(
      join(old, "node"),
      `#!/usr/bin/env bash\ncase "$*" in -v) echo v20.14.0 ;; *.ts*) echo ERR_UNKNOWN_FILE_EXTENSION >&2; exit 1 ;; *) exec ${JSON.stringify(process.execPath)} "$@" ;; esac\n`,
    );
    chmodSync(join(old, "node"), 0o755);
    const r = runGroup("bash", [join(tool, "loops/sessions/session.sh"), "prd-quay", "--", "a prompt"], {
      cwd: project,
      encoding: "utf8",
      env: { ...env, PATH: `${old}:${env.PATH}`, NVM_DIR: join(root, "no-nvm"), TMPDIR: fresh },
    });
    const found = `needs Node 24 or newer, found v20.14.0 (${join(old, "node")})`;
    expect(r.stderr).toMatch(/^session\.sh: [^\n]*\n$/);
    expect(r.stderr).toContain(found);
    expect(r.status).toBe(1);
    const log = readFileSync(join(project, ".loops/.sessions/prd-quay.log"), "utf8");
    expect(log).toContain("start: session.sh: ");
    expect(log).toContain(found);
  });
});

describe("session.sh's empty prompt (RISA-3557)", () => {
  it("refuses an empty or blank claude arg, naming the session, with no record and no launch", () => {
    for (const prompt of ["", " \n\t"]) {
      const r = runGroup(
        "bash",
        [join(tool, "loops/sessions/session.sh"), "side-quay", "--kind", "side", "--", prompt],
        { cwd: project, encoding: "utf8", env },
      );
      expect(r.status, JSON.stringify(prompt)).not.toBe(0);
      expect(r.stderr).toEqual(lineWith("side-quay", "empty"));
      expect(existsSync(join(state, "args"))).toBe(false);
      expect(existsSync(join(project, ".loops/.sessions/side-quay.json"))).toBe(false);
    }
  });
});

describe("session.sh's trust and allow list (RISA-2675, RISA-2678)", () => {
  const args = () => readFileSync(join(state, "args"), "utf8").split("\n");
  /** A machine config pinning the project to ACCT, a caller on its own account, and a fresh worktree. */
  function setup(/** @type {string} */ tag) {
    const acct = join(root, `acct-${tag}`);
    const caller = join(root, `caller-${tag}`);
    const home = join(root, `home-${tag}`);
    for (const d of [acct, caller, home]) mkdirSync(d, { recursive: true });
    writeFileSync(
      join(acct, ".claude.json"),
      JSON.stringify({ userID: "u-1", projects: { "/elsewhere": { x: 1 } } }),
    );
    writeFileSync(join(caller, ".claude.json"), JSON.stringify({ userID: "u-2" }));
    const machine = join(root, `machine-${tag}.json`);
    writeFileSync(machine, JSON.stringify({ repos: [{ path: project, claudeConfigDir: acct }] }));
    const wt = join(project, ".loops", `quay-${tag}`);
    mkdirSync(wt, { recursive: true });
    const e = { ...env, HOME: home, RISA_MACHINE_CONFIG: machine, CLAUDE_CONFIG_DIR: caller };
    delete e.RISA_CLAUDE_CONFIG;
    return { acct, caller, wt, e };
  }
  const start = (
    /** @type {string} */ name,
    /** @type {string} */ cwd,
    /** @type {Record<string, string | undefined>} */ e,
  ) =>
    runGroup("bash", [join(tool, "loops/sessions/session.sh"), name, "--", "a prompt"], {
      cwd,
      encoding: "utf8",
      env: e,
    });

  it("records a fresh worktree trusted in the session's account's .claude.json, not the caller's, other keys kept", () => {
    const { acct, caller, wt, e } = setup("trust");
    const r = start("prd-quay", wt, e);
    expect(r.stderr).toBe("");
    expect(r.status).toBe(0);
    expect(readFileSync(join(state, "config-dir"), "utf8").trim()).toBe(acct);
    const data = JSON.parse(readFileSync(join(acct, ".claude.json"), "utf8"));
    expect(data).toEqual({
      userID: "u-1",
      projects: { "/elsewhere": { x: 1 }, [wt]: { hasTrustDialogAccepted: true } },
    });
    expect(JSON.parse(readFileSync(join(caller, ".claude.json"), "utf8"))).toEqual({ userID: "u-2" });
  });

  it("an unwritable .claude.json is one stderr line naming it and the cause, and a temp folder it can't make another, the inherited TMPDIR left (RISA-2522); the session still starts", () => {
    const { acct, wt, e } = setup("locked");
    const blocked = join(root, "tmp-blocked");
    writeFileSync(blocked, "a file, not a folder");
    chmodSync(acct, 0o555);
    try {
      const r = start("prd-quay", wt, { ...e, RISA_TMP_ROOT: blocked });
      expect(r.status).toBe(0);
      expect(r.stderr).toContain(`couldn't make ${join(blocked, "prd-quay")}`);
      expect([stubEnv().TMPDIR, stubEnv().CLAUDE_CODE_TMPDIR]).toEqual([env.TMPDIR, env.CLAUDE_CODE_TMPDIR]);
      expect(r.stderr).toEqual(lineWith(wt, "trusted", join(acct, ".claude.json")));
      expect(r.stderr).toMatch(/EACCES|permission denied/i);
      expect(args()).toContain("a prompt");
    } finally {
      chmodSync(acct, 0o755);
    }
  });

  // Its other kinds' (expectSkills): an inbox's in the first case, a prd session's in the hand-off's, a hotfix's in the node starts'.
  it("in a terminal, one that sits in a seat has its launch in its record and its environment, never its opener's (RISA-6352)", () => {
    const from = { RISA_SEAT_LAUNCH: "opener", RISA_SESSION_ID: "opener" };
    const started = (/** @type {string} */ name) => {
      const r = spawnSync("bash", [join(tool, "loops/sessions/session.sh"), name, "--", "a prompt"], {
        ...{ cwd: project, encoding: "utf8" },
        env: { ...env, ...from },
      });
      expect(r.status, r.stderr).toBe(0);
      const file = join(project, ".loops/.sessions", `${name}.json`);
      return [JSON.parse(readFileSync(file, "utf8")).launchId, stubEnv().RISA_SEAT_LAUNCH];
    };
    const [launch, acts] = started("backlog");
    expect(launch).toMatch(/^[0-9a-f-]{36}$/);
    expect(acts).toBe(launch);
    expect(started("backlog-notes")).toEqual([undefined, undefined]);
  });

  it("a backlog session gets this release's skills folder, and the allow rules for Risa's and read-only git's commands", () => {
    expect(start("backlog-quay", project, env).status).toBe(0);
    expectSkills("backlog-quay");
    // A label named as a topic is not that topic's session (RISA-4803; slice-<topic>-<n>'s topic: sessions.test.mjs).
    const label = JSON.parse(readFileSync(join(project, ".loops/.sessions/backlog-quay.json"), "utf8"));
    expect(label.topic || undefined).toBeUndefined();
  });
});

describe("session.sh and Claude Code's version (RISA-2324)", () => {
  const log = () => readFileSync(join(project, ".loops/.sessions/prd-quay.log"), "utf8");
  const start = (/** @type {string[]} */ claudeArgs, e = env) =>
    runGroup("bash", [join(tool, "loops/sessions/session.sh"), "prd-quay", "--", ...claudeArgs], {
      cwd: project,
      encoding: "utf8",
      env: e,
    });

  it("the real claude's version gates the start: too old stops it, named in the trace (the minimum starts: the RISA-2310 case of a real claude)", () => {
    // `claude` on PATH, no RISA_CLAUDE_BIN: the stub answering --version as CLAUDE_VERSION says.
    const bin = join(root, "real-claude");
    mkdirSync(bin, { recursive: true });
    writeFileSync(
      join(bin, "claude"),
      `#!/usr/bin/env bash\nif [[ $1 == --version ]]; then echo "$CLAUDE_VERSION (Claude Code)"; exit 0; fi\n${STUB.split("\n").slice(1).join("\n")}`,
    );
    chmodSync(join(bin, "claude"), 0o755);
    const real = (/** @type {string} */ version) => {
      const e = { ...env, PATH: `${bin}:${env.PATH}`, CLAUDE_VERSION: version };
      delete e.RISA_CLAUDE_BIN;
      return start(["a prompt"], e);
    };
    const old = real("2.1.100");
    expect(old.status).toBe(1);
    expect(existsSync(join(state, "args"))).toBe(false);
    expect(log()).toEqual(lineWith("start: version failed", "exit 1"));
    expect(log()).toEqual(lineWith("start: stopped", "exit 1"));
  });
});

describe("session.sh's node starts (RISA-3588)", () => {
  it("a start and its end run at most half the node processes they did, with the record, claim and names as before", () => {
    // A node on PATH that counts its starts. Before the fold a fresh hotfix with a Remote Control
    // name ran thirteen: lib.sh's two, then node -v, claim, permission-mode, agents, session-id,
    // release, session-names, claude-session, record, release and end.
    const shim = join(root, "node-count");
    const starts = join(state, "node-starts");
    mkdirSync(shim, { recursive: true });
    writeFileSync(
      join(shim, "node"),
      `#!/usr/bin/env bash\necho x >> "$NODE_STARTS"\nexec ${JSON.stringify(process.execPath)} "$@"\n`,
    );
    chmodSync(join(shim, "node"), 0o755);
    const name = "hotfix-lantern-wicks";
    writeRecord(join(project, ".loops/.sessions"), name, { kind: "hotfix", by: "user" });
    const r = runGroup(
      "bash",
      [join(tool, "loops/sessions/session.sh"), name, "--", "--remote-control", name, "a prompt"],
      { cwd: project, encoding: "utf8", env: { ...env, PATH: `${shim}:${env.PATH}`, NODE_STARTS: starts } },
    );
    expect(r.stderr).toBe("");
    expect(r.status).toBe(0);
    expect(readFileSync(starts, "utf8").trim().split("\n").length).toBeLessThanOrEqual(6);
    const sessions = join(project, ".loops/.sessions");
    const rec = JSON.parse(readFileSync(join(sessions, `${name}.json`), "utf8"));
    expect(rec).toMatchObject({ kind: "hotfix", topic: "lantern-wicks", remote: name, exit: 0 });
    // The fixture's tool has no package.json: the record's release is left empty.
    expect(existsSync(join(tool, "package.json"))).toBe(false);
    expect(rec.release).toBeUndefined();
    expect(rec.ended).toBeTruthy();
    const given = readFileSync(join(state, "args"), "utf8").split("\n");
    // After its settings (the inbox keys, offload-last-hop-4).
    expect(given.slice(0, 1)).toEqual(["--settings"]);
    expect(rec.session).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
    expect(given[given.indexOf("--session-id") + 1]).toBe(rec.session);
    expectSkills(name);
    // No agent definitions of Risa's: a skeptic is a run of its own (RISA-2324).
    expect(given.filter((a) => a.startsWith("--agents"))).toEqual([]);
    expect(given).toEqual(expect.arrayContaining(["--permission-mode", "auto"]));
    expect(given).toContain(`Lcdr ${personaFor("hotfix", name)?.name} · ${name} (project)`);
    // On its hash's officer, no other live session holding it, so no persona is kept (RISA-1064).
    expect(rec.persona).toBeUndefined();
    // The claim went with the record's write.
    expect(existsSync(join(sessions, `${name}.pending`))).toBe(false);
  });
});

describe("session.sh with a stand-in claude and a real checkout's records folder (RISA-2310)", () => {
  // The project repo stands in for a real checkout: RISA_TEST_TEMP names another folder, so
  // its .loops/.sessions lies outside the temp dir.
  const sessions = () => join(project, ".loops/.sessions");
  const start = (/** @type {Record<string, string>} */ extra = {}, drop = /** @type {string[]} */ ([])) => {
    const elsewhere = join(root, "elsewhere-temp");
    mkdirSync(elsewhere, { recursive: true });
    const e = { ...env, RISA_TEST_TEMP: elsewhere, ...extra };
    for (const k of drop) delete e[k];
    return runGroup("bash", [join(tool, "loops/sessions/session.sh"), "prd-quay", "--", "a prompt"], {
      cwd: project,
      encoding: "utf8",
      env: e,
    });
  };

  it("refuses before the log or the record, and never starts the stub", () => {
    writeRecord(sessions(), "coordinator", { kind: "coordinator", command: "claude" });
    const before = readFileSync(join(sessions(), "coordinator.json"));
    const r = start();
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/RISA-2310/);
    expect(existsSync(join(state, "args"))).toBe(false);
    expect(existsSync(join(sessions(), "prd-quay.json"))).toBe(false);
    expect(existsSync(join(sessions(), "prd-quay.log"))).toBe(false);
    expect(readFileSync(join(sessions(), "coordinator.json"))).toEqual(before);
  });

  it("a scratch RISA_SESSIONS_DIR in the temp dir starts the stub and leaves the checkout's folder alone", () => {
    const scratch = join(root, "elsewhere-temp", "scratch-sessions");
    const r = start({ RISA_SESSIONS_DIR: scratch });
    expect(r.status).toBe(0);
    expect(existsSync(join(state, "args"))).toBe(true);
    expect(JSON.parse(readFileSync(join(scratch, "prd-quay.json"), "utf8"))).toMatchObject({ kind: "prd" });
    expect(existsSync(sessions())).toBe(false);
  });

  it("a real claude (no RISA_CLAUDE_BIN) at the minimum version is not refused by it, and starts (RISA-2324)", () => {
    const bin = join(root, "real-claude-2310");
    mkdirSync(bin, { recursive: true });
    writeFileSync(
      join(bin, "claude"),
      `#!/usr/bin/env bash\nif [[ $1 == --version ]]; then echo "${MIN_CLAUDE} (Claude Code)"; exit 0; fi\n${STUB.split("\n").slice(1).join("\n")}`,
    );
    chmodSync(join(bin, "claude"), 0o755);
    // VITEST dropped too: sessions.ts's own Vitest-only guard would refuse the record otherwise.
    const r = start({ PATH: `${bin}:${env.PATH}` }, ["RISA_CLAUDE_BIN", "VITEST"]);
    expect(r.stderr).not.toMatch(/RISA-2310/);
    expect(r.status).toBe(0);
    expect(readFileSync(join(state, "args"), "utf8").split("\n")).toContain("a prompt");
    expect(readFileSync(join(sessions(), "prd-quay.log"), "utf8")).toMatch(/start: version \d+ms$/m);
    expect(existsSync(join(sessions(), "prd-quay.json"))).toBe(true);
  });
});
