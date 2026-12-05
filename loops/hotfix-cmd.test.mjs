// prd.sh hotfix's name check and --item (RISA-1654, RISA-1683). A name that is one of
// the command's own words (list, help, rm, show, status) or fails the worktree name
// rule is refused before new.sh runs: exit 1, the rule printed, no worktree. --item
// reads the item through the backlog command: its title is the brief when none is
// given; once the session opens (open-session.sh, stubbed) the item is in progress
// with a note naming the hotfix and its starter; a failed open claims nothing. A done
// item refuses, and so does one a hotfix whose worktree still lives claimed; once that
// worktree is gone, another hotfix re-takes it. From the check to the claim the item is
// reserved (RISA-1735): a start whose reservation names a live pid refuses another, a
// dead one's is taken over under a lock (RISA-1742), and any end lets it go. A given brief starts with the item's
// id (RISA-1736). A rerun with no --item restores its recorded item through the same
// checks (RISA-2187). A throwaway repo with the fixture backlog, new.sh stubbed to make only
// the worktree's folder.
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { stubHookConfig } from "./config-fixture.mjs";
import { copyBacklog } from "./test-backlog-files.mjs";
import { copyLoops } from "./test-loops-files.mjs";
import { runGroup, tempDir } from "./test-temp.mjs";

const git = (cwd, ...a) => execFileSync("git", ["-C", cwd, ...a], { encoding: "utf8", stdio: "pipe" }).trim();

const item = (id, title, status) =>
  `\n### ${id} · bug · ${title}\n\n- status: ${status}\n- prd: fixes-urgent\n- owner:\n- commit:\n`;

// new.sh: only the worktree's folder, and a line saying it ran.
const NEW_SH = `#!/usr/bin/env bash
loops=$(cd "$(dirname "$0")/.." && pwd)/.loops
mkdir -p "$loops/hotfix-$2"
echo "$*" >> "$loops/new.log"
`;
// open-session.sh: its --command line in a file; OPEN_FAILS=1 fails the open.
const OPEN_SH = `#!/usr/bin/env bash
[[ \${OPEN_FAILS:-} == 1 ]] && { echo "no tab" >&2; exit 1; }
printf '%s\\n' "$2" > "$(cd "$(dirname "$0")/.." && pwd)/.loops/open.log"
`;

describe("prd.sh hotfix: the name check and --item", () => {
  let main, loops, env;
  const prd = (...args) => {
    const r = runGroup("bash", [join(main, "loops/prd.sh"), "hotfix", ...args], {
      cwd: main,
      encoding: "utf8",
      env,
    });
    return { status: r.status, out: `${r.stdout}${r.stderr}` };
  };
  const show = (id) =>
    execFileSync("node", [join(main, "backlog/backlog.mjs"), "show", id], {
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
      roots: ["loops/sessions.mjs", "loops/machine.mjs", "loops/config.mjs"],
      extra: ["prd.sh", "lib.sh", "backlog-config.sh"],
    });
    copyBacklog(main);
    for (const [f, text] of [
      ["new.sh", NEW_SH],
      ["open-session.sh", OPEN_SH],
    ]) {
      writeFileSync(join(main, "loops", f), text);
      chmodSync(join(main, "loops", f), 0o755);
    }
    const config = stubHookConfig(main);
    mkdirSync(join(main, "plans"));
    writeFileSync(
      join(main, "plans/backlog.md"),
      "# Backlog\n\n## Items\n" +
        item("B-1", "Widget export drops the last row", "triaged") +
        item("B-2", "Gadget list sorts twice", "ready") +
        item("B-3", "Sprocket form loses its draft", "triaged") +
        item("B-4", "Cog report skips a week", "triaged") +
        item("B-5", "Lever menu flickers", "triaged"),
    );
    writeFileSync(join(main, ".gitignore"), ".loops/\n");
    git(main, "add", ".");
    git(main, "commit", "-q", "-m", "chore: init");
    mkdirSync(loops);
    env = {
      ...process.env,
      RISA_CONFIG: config,
      RISA_SESSIONS_DIR: join(root, "sessions"),
      RISA_MACHINE_CONFIG: "",
      RISA_OPEN_HERE: "",
      BACKLOG_BY: "",
      OPEN_FAILS: "",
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
    expect(existsSync(join(loops, "hotfix-x"))).toBe(true);
    expect(opened()).toContain(` hotfix x ${quoted("B-1: Widget export drops the last row")})"`);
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
    env.OPEN_FAILS = "1";
    const r = prd("w", "--item", "B-3", "--by", "agent", "--open");
    env.OPEN_FAILS = "";
    expect(r.status, r.out).toBe(1);
    expect(r.out).toContain("hotfix-w's session didn't open; B-3 is left as it was");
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
    expect(opened()).toContain(` hotfix v ${quoted("B-3: Keep the draft on blur")})"`);
    expect(show("B-3")).toContain("Hotfix hotfix-v opened by agent");
    expect(reserved("B-3")).toBe(false);
    expect(existsSync(join(loops, ".hotfix-items/B-3.takeover"))).toBe(false);
  });

  it("re-takes the item once the first hotfix's worktree is gone", () => {
    rmSync(join(loops, "hotfix-x"), { recursive: true });
    const r = prd("y", "--item", "B-1", "--by", "agent", "--open");
    expect(r.status, r.out).toBe(0);
    expect(opened()).toMatch(
      / hotfix y \$'B-1: Widget export drops the last row\\n\\nIts notes:\\n- .*Hotfix hotfix-x opened by agent/,
    );
    const text = show("B-1");
    expect(text).toMatch(/^ {2}status: in-progress$/m);
    expect(text).toContain("Hotfix hotfix-y opened by agent");
  });

  it("a retry restoring an item another hotfix has since claimed refuses, naming it, and claims nothing (RISA-2187)", () => {
    env.OPEN_FAILS = "1";
    expect(prd("a", "--item", "B-4", "--by", "agent", "--open").status).toBe(1);
    env.OPEN_FAILS = "";
    expect(prd("b", "--item", "B-4", "--by", "agent", "--open").status).toBe(0);
    const r = prd("a", "--open");
    expect(r.status, r.out).toBe(1);
    expect(r.out).toContain(`B-4 is claimed by hotfix-b, whose worktree (${loops}/hotfix-b) still lives`);
    expect(show("B-4")).not.toContain("Hotfix hotfix-a");
    expect(reserved("B-4")).toBe(false);
  });

  it("a retry restoring an unclaimed item, or one it holds, resumes (RISA-2187)", () => {
    env.OPEN_FAILS = "1";
    expect(prd("c", "--item", "B-5", "--by", "agent", "--open").status).toBe(1);
    env.OPEN_FAILS = "";
    const r = prd("c", "--open", "Stop the flicker");
    expect(r.status, r.out).toBe(0);
    expect(opened()).toContain(` hotfix c ${quoted("B-5: Stop the flicker")})"`);
    expect(show("B-5")).toContain("Hotfix hotfix-c opened by agent");
    const again = prd("c", "--open");
    expect(again.status, again.out).toBe(0);
    expect(show("B-5").match(/Hotfix hotfix-c opened by/g)).toHaveLength(1);
  });
});
