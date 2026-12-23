// Claude's folders in the migrate (fleet-workspace slice 3): a temp home with two Claude
// homes (the default, the main account, and a backup whose memory entry links to the
// main's), fictional transcripts, memory files and state files, and two projects whose
// names share a prefix (acme at src/acme, acme-console beside it). No real ~/.claude.
import { SESSION_STATE } from "../sessions/facts-paths.ts";
import { renameTranscripts } from "../landing/run-log.ts";
import { runLogIn } from "../shared/run-log-path.ts";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { branchKinds } from "../config/config.ts";
import { FIXTURE_CONFIG } from "../test-support/config-fixture.mjs";
import { topicFolders } from "../usage/door.ts";
import { adapterFor } from "../providers/door.ts";
import { projectFolder } from "../test-support/transcripts.ts";
import { loadMachineConfig } from "../config/machine.ts";
import { testTempDir } from "../test-support/test-temp.mjs";
import { migratePlan, runSteps } from "./workspace-steps.ts";

/** The run log's rename, as landing's front hands it in. */
const renameInRunLog = (loops, moved) => renameTranscripts(runLogIn({}, loops), moved);

const write = (/** @type {string} */ file, /** @type {unknown} */ value) => {
  mkdirSync(join(file, ".."), { recursive: true });
  writeFileSync(file, typeof value === "string" ? value : `${JSON.stringify(value, null, 2)}\n`);
};
const line = (/** @type {string} */ branch) =>
  `${JSON.stringify({ type: "user", gitBranch: branch, message: { role: "user", content: "hi" } })}\n`;
const json = (/** @type {string} */ p) => JSON.parse(readFileSync(p, "utf8"));

function fixture({ consoleConfigured = false } = {}) {
  const h = realpathSync(testTempDir("workspace-claude-"));
  const from = join(h, "src", "acme");
  const console = join(h, "src", "acme-console");
  const to = join(h, "git", "risa-fleet", "acme");
  mkdirSync(join(from, ".loops", "acme-1"), { recursive: true });
  mkdirSync(console, { recursive: true });
  const main = join(h, ".claude");
  const backup = join(h, ".claude-backup");
  const entry = (/** @type {string} */ home, /** @type {string} */ dir) =>
    join(home, "projects", projectFolder(dir));
  for (const home of [main, backup]) {
    write(join(entry(home, from), "s1.jsonl"), line("main"));
    write(join(entry(home, join(from, ".loops", "acme-1")), "t1.jsonl"), line("w1"));
    write(join(entry(home, join(from, ".loops", "widgets")), "o1.jsonl"), line("prd/widgets"));
    // A slice worktree that no longer exists on disk.
    write(join(entry(home, join(from, ".loops", "widgets-2")), "l1.jsonl"), line("slice/widgets/2"));
    write(join(entry(home, join(from, "docs")), "d1.jsonl"), line("main"));
    write(join(entry(home, console), "c1.jsonl"), line("main"));
    write(join(entry(home, join(console, ".loops", "acme-console-1")), "c2.jsonl"), line("w"));
  }
  write(join(entry(main, from), "memory", "MEMORY.md"), "- [Note](note.md)\n");
  write(join(entry(main, from), "memory", "note.md"), "a note\n");
  symlinkSync(join(entry(main, from), "memory"), join(entry(backup, from), "memory"));
  const trust = { hasTrustDialogAccepted: true };
  write(join(h, ".claude.json"), {
    numStartups: 3,
    projects: {
      [from]: { ...trust, n: 1 },
      [join(from, ".loops", "acme-1")]: { ...trust, n: 2 },
      [join(to, ".loops", "acme-1")]: { hasTrustDialogAccepted: false, n: 3 },
      [console]: { ...trust, n: 4 },
    },
    userID: "fixture-user",
  });
  write(join(backup, ".claude.json"), { projects: { [from]: { ...trust } }, oauthAccount: "fixture" });
  write(join(from, ".loops", ".heartbeat", "slice", "acme-1.json"), {
    transcript: join(entry(main, join(from, ".loops", "acme-1")), "t1.jsonl"),
  });
  const machineFile = join(h, ".risa", "machine.json");
  write(machineFile, {
    accounts: [
      { name: "main", dir: "~/.claude" },
      { name: "backup", dir: backup },
    ],
    repos: [{ path: from }, ...(consoleConfigured ? [{ path: console }] : [])],
  });
  const env = { HOME: h, RISA_MACHINE_CONFIG: machineFile, RISA_SERVICES_CONFIG: join(h, "none.json") };
  const plan = () => migratePlan({ machine: loadMachineConfig({ env }), env });
  return { h, from, to, console, main, backup, entry, env, plan };
}

