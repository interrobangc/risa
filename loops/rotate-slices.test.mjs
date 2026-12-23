// A headless slice outlives its orchestrator's rotation (RISA-912): rotate.sh
// leaves a slice worktree whose slice-<topic>-<n> record is live and headless
// out of the slices that die, contextHold never holds one, and prompt.sh slice
// refuses a second agent while it runs. A merged slice's clean worktree doesn't
// stop a rotation either (RISA-1338), untracked files and all (RISA-1420), nor
// does one whose _Status_ row reads `held` (RISA-1711). Against test-support/rotate-fixture.mjs's throwaway
// repo; the headless record's pid is a real sleeping process of the test's, so
// `ps` has a start to read, and the stub's `agents --json` lists it. No claude runs. The
// orchestrator is such a record too, and rotate-into.sh a stub that does nothing: what
// rotate.sh decides is read from its output and the line it starts (RISA-4630); the takeover
// itself is sessions/rotate.test.mjs's.
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { standIn } from "./test-support/stand-in.ts";
import { BASE, scaledWait } from "./test-support/test-limits.mjs";
import { contextHold } from "./sessions/rotate.ts";
import {
  env,
  git,
  loops,
  main,
  plan,
  MERGED,
  run,
  scripts,
  sessions,
  state,
  useRotateRepo,
  wt,
} from "./test-support/rotate-fixture.mjs";

vi.setConfig({ hookTimeout: scaledWait(BASE.hookTimeout) });
useRotateRepo();

/** prd/w as the file starts: what each case leaves it at. */
let base = "";
beforeAll(() => {
  base = git(wt, "rev-parse", "HEAD");
  writeFileSync(scripts("sessions/rotate-into.sh"), "#!/usr/bin/env bash\nexit 0\n");
});
// A hook, not the case's own finally: it runs after a case its limit ended too, so the slice
// worktrees and branches of one never fail the next (RISA-4630).
afterEach(() => {
  for (const b of git(main, "branch", "--list", "--format=%(refname:short)", "slice/w/*").split("\n")) {
    if (!b) continue;
    rmSync(join(loops, `w-${b.split("/").at(-1)}`), { recursive: true, force: true });
    git(main, "worktree", "prune");
    git(main, "branch", "-D", b);
  }
  git(wt, "reset", "-q", "--hard", base);
});

/**
 * A live headless slice-w-N record at a sleeper's pid, as session.sh --headless writes it, and
 * its row in the stub daemon's `agents --json` (none for an ended one).
 */
const headlessSlice = (/** @type {number} */ n, extra = {}) => {
  const p = standIn();
  const bgId = `5d1c2b3${n}`;
  const sessionId = `${bgId}-4e5f-4a6b-8c7d-9e0f1a2b3c4d`;
  const rowsFile = join(state, "rows.json");
  const rows = existsSync(rowsFile) ? JSON.parse(readFileSync(rowsFile, "utf8")) : [];
  const others = rows.filter((/** @type {{ id: string }} */ r) => r.id !== bgId);
  const row = { pid: p.pid, id: bgId, kind: "background", sessionId, status: "busy", state: "working" };
  mkdirSync(state, { recursive: true });
  writeFileSync(rowsFile, JSON.stringify("ended" in extra ? others : [...others, row]));
  mkdirSync(sessions, { recursive: true });
  writeFileSync(
    join(sessions, `slice-w-${n}.json`),
    JSON.stringify({
      kind: "slice",
      topic: "w",
      pid: p.pid,
      started: new Date().toISOString(),
      model: "opus",
      dir: join(loops, `w-${n}`),
      headless: "true",
      sessionId,
      bgId,
      ...extra,
    }),
  );
};

/** Slice worktrees w-N on slice/w/N, which the hook above removes. */
const addSlices = (/** @type {number[]} */ ...ns) => {
  for (const n of ns)
    git(main, "worktree", "add", "-q", "-b", `slice/w/${n}`, join(loops, `w-${n}`), "prd/w");
};

/** A live prd-w record at a stand-in's pid, as session.sh writes it. */
const orchestrator = () => {
  const { pid } = standIn();
  mkdirSync(sessions, { recursive: true });
  writeFileSync(
    join(sessions, "prd-w.json"),
    JSON.stringify({
      kind: "prd",
      topic: "w",
      pid,
      started: new Date().toISOString(),
      model: "opus",
      dir: wt,
    }),
  );
  return pid;
};
/** That a rotate started rotate-into.sh on prd-w at PID: the line its log opens with. */
const expectStarted = (/** @type {number} */ pid) =>
  expect(readFileSync(join(sessions, "prd-w.rotate.log"), "utf8").split("\n")[0]).toContain(
    `rotate-into.sh prd-w ${pid}`,
  );

