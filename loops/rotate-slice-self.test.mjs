// A headless slice rotates itself (RISA-912): `rotate --self --brief <f>` from a
// slice worktree whose slice-<topic>-<n> record is the calling session's live
// headless one stops it (headless.ts stop) and starts a fresh one through
// commands/slice-front.ts start --continue, the brief first; any other slice shell is
// refused as before; a fresh start that fails leaves its refusal. Against
// test-support/rotate-fixture.mjs's throwaway repo, with a stub prompt.sh and a stub claude
// that answers `--bg` (a sleeping node process of its own as the session),
// `agents --json` and `stop` (which ends the row's process), logging each call.
import { spawn, spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { MAX_AGE_MS, putBrief } from "./store/brief-home.ts";
import { loadConfig } from "./config/config.ts";
import { processOf } from "./shared/processes.ts";
import { claimPending } from "./sessions/start-claim.ts";
import { BASE, scaledWait } from "./test-support/test-limits.mjs";
import { runGroup } from "./test-support/test-temp.mjs";
import {
  env,
  git,
  loops,
  main,
  root,
  run,
  scripts,
  sessions,
  until,
  useRotateRepo,
} from "./test-support/rotate-fixture.mjs";

vi.setConfig({ hookTimeout: scaledWait(BASE.hookTimeout) });
useRotateRepo();

const STUB = `#!/usr/bin/env node
const fs = require("fs"), path = require("path"), cp = require("child_process");
const S = process.env.SLICE_STATE, a = process.argv.slice(2);
fs.mkdirSync(S, { recursive: true });
fs.appendFileSync(path.join(S, "calls"), JSON.stringify(a) + "\\n");
const file = path.join(S, "rows.json");
const rows = () => (fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : []);
const v = (f) => { const i = a.indexOf(f); return i < 0 ? undefined : a[i + 1]; };
if (a[0] === "--bg") {
  if (process.env.STUB_BG_FAIL) { console.log("Workspace not trusted. Open it once first."); process.exit(1); }
  const sid = v("--session-id"), id = sid.slice(0, 8), name = v("--name") ?? "slice";
  const p = cp.spawn(process.execPath, ["-e", "setTimeout(() => {}, 600000)", S], { detached: true, stdio: "ignore" });
  p.unref();
  console.log("backgrounded · " + id + " · " + name);
  fs.writeFileSync(file, JSON.stringify([...rows(), { pid: p.pid, id, cwd: process.cwd(), kind: "background",
    startedAt: Date.now(), sessionId: sid, name, status: "busy", state: "working" }]));
} else if (a[0] === "agents") {
  console.log(JSON.stringify(rows()));
} else if (a[0] === "stop") {
  const all = rows();
  for (const r of all.filter((r) => r.id === a[1])) try { process.kill(r.pid); } catch {}
  fs.writeFileSync(file, JSON.stringify(all.filter((r) => r.id !== a[1])));
}
`;

const PLAN = `# Plan: W

## Slice 2: Two

Stack: no · Reads: none · Tests: unit · Model: sonnet
`;

const SID = "5d1c2b3a-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
const BG = "5d1c2b3a";
const NAME = "slice-w-2";
// A script's wait knob in whole seconds, scaled for the load as the test limits are (RISA-1251):
// each ends on its event (the record marked rotating, the row seen, the old pid gone), so a
// longer cap costs nothing when idle, and under a full suite's load 5 s ran out.
const secs = (/** @type {number} */ s) => String(Math.ceil(scaledWait(s * 1000) / 1000));

/** @type {string} */ let dir;
/** @type {string} */ let slState;
/** @type {NodeJS.ProcessEnv} */ let slEnv;

beforeAll(() => {
  dir = join(loops, "w-2");
  slState = join(root, "slice-state");
  const stub = join(root, "slice-claude-stub");
  writeFileSync(stub, STUB);
  chmodSync(stub, 0o755);
  // The settings files a headless start reads (the fixture copies only scripts).
  const here = new URL(".", import.meta.url).pathname;
  for (const f of readdirSync(here).filter((f) => f.endsWith(".json")))
    copyFileSync(join(here, f), scripts(f));
  // The stub prompt.sh: which prompt the launcher asked for.
  // ON_PROMPT runs while the prompt is built (the real one waits there for a slice slot).
  writeFileSync(scripts("prompt.sh"), '#!/usr/bin/env bash\neval "${ON_PROMPT:-}"\necho "PROMPT $*"\n');
  const machine = join(root, "machine-slice.json");
  writeFileSync(machine, JSON.stringify({ repos: [{ path: main }], headless: ["slice"] }));
  git(main, "worktree", "add", "-q", "-b", "slice/w/2", dir, "prd/w");
  writeFileSync(join(dir, "plans/w-plan.md"), PLAN);
  slEnv = {
    RISA_CLAUDE_BIN: stub,
    SLICE_STATE: slState,
    RISA_MACHINE_CONFIG: machine,
    RISA_HEADLESS_WAIT: secs(5),
    RISA_ROTATE_WAIT: secs(5),
    // rotate.sh's wait for rotate-into to start (sessions/rotate-facts.ts handoff-wait); the fixture's is a fixed 5.
    RISA_ROTATE_START_WAIT: secs(5),
    RISA_LOAD_GATE: "off",
    RISA_USAGE_DIR: join(root, "usage"),
    RISA_SESSION_NAME: NAME,
    RISA_SESSION_ID: SID,
    RISA_SESSION_PID: "",
    RISA_CONTEXT_HOOK: "",
    CLAUDE_CONFIG_DIR: "",
    RISA_MAIN: "",
  };
});
afterAll(() => {
  git(main, "worktree", "remove", "--force", dir);
  git(main, "branch", "-D", "slice/w/2");
});
beforeEach(() => rmSync(slState, { recursive: true, force: true }));
// The sleeping sessions (the test's and the stub's) and a detached rotate-into: all name the repo's folder.
afterEach(() => {
  spawnSync("pkill", ["-KILL", "-f", `${root}/`]);
});

/** The old session: a sleeping process, its stub row, and its live headless record. */
const oldSession = () => {
  mkdirSync(slState, { recursive: true });
  const p = spawn(process.execPath, ["-e", "setTimeout(() => {}, 600000)", slState], { stdio: "ignore" });
  // Up a while: a restart leaves alone one begun in its own second.
  const started = new Date(Date.now() - 5_000).toISOString();
  writeFileSync(
    join(slState, "rows.json"),
    JSON.stringify([{ pid: p.pid, id: BG, kind: "background", sessionId: SID }]),
  );
  mkdirSync(sessions, { recursive: true });
  writeFileSync(
    join(sessions, `${NAME}.json`),
    JSON.stringify({
      kind: "slice",
      topic: "w",
      pid: p.pid,
      started,
      model: "sonnet",
      dir,
      headless: "true",
      sessionId: SID,
      bgId: BG,
    }),
  );
  return /** @type {number} */ (p.pid);
};
const calls = () =>
  existsSync(join(slState, "calls"))
    ? readFileSync(join(slState, "calls"), "utf8")
        .split("\n")
        .filter(Boolean)
        .map((l) => /** @type {string[]} */ (JSON.parse(l)))
    : [];
const readRec = () => {
  try {
    return JSON.parse(readFileSync(join(sessions, `${NAME}.json`), "utf8"));
  } catch {
    return null;
  }
};
const alive = (/** @type {number} */ pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
const briefFile = () => {
  const f = join(root, "slice brief.md");
  writeFileSync(f, "Fictional brief: the watch test is left.\n");
  return f;
};

describe("a restart beside a rotation (RISA-3511)", () => {
  const launcher = (/** @type {string[]} */ args, /** @type {Record<string, string>} */ extra = {}) =>
    run("commands/slice-front.ts", args, { ...slEnv, ...extra }, dir);
  const writeRec = (/** @type {Record<string, unknown>} */ fields) =>
    writeFileSync(join(sessions, `${NAME}.json`), JSON.stringify({ ...readRec(), ...fields }));
  const starts = () => calls().filter((c) => c[0] === "--bg" || c[0] === "stop");
  const ago = (/** @type {number} */ min) => new Date(Date.now() - min * 60_000).toISOString();

  it("leaves a successor that came up while it waited alone, the record still naming it", () => {
    const pid = oldSession();
    const successor = readRec();
    const at = join(root, "successor.json");
    writeFileSync(at, JSON.stringify(successor));
    // As the restart begins, the record names the predecessor, ended.
    writeRec({ bgId: "0ld", sessionId: "0ld-session", ended: ago(6) });
    const r = launcher(["restart", "w", "2"], {
      ON_PROMPT: `cp "${at}" "${join(sessions, `${NAME}.json`)}"`,
    });
    expect(r.status, r.stdout + r.stderr).toBe(3);
    expect(r.stdout).toContain(`nothing started: ${NAME} is already live (session ${BG}, pid ${pid}`);
    expect(calls().some((c) => c[0] === "--bg")).toBe(false);
    expect(readRec()).toEqual(successor);
    expect(alive(pid)).toBe(true);
  });

  it("stops and restarts the session live as the command began, never one that came up since", () => {
    const pid = oldSession();
    // This process began before that session's record says it did.
    writeRec({ started: new Date().toISOString() });
    const r = launcher(["restart", "w", "2", "--begun-by", String(process.pid)]);
    expect(r.status, r.stdout + r.stderr).toBe(3);
    expect(starts()).toEqual([]);
    expect(alive(pid)).toBe(true);
    // No start to go by: it can't tell, so it stops nothing.
    const unsaid = launcher(["restart", "w", "2", "--begun-by", "99999999"]);
    expect(unsaid.status, unsaid.stdout + unsaid.stderr).toBe(3);
    expect(alive(pid)).toBe(true);
    // Nor by a record that doesn't say when it started, or that can't be read.
    for (const started of [undefined, "0"]) {
      writeRec({ started });
      expect(launcher(["restart", "w", "2"]).status, String(started)).toBe(3);
    }
    const whole = JSON.stringify({ ...readRec(), started: new Date(Date.now() - 5_000).toISOString() });
    writeFileSync(join(sessions, `${NAME}.json`), whole.slice(0, -9));
    expect(launcher(["restart", "w", "2"]).status).toBe(3);
    expect(starts()).toEqual([]);
    expect(alive(pid)).toBe(true);
    writeFileSync(join(sessions, `${NAME}.json`), whole);
    // Nor where the next one's prompt can't be made: that comes before the stop.
    const noPrompt = { ON_PROMPT: "exit 1" };
    const unmade = launcher(["restart", "w", "2"], noPrompt);
    expect(unmade.status, unmade.stdout + unmade.stderr).toBe(3);
    expect(unmade.stdout).toContain(`${NAME} is left as it was`);
    expect(starts()).toEqual([]);
    expect(alive(pid)).toBe(true);
    const again = launcher(["restart", "w", "2"]);
    expect(again.status, again.stdout + again.stderr).toBe(0);
    expect(starts().map((c) => c[0])).toEqual(["stop", "--bg"]);
    expect(readRec().pid).not.toBe(pid);
  });

  it("starts a session that goes on though its prompt can't be made, its old one gone; a fresh start fails", () => {
    oldSession();
    writeRec({ ended: ago(60), pid: 99999999, bgId: undefined });
    const noPrompt = { ON_PROMPT: "exit 1" };
    const fresh = launcher(["start", "w", "2"], noPrompt);
    expect(fresh.status, fresh.stdout + fresh.stderr).toBe(1);
    expect(starts()).toEqual([]);
    const on = launcher(["start", "w", "2", "--continue"], noPrompt);
    expect(on.status, on.stdout + on.stderr).toBe(0);
    expect(starts().map((c) => c[0])).toEqual(["--bg"]);
    const told = starts()[0].at(-1);
    expect(told).toContain("prompt slice w 2 --continue");
    expect(told).toContain("exited 1");
  });

  it("leaves a rotation within the grace alone, and starts past it", () => {
    oldSession();
    writeRec({ ended: ago(1), rotating: true, rotatingAt: ago(1) });
    for (const args of [
      ["restart", "w", "2"],
      ["start", "w", "2", "--continue"],
    ]) {
      const r = launcher(args);
      expect(r.status, r.stdout + r.stderr).toBe(3);
      expect(r.stdout).toContain(`nothing started: ${NAME} is being rotated`);
    }
    expect(starts()).toEqual([]);
    writeRec({ rotatingAt: ago(6) });
    const r = launcher(["restart", "w", "2"]);
    expect(r.status, r.stdout + r.stderr).toBe(0);
    expect(readRec()).toMatchObject({ headless: "true" });
    expect(readRec()).not.toHaveProperty("rotatingAt");
  });

  it("the start claim, the last look before a launch, refuses a session older than its wrapper", () => {
    // In this process too, the daemon read goes to the stub (RISA-3458: a live pid asks it).
    vi.stubEnv("RISA_CLAUDE_BIN", slEnv.RISA_CLAUDE_BIN);
    vi.stubEnv("SLICE_STATE", slState);
    vi.stubEnv("CLAUDE_CONFIG_DIR", join(root, "claim-config"));
    onTestFinished(() => vi.unstubAllEnvs());
    oldSession();
    // A wrapper begun after that session started: only an `alone` claim sees it.
    const wrapper = 424_242;
    const procOf = (/** @type {number} */ p, /** @type {number} */ now) =>
      p === wrapper ? { startedMs: Date.now() + 5000 } : processOf(p, now);
    const claim = (/** @type {"start" | undefined} */ alone) =>
      claimPending(sessions, NAME, wrapper, procOf, Date.now(), alone);
    expect(claim("start")).toMatchObject({ why: expect.stringContaining(BG) });
    expect(existsSync(join(sessions, `${NAME}.pending`))).toBe(false);
    expect(claim(undefined)).toEqual({ ok: true });
  });
});

describe("rotate --self from a headless slice", () => {
  it("refuses as before from a slice shell whose session isn't that headless slice", () => {
    const brief = briefFile();
    // No record at all.
    let r = run("commands/cli.ts", ["rotate", "--self", "--brief", brief], slEnv, dir);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("refused on a slice branch");
    // A live headless record, but the calling session isn't it (another session id), or no name.
    const old = oldSession();
    r = run("commands/cli.ts", ["rotate", "--self"], { ...slEnv, RISA_SESSION_ID: "another" }, dir);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("refused on a slice branch");
    r = run("commands/cli.ts", ["rotate", "--self"], { ...slEnv, RISA_SESSION_NAME: "" }, dir);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("refused on a slice branch");
    expect(calls().filter((c) => c[0] === "stop")).toEqual([]);
    expect(alive(old)).toBe(true);
    expect(existsSync(brief)).toBe(true);
  });

  it("a fresh start that fails leaves its refusal for the caller and keeps the brief", () => {
    const old = oldSession();
    const brief = briefFile();
    const r = run("sessions/rotate-into.sh", [NAME, String(old), "--brief", brief], {
      ...slEnv,
      STUB_BG_FAIL: "1",
    });
    expect(r.status).toBe(1);
    expect(calls().some((c) => c[0] === "stop" && c[1] === BG)).toBe(true);
    const refusal = readFileSync(join(sessions, `${NAME}.refused`), "utf8");
    expect(refusal.startsWith(`${old}\t`)).toBe(true);
    expect(refusal).toMatch(/the fresh start of slice-w-2 failed \(.*Workspace not trusted.*\)/);
    expect(refusal).toContain("slice w 2 --restart");
    expect(readRec().rotating).toBeUndefined();
    expect(existsSync(brief)).toBe(true);
  });

  describe("with an inbox store (private-briefs)", () => {
    const IDENTITY = {
      GIT_AUTHOR_NAME: "T",
      GIT_AUTHOR_EMAIL: "t@example.com",
      GIT_COMMITTER_NAME: "T",
      GIT_COMMITTER_EMAIL: "t@example.com",
    };
    /** @type {string} */ let storeDir;
    /** @type {string} */ let remote;
    beforeEach(() => {
      storeDir = join(root, `store-${Math.random().toString(36).slice(2)}`);
      mkdirSync(storeDir);
      remote = join(storeDir, "store.git");
      expect(runGroup("git", ["init", "-q", "--bare", remote], { limit: 30 }).status).toBe(0);
    });
    /** The fixture's config with REPO as its `inbox` store, from a temp file. */
    const configWith = (/** @type {string} */ repo) => {
      const raw = JSON.parse(readFileSync(/** @type {string} */ (env.RISA_CONFIG), "utf8"));
      const path = join(storeDir, `config-${Math.random().toString(36).slice(2)}.json`);
      writeFileSync(path, JSON.stringify({ ...raw, inbox: { repo } }));
      return path;
    };
    /** The store's env: CLONES the clones' folder (one per machine), REPO the store (default: the test's). */
    const storeEnv = (/** @type {string} */ clones, repo = remote) => ({
      RISA_CONFIG: configWith(repo),
      RISA_INBOX_STORE: join(storeDir, clones),
      RISA_MACHINE_NAME: "m1",
      RISA_INBOX_STORE_BACKOFF_MS: "1",
      ...IDENTITY,
    });
    const gone = () => join(storeDir, "gone.git");
    const key = () =>
      `${JSON.parse(readFileSync(/** @type {string} */ (env.RISA_CONFIG), "utf8")).name}/brief-${NAME}.md`;
    /** The store's commits, newest first: subject, then each file's status and path. */
    const log = () => {
      const r = runGroup("git", ["-C", remote, "log", "--format=%s", "--name-status", "main"], {
        encoding: "utf8",
        limit: 30,
      });
      return r.status === 0 ? String(r.stdout).split("\n").filter(Boolean).join("\n") : "";
    };
    const put = `brief: put ${NAME} (m1)`;
    const drop = `brief: drop ${NAME}`;
    /** A brief another machine put to the store (its own clones), at NOW. */
    const putStored = (/** @type {string} */ text, now = Date.now()) => {
      const e = storeEnv("clones-b");
      putBrief(loadConfig({ path: e.RISA_CONFIG }).config, NAME, text, {
        env: { ...process.env, ...e },
        now,
        machine: "m2",
      });
    };
    /** The slice launcher, as `risa slice w 2 [--restart]` runs it. */
    const launcher = (/** @type {string[]} */ args, /** @type {Record<string, string>} */ extra) => {
      const r = runGroup(process.execPath, [scripts("commands/slice-front.ts"), ...args], {
        cwd: dir,
        encoding: "utf8",
        env: { ...env, ...slEnv, ...extra },
        limit: 90,
      });
      return { status: r.status, stdout: String(r.stdout ?? ""), stderr: String(r.stderr ?? "") };
    };
    const into = (/** @type {string[]} */ args, /** @type {Record<string, string>} */ extra) =>
      runGroup("bash", [scripts("sessions/rotate-into.sh"), ...args], {
        cwd: main,
        encoding: "utf8",
        env: { ...env, ...slEnv, ...extra },
        limit: 90,
      });
    /** The fresh headless session's prompt: the last --bg call's. */
    const freshPrompt = () =>
      /** @type {string} */ (
        calls()
          .filter((c) => c[0] === "--bg")
          .at(-1)
          ?.at(-1) ?? ""
      );
    const warnings = (/** @type {string} */ out) =>
      out.split("\n").filter((l) => l.includes("private store"));

    it("stops the session, then starts a fresh headless one from --continue with the brief first, leaving no store copy", async () => {
      const old = oldSession();
      const brief = briefFile();
      const r = run(
        "commands/cli.ts",
        ["rotate", "--self", "--brief", brief],
        { ...slEnv, ...storeEnv("clones-a") },
        dir,
      );
      expect(r.status, r.stdout + r.stderr).toBe(0);
      expect(r.stdout).toContain(`Rotating ${NAME}: pid ${old} (the calling session), with a brief`);
      expect(r.stdout).toContain("The hand-off started");
      // The detached line names rotate --self as its waiter (RISA-2216); its log opens with the line.
      const head = readFileSync(join(sessions, `${NAME}.rotate.log`), "utf8").split("\n")[0];
      expect(head).toMatch(/^rotate-into line: .*rotate-into\.sh slice-w-2 \d+ --brief .* --waiter \d+$/);
      await until(() => {
        const rec = readRec();
        return !!rec && rec.pid !== old && !rec.rotating && !rec.ended;
      }, 20_000);
      const all = calls();
      const stopAt = all.findIndex((c) => c[0] === "stop" && c[1] === BG);
      const bgAt = all.findIndex((c) => c[0] === "--bg");
      expect(stopAt).toBeGreaterThanOrEqual(0);
      expect(bgAt).toBeGreaterThan(stopAt);
      const bg = all[bgAt];
      expect(bg[bg.indexOf("--model") + 1]).toBe("sonnet");
      const prompt = freshPrompt();
      expect(
        prompt.startsWith("Fictional brief: the watch test is left.\n\nPROMPT slice w 2 --continue\n"),
      ).toBe(true);
      expect(prompt).toContain("risa rotate --self --brief <file>");
      const rec = readRec();
      expect(rec).toMatchObject({ kind: "slice", topic: "w", headless: "true" });
      expect(alive(rec.pid)).toBe(true);
      await until(() => !alive(old));
      // Deleted once the fresh session started.
      await until(() => !existsSync(brief));
      // Newest first: the drop (emptying the file) once started, then the put before the start.
      await until(() => log().startsWith(drop), 20_000);
      expect(log()).toBe(`${drop}\nM\t${key()}\n${put}\nA\t${key()}`);
    });

    it("a failed start leaves its refusal for the caller and keeps both copies; a --continue start on another clone leads with the store's and drops it", () => {
      const old = oldSession();
      const brief = briefFile();
      const r = into([NAME, String(old), "--brief", brief], { ...storeEnv("clones-a"), STUB_BG_FAIL: "1" });
      expect(r.status).toBe(1);
      expect(String(r.stderr)).toContain("slice w 2 --restart");
      expect(calls().some((c) => c[0] === "stop" && c[1] === BG)).toBe(true);
      const refusal = readFileSync(join(sessions, `${NAME}.refused`), "utf8");
      expect(refusal.startsWith(`${old}\t`)).toBe(true);
      expect(refusal).toMatch(/the fresh start of slice-w-2 failed \(.*Workspace not trusted.*\)/);
      expect(refusal).toContain("slice w 2 --restart");
      expect(readRec().rotating).toBeUndefined();
      expect(warnings(String(r.stdout) + String(r.stderr))).toEqual([]);
      expect(existsSync(brief)).toBe(true);
      expect(log()).toBe(`${put}\nA\t${key()}`);
      // Another machine: no local file, its own clones.
      rmSync(brief);
      const s = launcher(["start", "w", "2", "--continue"], storeEnv("clones-b"));
      expect(s.status, s.stdout + s.stderr).toBe(0);
      expect(warnings(s.stderr)).toEqual([]);
      expect(
        freshPrompt().startsWith("Fictional brief: the watch test is left.\n\nPROMPT slice w 2 --continue\n"),
      ).toBe(true);
      expect(log().startsWith(`${drop}\nM\t${key()}\n${put}`)).toBe(true);
    });

    it("a fresh start drops a leftover store brief and its prompt doesn't carry it", () => {
      putStored("Fictional leftover from an earlier attempt.\n");
      const s = launcher(["start", "w", "2"], storeEnv("clones-a"));
      expect(s.status, s.stdout + s.stderr).toBe(0);
      expect(warnings(s.stderr)).toEqual([]);
      const prompt = freshPrompt();
      expect(prompt.startsWith("PROMPT slice w 2\n")).toBe(true);
      expect(prompt).not.toContain("Fictional leftover");
      expect(log().startsWith(`${drop}\nM\t${key()}`)).toBe(true);
    });

    it("a store brief stamped over 24 hours ago doesn't lead a --continue start", () => {
      putStored("Fictional stale brief.\n", Date.now() - MAX_AGE_MS - 60_000);
      const s = launcher(["start", "w", "2", "--continue"], storeEnv("clones-a"));
      expect(s.status, s.stdout + s.stderr).toBe(0);
      const prompt = freshPrompt();
      expect(prompt.startsWith("PROMPT slice w 2 --continue\n")).toBe(true);
      expect(prompt).not.toContain("Fictional stale brief");
    });

    it("a restart after a failed start, the store unreachable, leads with the local draft", () => {
      const old = oldSession();
      const draft = join(loops, ".briefs", `${NAME}.md`);
      mkdirSync(join(loops, ".briefs"), { recursive: true });
      writeFileSync(draft, "Fictional draft: the parser is left.\n");
      const down = storeEnv("clones-a", gone());
      const r = into([NAME, String(old), "--brief", draft], { ...down, STUB_BG_FAIL: "1" });
      expect(r.status).toBe(1);
      const w = warnings(String(r.stdout) + String(r.stderr));
      expect(w).toHaveLength(1);
      expect(w[0]).toMatch(/^rotate-into: the brief didn't reach the private store \(brief-home: .+\)/);
      // session.sh removed it before its launch; the failed start put it back.
      expect(readFileSync(draft, "utf8")).toBe("Fictional draft: the parser is left.\n");
      const s = launcher(["restart", "w", "2"], down);
      expect(s.status, s.stdout + s.stderr).toBe(0);
      expect(warnings(s.stderr)).toHaveLength(1);
      expect(
        freshPrompt().startsWith("Fictional draft: the parser is left.\n\nPROMPT slice w 2 --continue\n"),
      ).toBe(true);
      expect(existsSync(draft)).toBe(false);
    });

    it("an unreachable store still starts the slice, fresh or --continue, with one warning line", () => {
      const down = storeEnv("clones-a", gone());
      let s = launcher(["start", "w", "2"], down);
      expect(s.status, s.stdout + s.stderr).toBe(0);
      expect(s.stdout).toContain("started headless: slice-w-2");
      let w = warnings(s.stderr);
      expect(w).toHaveLength(1);
      expect(w[0]).toMatch(/^slice-session: couldn't drop slice-w-2's brief in the private store \(/);
      expect(freshPrompt().startsWith("PROMPT slice w 2\n")).toBe(true);
      // Up a while: a restart leaves alone one begun in its own second.
      const up = { ...readRec(), started: new Date(Date.now() - 5_000).toISOString() };
      writeFileSync(join(sessions, `${NAME}.json`), JSON.stringify(up));
      s = launcher(["restart", "w", "2"], down);
      expect(s.status, s.stdout + s.stderr).toBe(0);
      w = warnings(s.stderr);
      expect(w).toHaveLength(1);
      expect(w[0]).toMatch(/^slice-session: couldn't read slice-w-2's brief from the private store \(/);
      expect(freshPrompt().startsWith("PROMPT slice w 2 --continue\n")).toBe(true);
    });
  });
});
