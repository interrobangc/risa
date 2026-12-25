// ./stack.sh, ./gc.sh and ./reclaim.sh beside the release before their cut, each on a scratch repository of its
// own (../test-support/old-new-fixture.ts): every refusal with nothing changed, and each outcome, by what each
// run said, its exit, and the files, leases, branches and worktrees left. This part's evidence, removed by its
// own last commit. Of the held items, RISA-3205 and RISA-4064 are named at their runs.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { sides } from "../test-support/old-new-fixture.ts";
import { BASE, scaledWait } from "../test-support/test-limits.mjs";

vi.setConfig({ testTimeout: scaledWait(8 * BASE.testTimeout) });

const [STACK, GC, RECLAIM] = ["commands/stack.sh", "commands/gc.sh", "commands/reclaim.sh"];
// What the three start by a path built at run time, in either tree.
const REACHED = [
  STACK,
  GC,
  RECLAIM,
  "commands/stack-front.ts",
  "commands/slot-front.ts",
  "commands/rm.sh",
  "commands/rm-checks.ts",
  "commands/rm-steps.ts",
  "commands/rm-fate.ts",
  "commands/cost-front.ts",
  "commands/backlog-front.ts",
  "config/config.ts",
  "jobs/service-release.ts",
  "landing/cross.ts",
  "sessions/sessions.ts",
  "sessions/end-session.sh",
];
const both = sides("v0.49.2", REACHED);
/** @typedef {import("../test-support/old-new-fixture.ts").Scratch} Scratch */
/** @typedef {{ script: string; args?: string[]; env?: Record<string, string>; cwd?: string }} Asked */

const stack = (/** @type {string[]} */ ...args) => ({ script: STACK, args });
/** A run from inside worktree NAME. @param {string} name @param {Asked} r */
const inside = (name, r) => ({ ...r, cwd: `.loops/${name}` });
/** A run on a config with no stack hooks. @param {Asked} r */
const hookless = (r) => ({
  script: "commands/no-hooks.sh",
  args: [r.script.split("/")[1], ...(r.args ?? [])],
  cwd: r.cwd,
});

/** A stack's facts in worktree NAME on SLOT, running or stopped for SECS. @param {Scratch} s @param {string} name @param {string} slot @param {{ lease?: string | null, running?: boolean, secs?: number, more?: string }} [of] */
const stacked = (s, name, slot, { lease = name, running = true, secs, more = "" } = {}) => {
  const port = 6000 + Number(slot) * 100 + 73;
  writeFileSync(
    join(s.loops, name, ".sample-stack"),
    `slot=${slot}\nproject=sample-loop${slot}\nweb_port=${port}\nurl=http://localhost:${port}\n${more}`,
  );
  if (lease !== null) s.put(`.loops/.slots/${slot}/name`, `${lease}\n`);
  if (running) writeFileSync(join(s.state, "running"), `sample-loop${slot}\n`, { flag: "a" });
  if (secs !== undefined) writeFileSync(join(s.loops, name, ".sample-stopped-secs"), `${secs}\n`);
};

/** The config again with no stack hook, and a script that runs another on it. @param {Scratch} s */
const noHooks = (s) => {
  const raw = JSON.parse(readFileSync(join(s.main, "risa.json"), "utf8"));
  for (const hook of Object.keys(raw.hooks)) if (hook.startsWith("stack")) delete raw.hooks[hook];
  mkdirSync(join(s.root, "bare"));
  writeFileSync(join(s.root, "bare/risa.json"), JSON.stringify(raw));
  s.put(
    "loops/commands/no-hooks.sh",
    'RISA_CONFIG=$TMPDIR/bare/risa.json exec bash "$(dirname "$0")/$1" "${@:2}"\n',
  );
};