describe("rotate.sh with a headless slice", () => {
  it("rotates without --mid-wave when the only slice worktree runs headless, saying it keeps running", () => {
    addSlices(2);
    headlessSlice(2);
    const pid = orchestrator();
    const r = run("commands/cli.ts", ["rotate", "w"]);
    expect([r.status, r.stderr]).toEqual([0, ""]);
    expect(r.stdout).toContain(`pid ${pid} (from its record), leaving w-2 running headless`);
    expect(r.stdout).not.toContain("mid-wave");
    expect(r.stdout).not.toContain("Closing");
    expectStarted(pid);
  });

  it("still refuses a subagent slice worktree, and --mid-wave names the headless one as left running", () => {
    addSlices(1, 2);
    headlessSlice(2);
    let r = run("commands/cli.ts", ["rotate", "w"]);
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(
      /slice worktrees of w still exist \(w-1: no commits yet\): merge them first, or pass --mid-wave/,
    );
    const pid = orchestrator();
    r = run("commands/cli.ts", ["rotate", "w", "--mid-wave"]);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain(
      `pid ${pid} (from its record), mid-wave (the agents of w-1 end too), leaving w-2 running headless`,
    );
    expectStarted(pid);
  });

  it("counts an ended headless record as a subagent slice", () => {
    addSlices(2);
    headlessSlice(2, { ended: new Date().toISOString() });
    const r = run("commands/cli.ts", ["rotate", "w"]);
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/slice worktrees of w still exist \(w-2: no commits yet\)/);
  });

  it("holds a context rotation only for the subagent slice at work, never the headless one", () => {
    // Slice 3's row is "not started": at work. Slice 4 has no row: at work too.
    addSlices(3, 4);
    headlessSlice(4);
    const pid = orchestrator();
    let r = run("commands/cli.ts", ["rotate", "w", "--mid-wave", "--reason", "context"]);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("waits for the slices still at work (3)");
    headlessSlice(3);
    r = run("commands/cli.ts", ["rotate", "w", "--mid-wave", "--reason", "context"]);
    expect([r.status, r.stderr]).toEqual([0, ""]);
    expect(r.stdout).toContain("leaving w-3 w-4 running headless");
    expectStarted(pid);
  });
});

describe("rotate.sh with a merged slice's worktree (RISA-1338)", () => {
  it("rotates past a merged slice, untracked files and all, and refuses once it has uncommitted changes or unmerged commits, naming why (RISA-1420)", () => {
    addSlices(5);
    const d = join(loops, "w-5");
    writeFileSync(join(d, "five.mjs"), "export const five = 5;\n");
    git(d, "add", "five.mjs");
    git(d, "commit", "-q", "-m", "feat(w): five");
    git(wt, "merge", "-q", "--no-ff", "-m", "chore(w): merge slice 5", "slice/w/5");
    // Left behind by a check: untracked, so nothing a rotation could lose.
    mkdirSync(join(d, "test-results"), { recursive: true });
    writeFileSync(join(d, "test-results", "out.json"), "{}\n");
    writeFileSync(join(d, "scratch.env"), "A=1\n");
    const pid = orchestrator();
    const r = run("commands/cli.ts", ["rotate", "w"]);
    expect([r.status, r.stderr]).toEqual([0, ""]);
    expect(r.stdout).toContain(`pid ${pid} (from its record)`);
    expect(r.stdout).not.toContain("mid-wave");
    expectStarted(pid);
    const refused = (/** @type {string} */ why) => {
      const r = run("commands/cli.ts", ["rotate", "w"]);
      expect(r.status).toBe(1);
      expect(r.stderr).toContain(
        `slice worktrees of w still exist (w-5: ${why}): merge them first, or pass --mid-wave`,
      );
    };
    writeFileSync(join(d, "five.mjs"), "export const five = 6;\n");
    refused("uncommitted changes in 1 file");
    git(d, "commit", "-q", "-am", "fix(w): six");
    refused("unmerged commits");
    writeFileSync(join(d, "five.mjs"), "export const five = 7;\n");
    refused("unmerged commits, uncommitted changes in 1 file");
  });

  it("finds a slice merged at the top of a long log merged under pipefail, and rotates past it (RISA-1382)", () => {
    addSlices(6);
    const d = join(loops, "w-6");
    // 1500 older merges on prd/w, so the log runs on well past the slice's merge at its top.
    const who = "committer Test <test@example.com> 1700000000 +0000";
    let stream = "";
    for (let i = 0; i < 1500; i++)
      stream += `commit refs/heads/prd/w\n${who}\ndata 2\nm\n${i ? "" : `from ${base}\n`}merge ${base}\n\n`;
    execFileSync("git", ["-C", wt, "fast-import", "--quiet"], {
      input: stream,
      stdio: ["pipe", "pipe", "pipe"],
    });
    git(wt, "reset", "-q", "--hard", "prd/w");
    writeFileSync(join(d, "six.mjs"), "export const six = 6;\n");
    git(d, "add", "six.mjs");
    git(d, "commit", "-q", "-m", "feat(w): six");
    git(wt, "merge", "-q", "--no-ff", "-m", "chore(w): merge slice 6", "slice/w/6");
    const merged = spawnSync(
      "bash",
      ["-c", `set -euo pipefail; source "$1"; slice_merged "$2"`, "_", scripts("commands/stack-lib.sh"), d],
      { cwd: wt, encoding: "utf8", env },
    );
    expect([merged.status, merged.stderr]).toEqual([0, ""]);
    const pid = orchestrator();
    const r = run("commands/cli.ts", ["rotate", "w"]);
    expect([r.status, r.stderr]).toEqual([0, ""]);
    expect(r.stdout).toContain(`pid ${pid} (from its record)`);
    expectStarted(pid);
  });
});

