// Topic starts and plan opens are start-checked (RISA-2168, RISA-2177): the dispatcher's
// start of a topic passes the session's name to the opener (no claim wait) when the launch
// bin's opener reads --claim-wait, and reads its exit (66: opened, its death counted next
// tick; 65 or any other failure: the tab never opened); `prd.sh plan --open` and hotfix
// `--open` pass --claim-wait 45 and take 67 (still starting) as a start. Through stubbed
// openers that record their arguments and exit as told. All names are fictional.
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { stubHookConfig } from "./test-support/config-fixture.mjs";
import {
  calls,
  dstate,
  loops,
  ok,
  openCalls,
  scripts,
  sessions,
  setRows,
  useDispatchRepo,
} from "./dispatch/dispatch-fixture.mjs";
import { copyBacklog } from "./test-support/test-backlog-files.mjs";
import { copyLoops } from "./test-support/test-loops-files.mjs";
import { runGroup, tempDir } from "./test-support/test-temp.mjs";

useDispatchRepo();

// A current opener (it reads --claim-wait): records its arguments, exits $STUB_OPEN_EXIT;
// on 66 its session's record shows a start that ended at once, as session.sh leaves it.
const CHECKED_OPEN_SH = `#!/usr/bin/env bash
# open-session.sh --command <line> --title <t> [--session <name>] [--claim-wait <s>]
printf '%s\\x1f' "$@" >> "$STUB_STATE/open.calls"; echo >> "$STUB_STATE/open.calls"
code=\${STUB_OPEN_EXIT:-0}
if [[ $code == 66 ]]; then
  node "$(dirname "$0")/sessions.mjs" set prd-a pid=999999 started=2026-01-01T00:00:00Z ended=2026-01-01T00:00:05Z exit=1 >/dev/null
fi
exit "$code"
`;
// An opener pinned before named starts: no --claim-wait anywhere in it.
const OLD_OPEN_SH = `#!/usr/bin/env bash
printf '%s\\x1f' "$@" >> "$STUB_STATE/open.calls"; echo >> "$STUB_STATE/open.calls"
echo "Opened in a new background iTerm2 tab."
`;

describe("the dispatcher's topic start", () => {
  const useOpener = (text) => writeFileSync(scripts("sessions/open-session.sh"), text);
  beforeEach(() => useOpener(CHECKED_OPEN_SH));

  it("passes --session prd-<topic> and no claim wait", () => {
    setRows([{ topic: "a", state: "planned" }]);
    ok(["--once"], { STUB_NEW_MAKE: "1" });
    const [open] = openCalls();
    expect(open.slice(2)).toEqual(["--title", "prd-a", "--background", "--session", "prd-a"]);
    expect(open).not.toContain("--claim-wait");
  });

  for (const code of ["65", "1"])
    it(`takes an opener exit ${code} as a tab that never opened: no slot kept, no death`, () => {
      setRows([{ topic: "a", state: "planned" }]);
      ok(["--once"], { STUB_NEW_MAKE: "1", STUB_OPEN_EXIT: code });
      expect(calls("rm")).toEqual(["a --no-registry"]);
      expect(existsSync(join(loops, "a"))).toBe(false);
      expect(existsSync(join(sessions, "prd-a.json"))).toBe(false);
      expect(dstate().reopens ?? {}).toEqual({});
    });

  it("takes an opener exit 66 as opened: the worktree stays and the next tick counts a death", () => {
    setRows([{ topic: "a", state: "planned" }]);
    ok(["--once"], { STUB_NEW_MAKE: "1", STUB_OPEN_EXIT: "66" });
    expect(calls("rm")).toEqual([]);
    expect(existsSync(join(loops, "a"))).toBe(true);
    setRows([{ topic: "a", state: "running" }]);
    expect(ok(["--once"])).toContain("reopen prd-a: prd-a died (reopen 1 of 2)");
    expect(dstate().reopens).toEqual({ "prd-a": 1 });
  });

  it("gives a pinned older opener (no --claim-wait) no --session", () => {
    useOpener(OLD_OPEN_SH);
    setRows([{ topic: "a", state: "planned" }]);
    ok(["--once"], { STUB_NEW_MAKE: "1" });
    expect(openCalls()[0].slice(2)).toEqual(["--title", "prd-a", "--background"]);
  });
});

