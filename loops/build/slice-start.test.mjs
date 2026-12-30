// The slice launcher (RISA-912): its pure parts, and commands/new.sh slice with it in a
// throwaway repo (a committed plan, the stub stack hook, a stub prompt.sh and the
// stub claude of headless-slice.test.mjs, which answers `--bg`, `agents --json`
// and `stop`, logging each call with its CLAUDE_CONFIG_DIR).
import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  closeSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { storeFor } from "../store/private-store-write.ts";
import { CONFIG_NAME } from "../config/config.ts";
import { useCompileCache } from "../test-support/compile-cache.ts";
import { stubHookConfig } from "../test-support/config-fixture.mjs";
import { claimSlot, readClaims, slicePath } from "../scheduling/slice-claims.ts";
import { handoffPath } from "./handoff.ts";
import { handoffMarker, recordName } from "./slice-name.ts";
import { headlessPrompt } from "./slice-start.ts";
import { slice as slicePrompt } from "../test-support/prompt-facts.ts";
import { unpackRelease } from "../test-support/last-release.ts";
import { standIn } from "../test-support/stand-in.ts";
import { copyBacklog } from "../test-support/test-backlog-files.mjs";
import { BASE, scaledWait } from "../test-support/test-limits.mjs";
import { copyLoopsFolders, loopsCopyFilter } from "../test-support/test-loops-files.mjs";
import { copyFixture, removeTemp, runGroup, spawnGroup, tempDir } from "../test-support/test-temp.mjs";

vi.setConfig({ hookTimeout: scaledWait(BASE.hookTimeout) });

const HERE = new URL("..", import.meta.url).pathname;

/** A load of one, in a file of ROOT's: with the gate on, a start waits over the machine's own (RISA-6117). */
const calm = (/** @type {string} */ root) => {
  const file = join(root, "calm-load");
  writeFileSync(file, "1 1 1\n");
  return file;
};

describe("the pure parts", () => {
  it("headlessPrompt puts the brief first, the slice prompt, then what a session of its own adds", () => {
    const text = headlessPrompt({ prompt: "THE SLICE PROMPT\n", brief: "THE BRIEF\n" });
    expect(text.startsWith("THE BRIEF\n\nTHE SLICE PROMPT\n\n")).toBe(true);
    const addendum = text.slice(text.indexOf("THE SLICE PROMPT") + "THE SLICE PROMPT".length);
    expect(addendum).toContain("risa rotate --self --brief <file>");
    expect(addendum).toMatch(/headless/);
    // The slice prompt itself asks for the line the hand-off is read by, as a session of its own too.
    for (const ownSession of [true, false])
      expect(headlessPrompt({ prompt: slicePrompt({ ownSession }).text })).toContain(handoffMarker(3));
    const plain = headlessPrompt({ prompt: "P" });
    expect(plain.startsWith("P\n\n")).toBe(true);
  });

  it("recordName and handoffPath", () => {
    expect(recordName("t", 2)).toBe("slice-t-2");
    expect(handoffPath("/m", "t", 2)).toBe("/m/.loops/.handoffs/t/2.json");
  });
});

const PLAN = `# Plan: T

## Slice 2: Second

Stack: no · Reads: none · Tests: unit · Model: sonnet

## Slice 3: Third

Stack: no · Reads: none · Tests: unit

## Slice 4: Fourth

Stack: no · Reads: none · Tests: unit

## Slice 5: Fifth

Stack: no · Reads: none · Tests: unit

## Slice 6: Sixth

Stack: no · Reads: none · Tests: unit

## Slice 7: Seventh

Stack: no · Reads: none · Tests: unit
`;

// The stub claude: `--bg` lists a background row with STUB_PID (or fails with
// STUB_BG_FAIL), one per session as the daemon keeps them (a live headless record needs its
// row, RISA-3458); `agents --json` lists them; `stop` removes its own.
const STUB = `#!/usr/bin/env node
const fs = require("fs"), path = require("path");
const S = process.env.STUB_STATE, a = process.argv.slice(2);
fs.appendFileSync(path.join(S, "calls"), JSON.stringify({ args: a, configDir: process.env.CLAUDE_CONFIG_DIR ?? null }) + "\\n");
const rowFile = path.join(S, "rows.json");
const rows = () => (fs.existsSync(rowFile) ? JSON.parse(fs.readFileSync(rowFile, "utf8")) : []);
const v = (f) => { const i = a.indexOf(f); return i < 0 ? undefined : a[i + 1]; };
if (a[0] === "--bg") {
  if (process.env.STUB_BG_FAIL) { console.log("Workspace not trusted. Open it once first."); process.exit(1); }
  const sid = v("--session-id"), id = sid.slice(0, 8), name = v("--name") ?? "slice";
  console.log("backgrounded · " + id + " · " + name);
  fs.writeFileSync(rowFile, JSON.stringify([...rows().filter((r) => r.id !== id), { pid: Number(process.env.STUB_PID), id,
    cwd: process.cwd(), kind: "background", startedAt: Date.now(), sessionId: sid, name, status: "busy", state: "working" }]));
} else if (a[0] === "agents") {
  console.log(JSON.stringify(rows()));
} else if (a[0] === "stop") {
  fs.writeFileSync(rowFile, JSON.stringify(rows().filter((r) => r.id !== a[1])));
}
`;