describe("rotate.sh with a slice the plan holds unmerged (RISA-1711)", () => {
  it("rotates past a held slice's unmerged commits, naming it held, and refuses the same worktree handed off", () => {
    const state = (/** @type {string} */ s) => {
      writeFileSync(join(wt, "plans/w-plan.md"), plan(`${MERGED}\n| 7 | 2 | ${s} | |`));
      git(wt, "commit", "-q", "-am", `chore(w): slice 7 ${s}`);
    };
    addSlices(7);
    const d = join(loops, "w-7");
    writeFileSync(join(d, "seven.mjs"), "export const seven = 7;\n");
    git(d, "add", "seven.mjs");
    git(d, "commit", "-q", "-m", "feat(w): seven");
    state("handed off");
    let r = run("commands/cli.ts", ["rotate", "w"]);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("slice worktrees of w still exist (w-7: unmerged commits)");
    state("held");
    const pid = orchestrator();
    r = run("commands/cli.ts", ["rotate", "w"]);
    expect([r.status, r.stderr]).toEqual([0, ""]);
    expect(r.stdout).toContain(`pid ${pid} (from its record), leaving w-7 held unmerged`);
    expect(r.stdout).not.toContain("mid-wave");
    expectStarted(pid);
  });
});

describe("contextHold with headless slices", () => {
  const planText = `## Status

| Slice | Wave | State | Merge |
| ----- | ---- | ----- | ----- |
| 1 | 1 | handed off | |
| 2 | 1 | at work | |
| 3 | 1 | at work | |
`;
  it("holds a subagent slice at work and not a headless one", () => {
    expect(contextHold({ planText, slices: ["2", { slice: "3", headless: true }], hard: 225_000 })).toEqual([
      "2",
    ]);
    expect(
      contextHold({ planText, slices: [{ slice: "2" }, { slice: "3", headless: true }], hard: 225_000 }),
    ).toEqual(["2"]);
    expect(contextHold({ planText, slices: [{ slice: "3", headless: true }], hard: 225_000 })).toEqual([]);
    expect(contextHold({ planText, slices: ["1", { slice: "3", headless: false }], hard: 225_000 })).toEqual([
      "3",
    ]);
  });
});

describe("prompt.sh slice while the slice runs headless", () => {
  const prompt = (/** @type {string[]} */ more = []) =>
    spawnSync("bash", [scripts("prompt.sh"), "slice", "w", "2", ...more], { cwd: wt, encoding: "utf8", env });
  const LINE =
    "prompt: slice 2 runs headless as slice-w-2: spawn no agent; its hand-off comes through risa watch";

  it("refuses, with or without --continue, while the record is live, and prints the prompt once it has ended", () => {
    headlessSlice(2);
    for (const more of [[], ["--continue"]]) {
      const r = prompt(more);
      expect(r.status).toBe(1);
      expect(r.stderr.trim()).toBe(LINE);
      expect(r.stdout).toBe("");
    }
    headlessSlice(2, { ended: new Date().toISOString() });
    for (const more of [[], ["--continue"]]) {
      const r = prompt(more);
      expect(r.status).toBe(0);
      expect(r.stdout).toContain('You are the agent for slice 2 of the "w" PRD.');
      expect(r.stderr).not.toContain("runs headless");
    }
  });
});
