// The slice prompt's own rendering (slice.sh): the files it starts, its node starts and its wait
// on a long check. The brief it embeds: slice-brief.test.mjs.
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { backlogIds } from "../config/config.mjs";
import { SAMPLE_CONFIG } from "../sample-project/repo.mjs";
import { renderSections } from "./prompt-render.ts";
import { runGroup, tempDir } from "../test-support/test-temp.mjs";
import { copyLoops } from "../test-support/test-loops-files.mjs";

describe("the slice prompt's started paths", () => {
  // slice.sh runs the brief with its errors silenced, so a stale path drops it quietly.
  it("every file it starts with node exists", () => {
    const sh = readFileSync(new URL("./slice.sh", import.meta.url), "utf8");
    const paths = [...sh.matchAll(/\bnode\s+"\$\(dirname "\$0"\)\/([^"]+)"/g)].map((m) => m[1]);
    expect(paths).toContain("prompts/slice-brief.ts");
    // prompt.sh sources slice.sh, so "$0" is its folder, loops/.
    expect(paths.filter((p) => !existsSync(new URL(`../${p}`, import.meta.url)))).toEqual([]);
  });
});

describe("a slice render's node starts (RISA-3619)", () => {
  it("runs slice-brief and slice-redo once each, keeping the brief and the commit tail", () => {
    const root = realpathSync(tempDir("slice-render-"));
    const main = join(root, "main");
    const prompts = readdirSync(new URL(".", import.meta.url))
      .filter((f) => /\.(md|sh)$/.test(f))
      .map((f) => `prompts/${f}`);
    copyLoops(main, {
      roots: ["loops/prompts/slice-brief.ts", "loops/landing/cross.ts", "loops/sessions/slice-redo.ts"],
      extra: ["prompt.sh", "shared/lib.sh", "backlog-config.sh", ...prompts],
    });
    mkdirSync(join(main, "plans"));
    mkdirSync(join(main, "backlog"), { recursive: true });
    writeFileSync(join(main, "backlog/backlog.mjs"), 'console.log("[]");\n');
    writeFileSync(
      join(main, "plans/T-plan.md"),
      `# Plan: T\n\n## Slice 1: A (${backlogIds().prefix}12)\n\nStack: no · Reads: none · Tests: unit\n\nSlice one's text.\n`,
    );
    const git = (...args) => expect(runGroup("git", args, { cwd: main }).status).toBe(0);
    git("init", "-q", "-b", "dev");
    const machine = join(root, "machine.json");
    writeFileSync(machine, JSON.stringify({ repos: [], flavor: "none" }));
    const bin = join(root, "bin");
    const log = join(bin, "starts");
    mkdirSync(bin);
    writeFileSync(join(bin, "node"), `#!/bin/sh\necho "$1" >>"${log}"\nexec "${process.execPath}" "$@"\n`);
    chmodSync(join(bin, "node"), 0o755);
    const r = runGroup("bash", [join(main, "loops/prompt.sh"), "slice", "T", "1"], {
      cwd: main,
      env: { ...process.env, RISA_MACHINE_CONFIG: machine, PATH: `${bin}:${process.env.PATH}` },
      encoding: "utf8",
    });
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toContain("Slice one's text.");
    expect(r.stdout).toContain(`(slice 1, ${backlogIds().prefix}12)`);
    const starts = readFileSync(log, "utf8").trim().split("\n");
    expect(starts.filter((s) => s.endsWith("/slice-brief.ts"))).toHaveLength(1);
    expect(starts.filter((s) => s.endsWith("/slice-redo.ts"))).toHaveLength(1);
  });
});

