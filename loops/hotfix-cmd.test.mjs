// The front door's hotfix: its name check and --item (RISA-1654, RISA-1683). A name that is one of
// the command's own words (list, help, rm, show, status) or fails the worktree name
// rule is refused before commands/new.sh runs: exit 1, the rule printed, no worktree. --item
// reads the item through the backlog command: its title is the brief when none is
// given; once the session starts (session.sh --headless, stubbed) the item is in progress
// with a note naming the hotfix and its starter; a failed open claims nothing. A done
// item refuses, and so does one a hotfix whose worktree still lives claimed; once that
// worktree is gone, another hotfix re-takes it. From the check to the claim the item is
// reserved (RISA-1735): a start whose reservation names a live pid refuses another, a
// dead one's is taken over under a lock (RISA-1742), and any end lets it go. A given brief starts with the item's
// id (RISA-1736). A rerun with no --item restores its recorded item through the same
// checks (RISA-2187). An --open by
// anyone but the user with no fix text and no item refuses, making nothing (RISA-2195). A throwaway repo with the fixture backlog, commands/new.sh stubbed to make only
// the worktree's folder.
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { stubHookConfig } from "./test-support/config-fixture.mjs";
import { copyBacklog } from "./test-support/test-backlog-files.mjs";
import { copyLoops } from "./test-support/test-loops-files.mjs";
import { runGroup, tempDir } from "./test-support/test-temp.mjs";
import { useCompileCache } from "./test-support/compile-cache.ts";

const compileCache = useCompileCache();

const git = (cwd, ...a) => execFileSync("git", ["-C", cwd, ...a], { encoding: "utf8", stdio: "pipe" }).trim();

const item = (id, title, status) =>
  `\n### ${id} · bug · ${title}\n\n- status: ${status}\n- prd: fixes-urgent\n- owner:\n- commit:\n`;