// Each case runs one or two whole starts through commands/new.sh (3-5 s each on a quiet machine,
// several times that under load), more than the default limit holds: a minute, scaled.
describe("commands/new.sh slice and slice-front.ts", { timeout: scaledWait(60_000) }, () => {
  const compileCache = useCompileCache();
  /** @type {string} */ let root;
  /** @type {string} */ let main;
  /** @type {string} */ let loops;
  /** @type {string} */ let state;
  /** @type {string} */ let claudeHome;
  /** @type {{ pid: number }} */ let sleeper;
  /** @type {NodeJS.ProcessEnv} */ let env;
  const git = (/** @type {string} */ cwd, /** @type {string[]} */ ...a) =>
    execFileSync("git", ["-C", cwd, ...a], { encoding: "utf8", stdio: "pipe" }).trim();
  const run = (
    /** @type {string} */ cmd,
    /** @type {string[]} */ args,
    /** @type {NodeJS.ProcessEnv} */ extra = {},
  ) => {
    const r = spawnSync(cmd, args, { cwd: main, env: { ...env, ...extra }, encoding: "utf8" });
    return { status: r.status, out: `${r.stdout}${r.stderr}`, stdout: r.stdout };
  };
  const newSh = (/** @type {string[]} */ args, /** @type {NodeJS.ProcessEnv} */ extra = {}) =>
    run("bash", [join(main, "loops/commands/new.sh"), ...args], extra);
  const launcher = (/** @type {string[]} */ args) =>
    run("node", [join(main, "loops/commands/slice-front.ts"), ...args]);
  const calls = () =>
    existsSync(join(state, "calls"))
      ? readFileSync(join(state, "calls"), "utf8")
          .split("\n")
          .filter(Boolean)
          .map((l) => JSON.parse(l))
      : [];
  const record = (/** @type {string} */ name) =>
    JSON.parse(readFileSync(join(loops, ".sessions", `${name}.json`), "utf8"));
  const bgCalls = () => calls().filter((c) => c.args[0] === "--bg");

  /** The repo each case has a copy of: Risa's code, topic t's plan and its branch prd/t. */
  const build = (/** @type {string} */ repo) => {
    execFileSync("git", ["init", "-q", "-b", "dev", repo]);
    for (const [k, v] of [
      ["user.email", "test@example.com"],
      ["user.name", "Test"],
      ["commit.gpgsign", "false"],
    ])
      git(repo, "config", k, v);
    mkdirSync(join(repo, "loops"), { recursive: true });
    for (const f of readdirSync(HERE).filter((f) => loopsCopyFilter(f) || f.endsWith(".json")))
      copyFileSync(join(HERE, f), join(repo, "loops", f));
    copyLoopsFolders(join(repo, "loops"));
    // The stub prompt.sh: which prompt it was asked for; with STUB_REAL_PROMPT, the real one's
    // (STUB_DROP_CLAIMS first removes the slot claims, as a racing start of the slice spends them).
    copyFileSync(join(HERE, "prompt.sh"), join(repo, "loops/prompt-real.sh"));
    writeFileSync(
      join(repo, "loops/prompt.sh"),
      '#!/usr/bin/env bash\n[[ -z $STUB_DROP_CLAIMS ]] || rm -rf "$RISA_SLICE_QUEUE/.claims"\n[[ -z $STUB_REAL_PROMPT ]] || exec bash "$(dirname "$0")/prompt-real.sh" "$@"\necho "PROMPT $*"\n',
    );
    // Every backlog/ module, with the .ts files their doors load (copyBacklog follows them).
    const backlogRoots = readdirSync(join(HERE, "../backlog"))
      .filter((f) => f.endsWith(".mjs") && !f.endsWith(".test.mjs"))
      .map((f) => `backlog/${f}`);
    copyBacklog(repo, { roots: [...backlogRoots, "loops/commands/start-read.ts"] });
    stubHookConfig(repo);
    writeFileSync(join(repo, ".gitignore"), ".loops/\n.env\n.env.*\n.postgres/\n");
    mkdirSync(join(repo, "plans"));
    writeFileSync(join(repo, "plans/t-plan.md"), PLAN);
    git(repo, "add", ".");
    git(repo, "commit", "-q", "-m", "chore: init");
    git(repo, "branch", "prd/t");
    git(repo, "checkout", "-q", "prd/t");
    mkdirSync(join(repo, "db"), { recursive: true });
    mkdirSync(join(repo, "web"), { recursive: true });
    writeFileSync(join(repo, "db/.env"), 'DATABASE_URL="x"\nSEED_USER_PASSWORD="pw-fictional"\n');
    writeFileSync(join(repo, "web/.env"), 'BETTER_AUTH_URL="x"\nCRON_SECRET="s"\n');
  };

  /** @type {string} */ let template;
  beforeAll(() => {
    template = realpathSync(tempDir("slice-session-built-"));
    build(join(template, "repo"));
    sleeper = standIn();
  }, scaledWait(60_000));
  beforeEach(() => {
    root = copyFixture(template, "slice-session-test-", ["repo"]);
    main = join(root, "repo");
    loops = join(main, ".loops");
    state = join(root, "state");
    claudeHome = join(root, "claude-home");
    const bin = join(root, "bin");
    const nvm = join(root, "nvm");
    for (const d of [bin, nvm, state, claudeHome]) mkdirSync(d);
    writeFileSync(join(bin, "pnpm"), "#!/usr/bin/env bash\nexit 0\n");
    writeFileSync(join(bin, "lsof"), "#!/usr/bin/env bash\nexit 1\n");
    for (const f of ["pnpm", "lsof"]) chmodSync(join(bin, f), 0o755);
    writeFileSync(join(nvm, "nvm.sh"), "nvm() { :; }\n");
    const stub = join(root, "claude-stub");
    writeFileSync(stub, STUB);
    chmodSync(stub, 0o755);
    const listing = join(root, "machine-slice.json");
    writeFileSync(listing, JSON.stringify({ repos: [{ path: main }], headless: ["slice"] }));
    env = {
      ...process.env,
      PATH: `${bin}:${process.env.PATH}`,
      SAMPLE_STACK_STATE: join(root, "stack-state"),
      NVM_DIR: nvm,
      TRUNK: "dev",
      RISA_FREE_GB: "100",
      RISA_MIN_FREE_GB: "",
      RISA_MAX_PRDS: "",
      RISA_LOAD_GATE: "off",
      RISA_LEASE_ROOT: join(root, "leases"),
      RISA_USAGE_DIR: join(root, "usage"),
      RISA_SESSIONS_DIR: "",
      RISA_USAGE_WATCH: "",
      RISA_USAGE_DRAIN: "",
      RISA_USAGE_STOP: "",
      RISA_USAGE_STALE_MIN: "",
      RISA_MACHINE_CONFIG: listing,
      RISA_CLAUDE_BIN: stub,
      RISA_CONFIG: join(main, CONFIG_NAME),
      RISA_HEADLESS_WAIT: "2",
      ...compileCache(root),
      STUB_STATE: state,
      STUB_PID: String(sleeper.pid),
    };
    for (const k of ["RISA_CONFIG_FOUND", "RISA_MAIN", "CLAUDE_CONFIG_DIR", "RISA_CROSS_HOME"]) delete env[k];
    // The orchestrator's record: its config folder is the slice's.
    mkdirSync(join(loops, ".sessions"), { recursive: true });
    writeFileSync(
      join(loops, ".sessions/prd-t.json"),
      JSON.stringify({ kind: "prd", topic: "t", configDir: claudeHome }),
    );
  });
  afterEach(() => removeTemp(root));
  afterAll(() => template && removeTemp(template));

  /** Slice N's worktree, bare, as a start had made it. */
  const worktree = (/** @type {number} */ n) => {
    const dir = join(loops, `t-${n}`);
    git(main, "worktree", "add", "-q", "-b", `slice/t/${n}`, dir, "prd/t");
    return dir;
  };
  /** Slice N as a start leaves it: its worktree, its session's record and, unless GONE, its row in the daemon's list. */
  const live = (
    /** @type {number} */ n,
    /** @type {{ pid?: number, gone?: boolean }} */ { pid = sleeper.pid, gone = false } = {},
  ) => {
    const dir = worktree(n);
    const sessionId = `0${n}600660-0000-4000-8000-00000000000${n}`;
    const name = `slice-t-${n}`;
    const at = { pid, sessionId, name };
    const started = new Date().toISOString();
    const of = { kind: "slice", topic: "t", slice: String(n), headless: "true", model: "sonnet" };
    writeFileSync(
      join(loops, ".sessions", `${name}.json`),
      JSON.stringify({ ...at, ...of, started, bgId: sessionId.slice(0, 8), configDir: claudeHome, dir }),
    );
    if (gone) return dir;
    const row = { ...at, id: sessionId.slice(0, 8), cwd: dir, kind: "background", startedAt: Date.now() };
    const file = join(state, "rows.json");
    const rows = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : [];
    writeFileSync(file, JSON.stringify([...rows, { ...row, status: "busy", state: "working" }]));
    return dir;
  };

  it("on a machine listing slice, makes the worktree and starts slice-t-2 headless on the plan's model", () => {
    const r = newSh(["slice", "t", "2"]);
    expect(r.status, r.out).toBe(0);
    expect(existsSync(join(loops, "t-2"))).toBe(true);
    expect(r.stdout).toContain("Worktree t-2 ready");
    // No wait: the start line as it was, nothing after it.
    expect(r.stdout.split("\n")).toContain(
      "started headless: slice-t-2 (slice-t-2); spawn no agent for this slice",
    );
    const [bg] = bgCalls();
    expect(bg.configDir).toBe(claudeHome);
    expect(bg.args[bg.args.indexOf("--model") + 1]).toBe("sonnet");
    const prompt = bg.args.at(-1);
    expect(prompt.startsWith("PROMPT slice t 2\n")).toBe(true);
    expect(prompt).toContain("risa rotate --self --brief <file>");
    expect(record("slice-t-2")).toMatchObject({
      kind: "slice",
      topic: "t",
      headless: "true",
      pid: sleeper.pid,
      model: "sonnet",
      configDir: claudeHome,
      dir: join(loops, "t-2"),
    });
    expect(launcher(["live", "t", "2"]).status).toBe(0);
  });

  // RISA-4485: the store's copy of the brief is a network call of seconds, up to 20 s, which held
  // the start's line back. The stubbed store command keeps what stdout already said when it was called.
  it("live exits 1 once the record has ended; a fresh start removes the old hand-off and prints started headless before its post-start work runs", () => {
    live(2);
    expect(launcher(["live", "t", "2"]).status).toBe(0);
    const handoff = handoffPath(main, "t", 2);
    mkdirSync(join(handoff, ".."), { recursive: true });
    writeFileSync(handoff, "{}\n");
    expect(
      run("node", [join(main, "loops/sessions/headless.ts"), "stop", "slice-t-2"], {
        RISA_SESSIONS_DIR: join(loops, ".sessions"),
      }).status,
    ).toBe(0);
    expect(launcher(["live", "t", "2"]).status).toBe(1);
    expect(existsSync(handoff)).toBe(true);
    const briefHome = join(main, "loops/store/brief-home.ts");
    const out = join(root, "start-out");
    const seen = join(root, "said-at-drop");
    writeFileSync(
      briefHome,
      `import { copyFileSync } from "node:fs";\nif (process.argv[2] === "drop") copyFileSync(${JSON.stringify(out)}, ${JSON.stringify(seen)});\n`,
    );
    const fd = openSync(out, "w");
    try {
      const r = runGroup("node", [join(main, "loops/commands/slice-front.ts"), "start", "t", "2"], {
        cwd: main,
        env,
        encoding: "utf8",
        stdio: ["ignore", fd, "pipe"],
      });
      expect(r.status, String(r.stderr)).toBe(0);
      expect(readFileSync(seen, "utf8")).toContain("started headless: slice-t-2");
    } finally {
      closeSync(fd);
    }
    expect(existsSync(handoff)).toBe(false);
    expect(bgCalls().at(-1).args.at(-1).startsWith("PROMPT slice t 2\n")).toBe(true);
    // A start while it is live starts nothing, and commands/new.sh says so and exits 3 too (RISA-3511).
    const again = newSh(["slice", "t", "2", "--continue"]);
    expect(again.status, again.out).toBe(3);
    expect(again.stdout).toContain(
      `nothing started: slice-t-2 is already live (session ${record("slice-t-2").bgId}`,
    );
  });

  // Through the launcher alone, on a bare worktree: that commands/new.sh still exits 0 after a failed
  // launch is commands/new.test.mjs's "starts slices in a row on a busy load…".
  it("a --bg that fails prints headless launch failed and leaves no record", () => {
    worktree(4);
    const r = run("node", [join(main, "loops/commands/slice-front.ts"), "start", "t", "4"], {
      STUB_BG_FAIL: "1",
    });
    expect(r.out).toMatch(/headless launch failed: .*Workspace not trusted.*; spawn its agent as usual/);
    expect(existsSync(join(loops, ".sessions/slice-t-4.json"))).toBe(false);
    expect(launcher(["live", "t", "4"]).status).toBe(1);
  });

  // RISA-2664: a fixed 6 s wait raced its own polls (each a node child, seconds under load), so
  // a loaded run gave up before a second poll and printed no repeat line. The wait's bound is now
  // a scaled ceiling: the start runs until both repeat lines are out, then t-2's slot frees.
  // RISA-2722: dead and merged slices' records held slots ("8 of 6 live"), so starts sat for minutes.
  // The wait's own rules (its bound, a wait too short to repeat its line) are slot-wait.test.mjs's.
  it("a dead slice's record and a merged slice hold no slot; a live one does, and a wait past the repeat interval says it is still waiting, with the seconds waited and the holders (RISA-2487), until it frees", async () => {
    // t-2 is live; t-4's session is gone, and unknown to the daemon too: a row there would read it
    // moved, and live (RISA-3458). t-6 has landed on prd/t by a --no-ff merge, its session live still:
    // only its merge frees its slot.
    live(2);
    live(4, { pid: spawnSync("true").pid, gone: true });
    const t6 = live(6);
    writeFileSync(join(t6, "six.txt"), "six\n");
    git(t6, "add", "six.txt");
    git(t6, "commit", "-q", "-m", "feat(t): six");
    git(main, "merge", "-q", "--no-ff", "-m", "feat(t): merge six", "slice/t/6");
    expect(launcher(["live", "t", "6"]).status).toBe(0);

    const gate = { RISA_LOAD_GATE: "", RISA_LEASES: "", RISA_LOAD_FILE: calm(root), RISA_LOAD_POLL: "1" };
    const bound = Math.ceil(scaledWait(30_000) / 1000);
    // A budget of one: t-2 alone fills it.
    const child = spawnGroup("bash", [join(main, "loops/commands/new.sh"), "slice", "t", "7"], {
      cwd: main,
      limit: bound + 60,
      env: {
        ...env,
        ...gate,
        RISA_MAX_SLICES: "1",
        RISA_SLICE_WAIT: String(bound),
        RISA_SLICE_WAIT_EVERY: "1",
        RISA_SLICE_QUEUE: join(root, "queue-repeat"),
      },
    });
    let stdout = "";
    let stderr = "";
    const repeatOut = /^Still waiting for a slice slot after .*$/m;
    // The same line reaches stderr through progress, for a caller whose stdout is held.
    const repeatErr = /slice t-7: still waiting for a slice slot after \d+s/;
    const exited = new Promise((resolve) => child.on("close", resolve));
    /** @type {Promise<void>} */
    const said = new Promise((resolve, reject) => {
      const look = () => repeatOut.test(stdout) && repeatErr.test(stderr) && resolve();
      child.stdout?.on("data", (d) => ((stdout += d), look()));
      child.stderr?.on("data", (d) => ((stderr += d), look()));
      child.on("close", () =>
        reject(new Error(`new.sh ended before both repeat lines:\n${stdout}${stderr}`)),
      );
    });
    const holder = join(loops, ".sessions/slice-t-2.json");
    const kept = readFileSync(holder, "utf8");
    try {
      await said;
      const waitLine = stdout.split("\n").find((l) => l.includes(`waiting up to ${bound}s`));
      // The wait names t-2 as the holder, not t-4 or t-6, which it says aren't counted.
      expect(waitLine, stdout).toMatch(/\b1 live slices, held by t-2\b.*budget 1; RISA_MAX_SLICES/);
      expect(waitLine).not.toMatch(/t-4|t-6/);
      expect(waitLine).toMatch(/number 1 in the queue/);
      expect(stdout).toMatch(/Not counted.*t-4.*t-6/);
      expect(stdout.match(repeatOut)?.[0]).toMatch(/after \d+s \(1 of 1 live, held by t-2\b.*\)/);
      // Waiting, it has made nothing yet.
      expect(existsSync(join(loops, "t-7"))).toBe(false);
      // The holder's session ends: the slot frees, and the start goes on at its next poll.
      writeFileSync(holder, JSON.stringify({ ...JSON.parse(kept), ended: new Date().toISOString() }));
      expect(await exited, `${stdout}${stderr}`).toBe(0);
    } finally {
      writeFileSync(holder, kept);
    }
    // The start comes after the wait, and its last line names the wait.
    const lines = stdout.split("\n").filter(Boolean);
    const freed = lines.findIndex((l) => /A slice slot came free \(0 of 1\)/.test(l));
    expect(freed, stdout).toBeGreaterThan(-1);
    expect(lines.findIndex((l) => l.startsWith("started headless: slice-t-7"))).toBeGreaterThan(freed);
    expect(lines.at(-1)).toMatch(/slice slot/);
    // t-7, cut from prd/t after the merge with no commits of its own, isn't merged: it holds one.
    // A budget of three: t-2 and t-7 are live, so the reading new.sh's wait polls is ok, not full
    // (RISA-3109: read here, not through a second full start, which cost the case its time limit).
    const reading = run("node", [join(main, "loops/scheduling/slice-budget.ts"), "--main", main], {
      ...gate,
      RISA_MAX_SLICES: "3",
    }).stdout.trim();
    const [word, count, , , holders] = reading.split(" ");
    expect([word, count], reading).toEqual(["ok", "2"]);
    expect(
      holders
        .replace(/\(\w+\)/g, "")
        .split(",")
        .sort(),
    ).toEqual(["t-2", "t-7"]);
  });

  // RISA-3527: a --continue start through commands/new.sh waited for its slot there, then again in
  // the slice prompt, whose wait lines slice-front.ts swallowed.
  describe("a --continue start's slot wait", () => {
    // The one slot of the budget is another slice's.
    beforeEach(() => void live(2));
    const full = (/** @type {string} */ queue) => ({
      RISA_LOAD_GATE: "",
      RISA_LEASES: "",
      RISA_LOAD_FILE: calm(root),
      RISA_MAX_SLICES: "1",
      RISA_SLICE_WAIT: "2",
      RISA_LOAD_POLL: "0.1",
      RISA_SLICE_QUEUE: queue,
      STUB_REAL_PROMPT: "1",
    });

    it("through commands/new.sh, holding its own claim with the budget full of others, waits no second time", () => {
      const queue = join(root, "queue-held");
      claimSlot(queue, join(loops, "t-3"), () => ({ state: "ok", budget: 1, held: [] }));
      expect(readClaims(queue).map((c) => c.path)).toEqual([slicePath(join(loops, "t-3"))]);
      // The claim new.sh found is gone by the prompt (a racing start of the slice spent it):
      // the prompt reads the budget no second time.
      const r = newSh(["slice", "t", "3", "--continue"], { ...full(queue), STUB_DROP_CLAIMS: "1" });
      expect(r.status, r.out).toBe(0);
      expect(r.stdout).toContain("started headless: slice-t-3");
      expect(r.out).not.toMatch(/slice slot/);
      expect(bgCalls().at(-1).args.at(-1)).toContain("t-3");
    });

    it("run alone with no claim, the slice prompt still waits, and its wait line reaches stderr", () => {
      worktree(4);
      const r = runGroup(
        "node",
        [join(main, "loops/commands/slice-front.ts"), "start", "t", "4", "--continue"],
        {
          cwd: main,
          env: { ...env, ...full(join(root, "queue-alone")), RISA_SLICE_WAIT: "1" },
          encoding: "utf8",
        },
      );
      expect(r.status, `${r.stdout}${r.stderr}`).toBe(0);
      expect(r.stdout).toContain("started headless: slice-t-4");
      expect(r.stderr).toMatch(/slice t-4: waiting up to 1s for a slice slot/);
    });
  });

  /** A project whose topics' plans are the store's: topic s, its slice 1 and 2; a git that logs each fetch of the store. */
  const storeTopic = () => {
    const remote = join(root, "store.git");
    expect(runGroup("git", ["init", "-q", "--bare", "-b", "main", remote]).status).toBe(0);
    const seed = {
      "sample/s-plan.md":
        "# Plan: S\n\n## Slice 1: Jam\n\nStack: no · Reads: none · Tests: unit\n\n## Slice 2: Plum\n\nStack: no · Reads: none · Tests: unit · Model: sonnet\n",
      "sample/backlog.md":
        "# Backlog\n\n## PRDs\n\n| PRD | Flags | After | Hot files | Doc and notes |\n| --- | --- | --- | --- | --- |\n" +
        "| `s` | — | — | — | the store topic |\n| `r` | replan | — | — | to plan again |\n\n## Items\n\n" +
        "### B-7 · feature · Plum jam\n\n- status: in-progress\n- prd: s\n",
    };
    const identity = Object.fromEntries(
      ["AUTHOR", "COMMITTER"].flatMap((w) => [
        [`GIT_${w}_NAME`, "Test"],
        [`GIT_${w}_EMAIL`, "test@example.com"],
      ]),
    );
    for (const [k, v] of Object.entries(identity)) vi.stubEnv(k, v);
    try {
      storeFor(remote, { env: { RISA_INBOX_STORE: join(root, "clones-seed") } }).writeFiles(
        Object.keys(seed),
        () => seed,
        "seed",
        { log: () => {} },
      );
    } finally {
      vi.unstubAllEnvs();
    }
    const config = join(root, "store-config.json");
    writeFileSync(
      config,
      JSON.stringify({
        ...JSON.parse(readFileSync(/** @type {string} */ (env.RISA_CONFIG), "utf8")),
        name: "sample",
        inbox: { repo: remote, planning: true },
      }),
    );
    git(main, "branch", "prd/s");
    git(main, "branch", "prd/r");
    // A git first on the PATH logs each fetch in the store's clone; the backlog command, each run.
    const bin = join(root, "store-bin");
    const log = join(root, "store-calls");
    mkdirSync(bin);
    const realGit = String(runGroup("sh", ["-c", "command -v git"], { encoding: "utf8" }).stdout).trim();
    writeFileSync(
      join(bin, "git"),
      `#!/bin/sh\ncase "$*" in *clones/*" fetch "*) echo fetch >> '${log}'; [ ! -f '${bin}/meanwhile' ] || sh '${bin}/meanwhile' ;; esac\nexec '${realGit}' "$@"\n`,
    );
    chmodSync(join(bin, "git"), 0o755);
    const cli = join(main, "loops/commands/backlog-front.ts");
    const realCli = readFileSync(cli, "utf8");
    writeFileSync(
      cli,
      `import { appendFileSync } from "node:fs";\nappendFileSync(${JSON.stringify(log)}, "backlog " + process.argv.slice(2).join(" ") + "\\n");\nprocess.exit(1);\n`,
    );
    const extra = {
      RISA_CONFIG: config,
      RISA_INBOX_STORE: join(root, "clones"),
      PATH: `${bin}:${env.PATH}`,
      STUB_REAL_PROMPT: "1",
      // Every session's launch syncs its memory (session.sh), no read of the slice's start.
      RISA_MEMORY_SYNC: "off",
    };
    // The brief's drop, after the start's line (RISA-4485), is a store write of its own.
    const briefHome = join(main, "loops/store/brief-home.ts");
    const realBriefHome = readFileSync(briefHome, "utf8");
    const plan = join(loops, "s-1/plans/s-plan.md");
    const later = seed["sample/s-plan.md"].replace("Slice 1: Jam", "Slice 1: Jam, the rerun");
    const save = (/** @type {string} */ text, topic = "s") => {
      for (const [k, v] of Object.entries(identity)) vi.stubEnv(k, v);
      try {
        storeFor(remote, { env: { RISA_INBOX_STORE: join(root, "clones-seed") } }).write(
          `sample/${topic}-plan.md`,
          () => text,
          "a later plan",
          { log: () => {} },
        );
      } finally {
        vi.unstubAllEnvs();
      }
    };
    return {
      ...{ remote, seed, bin, log, cli, realCli, extra },
      ...{ briefHome, realBriefHome, plan, later, save },
    };
  };

  // RISA-4554: a start ran `prd list`, `plans show`, `plans pull` and `list --prd` as a backlog
  // command each, and three of them fetched the store.
  // Three starts and a rerun in one store: twice a case's limit.
  it(
    "a start of a store topic fetches the store once and starts no backlog command",
    { timeout: scaledWait(120_000) },
    () => {
      const { remote, seed, bin, log, extra, briefHome, realBriefHome, plan, later, save } = storeTopic();
      writeFileSync(briefHome, "");
      const r = newSh(["slice", "s", "1"], extra);
      expect(r.status, r.out).toBe(0);
      expect(r.stdout, r.out).toContain("started headless: slice-s-1");
      expect(readFileSync(log, "utf8"), r.out).toBe("fetch\n");
      // What each read was for: the store's plan in the worktree, and the topic's item in the prompt.
      expect(readFileSync(join(loops, "s-1/plans/s-plan.md"), "utf8")).toBe(seed["sample/s-plan.md"]);
      expect(bgCalls().at(-1).args.at(-1)).toContain("B-7");
      // A session that goes on reads the plan as saved since (RISA-5744); a copy with edits of its own is kept, and nothing starts.
      save(later);
      // A session that goes on reads its brief there.
      writeFileSync(briefHome, realBriefHome);
      const again = newSh(["slice", "s", "1", "--restart"], extra);
      expect(again.status, again.out).toBe(0);
      expect(readFileSync(plan, "utf8")).toBe(later);
      expect(bgCalls().at(-1).args.at(-1)).toContain("Jam, the rerun");
      let live = record("slice-s-1");
      let starts = bgCalls().length;
      /** A restart that can't have the saved plan starts nothing and leaves the session it would have ended. */
      const refusedFor = (/** @type {string} */ why, more = {}) => {
        const r = newSh(["slice", "s", "1", "--restart"], { ...extra, ...more });
        expect(r.status, r.out).toBe(3);
        expect(r.out).toContain("nothing started");
        expect(r.out).toContain(why);
        expect(bgCalls()).toHaveLength(starts);
        expect(record("slice-s-1")).toEqual(live);
      };
      // Its successor up by then, and in no list yet, so read as dead: not this restart's to stop.
      const theirs = {
        ...JSON.parse(readFileSync(join(loops, ".sessions/slice-s-1.json"), "utf8")),
        bgId: "0000feed",
        pid: 1,
        // Written before the restart below begins, so ahead of it.
        started: new Date(Date.now() + 3_600_000).toISOString(),
      };
      const own = readFileSync(join(loops, ".sessions/slice-s-1.json"), "utf8");
      writeFileSync(
        join(bin, "meanwhile"),
        `cat > '${join(loops, ".sessions/slice-s-1.json")}' <<'END'\n${JSON.stringify(theirs)}\nEND\n`,
      );
      const late = newSh(["slice", "s", "1", "--restart"], extra);
      expect(late.status, late.out).toBe(3);
      expect(late.out).toContain("nothing started");
      expect(bgCalls()).toHaveLength(starts);
      rmSync(join(bin, "meanwhile"));
      // The same where it came up while the command that asks was still at its checks, or at its wait for a slot.
      // Begun over a second before new.sh is: the command's time is bin/risa's own, kept through each exec.
      mkdirSync(join(main, "bin"), { recursive: true });
      copyFileSync(join(HERE, "../bin/risa"), join(main, "bin/risa"));
      const started = JSON.stringify({ ...theirs, started: "NOW" });
      const waited = run(
        "bash",
        [
          "-c",
          `now=$(date -u +%Y-%m-%dT%H:%M:%S.000Z); printf '%s' "\${1/NOW/$now}" > "$2"; sleep 1.2; exec bash "$3" --no-pin slice s 1 --restart`,
          "_",
          started,
          join(loops, ".sessions/slice-s-1.json"),
          join(main, "bin/risa"),
        ],
        extra,
      );
      expect(waited.status, waited.out).toBe(3);
      expect(waited.out).toContain("nothing started");
      expect(record("slice-s-1").bgId).toBe("0000feed");
      expect(bgCalls()).toHaveLength(starts);
      writeFileSync(join(loops, ".sessions/slice-s-1.json"), own);
      // A rotation that begins while the store is fetched: its session isn't this restart's to stop.
      const file = join(loops, ".sessions/slice-s-1.json");
      const before = readFileSync(file, "utf8");
      const during = JSON.stringify({ ...JSON.parse(before), rotating: new Date().toISOString() });
      writeFileSync(join(bin, "meanwhile"), `cat > '${file}' <<'END'\n${during}\nEND\n`);
      const taken = newSh(["slice", "s", "1", "--restart"], extra);
      expect(taken.status, taken.out).toBe(3);
      expect(bgCalls()).toHaveLength(starts);
      rmSync(join(bin, "meanwhile"));
      writeFileSync(file, before);
      // The store away: the last fetched copy may lack what was saved since.
      renameSync(remote, `${remote}.away`);
      refusedFor("can't be fetched");
      // Nor is a worktree whose first pull failed, with no word of the store's copy, taken for a repo topic's.
      const gitDir = git(join(loops, "s-1"), "rev-parse", "--absolute-git-dir").trim();
      renameSync(join(gitDir, "risa-plans/s.base"), join(gitDir, "s.base"));
      refusedFor("can't be fetched");
      renameSync(join(gitDir, "s.base"), join(gitDir, "risa-plans/s.base"));
      renameSync(`${remote}.away`, remote);
      // A saved plan its prompt would refuse, which is asked for only once the old session is stopped.
      save(
        later.replace(
          "Stack: no · Reads: none · Tests: unit\n\n## Slice 2",
          "Stack: no · Reads: none · Tests: unit · Model: typo\n\n## Slice 2",
        ),
      );
      refusedFor("slice 1");
      // One made in a project that isn't here.
      save(later.replace("Tests: unit\n\n## Slice 2", "Tests: unit · Repo: cellar\n\n## Slice 2"));
      refusedFor("cellar");
      save(later.replace("## Slice 1:", "## Slice 3:"));
      refusedFor("no slice 1");
      // The session that goes on still has the plan it works by.
      expect(readFileSync(plan, "utf8")).toBe(later);
      save(later);
      expect(newSh(["slice", "s", "1", "--restart"], extra).status).toBe(0);
      live = record("slice-s-1");
      starts = bgCalls().length;
      writeFileSync(plan, `${later}\nA note of the slice's own.\n`);
      save(later.replace("the rerun", "the second rerun"));
      refusedFor("plans pull s");
      expect(readFileSync(plan, "utf8")).toContain("A note of the slice's own.");
    },
  );

  it(
    "a session that goes on once its old one is gone always starts, told first where its plan isn't the saved one",
    { timeout: scaledWait(120_000) },
    () => {
      const { cli, realCli, extra, plan, later, save } = storeTopic();
      expect(newSh(["slice", "s", "1"], extra).status).toBe(0);
      const front = join(main, "loops/commands/slice-front.ts");
      const stop = [join(main, "loops/sessions/headless.ts"), "stop", "slice-s-1"];
      const stopped = () =>
        expect(run("node", stop, { RISA_SESSIONS_DIR: join(loops, ".sessions") }).status).toBe(0);
      /** The prompt slice N of TOPIC goes on with, its start's further WORDS given. */
      const goesOn = (/** @type {string[]} */ words, topic = "s") => {
        const r = run("node", [front, "start", topic, "1", "--continue", ...words], extra);
        expect(r.status, r.out).toBe(0);
        return /** @type {string} */ (bgCalls().at(-1).args.at(-1));
      };
      // A note of its own in the copy, and its old session ended by the rotation.
      writeFileSync(plan, `${later}\nA note of the slice's own.\n`);
      save(later.replace("the rerun", "the second rerun"));
      stopped();
      const next = goesOn(["--rotation"]);
      expect(next.split("\n")[0]).toContain("plans pull s");
      expect(next).toContain("Jam, the rerun");
      // The copy's own edit makes no prompt: it still starts, told to put the plan right and how it then goes on.
      writeFileSync(
        plan,
        later.replace("Tests: unit\n\n## Slice 2", "Tests: unit · Model: typo\n\n## Slice 2"),
      );
      stopped();
      const unread = goesOn(["--rotation"]);
      expect(unread.split("\n")[0]).toContain("plans pull s");
      expect(unread).toContain("typo");
      // What it is told to run prints its prompt once the plan is right, live as it is by then; another's agent is refused.
      const again =
        /run `(RISA_SLICE_OWN_START=1 .+? slice s 1 --continue)`/.exec(unread)?.[1] ?? "none told";
      // By path the launching release's, whatever the worktree pins.
      expect(again).toContain(`bash ${join(main, "loops/prompt.sh")} slice s 1`);
      writeFileSync(plan, later);
      const asked = (/** @type {string} */ line) =>
        // In its own worktree, as that session runs it.
        run("bash", ["-c", 'cd "$1" && eval "$2"', "_", join(loops, "s-1"), line], extra);
      // A session of another program waits in the foreground: its line names no RISA_SLICE_HEADLESS.
      for (const line of [again, again.replace("RISA_SLICE_HEADLESS=1 ", "")]) {
        const mine = asked(line);
        expect(mine.status, mine.out).toBe(0);
        expect(mine.out).toContain("Jam, the rerun");
      }
      const bare = asked(again.replace(/^.*?(?=bash )/, "RISA_SESSION_NAME=slice-s-1 "));
      expect(bare.out).toContain("runs headless as slice-s-1");
      // The same where the saved plan has no such slice now, or one its prompt would refuse: told so first, it goes on
      // by the copy its worktree has (RISA-5768).
      const older = later.replace("the rerun", "the older rerun");
      const pull = [
        join(main, "loops/commands/backlog-front.ts"),
        "plans",
        "pull",
        "s",
        "--dir",
        join(loops, "s-1"),
      ];
      writeFileSync(cli, realCli);
      for (const [gone, why] of [
        [later.replace("## Slice 1:", "## Slice 3:"), "no slice 1"],
        [later.replace("Tests: unit\n\n## Slice 2", "Tests: unit · Model: typo\n\n## Slice 2"), "typo"],
        [later.replace("Tests: unit\n\n## Slice 2", "Tests: unit · Repo: cellar\n\n## Slice 2"), "cellar"],
      ]) {
        save(older);
        rmSync(plan);
        const pulled = run("node", pull, extra);
        expect(pulled.status, pulled.out).toBe(0);
        expect(readFileSync(plan, "utf8")).toBe(older);
        save(gone);
        stopped();
        const prompt = goesOn(["--rotation"]);
        expect(prompt.split("\n")[0]).toContain(why);
        expect(prompt).toContain("Jam, the older rerun");
        expect(readFileSync(plan, "utf8")).toBe(older);
      }
      // A fix topic's, whose prompt refuses a slice its plan hasn't: by the section its copy keeps.
      const fixes = join(loops, "fixes-s-1");
      git(main, "worktree", "add", "-q", "-b", "slice/fixes-s/1", fixes, "prd/s");
      save(later, "fixes-s");
      const [command, ...words] = pull;
      const got = run("node", [command, ...words.slice(0, 2), "fixes-s", "--dir", fixes], extra);
      expect(got.status, got.out).toBe(0);
      save(later.replace("## Slice 1:", "## Slice 3:"), "fixes-s");
      const kept = goesOn(["--rotation"], "fixes-s");
      expect(kept.split("\n")[0]).toContain("slice 1");
      expect(kept).toContain("Jam, the rerun");
      // With no copy at all it still starts, the refusal ahead of the brief it was handed.
      rmSync(join(fixes, "plans/fixes-s-plan.md"));
      const brief = join(root, "brief.md");
      writeFileSync(brief, "Fictional brief: the lid is left.\n");
      expect(
        run("node", [join(main, "loops/sessions/headless.ts"), "stop", "slice-fixes-s-1"], {
          RISA_SESSIONS_DIR: join(loops, ".sessions"),
        }).status,
      ).toBe(0);
      const briefed = goesOn(["--rotation", "--brief", brief], "fixes-s");
      expect(briefed.split("\n")[0]).toContain("slice 1");
      expect(briefed).toContain("the lid is left");
      expect(briefed).toContain("slice fixes-s 1 --continue`");
      save(later);
      // A rerun has stopped the session it follows, so it starts on Opus over the copy's own note, told first.
      const second = newSh(["slice", "s", "2"], extra);
      expect(second.status, second.out).toBe(0);
      expect(record("slice-s-2").model).toBe("sonnet");
      const its = join(loops, "s-2/plans/s-plan.md");
      writeFileSync(its, `${later}\nA note of the slice's own.\n`);
      save(later.replace("the rerun", "the second rerun"));
      const rerun = newSh(["slice", "s", "2", "--redo", "check-failed-twice"], extra);
      expect(rerun.status, rerun.out).toBe(0);
      expect(record("slice-s-2").model).toBe("opus");
      expect(bgCalls().at(-1).args.at(-1).split("\n")[0]).toContain("plans pull s");
      expect(readFileSync(its, "utf8")).toContain("A note of the slice's own.");
      // A rerun with no worktree of the slice or the topic goes by the store's plan (RISA-4925).
      const redo = run(
        "node",
        [join(main, "loops/commands/slice-front.ts"), "redo", "fixes-s", "2", "check-failed-twice"],
        extra,
      );
      expect(redo.out).toContain("slice 2 of fixes-s reruns on opus (check-failed-twice)");
      // And the registry's rows: a topic to plan again gets no slice.
      const refused = newSh(["slice", "r", "1"], extra);
      expect(refused.status, refused.out).toBe(1);
      expect(refused.out).toContain("r is flagged replan");
    },
  );

  it("restarts a slice v0.43.1 started, stopping its session first, with the --continue prompt and its hand-off kept, then reruns it", () => {
    const old = realpathSync(unpackRelease("v0.43.1"));
    try {
      worktree(2);
      const theirs = run("node", [join(old, "loops/sessions/slice-session.ts"), "start", "t", "2"]);
      expect(theirs.status, theirs.out).toBe(0);
      const first = record("slice-t-2");
      expect(first).toMatchObject({ release: "0.43.1", model: "sonnet" });
      expect(launcher(["live", "t", "2"]).status).toBe(0);

      const handoff = handoffPath(main, "t", 2);
      mkdirSync(join(handoff, ".."), { recursive: true });
      writeFileSync(handoff, "{}\n");
      const before = calls().length;
      const again = newSh(["slice", "t", "2", "--restart"]);
      expect(again.status, again.out).toBe(0);
      expect(again.stdout).toContain("started headless: slice-t-2");
      const after = calls().slice(before);
      const stopAt = after.findIndex((c) => c.args[0] === "stop" && c.args[1] === first.bgId);
      const bgAt = after.findIndex((c) => c.args[0] === "--bg");
      expect(stopAt).toBeGreaterThanOrEqual(0);
      expect(bgAt).toBeGreaterThan(stopAt);
      expect(after[bgAt].args.at(-1).startsWith("PROMPT slice t 2 --continue\n")).toBe(true);
      expect(existsSync(handoff)).toBe(true);
      expect(launcher(["live", "t", "2"]).status).toBe(0);
      const second = record("slice-t-2");
      expect(second.bgId).not.toBe(first.bgId);
      expect(second.release ?? "").not.toBe("0.43.1");

      // The rerun, here of a slice whose session this Risa started and is live.
      const rerun = newSh(["slice", "t", "2", "--redo", "check-failed-twice"]);
      expect(rerun.status, rerun.out).toBe(0);
      expect(rerun.out).toContain("slice 2 of t reruns on opus (check-failed-twice)");
      expect(record("slice-t-2")).toMatchObject({ model: "opus", kind: "slice", topic: "t" });
    } finally {
      rmSync(old, { recursive: true, force: true });
    }
  });
});