/** Worktrees for every stack word: none, its own, another's slot, no lease, another machine's. @param {Scratch} s */
const stacks = (s) => {
  for (const name of ["plain", "own", "lent", "cross", "bare", "far", "fails", "stale"])
    s.worktree(name, `prd/${name}`, "dev");
  stacked(s, "own", "3");
  stacked(s, "lent", "4", { lease: "other" });
  // cross holds a lease of its own, and its stack's facts name a slot another worktree leases.
  stacked(s, "cross", "9", { lease: "other" });
  s.put(".loops/.slots/8/name", "cross\n");
  stacked(s, "bare", "5", { lease: null });
  stacked(s, "far", "6", { more: "host=db.example.test\n" });
  // A lease with no stack behind it, and a slot something outside the tool uses.
  s.put(".loops/.slots/2/name", "stale\n");
  writeFileSync(join(s.state, "busy-slots"), "1\n");
  noHooks(s);
};
const STACKS = [
  stack(),
  stack("up"),
  stack("restart", "own"),
  stack("status", "gone"),
  stack("up", "plain"),
  stack("up", "plain"),
  stack("status", "plain"),
  stack("ready", "plain"),
  inside("plain", stack("status")),
  stack("status", "stale"),
  stack("ready", "stale"),
  { ...stack("up", "fails"), env: { SAMPLE_STACK_FAIL: "up:fails" } },
  { ...stack("up", "fails"), env: { RISA_FREE_GB: "1" } },
  stack("down", "plain"),
  stack("down", "plain"),
  stack("down", "plain", "--if-up"),
  stack("down", "--if-up", "stale"),
  stack("down", "bare", "--if-up"),
  { ...stack("down", "own"), env: { SAMPLE_STACK_FAIL: "down:own" } },
  stack("reset"),
  stack("reset", "own"),
  inside("plain", stack("reset")),
  inside("fails", stack("reset", "--if-up")),
  inside("lent", stack("reset")),
  inside("cross", stack("reset")),
  inside("far", stack("reset")),
  { ...inside("own", stack("reset")), env: { SAMPLE_STACK_FAIL: "reset:own" } },
  inside("own", stack("reset")),
  inside("own", stack("reset", "own")),
  stack("--help"),
  stack("down", "-h"),
  hookless(stack("down", "own")),
  hookless(stack("down", "lent", "--if-up")),
  hookless(stack("status", "own")),
  hookless(stack("ready", "own")),
  hookless(inside("far", stack("reset"))),
  hookless(stack("up", "fails")),
];

/** Every slot leased, or in use outside the tool. @param {Scratch} s */
const full = (s) => {
  s.worktree("late", "prd/late", "dev");
  for (let n = 1; n <= 19; n++) s.put(`.loops/.slots/${n}/name`, `w${n}\n`);
};

const plan = `# Plan\n\n## Slice 1: One\n\nStack: no · Reads: none · Tests: unit\n`;
/** A commit in worktree NAME. @param {Scratch} s @param {string} name */
const commitIn = ({ git, loops }, name) => {
  writeFileSync(join(loops, name, `${name}.txt`), "x\n");
  git("-C", join(loops, name), "add", `${name}.txt`);
  git("-C", join(loops, name), "commit", "-q", "-m", `feat: ${name}`);
};

/**
 * Slices for gc and reclaim: t-1 at work; t-2 merged, its wave not landed; u-1 and u-2 merged and landed, u-2
 * with a change not committed; stacks stopped long, stopped just now, running and unknown; caches.
 * @param {Scratch} s
 */
const slices = (s) => {
  s.put("plans/t-plan.md", plan);
  s.put("plans/u-plan.md", plan);
  s.git("add", "plans");
  s.git("commit", "-q", "-m", "docs: plans");
  for (const topic of ["t", "u"]) s.worktree(topic, `prd/${topic}`, "dev");
  for (const name of ["t-1", "t-2", "u-1", "u-2"]) {
    const [topic, n] = name.split("-");
    s.worktree(name, `slice/${topic}/${n}`, `prd/${topic}`);
    commitIn(s, name);
  }
  for (const [topic, n] of [
    ["t", "2"],
    ["u", "1"],
    ["u", "2"],
  ])
    // prettier-ignore
    s.git("-C", join(s.loops, topic), "merge", "-q", "--no-ff", "-m", `merge: ${n}`, `slice/${topic}/${n}`);
  s.git("merge", "-q", "--no-ff", "-m", "merge: u", "prd/u");
  writeFileSync(join(s.loops, "u-2/loose.txt"), "x\n");
  for (const name of ["old", "fresh", "live", "odd"]) s.worktree(name, `prd/${name}`, "dev");
  stacked(s, "old", "3", { running: false, secs: 90000 });
  stacked(s, "fresh", "4", { running: false, secs: 60 });
  stacked(s, "live", "5");
  stacked(s, "odd", "6", { running: false, secs: 90000 });
  // Caches: t-1's server runs, so its stay; old's and fresh's go.
  stacked(s, "t-1", "7");
  writeFileSync(join(s.state, "listen"), "6773\n");
  for (const path of [
    "t-1/node_modules/.vite",
    "old/node_modules/.vite",
    "old/packages/web/node_modules/.vite",
    "fresh/node_modules/.vite",
    "fresh/web/build",
  ])
    // prettier-ignore
    mkdirSync(join(s.loops, path), { recursive: true });
  writeFileSync(
    join(s.state, "leftovers"),
    [
      "volume=sample-loop9_data 12500 dangling; no worktree uses sample-loop9",
      "volume=sample-loop7_data 3000 dangling; no worktree uses sample-loop7",
      "image=sha256img 120000 dangling image",
      "kept=volume sample_data: the main checkout's",
      "",
    ].join("\n"),
  );
  const raw = JSON.parse(readFileSync(join(s.main, "risa.json"), "utf8"));
  writeFileSync(
    join(s.main, "risa.json"),
    JSON.stringify({ ...raw, stack: { ...raw.stack, checkBuild: "web/build" } }),
  );
};
/** The same, with an origin that can't be read: GitHub's word on a landed slice's runs is unknown. @param {Scratch} s */
const unread = (s) => {
  slices(s);
  s.git("remote", "add", "origin", join(s.root, "no-such-remote"));
};

