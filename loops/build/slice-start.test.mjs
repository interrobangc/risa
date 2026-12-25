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
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { storeFor } from "../store/private-store-write.ts";
import { stubHookConfig } from "../test-support/config-fixture.mjs";
import { claimSlot, readClaims, slicePath } from "../scheduling/slice-claims.ts";
import { handoffPath } from "./handoff.ts";
import { handoffMarker, recordName } from "./slice-name.ts";
import { headlessPrompt } from "./slice-start.ts";
import { unpackRelease } from "../test-support/last-release.ts";
import { standIn } from "../test-support/stand-in.ts";
import { copyBacklog } from "../test-support/test-backlog-files.mjs";
import { BASE, scaledWait } from "../test-support/test-limits.mjs";
import { copyLoopsFolders, loopsCopyFilter } from "../test-support/test-loops-files.mjs";
import { runGroup, spawnGroup, tempDir } from "../test-support/test-temp.mjs";

vi.setConfig({ hookTimeout: scaledWait(BASE.hookTimeout) });

const HERE = new URL("..", import.meta.url).pathname;

describe("the pure parts", () => {
  it("headlessPrompt puts the brief first, the slice prompt, then the addendum with the marker for n", () => {
    const text = headlessPrompt({ prompt: "THE SLICE PROMPT\n", brief: "THE BRIEF\n", n: 2 });
    expect(text.startsWith("THE BRIEF\n\nTHE SLICE PROMPT\n\n")).toBe(true);
    const addendum = text.slice(text.indexOf("THE SLICE PROMPT") + "THE SLICE PROMPT".length);
    expect(addendum).toContain("`Hand-off: slice 2`");
    expect(addendum).toContain("risa rotate --self --brief <file>");
    expect(addendum).toMatch(/headless/);
    expect(handoffMarker(2)).toBe("Hand-off: slice 2");
    const plain = headlessPrompt({ prompt: "P", n: 7 });
    expect(plain.startsWith("P\n\n")).toBe(true);
    expect(plain).toContain("`Hand-off: slice 7`");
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
  /** @type {string} */ let root;
  /** @type {string} */ let main;
  /** @type {string} */ let loops;
  /** @type {string} */ let state;
  /** @type {string} */ let claudeHome;
  /** @type {string} */ let listing;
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

  beforeAll(() => {
    root = realpathSync(tempDir("slice-session-test-"));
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
    sleeper = standIn();
    listing = join(root, "machine-slice.json");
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
      RISA_HEADLESS_WAIT: "2",
      STUB_STATE: state,
      STUB_PID: String(sleeper.pid),
    };
    for (const k of ["RISA_CONFIG_FOUND", "RISA_MAIN", "CLAUDE_CONFIG_DIR", "RISA_CROSS_HOME"]) delete env[k];
    execFileSync("git", ["init", "-q", "-b", "dev", main]);
    for (const [k, v] of [
      ["user.email", "test@example.com"],
      ["user.name", "Test"],
      ["commit.gpgsign", "false"],
    ])
      git(main, "config", k, v);
    mkdirSync(join(main, "loops"), { recursive: true });
    for (const f of readdirSync(HERE).filter((f) => loopsCopyFilter(f) || f.endsWith(".json")))
      copyFileSync(join(HERE, f), join(main, "loops", f));
    copyLoopsFolders(join(main, "loops"));
    // The stub prompt.sh: which prompt it was asked for; with STUB_REAL_PROMPT, the real one's
    // (STUB_DROP_CLAIMS first removes the slot claims, as a racing start of the slice spends them).
    copyFileSync(join(HERE, "prompt.sh"), join(main, "loops/prompt-real.sh"));
    writeFileSync(
      join(main, "loops/prompt.sh"),
      '#!/usr/bin/env bash\n[[ -z $STUB_DROP_CLAIMS ]] || rm -rf "$RISA_SLICE_QUEUE/.claims"\n[[ -z $STUB_REAL_PROMPT ]] || exec bash "$(dirname "$0")/prompt-real.sh" "$@"\necho "PROMPT $*"\n',
    );
    // Every backlog/ module, with the .ts files their doors load (copyBacklog follows them).
    const backlogRoots = readdirSync(join(HERE, "../backlog"))
      .filter((f) => f.endsWith(".mjs") && !f.endsWith(".test.mjs"))
      .map((f) => `backlog/${f}`);
    copyBacklog(main, { roots: [...backlogRoots, "loops/commands/start-read.ts"] });
    env.RISA_CONFIG = stubHookConfig(main);
    writeFileSync(join(main, ".gitignore"), ".loops/\n.env\n.env.*\n.postgres/\n");
    mkdirSync(join(main, "plans"));
    writeFileSync(join(main, "plans/t-plan.md"), PLAN);
    git(main, "add", ".");
    git(main, "commit", "-q", "-m", "chore: init");
    git(main, "branch", "prd/t");
    git(main, "checkout", "-q", "prd/t");
    mkdirSync(join(main, "db"), { recursive: true });
    mkdirSync(join(main, "web"), { recursive: true });
    writeFileSync(join(main, "db/.env"), 'DATABASE_URL="x"\nSEED_USER_PASSWORD="pw-fictional"\n');
    writeFileSync(join(main, "web/.env"), 'BETTER_AUTH_URL="x"\nCRON_SECRET="s"\n');
    // The orchestrator's record: its config folder is the slice's.
    mkdirSync(join(loops, ".sessions"), { recursive: true });
    writeFileSync(
      join(loops, ".sessions/prd-t.json"),
      JSON.stringify({ kind: "prd", topic: "t", configDir: claudeHome }),
    );
  }, scaledWait(60_000));
  afterAll(() => {
    if (root) rmSync(root, { recursive: true, force: true });
  });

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
    expect(prompt).toContain("`Hand-off: slice 2`");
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

  it("restart stops the session, then launches one with the --continue prompt, keeping the hand-off", () => {
    const handoff = handoffPath(main, "t", 2);
    mkdirSync(join(handoff, ".."), { recursive: true });
    writeFileSync(handoff, "{}\n");
    const bgId = record("slice-t-2").bgId;
    const before = calls().length;
    const r = newSh(["slice", "t", "2", "--restart"]);
    expect(r.status, r.out).toBe(0);
    expect(r.stdout).toContain("started headless: slice-t-2");
    const after = calls().slice(before);
    const stopAt = after.findIndex((c) => c.args[0] === "stop" && c.args[1] === bgId);
    const bgAt = after.findIndex((c) => c.args[0] === "--bg");
    expect(stopAt).toBeGreaterThanOrEqual(0);
    expect(bgAt).toBeGreaterThan(stopAt);
    expect(after[bgAt].args.at(-1).startsWith("PROMPT slice t 2 --continue\n")).toBe(true);
    expect(existsSync(handoff)).toBe(true);
    expect(launcher(["live", "t", "2"]).status).toBe(0);
  });

  it("live exits 1 once the record has ended; a fresh start removes the old hand-off", () => {
    const handoff = handoffPath(main, "t", 2);
    expect(
      run("node", [join(main, "loops/sessions/headless.ts"), "stop", "slice-t-2"], {
        RISA_SESSIONS_DIR: join(loops, ".sessions"),
      }).status,
    ).toBe(0);
    expect(launcher(["live", "t", "2"]).status).toBe(1);
    expect(existsSync(handoff)).toBe(true);
    const r = launcher(["start", "t", "2"]);
    expect(r.status, r.out).toBe(0);
    expect(r.stdout).toContain("started headless: slice-t-2");
    expect(existsSync(handoff)).toBe(false);
    expect(bgCalls().at(-1).args.at(-1).startsWith("PROMPT slice t 2\n")).toBe(true);
    // A start while it is live starts nothing, and commands/new.sh's says so too (RISA-3511).
    const held = `nothing started: slice-t-2 is already live (session ${record("slice-t-2").bgId}`;
    for (const again of [
      launcher(["start", "t", "2", "--continue"]),
      newSh(["slice", "t", "2", "--continue"]),
    ]) {
      expect(again.status, again.out).toBe(3);
      expect(again.stdout).toContain(held);
    }
  });

  it("a --bg that fails prints headless launch failed, and commands/new.sh still exits 0", () => {
    const r = newSh(["slice", "t", "4"], { STUB_BG_FAIL: "1" });
    expect(r.status, r.out).toBe(0);
    expect(existsSync(join(loops, "t-4"))).toBe(true);
    expect(r.stdout).toMatch(/headless launch failed: .*Workspace not trusted.*; spawn its agent as usual/);
    expect(existsSync(join(loops, ".sessions/slice-t-4.json"))).toBe(false);
    expect(launcher(["live", "t", "4"]).status).toBe(1);
  });

  it("a start held by a full slice budget says so before started headless, and its last line names the wait", () => {
    // slice-t-2 is live: a budget of one holds slice 5 for its one-second bound.
    expect(launcher(["live", "t", "2"]).status).toBe(0);
    const r = newSh(["slice", "t", "5"], {
      RISA_LOAD_GATE: "",
      RISA_LEASES: "",
      RISA_LOAD_BUSY: "100000",
      RISA_MAX_SLICES: "1",
      RISA_SLICE_WAIT: "1",
      RISA_LOAD_POLL: "1",
    });
    expect(r.status, r.out).toBe(0);
    const lines = r.stdout.split("\n").filter(Boolean);
    const waitAt = lines.findIndex((l) => /waiting up to 1s/.test(l));
    const startedAt = lines.findIndex((l) => l.startsWith("started headless: slice-t-5"));
    expect(waitAt, r.out).toBeGreaterThanOrEqual(0);
    expect(startedAt, r.out).toBeGreaterThan(waitAt);
    expect(lines.at(-1)).toMatch(/slice slot/);
    // A wait ending before the repeat interval (60s by default) prints no repeat line.
    expect(r.out).not.toMatch(/still waiting/i);
  });

  // RISA-2664: a fixed 6 s wait raced its own polls (each a node child, seconds under load), so
  // a loaded run gave up before a second poll and printed no repeat line. The wait's bound is now
  // a scaled ceiling: the start runs until both repeat lines are out, then t-2's slot frees.
  it("a wait past the repeat interval says it is still waiting, with the seconds waited and the holders (RISA-2487)", async () => {
    expect(launcher(["live", "t", "2"]).status).toBe(0);
    const bound = Math.ceil(scaledWait(30_000) / 1000);
    const child = spawnGroup("bash", [join(main, "loops/commands/new.sh"), "slice", "t", "6"], {
      cwd: main,
      limit: bound + 60,
      env: {
        ...env,
        RISA_LOAD_GATE: "",
        RISA_LEASES: "",
        RISA_LOAD_BUSY: "100000",
        RISA_MAX_SLICES: "1",
        RISA_SLICE_WAIT: String(bound),
        RISA_LOAD_POLL: "1",
        RISA_SLICE_WAIT_EVERY: "1",
        // The slot it takes is claimed in a queue of its own: the cases after it read none.
        RISA_SLICE_QUEUE: join(root, "queue-repeat"),
      },
    });
    let stdout = "";
    let stderr = "";
    const repeatOut = /^Still waiting for a slice slot after .*$/m;
    // The same line reaches stderr through progress, for a caller whose stdout is held.
    const repeatErr = /slice t-6: still waiting for a slice slot after \d+s/;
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
    // The slots' holders (t-2, and t-5 from the case before), their records as they stand.
    const sessions = join(loops, ".sessions");
    const kept = new Map(
      readdirSync(sessions)
        .filter((f) => /^slice-t-\d+\.json$/.test(f) && f !== "slice-t-6.json")
        .map((f) => [join(sessions, f), readFileSync(join(sessions, f), "utf8")]),
    );
    try {
      await said;
      expect(stdout.match(repeatOut)?.[0]).toMatch(/after \d+s \(\d+ of 1 live, held by .*t-2.*\)/);
      // The holders' sessions end: the slots free, and the start goes on at its next poll.
      const ended = new Date().toISOString();
      for (const [f, text] of kept) writeFileSync(f, JSON.stringify({ ...JSON.parse(text), ended }));
      expect(await exited, `${stdout}${stderr}`).toBe(0);
      expect(stdout).toContain("started headless: slice-t-6");
    } finally {
      for (const [f, text] of kept) writeFileSync(f, text);
    }
    expect(launcher(["live", "t", "2"]).status).toBe(0);
  });

  // RISA-2722: dead and merged slices' records held slots ("8 of 6 live"), so starts sat for minutes.
  it("a dead slice's record and a merged slice hold no slot; live ones do, and a full wait names them", () => {
    // t-5's session is gone; t-6 has landed on prd/t by a --no-ff merge; t-2 is live.
    const dead = spawnSync("true").pid;
    const rec5 = join(loops, ".sessions/slice-t-5.json");
    writeFileSync(rec5, JSON.stringify({ ...record("slice-t-5"), pid: dead }));
    // Gone from the daemon too: a row there would read it moved, and live (RISA-3458).
    const rows = join(/** @type {string} */ (env.STUB_STATE), "rows.json");
    const bg5 = record("slice-t-5").bgId;
    writeFileSync(rows, JSON.stringify(JSON.parse(readFileSync(rows, "utf8")).filter((r) => r.id !== bg5)));
    const t6 = join(loops, "t-6");
    writeFileSync(join(t6, "six.txt"), "six\n");
    git(t6, "add", "six.txt");
    git(t6, "commit", "-q", "-m", "feat(t): six");
    git(main, "merge", "-q", "--no-ff", "-m", "feat(t): merge six", git(t6, "branch", "--show-current"));
    expect(launcher(["live", "t", "2"]).status).toBe(0);
    expect(launcher(["live", "t", "6"]).status).toBe(0);
    const gate = { RISA_LOAD_GATE: "", RISA_LEASES: "", RISA_LOAD_BUSY: "100000", RISA_LOAD_POLL: "1" };
    // A budget of one: t-2 alone fills it, and the wait names it as the holder, not t-5 or t-6.
    const full = newSh(["slice", "t", "7"], { ...gate, RISA_MAX_SLICES: "1", RISA_SLICE_WAIT: "1" });
    expect(full.status, full.out).toBe(0);
    const waitLine = full.stdout.split("\n").find((l) => /waiting up to 1s/.test(l));
    expect(waitLine, full.out).toMatch(/\b1 live slices, held by t-2\b/);
    expect(waitLine).not.toMatch(/t-5|t-6/);
    expect(waitLine).toMatch(/number 1 in the queue/);
    expect(full.stdout).toMatch(/Not counted.*t-5.*t-6/);
    // t-7, cut from prd/t after the merge with no commits of its own, isn't merged: it holds one.
    // A budget of three: t-2 and t-7 are live, so the reading new.sh's wait polls is ok, not full
    // (RISA-3109: read here, not through a second full start, which cost the case its time limit).
    const reading = run("node", [join(main, "loops/scheduling/slice-budget.ts"), "--main", main], {
      ...gate,
      RISA_MAX_SLICES: "3",
    }).stdout.trim();
    const [state, count, , , holders] = reading.split(" ");
    expect([state, count], reading).toEqual(["ok", "2"]);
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
    const full = (/** @type {string} */ queue) => ({
      RISA_LOAD_GATE: "",
      RISA_LEASES: "",
      RISA_LOAD_BUSY: "100000",
      RISA_MAX_SLICES: "1",
      RISA_SLICE_WAIT: "2",
      RISA_LOAD_POLL: "0.1",
      RISA_SLICE_QUEUE: queue,
      STUB_REAL_PROMPT: "1",
    });

    it("through commands/new.sh, holding its own claim with the budget full of others, waits no second time", () => {
      expect(launcher(["live", "t", "2"]).status).toBe(0);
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

  // RISA-4485: the store's copy of the brief is a network call of seconds, up to 20 s, which held
  // the line back. The stubbed store command keeps what stdout already said when it was called.
  it("a headless start prints started headless before its post-start work runs", () => {
    run("node", [join(main, "loops/sessions/headless.ts"), "stop", "slice-t-2"], {
      RISA_SESSIONS_DIR: join(loops, ".sessions"),
    });
    const briefHome = join(main, "loops/store/brief-home.ts");
    const real = readFileSync(briefHome, "utf8");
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
      writeFileSync(briefHome, real);
    }
  });

  // RISA-4554: a start ran `prd list`, `plans show`, `plans pull` and `list --prd` as a backlog
  // command each, and three of them fetched the store.
  it("a start of a store topic fetches the store once and starts no backlog command", () => {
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
      `#!/bin/sh\ncase "$*" in *clones/*" fetch "*) echo fetch >> '${log}' ;; esac\nexec '${realGit}' "$@"\n`,
    );
    chmodSync(join(bin, "git"), 0o755);
    const cli = join(main, "loops/commands/backlog-front.ts");
    const real = readFileSync(cli, "utf8");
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
    const realBrief = readFileSync(briefHome, "utf8");
    writeFileSync(briefHome, "");
    try {
      const r = newSh(["slice", "s", "1"], extra);
      expect(r.status, r.out).toBe(0);
      expect(r.stdout, r.out).toContain("started headless: slice-s-1");
      expect(readFileSync(log, "utf8"), r.out).toBe("fetch\n");
      // What each read was for: the store's plan in the worktree, and the topic's item in the prompt.
      expect(readFileSync(join(loops, "s-1/plans/s-plan.md"), "utf8")).toBe(seed["sample/s-plan.md"]);
      expect(bgCalls().at(-1).args.at(-1)).toContain("B-7");
      // A rerun with no worktree of the slice or the topic goes by the store's plan (RISA-4925).
      const redo = run(
        "node",
        [join(main, "loops/commands/slice-front.ts"), "redo", "s", "2", "check-failed-twice"],
        extra,
      );
      expect(redo.out).toContain("slice 2 of s reruns on opus (check-failed-twice)");
      // And the registry's rows: a topic to plan again gets no slice.
      const refused = newSh(["slice", "r", "1"], extra);
      expect(refused.status, refused.out).toBe(1);
      expect(refused.out).toContain("r is flagged replan");
    } finally {
      writeFileSync(cli, real);
      writeFileSync(briefHome, realBrief);
    }
  });

  it("restarts and reruns a slice v0.43.1 started", () => {
    const old = realpathSync(unpackRelease("v0.43.1"));
    try {
      run("node", [join(main, "loops/sessions/headless.ts"), "stop", "slice-t-2"], {
        RISA_SESSIONS_DIR: join(loops, ".sessions"),
      });
      const theirs = run("node", [join(old, "loops/sessions/slice-session.ts"), "start", "t", "2"]);
      expect(theirs.status, theirs.out).toBe(0);
      const first = record("slice-t-2");
      expect(first).toMatchObject({ release: "0.43.1", model: "sonnet" });
      expect(launcher(["live", "t", "2"]).status).toBe(0);
      expect(launcher(["holder", "t", "2"]).stdout.trim()).toBe(first.bgId);

      const again = newSh(["slice", "t", "2", "--restart"]);
      expect(again.status, again.out).toBe(0);
      expect(calls().map((c) => c.args.slice(0, 2))).toContainEqual(["stop", first.bgId]);
      const second = record("slice-t-2");
      expect(second.bgId).not.toBe(first.bgId);
      expect(second.release ?? "").not.toBe("0.43.1");

      const rerun = newSh(["slice", "t", "2", "--redo", "check-failed-twice"]);
      expect(rerun.status, rerun.out).toBe(0);
      expect(rerun.out).toContain("slice 2 of t reruns on opus (check-failed-twice)");
      expect(record("slice-t-2")).toMatchObject({ model: "opus", kind: "slice", topic: "t" });
    } finally {
      rmSync(old, { recursive: true, force: true });
    }
  });
});
