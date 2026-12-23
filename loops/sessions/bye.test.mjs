// What `risa bye` finds open (sessions/bye-verdict.ts), from values: each finding and the lines it prints,
// and which of a session's processes is a job. The command is commands/bye-front.test.mjs's.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import "../test-support/config-fixture.mjs";
import { byeLines, byeVerdict, jobsOf, planUnsavedOf } from "./bye-verdict.ts";

/** Facts for a clean prd session, with overrides. */
const facts = (over = {}) => ({
  role: "prd",
  name: "prd-w",
  topic: "w",
  sessionPid: 100,
  recorded: true,
  worktree: null,
  left: { worktrees: [], branches: [] },
  leases: [],
  jobs: [],
  asks: [],
  notices: [],
  ...over,
});
const tree = (over = {}) => ({
  path: "/r/.loops/w",
  branch: "prd/w",
  dirty: [],
  unpushed: 0,
  stack: false,
  server: false,
  ...over,
});

describe("the verdict", () => {
  it("is clean with nothing open, and releases the session's own and dead leases", () => {
    const own = {
      kind: "check",
      path: "/l/check/1",
      worktree: "w",
      label: "x",
      pid: 100,
      alive: true,
    };
    const dead = { ...own, path: "/l/check/2", pid: 7, alive: false };
    const v = byeVerdict(facts({ worktree: tree(), leases: [own, dead] }));
    expect(v.clean).toBe(true);
    expect(v.open).toEqual([]);
    expect(v.release.map((l) => l.path)).toEqual(["/l/check/1", "/l/check/2"]);
    expect(byeLines(facts(), v)).toEqual([
      "bye: prd-w (prd) is clean: nothing open; released 2 leases.",
      "Hand-off: the session ends now; say nothing after this.",
    ]);
    expect(byeLines(facts(), v, { dryRun: true })).toEqual([
      "bye: prd-w (prd) is clean: nothing open (dry run: nothing released or ended).",
    ]);
  });

  it("lists every open thing, each with how to clear it", () => {
    const f = facts({
      worktree: tree({ dirty: ["a.ts", "b.ts"], unpushed: 2, stack: true, server: true }),
      left: { worktrees: ["/r/.loops/w-1"], branches: ["slice/w/2"] },
      leases: [{ kind: "browser", path: "/l/b/1", worktree: "w", label: "roundtrip", pid: 9, alive: true }],
      jobs: [{ pid: 12, args: "bash -c sleep 30" }],
      asks: [{ id: "a4", text: "Which one?" }],
    });
    const v = byeVerdict(f);
    expect(v.clean).toBe(false);
    expect(v.release).toEqual([]);
    expect(v.open.map((o) => o.what)).toEqual([
      "uncommitted work",
      "unpushed commits",
      "a stack still up",
      "a dev server running",
      "a worktree still out",
      "a branch not merged into the trunk",
      "a browser lease held",
      "a background job running",
      "an open question it filed",
    ]);
    const lines = byeLines(f, v);
    expect(lines[0]).toBe("bye: prd-w (prd) has 9 open things; nothing was closed:");
    expect(lines).toContain(
      "  1. uncommitted work: 2 files in /r/.loops/w (a.ts, b.ts) (commit it, or drop it on the user's word)",
    );
    expect(lines).toContain(
      "  2. unpushed commits: 2 commits on prd/w on no remote and not in the trunk (push or land them (pnpm prd pr / land), or hand them off)",
    );
    expect(lines).toContain(
      "  9. an open question it filed: a4: Which one? (wait for the answer, or dismiss it (pnpm prd asks --done a4))",
    );
    expect(lines.at(-1)).toContain(
      "Ask the user about each, one at a time: finish it, hand it off or drop it",
    );
  });

  // RISA-1507: a worktree or branch the user handed off is left out, and named as handed off.
  it("leaves out a worktree and a branch handed off, listing one that isn't", () => {
    const left = {
      worktrees: ["/r/.loops/w-1", "/r/.loops/w-2"],
      branches: ["slice/w/3", "slice/w/4"],
    };
    const f = facts({ left, handed: ["/r/.loops/w-1", "slice/w/3"] });
    const v = byeVerdict(f);
    expect(v.open.map((o) => o.detail)).toEqual(["/r/.loops/w-2", "slice/w/4"]);
    expect(v.handed).toEqual(["/r/.loops/w-1", "slice/w/3"]);
    expect(byeLines(f, v).at(-1)).toContain("pnpm prd bye --handed <path-or-branch>");

    // All handed off (a worktree by its folder's name): clean, the line naming them.
    const all = facts({ left, handed: ["w-1", "/r/.loops/w-2", "slice/w/3", "slice/w/4"] });
    const clean = byeVerdict(all);
    expect(clean.clean).toBe(true);
    expect(byeLines(all, clean)[0]).toBe(
      "bye: prd-w (prd) is clean: nothing open; handed off: /r/.loops/w-1, /r/.loops/w-2, slice/w/3, slice/w/4.",
    );
  });

  // RISA-1634: the session's own worktree handed off leaves out its unpushed commits, not its uncommitted work.
  it("leaves out the unpushed commits of its own worktree handed off by branch or path", () => {
    const hotfix = (over = {}) =>
      facts({
        role: "hotfix",
        name: "hotfix-x",
        topic: "x",
        worktree: tree({ path: "/r/.loops/hotfix-x", branch: "hotfix/x", unpushed: 1 }),
        ...over,
      });
    const byBranch = hotfix({ handed: ["hotfix/x"] });
    const v = byeVerdict(byBranch);
    expect(v.clean).toBe(true);
    expect(v.handed).toEqual(["hotfix/x"]);
    expect(byeLines(byBranch, v)[0]).toBe(
      "bye: hotfix-x (hotfix) is clean: nothing open; handed off: hotfix/x.",
    );

    for (const name of ["/r/.loops/hotfix-x", "hotfix-x"]) {
      const byPath = hotfix({ handed: [name] });
      const p = byeVerdict(byPath);
      expect(p.clean).toBe(true);
      expect(p.handed).toEqual(["/r/.loops/hotfix-x"]);
      expect(byeLines(byPath, p)[0]).toBe(
        "bye: hotfix-x (hotfix) is clean: nothing open; handed off: /r/.loops/hotfix-x.",
      );
    }

    // Not handed: the commits stay open.
    const kept = byeVerdict(hotfix());
    expect(kept.clean).toBe(false);
    expect(kept.open.map((o) => o.what)).toEqual(["unpushed commits"]);

    // Handed with uncommitted files: those stay open.
    const dirty = byeVerdict(
      hotfix({
        handed: ["hotfix/x"],
        worktree: tree({ path: "/r/.loops/hotfix-x", branch: "hotfix/x", unpushed: 1, dirty: ["a.ts"] }),
      }),
    );
    expect(dirty.clean).toBe(false);
    expect(dirty.open.map((o) => o.what)).toEqual(["uncommitted work"]);
    expect(dirty.handed).toEqual(["hotfix/x"]);
  });

  it("holds an orchestrator's unsaved plan open, naming the save, even with its worktree handed off", () => {
    const f = facts({ worktree: tree(), planUnsaved: true });
    const v = byeVerdict(f);
    expect(v.clean).toBe(false);
    expect(v.open).toEqual([
      {
        what: "the plan unsaved",
        detail: "w's pulled plan in /r/.loops/w differs from the store's",
        clear: "pnpm backlog plans save w",
      },
    ]);
    expect(byeLines(f, v)).toContain(
      "  1. the plan unsaved: w's pulled plan in /r/.loops/w differs from the store's (pnpm backlog plans save w)",
    );

    const handed = byeVerdict(
      facts({ worktree: tree({ unpushed: 1 }), planUnsaved: true, handed: ["prd/w"] }),
    );
    expect(handed.open.map((o) => o.what)).toEqual(["the plan unsaved"]);
    expect(handed.handed).toEqual(["prd/w"]);

    // Saved, and nothing else open: clean.
    expect(byeVerdict(facts({ worktree: tree(), planUnsaved: false })).clean).toBe(true);
  });

  it("holds an orchestrator open while a slice of its topic is still out", () => {
    const v = byeVerdict(facts({ worktree: tree(), left: { worktrees: ["/r/.loops/w-2"], branches: [] } }));
    expect(v.clean).toBe(false);
    expect(v.open.map((o) => `${o.what}: ${o.detail}`)).toEqual(["a worktree still out: /r/.loops/w-2"]);
  });

  it("asks for the plan's status only for a prd session with its worktree", () => {
    const calls = [];
    const ask = (topic, dir) => {
      calls.push([topic, dir]);
      return true;
    };
    for (const role of ["slice", "plan", "hotfix", "backlog", "inbox", "recovery", "session"])
      expect(planUnsavedOf(role, "w", "/r/.loops/w", ask), role).toBe(false);
    expect(planUnsavedOf("prd", "w", null, ask)).toBe(false);
    expect(planUnsavedOf("prd", "", "/r/.loops/w", ask)).toBe(false);
    expect(calls).toEqual([]);

    expect(planUnsavedOf("prd", "w", "/r/.loops/w", ask)).toBe(true);
    expect(calls).toEqual([["w", "/r/.loops/w"]]);
    expect(planUnsavedOf("prd", "w", "/r/.loops/w", () => false)).toBe(false);
  });

  it("counts no shell running the context hook, the settings file's own command too, as a background job", () => {
    // The hook command as the settings file sets it, read, never copied (RISA-3053).
    const settings = JSON.parse(readFileSync(new URL("../context-settings.json", import.meta.url), "utf8"));
    const settingsHook = settings.hooks.PreToolUse[0].hooks[0].command;
    expect(settingsHook).toContain("RISA_CONTEXT_HOOK");
    const hook = `/bin/sh -c [ -n "$RISA_CONTEXT_HOOK" ] && sh "$(dirname "$RISA_CONTEXT_HOOK")/context-link.sh" "$RISA_CONTEXT_HOOK" hook 2>/dev/null || true`;
    const table = new Map([
      [100, { ppid: 1, args: "claude" }],
      [201, { ppid: 100, args: hook }],
      [
        202,
        {
          ppid: 100,
          args: "sh /opt/risa/loops/sessions/context-link.sh /opt/risa/loops/sessions/context.mjs hook",
        },
      ],
      [203, { ppid: 100, args: "bash -c node /opt/risa/loops/sessions/context.mjs hook" }],
      [204, { ppid: 100, args: "bash -c sleep 30" }],
      [205, { ppid: 100, args: "/bin/zsh -c node my-context.mjs" }],
      [206, { ppid: 100, args: "node server.mjs" }],
      [207, { ppid: 204, args: "bash -c sleep 30" }],
      [208, { ppid: 100, args: "bash -c risa bye" }],
      [209, { ppid: 100, args: `/bin/sh -c ${settingsHook}` }],
    ]);
    expect(jobsOf(table, 100, new Set([208])).map((j) => j.pid)).toEqual([204, 205]);
  });

  it("counts a release's context hook as the hook's, whether it runs context.mjs (an older release) or context.ts", () => {
    const table = new Map([
      [100, { ppid: 1, args: "claude" }],
      [401, { ppid: 100, args: "bash -c node /opt/risa/v0.9.0/loops/sessions/context.mjs hook" }],
      [402, { ppid: 100, args: "bash -c node /opt/risa/v0.9.1/loops/sessions/context.ts hook" }],
      [403, { ppid: 100, args: "bash -c node my-context.ts" }],
    ]);
    expect(jobsOf(table, 100).map((j) => j.pid)).toEqual([403]);
  });

  it("counts no shell behind the context hook's guard, whatever it runs, but a job naming neither still counts", () => {
    const table = new Map([
      [100, { ppid: 1, args: "claude" }],
      [
        301,
        {
          ppid: 100,
          args: `/bin/sh -c [ -n "$RISA_CONTEXT_HOOK" ] && node "$RISA_CONTEXT_HOOK" hook 2>/dev/null || true`,
        },
      ],
      [
        302,
        {
          ppid: 100,
          args: `/bin/sh -c [ -n "$RISA_CONTEXT_HOOK" ] && node "$(dirname "$RISA_CONTEXT_HOOK")/usage.mjs" statusline`,
        },
      ],
      [303, { ppid: 100, args: "bash -c sleep 30" }],
      [304, { ppid: 100, args: `bash -c echo "$RISA_CONTEXT_HOOK" > /tmp/hook.txt; sleep 30` }],
      [305, { ppid: 100, args: "bash -c node context-linear.mjs" }],
    ]);
    expect(jobsOf(table, 100).map((j) => j.pid)).toEqual([303, 304, 305]);
  });

  it("counts no harness git wrapper (helpers, fsmonitor daemon) as a job, but the wrapper around anything else still counts (RISA-3283, RISA-3245)", () => {
    const wrap = `/bin/sh -c exec 3<&0; "$@" & watcher=$!; (read -r _ <&3; kill 0) & stopper=$!; wait $watcher; kill $stopper sh`;
    const table = new Map([
      [100, { ppid: 1, args: "claude" }],
      [
        401,
        {
          ppid: 100,
          args: `${wrap} /usr/local/bin/git -c protocol.ext.allow=never -c core.alternateRefsCommand=f() { git --git-dir="$1" for-each-ref --format='%(objectname)'; }; f for-each-ref`,
        },
      ],
      [402, { ppid: 100, args: `${wrap} git fsmonitor--daemon run` }],
      [403, { ppid: 100, args: `${wrap} /usr/bin/sleep 30` }],
      [404, { ppid: 100, args: "bash -c git push origin main" }],
      [405, { ppid: 100, args: `${wrap} /opt/bin/gitk --all` }],
    ]);
    expect(jobsOf(table, 100).map((j) => j.pid)).toEqual([403, 404, 405]);
  });

  // The harness's own wrapping of a Bash command: the snapshot, then `eval '<command>'`.
  const harness = (cmd) =>
    `/usr/local/bin/bash -c source /h/snapshot.sh 2>/dev/null || true && eval '${cmd}' < /dev/null && pwd -P >| /h/cwd`;
  const watcherTable = () =>
    new Map([
      [100, { ppid: 1, args: "claude" }],
      [501, { ppid: 100, args: "bash -c risa tend --watch" }],
      [502, { ppid: 100, args: "bash -c /opt/risa/bin/risa asks --watch" }],
      [503, { ppid: 100, args: "bash -c risa tend --watch & disown" }],
      [504, { ppid: 100, args: "bash -c /opt/risa/bin/risa asks --watch & disown" }],
      [505, { ppid: 100, args: harness("cd /r/.loops/w && risa --watch tend & disown") }],
      [506, { ppid: 100, args: "bash -c sleep 30" }],
      [507, { ppid: 100, args: "bash -c node server.mjs --watch" }],
      [508, { ppid: 100, args: "bash -c risa status" }],
      [509, { ppid: 100, args: "bash -c sleep 30; risa tend --watch" }],
      [510, { ppid: 100, args: harness("risa tend --watch && rm -rf x") }],
      [511, { ppid: 100, args: "bash -c echo risa asks --watch" }],
      [512, { ppid: 100, args: "bash -c notrisa tend --watch" }],
      [513, { ppid: 100, args: harness("cd /r/.loops/w && risa wait any --timeout 600") }],
      [514, { ppid: 100, args: harness("risa wait any && rm -rf x") }],
      [515, { ppid: 100, args: "bash -c risa wait check" }],
    ]);

  it("counts no session watcher (`risa tend --watch`, `risa asks --watch`, `risa wait any`) as a job, but any other shell, chain or --watch still counts (RISA-1768)", () => {
    expect(jobsOf(watcherTable(), 100).map((j) => j.pid)).toEqual([
      506, 507, 508, 509, 510, 511, 512, 514, 515,
    ]);
  });

  it("finds nothing open for a session holding only its tend watcher, and the job open beside a sleep (RISA-1768)", () => {
    const only = new Map([...watcherTable()].filter(([pid]) => pid === 100 || pid === 503));
    expect(byeVerdict(facts({ jobs: jobsOf(only, 100) })).open).toEqual([]);
    only.set(506, { ppid: 100, args: "bash -c sleep 30" });
    const v = byeVerdict(facts({ jobs: jobsOf(only, 100) }));
    expect(v.open.map((o) => o.what)).toEqual(["a background job running"]);
  });

  it("lists notices to read without blocking, and a slice ends nothing", () => {
    const f = facts({ role: "slice", name: "w-1", notices: [{ id: "n3", session: "prd-x", text: "sync" }] });
    const v = byeVerdict(f);
    expect(v.clean).toBe(true);
    expect(byeLines(f, v)).toEqual([
      "Notices for w to read first (none blocks):",
      "  n3 (prd-x): sync",
      "bye: w-1 (slice) is clean: nothing open.",
      "A slice has no session of its own to end: send your hand-off message now, and nothing after it.",
    ]);
  });
});