/** Run a fresh plan's steps (to STOPAFTER); the results. */
const run = (/** @type {ReturnType<typeof fixture>} */ f, /** @type {string | undefined} */ stopAfter) =>
  runSteps(f.plan(), { env: f.env, stopAfter, sessionState: SESSION_STATE, renameInRunLog });

/** Every file and link under both homes and the state files, the temp home's path as <h> (<hf> in names). */
function snapshot(/** @type {ReturnType<typeof fixture>} */ f) {
  /** @type {Record<string, string>} */
  const out = {};
  const walk = (/** @type {string} */ dir) => {
    for (const name of readdirSync(dir).sort()) {
      const p = join(dir, name);
      const s = lstatSync(p);
      if (s.isSymbolicLink()) out[p] = `-> ${readlinkSync(p)}`;
      else if (s.isDirectory()) walk(p);
      else out[p] = readFileSync(p, "utf8");
    }
  };
  walk(f.main);
  walk(f.backup);
  out.state = readFileSync(join(f.h, ".claude.json"), "utf8");
  out.heartbeat = readFileSync(join(f.to, ".loops", ".heartbeat", "slice", "acme-1.json"), "utf8");
  return JSON.parse(JSON.stringify(out).replaceAll(f.h, "<h>").replaceAll(projectFolder(f.h), "<hf>"));
}