// commands/new.sh: only the worktree's folder, and a line saying it ran.
const NEW_SH = `#!/usr/bin/env bash
loops=$(cd "$(dirname "$0")/../.." && pwd)/.loops
mkdir -p "$loops/hotfix-$2"
echo "$*" >> "$loops/new.log"
`;
// session.sh, prompt.sh: session.sh's start note and args in a log; SESSION_FAILS=<code> fails the
// start with it; open.log holds the last start's arguments, each shell-quoted.
const SESSION_SH = `#!/usr/bin/env bash
[[ -n \${SESSION_FAILS:-} ]] && { echo "no start" >&2; exit "$SESSION_FAILS"; }
loops=$(cd "$(dirname "$0")/../.." && pwd)/.loops
printf '%s|%s\\n' "\${RISA_START_NOTE:-}" "$*" >> "$loops/session.log"
printf '%q ' "$@" > "$loops/open.log"
`;
const PROMPT_SH = `#!/usr/bin/env bash
echo "prompt $*"
`;
describe("the front door's hotfix: the name check and --item", () => {
  let main, loops, env, starts;
  /** The programs each Node start under the last prd() ran, with their first argument. */
  const nodeStarts = () => readFileSync(starts, "utf8").trim().split("\n");
  const prd = (...args) => {
    rmSync(starts, { force: true });
    const r = runGroup(process.execPath, [join(main, "loops/commands/cli.ts"), "hotfix", ...args], {
      cwd: main,
      encoding: "utf8",
      env,
    });
    return { status: r.status, out: `${r.stdout}${r.stderr}` };
  };
  const show = (id) =>
    execFileSync("node", [join(main, "loops/commands/backlog-front.ts"), "show", id], {
      cwd: main,
      encoding: "utf8",
      env,
    });
  const quoted = (s) => execFileSync("bash", ["-c", 'printf %q "$1"', "_", s], { encoding: "utf8" });
  const opened = () => readFileSync(join(loops, "open.log"), "utf8");
  const reserved = (id) => {
    try {
      return lstatSync(join(loops, ".hotfix-items", id)).isSymbolicLink();
    } catch {
      return false;
    }
  };

  beforeAll(() => {
    const root = realpathSync(tempDir("hotfix-cmd-"));
    main = join(root, "repo");
    loops = join(main, ".loops");
    execFileSync("git", ["init", "-q", "-b", "dev", main]);
    for (const [k, v] of [
      ["user.email", "test@example.com"],
      ["user.name", "Test"],
      ["commit.gpgsign", "false"],
    ])
      git(main, "config", k, v);
    copyLoops(main, {
      roots: [
        "loops/commands/cli.ts",
        "loops/sessions/sessions.ts",
        "loops/config/machine.ts",
        "loops/config/config.ts",
      ],
      extra: ["shared/lib.sh", "backlog-config.sh"],
    });
    copyBacklog(main);
    mkdirSync(join(main, "loops/dispatch"), { recursive: true });
    for (const [f, text] of [
      ["commands/new.sh", NEW_SH],
      ["sessions/session.sh", SESSION_SH],
      ["prompt.sh", PROMPT_SH],
    ]) {
      writeFileSync(join(main, "loops", f), text);
      chmodSync(join(main, "loops", f), 0o755);
    }
    const config = stubHookConfig(main);
    // Every Node start under the command logs itself.
    starts = join(root, "starts.log");
    const counter = join(root, "count-starts.cjs");
    writeFileSync(
      counter,
      `require("node:fs").appendFileSync(${JSON.stringify(starts)}, process.argv.slice(1, 3).join(" ") + "\\n");\n`,
    );
    mkdirSync(join(main, "plans"));
    writeFileSync(
      join(main, "plans/backlog.md"),
      "# Backlog\n\n## Items\n" +
        item("B-1", "Widget export drops the last row", "triaged") +
        item("B-2", "Gadget list sorts twice", "ready") +
        item("B-3", "Sprocket form loses its draft", "triaged") +
        item("B-4", "Cog report skips a week", "triaged") +
        item("B-5", "Lever menu flickers", "triaged") +
        item("B-6", "Dial reading lags", "triaged") +
        item("B-7", "Knob label wraps", "triaged") +
        item("B-8", "Switch toggles twice", "triaged") +
        item("B-9", "Gauge needle sticks", "triaged"),
    );
    writeFileSync(join(main, ".gitignore"), ".loops/\n");
    git(main, "add", ".");
    git(main, "commit", "-q", "-m", "chore: init");
    mkdirSync(loops);
    env = {
      ...process.env,
      ...compileCache(root),
      RISA_CONFIG: config,
      RISA_SESSIONS_DIR: join(root, "sessions"),
      RISA_MACHINE_CONFIG: "",
      RISA_OPEN_HERE: "",
      BACKLOG_BY: "",
      SESSION_FAILS: "",
      NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ""} --require ${JSON.stringify(counter)}`.trim(),
    };
  });

  for (const name of ["list", "Bad_Name"])
    it(`refuses "${name}" with the rule, making no worktree (RISA-1654)`, () => {
      const r = prd(name);
      expect(r.status, r.out).toBe(1);
      expect(r.out).toContain(
        `hotfix: refused "${name}": a hotfix name is lowercase letters, digits and dashes`,
      );
      expect(r.out).toContain("none of list, help, rm, show, status");
      expect(existsSync(join(loops, `hotfix-${name}`))).toBe(false);
      expect(existsSync(join(loops, "new.log"))).toBe(false);
    });

  it("takes an open item: its title is the brief, then it is in progress with the hotfix's note", () => {
    const r = prd("x", "--item", "B-1", "--by", "agent", "--open");
    expect(r.status, r.out).toBe(0);
    // The command, its item's one read and its claim: 9 before RISA-4668.
    const started = nodeStarts();
    expect(started.length, started.join("\n")).toBeLessThanOrEqual(4);
    expect(existsSync(join(loops, "hotfix-x"))).toBe(true);
    expect(opened()).toContain(quoted("prompt hotfix x B-1: Widget export drops the last row"));
    expect(opened()).toContain("--headless");
    const text = show("B-1");
    expect(text).toMatch(/^ {2}status: in-progress$/m);
    expect(text).toContain("Hotfix hotfix-x opened by agent");
  });

  it("refuses a second hotfix for that item while the first one's worktree lives", () => {
    const r = prd("y", "--item", "B-1", "--open");
    expect(r.status, r.out).toBe(1);
    expect(r.out).toContain(`B-1 is claimed by hotfix-x, whose worktree (${loops}/hotfix-x) still lives`);
    expect(existsSync(join(loops, "hotfix-y"))).toBe(false);
  });

  it("refuses a done item", () => {
    const r = prd("z", "--item", "B-2", "--open");
    expect(r.status, r.out).toBe(1);
    expect(r.out).toContain("B-2 is done (ready)");
    expect(existsSync(join(loops, "hotfix-z"))).toBe(false);
  });

  it("a failed open claims nothing", () => {
    env.SESSION_FAILS = "1";
    const r = prd("w", "--item", "B-3", "--by", "agent", "--open");
    env.SESSION_FAILS = "";
    expect(r.status, r.out).toBe(1);
    expect(r.out).toContain("hotfix-w's session didn't start (no start); B-3 is left as it was");
    const text = show("B-3");
    expect(text).toMatch(/^ {2}status: triaged$/m);
    expect(text).not.toContain("Hotfix hotfix-w");
    expect(reserved("B-3")).toBe(false);
  });

  it("refuses an item another start holds while that start lives, making nothing (RISA-1735)", () => {
    mkdirSync(join(loops, ".hotfix-items"), { recursive: true });
    symlinkSync(`${process.pid} other`, join(loops, ".hotfix-items/B-3"));
    const r = prd("v", "--item", "B-3", "--by", "agent", "--open");
    expect(r.status, r.out).toBe(1);
    expect(r.out).toContain(`B-3 is being taken by another start (hotfix-other, pid ${process.pid})`);
    expect(existsSync(join(loops, "hotfix-v"))).toBe(false);
    rmSync(join(loops, ".hotfix-items/B-3"));
  });

  it("takes over a dead start's reservation only under the takeover lock (RISA-1742)", () => {
    symlinkSync("999999 other", join(loops, ".hotfix-items/B-3"));
    // Another start is taking it over: this one refuses, leaving the dead link to it.
    const lock = join(loops, ".hotfix-items/B-3.takeover");
    mkdirSync(lock);
    const r = prd("v", "--item", "B-3", "--by", "agent", "--open");
    expect(r.status, r.out).toBe(1);
    expect(r.out).toContain("B-3 is being taken by another start: nothing made");
    expect(existsSync(join(loops, "hotfix-v"))).toBe(false);
    // A lock its maker left past 10 s goes: the next test's start takes the item over.
    const old = new Date(Date.now() - 60_000);
    utimesSync(lock, old, old);
  });

  it("takes over a dead start's reservation; a given brief starts with the item id (RISA-1735, RISA-1736)", () => {
    expect(existsSync(join(loops, ".hotfix-items/B-3.takeover"))).toBe(true);
    const r = prd("v", "--item", "B-3", "--by", "agent", "--open", "Keep the draft on blur");
    expect(r.status, r.out).toBe(0);
    expect(opened()).toContain(quoted("prompt hotfix v B-3: Keep the draft on blur"));
    expect(show("B-3")).toContain("Hotfix hotfix-v opened by agent");
    expect(reserved("B-3")).toBe(false);
    expect(existsSync(join(loops, ".hotfix-items/B-3.takeover"))).toBe(false);
  });

  it("re-takes the item once the first hotfix's worktree is gone", () => {
    rmSync(join(loops, "hotfix-x"), { recursive: true });
    const r = prd("y", "--item", "B-1", "--by", "agent", "--open");
    expect(r.status, r.out).toBe(0);
    expect(opened()).toMatch(
      /\$'prompt hotfix y B-1: Widget export drops the last row\\n\\nIts notes:\\n- .*Hotfix hotfix-x opened by agent/,
    );
    const text = show("B-1");
    expect(text).toMatch(/^ {2}status: in-progress$/m);
    expect(text).toContain("Hotfix hotfix-y opened by agent");
  });

  it("a retry restoring an item another hotfix has since claimed refuses, naming it, and claims nothing (RISA-2187)", () => {
    env.SESSION_FAILS = "1";
    expect(prd("a", "--item", "B-4", "--by", "agent", "--open").status).toBe(1);
    env.SESSION_FAILS = "";
    expect(prd("b", "--item", "B-4", "--by", "agent", "--open").status).toBe(0);
    const r = prd("a", "--open");
    expect(r.status, r.out).toBe(1);
    expect(r.out).toContain(`B-4 is claimed by hotfix-b, whose worktree (${loops}/hotfix-b) still lives`);
    expect(show("B-4")).not.toContain("Hotfix hotfix-a");
    expect(reserved("B-4")).toBe(false);
  });

  it("a retry restoring an unclaimed item, or one it holds, resumes (RISA-2187)", () => {
    env.SESSION_FAILS = "1";
    expect(prd("c", "--item", "B-5", "--by", "agent", "--open").status).toBe(1);
    env.SESSION_FAILS = "";
    const r = prd("c", "--open", "Stop the flicker");
    expect(r.status, r.out).toBe(0);
    expect(opened()).toContain(quoted("prompt hotfix c B-5: Stop the flicker"));
    expect(show("B-5")).toContain("Hotfix hotfix-c opened by agent");
    const again = prd("c", "--open");
    expect(again.status, again.out).toBe(0);
    expect(show("B-5").match(/Hotfix hotfix-c opened by/g)).toHaveLength(1);
  });

  describe("an --open with no fix text and no item (RISA-2195)", () => {
    const backlogText = () => readFileSync(join(main, "plans/backlog.md"), "utf8");
    const recorded = (name) =>
      existsSync(env.RISA_SESSIONS_DIR) &&
      readdirSync(env.RISA_SESSIONS_DIR).some((f) => f.startsWith(`hotfix-${name}.`));

    it("the coordinator's refuses, naming the missing fix: no worktree, record or item", () => {
      const before = backlogText();
      const r = prd("nf", "--by", "coordinator", "--open");
      expect(r.status, r.out).toBe(1);
      expect(r.out).toContain("hotfix-nf started by coordinator has no fix text and no item");
      expect(existsSync(join(loops, "hotfix-nf"))).toBe(false);
      expect(recorded("nf")).toBe(false);
      expect(backlogText()).toBe(before);
    });

    it("the coordinator's with a fix text opens, its prompt carrying the fix", () => {
      const r = prd("nf", "--by", "coordinator", "--open", "Unstick-the-gauge");
      expect(r.status, r.out).toBe(0);
      expect(opened()).toContain("Unstick-the-gauge");
    });

    it("the user's still opens, warning on a rerun; with no --open, nobody is refused", () => {
      const r = prd("nu", "--by", "user", "--open");
      expect(r.status, r.out).toBe(0);
      expect(existsSync(join(loops, "hotfix-nu"))).toBe(true);
      const again = prd("nu", "--by", "user", "--open");
      expect(again.status, again.out).toBe(0);
      expect(again.out).toContain("hotfix-nu's new session starts with none in its prompt");
      const closed = prd("nc", "--by", "coordinator");
      expect(closed.status, closed.out).toBe(0);
      expect(existsSync(join(loops, "hotfix-nc"))).toBe(true);
    });
  });
});