const ODD = { SAMPLE_STACK_FAIL: "ready:odd" };
const gc = (/** @type {string[]} */ ...args) => ({ script: GC, args, env: ODD });
const reclaim = (/** @type {string[]} */ ...args) => ({ script: RECLAIM, args });
const GCS = [
  gc("--bogus"),
  gc("--list"),
  gc(),
  gc("-n"),
  gc("--yes"),
  gc("--list"),
  { script: GC, args: ["--yes"] },
];
const RECLAIMS = [
  reclaim("--bogus"),
  reclaim("--help"),
  reclaim("--list"),
  reclaim(),
  { ...reclaim("--list"), env: { SAMPLE_STACK_FAIL: "status:fresh" } },
  { ...reclaim("--list"), env: { SAMPLE_STACK_FAIL: "leftovers:sample-loop4" } },
  reclaim("--yes"),
  reclaim("--list"),
];

/** A side's answer with what differs by the run alone written alike: the shell's own line numbers, a pid, a short commit. @param {unknown} side */
const alike = (side) =>
  JSON.parse(
    JSON.stringify(side)
      .replace(/(stack|gc|reclaim|stack-lib|lib)\.sh: line \d+:/g, "$1.sh: line N:")
      .replace(/\(pid \d+\)/g, "(pid N)")
      .replace(/"[^"]*node-compile-cache\/[^"]*",?/g, ""),
  );

describe.concurrent("beside the stack, gc and reclaim before their cut", () => {
  it.for([
    ["each stack word, each refusal and each reset guard", stacks, STACKS, [/give a worktree name/, /no worktree at/, /Stack up for plain \(slot 5/, /plain already has a stack/, /stack up failed for fails/, /Refusing a stack for fails/, /Stack down for plain/, /plain has no stack/, /stack down failed for own/, /the main checkout's stack is never reset/, /it takes no name/, /plain has no stack/, /holds no slot lease/, /names slot 9, whose lease isn't cross's/, /is on db\.example\.test/, /stack reset failed for own/, /Stack reset for own/, /no stack hooks in the config/]], // prettier-ignore
    ["stack up with every slot taken", full, [stack("up", "late"), stack("down", "late", "--if-up")], [/all 19 slots are taken/]], // prettier-ignore
    ["gc: what goes, what stays, asked and not", slices, GCS, [/unknown option --bogus/, /keep {8}t-2 \(merged, but its wave hasn't landed\)/, /remove {6}u-1 \(slice\/u\/1 is merged into prd\/u\)/, /stack down {2}old \(sample-loop3 stopped 1d ago; the worktree stays\)/, /its stack is unknown: the stackReady hook failed/, /Nothing changed\./, /kept u-2 \(see above\)/, /1 of \d not cleaned up/]], // prettier-ignore
    ["gc with GitHub unread: a landed slice stays, and one not landed says so first", unread, GCS, [/keep {8}t-2 \(merged, but its wave hasn't landed\)/, /keep {8}u-1 \(merged, but GitHub can't be read, so its wave's run is unknown\)/]], // prettier-ignore
    ["reclaim: what can be freed and what is kept, asked and not", slices, RECLAIMS, [/unknown option --bogus/, /Can be freed:/, /worktree/, /u-1 \(slice\/u\/1 is merged into prd\/u\)/, /Kept:/, /t-2: merged, but its wave hasn't landed/, /u-2: merged, but has uncommitted changes/, /t-1: its server is running/, /Nothing changed\./, /the stack status hook failed for fresh/, /the stack leftovers hook failed/, /Freed /]], // prettier-ignore
    ["reclaim with GitHub unread", unread, [reclaim("--list"), reclaim("--yes")], [/t-2: merged, but its wave hasn't landed/, /u-1: merged, but GitHub can't be read, so its wave's run is unknown/]], // prettier-ignore
  ])("%s", async ([, lay, runs, says], { onTestFinished }) => {
    const [before, now] = await both(/** @type {any} */ (lay), /** @type {any} */ (runs), onTestFinished);
    expect(alike(now)).toEqual(alike(before));
    const all = before.said.map((/** @type {any} */ r) => r.stdout + r.stderr).join("");
    for (const line of /** @type {RegExp[]} */ (says)) expect(all).toMatch(line);
    expect(all).not.toMatch(/ERR_MODULE|SyntaxError|stack-front\.ts \w+ failed/);
  });
});