const git = (cwd, ...a) => execFileSync("git", ["-C", cwd, ...a], { encoding: "utf8", stdio: "pipe" }).trim();
const item = (id, title, status) =>
  `\n### ${id} · bug · ${title}\n\n- status: ${status}\n- prd: fixes-urgent\n- owner:\n- commit:\n`;
// commands/new.sh: only the worktree's folder.
const NEW_SH = `#!/usr/bin/env bash
loops=$(cd "$(dirname "$0")/../.." && pwd)/.loops
if [[ $1 == plan ]]; then mkdir -p "$loops/plan-$2"; else mkdir -p "$loops/hotfix-$2"; fi
`;
// open-session.sh: its arguments, one per line, in .loops/open.log; exits $OPEN_EXIT.
const PRD_OPEN_SH = `#!/usr/bin/env bash
printf '%s\\n' "$@" > "$(cd "$(dirname "$0")/../.." && pwd)/.loops/open.log"
exit "\${OPEN_EXIT:-0}"
`;

describe("prd.sh's plan and hotfix opens", () => {
  let main, loops, env;
  const prd = (args, extra = {}) => {
    const r = runGroup(process.execPath, [join(main, "loops/commands/cli.ts"), ...args], {
      cwd: main,
      encoding: "utf8",
      env: { ...env, ...extra },
      stdio: ["ignore", "pipe", "pipe"],
    });
    return { status: r.status, out: `${r.stdout}${r.stderr}` };
  };
  const openArgs = () => readFileSync(join(loops, "open.log"), "utf8").split("\n").filter(Boolean);
  const show = (id) =>
    execFileSync("node", [join(main, "backlog/backlog.mjs"), "show", id], {
      cwd: main,
      encoding: "utf8",
      env,
    });

  beforeAll(() => {
    const root = realpathSync(tempDir("start-targets-"));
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
        "loops/sessions/sessions.mjs",
        "loops/config/machine.mjs",
        "loops/config/config.mjs",
      ],
      extra: ["shared/lib.sh", "backlog-config.sh"],
    });
    copyBacklog(main);
    for (const [f, text] of [
      ["commands/new.sh", NEW_SH],
      ["sessions/open-session.sh", PRD_OPEN_SH],
    ]) {
      writeFileSync(join(main, "loops", f), text);
      chmodSync(join(main, "loops", f), 0o755);
    }
    const config = stubHookConfig(main);
    mkdirSync(join(main, "plans"));
    writeFileSync(
      join(main, "plans/backlog.md"),
      "# Backlog\n\n## Items\n" + item("B-1", "Widget export drops the last row", "triaged"),
    );
    writeFileSync(join(main, ".gitignore"), ".loops/\n");
    git(main, "add", ".");
    git(main, "commit", "-q", "-m", "chore: init");
    mkdirSync(loops);
    env = {
      ...process.env,
      RISA_CONFIG: config,
      RISA_SESSIONS_DIR: join(root, "sessions"),
      // The temp repo's own main, never test-setup's (RISA-3665).
      RISA_MAIN: main,
      RISA_MACHINE_CONFIG: "",
      RISA_OPEN_HERE: "",
      BACKLOG_BY: "",
      OPEN_EXIT: "",
    };
  });

  it("plan <topic> --open with no terminal passes --session plan-<topic> --claim-wait 45", () => {
    const r = prd(["plan", "tides", "--open"]);
    expect(r.status, r.out).toBe(0);
    const args = openArgs();
    expect(args.slice(args.indexOf("--session"))).toEqual(["--session", "plan-tides", "--claim-wait", "45"]);
  });

  it("hotfix --open passes --claim-wait 45, and on an opener exit 67 exits 0, still starting, its item claimed", () => {
    const r = prd(["hotfix", "ebb", "--item", "B-1", "--by", "agent", "--open"], { OPEN_EXIT: "67" });
    expect(r.status, r.out).toBe(0);
    expect(r.out).toContain("still starting");
    const args = openArgs();
    expect(args.slice(args.indexOf("--session"))).toEqual(["--session", "hotfix-ebb", "--claim-wait", "45"]);
    expect(show("B-1")).toMatch(/^ {2}status: in-progress$/m);
  });
});
