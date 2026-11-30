// A headless slice rotates itself (RISA-912): `rotate --self --brief <f>` from a
// slice worktree whose slice-<topic>-<n> record is the calling session's live
// headless one stops it (headless.mjs stop) and starts a fresh one through
// slice-session.mjs start --continue, the brief first; any other slice shell is
// refused as before; a fresh start that fails leaves its refusal. Against
// rotate-fixture.mjs's throwaway repo, with a stub prompt.sh and a stub claude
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
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { BASE, scaledWait } from "./test-limits.mjs";
import { git, loops, main, root, run, scripts, sessions, until, useRotateRepo } from "./rotate-fixture.mjs";

vi.setConfig({ testTimeout: scaledWait(BASE.testTimeout), hookTimeout: scaledWait(BASE.hookTimeout) });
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
  writeFileSync(scripts("prompt.sh"), '#!/usr/bin/env bash\necho "PROMPT $*"\n');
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
    // rotate.sh's wait for rotate-into to start (rotate.mjs handoff-wait); the fixture's is a fixed 5.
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
  const started = new Date().toISOString();
  writeFileSync(join(slState, "rows.json"), JSON.stringify([{ pid: p.pid, id: BG, sessionId: SID }]));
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

describe("rotate --self from a headless slice", () => {
  it("stops the session, then starts a fresh headless one from --continue with the brief first", async () => {
    const old = oldSession();
    const brief = briefFile();
    const r = run("prd.sh", ["rotate", "--self", "--brief", brief], slEnv, dir);
    expect(r.status, r.stdout + r.stderr).toBe(0);
    expect(r.stdout).toContain(`Rotating ${NAME}: pid ${old} (the calling session), with a brief`);
    expect(r.stdout).toContain("The hand-off started");
    await until(() => {
      const rec = readRec();
      return !!rec && rec.pid !== old && !rec.rotating && !rec.ended;
    }, 10_000);
    const all = calls();
    const stopAt = all.findIndex((c) => c[0] === "stop" && c[1] === BG);
    const bgAt = all.findIndex((c) => c[0] === "--bg");
    expect(stopAt).toBeGreaterThanOrEqual(0);
    expect(bgAt).toBeGreaterThan(stopAt);
    const bg = all[bgAt];
    expect(bg[bg.indexOf("--model") + 1]).toBe("sonnet");
    const prompt = /** @type {string} */ (bg.at(-1));
    expect(
      prompt.startsWith("Fictional brief: the watch test is left.\n\nPROMPT slice w 2 --continue\n"),
    ).toBe(true);
    expect(prompt).toContain("`Hand-off: slice 2`");
    const rec = readRec();
    expect(rec).toMatchObject({ kind: "slice", topic: "w", headless: "true" });
    expect(rec.pid).not.toBe(old);
    expect(alive(rec.pid)).toBe(true);
    await until(() => !alive(old));
    // Deleted once the fresh session started.
    await until(() => !existsSync(brief));
  });

  it("refuses as before from a slice shell whose session isn't that headless slice", () => {
    const brief = briefFile();
    // No record at all.
    let r = run("prd.sh", ["rotate", "--self", "--brief", brief], slEnv, dir);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("refused on a slice branch");
    // A live headless record, but the calling session isn't it (another session id), or no name.
    const old = oldSession();
    r = run("prd.sh", ["rotate", "--self"], { ...slEnv, RISA_SESSION_ID: "another" }, dir);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("refused on a slice branch");
    r = run("prd.sh", ["rotate", "--self"], { ...slEnv, RISA_SESSION_NAME: "" }, dir);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("refused on a slice branch");
    expect(calls().filter((c) => c[0] === "stop")).toEqual([]);
    expect(alive(old)).toBe(true);
    expect(existsSync(brief)).toBe(true);
  });

  it("a fresh start that fails leaves its refusal for the caller and keeps the brief", () => {
    const old = oldSession();
    const brief = briefFile();
    const r = run("rotate-into.sh", [NAME, String(old), "--brief", brief], { ...slEnv, STUB_BG_FAIL: "1" });
    expect(r.status).toBe(1);
    expect(calls().some((c) => c[0] === "stop" && c[1] === BG)).toBe(true);
    const refusal = readFileSync(join(sessions, `${NAME}.refused`), "utf8");
    expect(refusal.startsWith(`${old}\t`)).toBe(true);
    expect(refusal).toMatch(/the fresh start of slice-w-2 failed \(.*Workspace not trusted.*\)/);
    expect(refusal).toContain("slice w 2 --restart");
    expect(readRec().rotating).toBeUndefined();
    expect(existsSync(brief)).toBe(true);
  });
});