describe("Claude's folders", () => {
  it("renames the checkout's and its .loops' folders in every home, and finds them again", () => {
    const f = fixture();
    const steps = f.plan().steps.filter((s) => s.kind === "claude");
    expect(steps.map((s) => s.id)).toEqual([`claude:acme:${f.main}`, `claude:acme:${f.backup}`]);
    run(f);
    const wt = join(f.to, ".loops", "acme-1");
    for (const home of [f.main, f.backup]) {
      const projects = join(home, "projects");
      expect(adapterFor("claude").wrote.has(projects, f.to)).toBe(true);
      expect(adapterFor("claude").wrote.has(projects, wt)).toBe(true);
      expect(adapterFor("claude").wrote.has(projects, f.from)).toBe(false);
      expect(adapterFor("claude").wrote.has(projects, join(f.from, ".loops", "acme-1"))).toBe(false);
      const kinds = branchKinds(json(FIXTURE_CONFIG));
      expect(
        topicFolders(f.to, "widgets", [{ cli: "claude", dir: projects }], kinds, false).map(
          (t) => t.worktree,
        ),
      ).toEqual(["widgets", "widgets-2"]);
    }
    // The memory files are under the new entry, and the backup's link resolves to them.
    expect(readFileSync(join(f.entry(f.main, f.to), "memory", "note.md"), "utf8")).toBe("a note\n");
    expect(readFileSync(join(f.entry(f.backup, f.to), "memory", "MEMORY.md"), "utf8")).toBe(
      "- [Note](note.md)\n",
    );
    expect(readlinkSync(join(f.entry(f.backup, f.to), "memory"))).toBe(join(f.entry(f.main, f.to), "memory"));
    // The heartbeat's transcript names the new entry.
    expect(json(join(f.to, ".loops", ".heartbeat", "slice", "acme-1.json")).transcript).toBe(
      join(f.entry(f.main, wt), "t1.jsonl"),
    );
  });

  it("leaves acme-console's folders, and lists another subfolder of acme as not moved", () => {
    const f = fixture();
    const results = run(f).filter((r) => r.id.startsWith("claude:"));
    for (const r of results)
      expect(r.notMoved).toContain(f.entry(/** @type {string} */ (r.home), join(f.from, "docs")));
    for (const home of [f.main, f.backup]) {
      expect(existsSync(join(f.entry(home, join(f.from, "docs")), "d1.jsonl"))).toBe(true);
      expect(adapterFor("claude").wrote.has(join(home, "projects"), f.console)).toBe(true);
      expect(
        adapterFor("claude").wrote.has(join(home, "projects"), join(f.console, ".loops", "acme-console-1")),
      ).toBe(true);
    }
    // With acme-console configured, its folders are its own: not listed.
    const g = fixture({ consoleConfigured: true });
    const step = g.plan().steps.find((s) => s.id === `claude:acme:${g.main}`);
    expect(step && "notMoved" in step ? step.notMoved : null).toEqual([
      g.entry(g.main, join(g.from, "docs")),
    ]);
  });

  it("moves into an existing new folder what it lacks, and leaves the clash behind", () => {
    const f = fixture();
    write(join(f.entry(f.main, f.to), "s1.jsonl"), "theirs\n");
    const result = run(f).find((r) => r.id === `claude:acme:${f.main}`);
    expect(result?.leftBehind).toEqual([f.entry(f.main, f.from)]);
    expect(readFileSync(join(f.entry(f.main, f.to), "s1.jsonl"), "utf8")).toBe("theirs\n");
    expect(readdirSync(f.entry(f.main, f.from))).toEqual(["s1.jsonl"]);
    expect(readFileSync(join(f.entry(f.main, f.to), "memory", "note.md"), "utf8")).toBe("a note\n");
    expect(readFileSync(join(f.entry(f.backup, f.to), "memory", "note.md"), "utf8")).toBe("a note\n");
  });

  it("renames trust entries, keeping a key the new path had and the rest of the file", () => {
    const f = fixture();
    const before = json(join(f.h, ".claude.json"));
    const trusts = (dir, file) => adapterFor("claude").account.trusts(dir, { RISA_CLAUDE_CONFIG: file });
    const wasTrusted = trusts(f.from, join(f.h, ".claude.json"));
    run(f);
    const state = join(f.h, ".claude.json");
    expect(wasTrusted).toBe(true);
    expect(trusts(f.to, state)).toBe(true);
    expect(trusts(f.to, join(f.backup, ".claude.json"))).toBe(true);
    const after = json(state);
    expect({ ...after, projects: null }).toEqual({ ...before, projects: null });
    expect(after.projects).toEqual({
      [f.to]: { hasTrustDialogAccepted: true, n: 1 },
      [join(f.from, ".loops", "acme-1")]: { hasTrustDialogAccepted: true, n: 2 },
      [join(f.to, ".loops", "acme-1")]: { hasTrustDialogAccepted: false, n: 3 },
      [f.console]: { hasTrustDialogAccepted: true, n: 4 },
    });
    expect(json(join(f.backup, ".claude.json"))).toEqual({
      projects: { [f.to]: { hasTrustDialogAccepted: true } },
      oauthAccount: "fixture",
    });
  });

  it("changes nothing on a second run, and ends right when stopped between two homes", () => {
    const whole = fixture();
    run(whole);
    const expected = snapshot(whole);
    expect(run(whole).every((r) => r.result === "done")).toBe(true);
    expect(snapshot(whole)).toEqual(expected);

    const f = fixture();
    const results = run(f, `claude:acme:${f.main}`);
    expect(results.at(-1)?.id).toBe(`claude:acme:${f.main}`);
    const second = run(f);
    expect(second.filter((r) => r.result === "did").map((r) => r.id)).toEqual([`claude:acme:${f.backup}`]);
    expect(snapshot(f)).toEqual(expected);
  });
});