// A long slice check (RISA-3675, RISA-3695): a headless slice waits once in the background on 75,
// woken by its notification; a subagent slice ends with its turn, so it re-waits in the foreground.
describe("a slice's wait on a long check, headless or a subagent", () => {
  const cases = [
    ["slice", "T", "1"],
    ["slice", "T", "1", "--continue"],
  ];
  const [headless, subagent] = [{ RISA_SLICE_HEADLESS: "1" }, {}].map((env) =>
    renderSections(SAMPLE_CONFIG, { cases, env }),
  );

  it("a headless slice waits in the background on 75, never again on each 75", () => {
    for (const { text, sections } of headless) {
      expect(sections).toContain("headless");
      expect(text).toMatch(/on 75 run `risa job wait <id>` once, in the background/);
      expect(text).not.toContain("on each 75");
    }
  });

  it("a subagent slice repeats the foreground wait and never ends its turn on a background wait", () => {
    for (const { text, sections } of subagent) {
      expect(sections).not.toContain("headless");
      expect(text).toContain("`risa job wait <id> --timeout 170` the same way, again on each 75");
      expect(text).toMatch(/Never end your turn[^\n]*, nor on a background wait/);
      expect(text).not.toMatch(/job wait <id>` once, in the background/);
    }
  });

  // RISA-3382: a subagent slice can't SendMessage its parent; it asks by ending its turn.
  const neverEnd = (text) => text.split("\n").find((line) => line.includes("Never end your turn"));

  it("a subagent slice asks by a `Question:` last message, never by prd message", () => {
    for (const { text } of subagent) {
      expect(neverEnd(text)).toContain("opening `Question:`");
      expect(neverEnd(text)).toContain("Never message it yourself");
      expect(text).not.toMatch(/message \S+ --to prd-/);
    }
  });

  it("a headless slice asks by prd message, with no `Question:` exception", () => {
    for (const { text } of headless) {
      expect(neverEnd(text)).toMatch(/message \S+ --to prd-T "<question>"/);
      expect(text).not.toContain("`Question:`");
    }
  });

  // RISA-2482: job watch refuses a --tell without --for, so the command shown names both.
  it("names orchestrator:T only in the job watch --for … --tell command", () => {
    for (const { text } of [...headless, ...subagent]) {
      const watch = "job watch --for <condition> --tell orchestrator:T`";
      expect(text).toContain(watch);
      expect(text.replaceAll(watch, "")).not.toContain("orchestrator:T");
      for (const [cmd] of text.matchAll(/job watch [^`]*--tell[^`]*/g))
        expect(cmd).toMatch(/--for \S+ .*--tell/);
    }
  });
});

// RISA-2482: the orchestrator's watches name a condition, which job watch requires.
describe("the orchestrator prompt's job watch commands", () => {
  const [{ text }] = renderSections(SAMPLE_CONFIG, { cases: [["orchestrator", "T"]] });

  it("the wait-never-poll bullet declares its watch with --for and --tell", () => {
    const bullet = text.split("\n").find((line) => line.startsWith("- **Wait, never poll.**"));
    expect(bullet).toContain("job watch --for <condition> --tell orchestrator:T`");
  });

  it("every job watch it shows names --for, --stop-for or --stop-from", () => {
    const watches = [...text.matchAll(/job watch[^`]*/g)].map(([cmd]) => cmd);
    expect(watches.length).toBeGreaterThan(0);
    expect(watches.filter((cmd) => !/--(for|stop-for|stop-from)\b/.test(cmd))).toEqual([]);
  });
});

// RISA-1749: a helper a slice agent spawns starts in the orchestrator's checkout, so the
// helper bullet hands it the slice's own worktree.
describe("a slice's helper brief names its worktree", () => {
  const worktree = (text) => text.match(/^- Your worktree is (\S+), on branch/m)[1];
  const helper = (text) => text.split("\n").find((line) => line.includes("Explore helper"));
  const render = (cases) =>
    [{ RISA_SLICE_HEADLESS: "1" }, {}].flatMap((env) => renderSections(SAMPLE_CONFIG, { cases, env }));

  it("the helper bullet names the worktree the prompt's first bullet names", () => {
    const sections = render([
      ["slice", "T", "1"],
      ["slice", "T", "1", "--continue"],
    ]);
    expect(sections).toHaveLength(4);
    for (const { text } of sections) expect(helper(text)).toContain(worktree(text));
  });

  it("a slice in another worktree names its own, not another slice's", () => {
    const [[t1], [w2]] = [
      ["T", "1"],
      ["W", "2"],
    ].map(([topic, n]) => renderSections(SAMPLE_CONFIG, { cases: [["slice", topic, n]] }));
    expect(worktree(w2.text)).not.toBe(worktree(t1.text));
    expect(helper(w2.text)).toContain(worktree(w2.text));
    expect(helper(w2.text)).not.toContain(worktree(t1.text));
  });
});
