// `pnpm prd rm` and the sessions of the worktree it removes, against
// test-support/rotate-fixture.mjs's throwaway repo.
// Tests ./rm.sh
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { lineWith } from "../test-support/line-with.ts";
import { join } from "node:path";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { inProcess } from "../test-support/in-process.ts";
import { BASE, scaledWait } from "../test-support/test-limits.mjs";
import { runGroup, spawnGroup, testTempDir } from "../test-support/test-temp.mjs";
import { removalOf } from "../sessions/removal-hold.ts";
import {
  git,
  plan,
  MERGED,
  root,
  main,
  loops,
  sessions,
  backlog,
  env,
  useRotateRepo,
} from "../test-support/rotate-fixture.mjs";

// The limits follow the load as this file starts, not only as the run did (RISA-994).
vi.setConfig({ hookTimeout: scaledWait(BASE.hookTimeout) });
useRotateRepo();

// RISA-2505: an orchestrator runs rm from inside its own worktree as its last step, and rm ends
// its session. A topic left undone (--force past its unlanded items) read planned to the
// dispatcher, which started it again on its kept branch, the session never seeing rm's lines.
describe("rm run by the topic's own session from inside its worktree", () => {
  // A claude stand-in under session.sh: runs rm from its cwd, then notes rm's code.
  const SELF_STUB = `#!/usr/bin/env bash
trap 'echo ended >> "$STUB_STATE/log"; exit 143' TERM
mkdir -p "$STUB_STATE"
if [[ \${1:-} == stop ]]; then echo "$*" >> "$STUB_STATE/log"; exit 0; fi
if [[ -n \${BG_JOB:-} ]]; then export CLAUDE_JOB_DIR="/jobs/$BG_JOB" CLAUDE_PID=$$; fi
bash "$RM_SH" "$RM_NAME" \${RM_ARGS:-} > "$STUB_STATE/rm.out" 2> "$STUB_STATE/rm.err" &
wait $!
echo "rm $?" >> "$STUB_STATE/log"
`;
  const REG = `# Backlog tracker

## PRDs

| PRD | Flags | After | Hot files | Doc and notes |
| --- | ----- | ----- | --------- | ------------- |
| \`ins\` | — | — | — | landed |
| \`int\` | — | — | — | landed, a triaged follow-up left |
| \`inw\` | — | — | — | a slice left, a triaged follow-up |
| \`inf\` | — | — | — | landed, its stack down fails |

## Items

### B-4 · bug · A triaged find

- status: triaged
- prd: int

### B-5 · bug · Another triaged find

- status: triaged
- prd: inw
`;
  /** prd/<topic>, merged into dev, with the store's plan files beside its plan, excluded from git. */
  const landed = (topic) => {
    const dir = join(loops, topic);
    git(main, "worktree", "add", "-q", "-b", `prd/${topic}`, dir, "dev");
    writeFileSync(join(dir, `plans/${topic}-prd.md`), "# PRD\n");
    return dir;
  };
  /** Its session (session.sh prd-<topic>) running rm from inside; the stub's log and rm's output. */
  const rmFromInside = (topic, args = "", extra = {}, session = `prd-${topic}`) => {
    const bin = testTempDir("rm-self-");
    const stub = join(bin, "claude-stub");
    writeFileSync(stub, SELF_STUB);
    chmodSync(stub, 0o755);
    const state = join(root, "state");
    runGroup("bash", [join(main, "loops/sessions/session.sh"), session, "--", "x"], {
      cwd: join(loops, topic),
      encoding: "utf8",
      env: {
        ...env,
        RISA_CLAUDE_BIN: stub,
        RM_SH: join(main, "loops/commands/rm.sh"),
        RM_NAME: topic,
        RM_ARGS: args,
        ...extra,
      },
    });
    const read = (f) => (existsSync(join(state, f)) ? readFileSync(join(state, f), "utf8") : "");
    return { log: read("log"), stdout: read("rm.out"), stderr: read("rm.err") };
  };
  const flagsOf = (topic) =>
    JSON.parse(backlog("prd", "list", "--json")).find((r) => r.topic === topic).flags;
  beforeAll(() => {
    for (const [f, text] of Object.entries({
      "plans/backlog.md": REG,
      "plans/ins-plan.md": plan(MERGED),
      "plans/int-plan.md": plan(MERGED),
      "plans/inw-plan.md": plan(`${MERGED}\n| 3 | 2 | not started | |`),
      "plans/inf-plan.md": plan(MERGED),
    }))
      writeFileSync(join(main, f), text);
    git(main, "add", "-A");
    git(main, "commit", "-q", "-m", "chore: fixture");
    const exclude = join(
      git(main, "rev-parse", "--path-format=absolute", "--git-common-dir"),
      "info/exclude",
    );
    mkdirSync(join(exclude, ".."), { recursive: true });
    writeFileSync(exclude, ["ins", "int", "inw", "inf"].map((t) => `plans/${t}-*.md\n`).join(""));
  }, scaledWait(60_000));

  /** The stub stack hook's calls (config-fixture.mjs), each " (record)" while MARK was there. */
  const stackCalls = () => {
    const f = join(env.SAMPLE_STACK_STATE, "calls");
    return existsSync(f) ? readFileSync(f, "utf8").split("\n").filter(Boolean) : [];
  };

  it("removes a landed topic's worktree and marks its row done before ending the session", () => {
    const dir = landed("ins");
    // RISA-4081: its stack comes down while the worktree is still there (the mark is in it).
    const r = rmFromInside("ins", "", { SAMPLE_STACK_MARK: join(dir, "plans/ins-prd.md") });
    expect(r.stderr).toBe("");
    expect(existsSync(dir)).toBe(false);
    expect(flagsOf("ins")).toContain("done");
    expect(r.log).toContain("ended");
    expect(stackCalls()).toContain("stack down ins (record)");
  });

  // RISA-6400: a Codex session runs nothing once its folder is gone, so it couldn't sign off after its own rm.
  it("ends a hotfix an agent started with its worktree, and refuses one the user talks to", () => {
    const hotfix = (/** @type {string} */ name, /** @type {string} */ by) => {
      const dir = join(loops, name);
      git(main, "worktree", "add", "-q", "-b", name.replace("-", "/"), dir, "dev");
      mkdirSync(sessions, { recursive: true });
      writeFileSync(join(sessions, `${name}.json`), JSON.stringify({ kind: "hotfix", by }));
      rmSync(join(root, "state"), { recursive: true, force: true });
      return { dir, ...rmFromInside(name, "", {}, name) };
    };
    const own = hotfix("hotfix-drip", "agent");
    expect(own.stderr).toBe("");
    expect(existsSync(own.dir)).toBe(false);
    expect(own.log).toContain("ended");
    const theirs = hotfix("hotfix-hail", "user");
    expect(theirs.stderr).toContain(`cd ${main} && `);
    expect(existsSync(theirs.dir)).toBe(true);
    expect(theirs.log).not.toContain("ended");
  });

  // RISA-4081: a stack down that fails stops rm non-zero, the worktree and the session kept.
  it("a failing stack down fails rm, removing nothing and leaving the session up", () => {
    const dir = landed("inf");
    const r = rmFromInside("inf", "", { SAMPLE_STACK_FAIL: "down:inf" });
    expect(r.log).toMatch(/^rm [1-9]/m);
    expect(r.log).not.toContain("ended");
    expect(existsSync(dir)).toBe(true);
    expect(stackCalls()).toContain("stack down inf");
  });

  // RISA-4080: a finished topic whose only items left are triaged follow-ups parks from inside as
  // from the main checkout; a refusal there left the worktree for the dispatcher to reopen.
  // RISA-4340: a signalled background session is resumed by its service, or takes the service down.
  it("with only a triaged item left, parks the topic: removed, nothing marked done, its background session ended through its job's own stop, never a signal", () => {
    const dir = landed("int");
    const r = rmFromInside("int", "", { BG_JOB: "c50cd7df" });
    expect(existsSync(dir)).toBe(false);
    expect(flagsOf("int")).not.toContain("done");
    expect(r.log).toBe("stop c50cd7df\nrm 0\n");
  });

  // One whole run for what rm refuses its own session: which work left refuses, and that the line without
  // --force names none (RISA-2655), are build/rm-registry.test.mjs's.
  it("with a slice left beside a triaged item, --force refuses non-zero naming the row, removing nothing and leaving the session up", () => {
    const dir = landed("inw");
    const r = rmFromInside("inw", "--force");
    expect(r.log).toMatch(/^rm [1-9]/m);
    expect(r.log).not.toContain("ended");
    expect(r.stderr).toMatch(/inw's row not done.*nothing was removed/);
    expect(existsSync(dir)).toBe(true);
    expect(flagsOf("inw")).not.toContain("done");
  });
});

// RISA-5882: a finish removed a topic's worktree while a session that had just started worked in it.
describe("rm holds the worktree it removes", () => {
  /** A merged hotfix's worktree, with its session's record and start claim, and its own hold, by path. */
  const made = (/** @type {string} */ topic) => {
    const name = `hotfix-${topic}`;
    git(main, "worktree", "add", "-q", "-b", `hotfix/${topic}`, join(loops, name), "dev");
    mkdirSync(sessions, { recursive: true });
    const at = (/** @type {string} */ end) => join(sessions, `${name}.${end}`);
    return { name, dir: join(loops, name), claim: at("pending"), record: at("json"), hold: at("removing") };
  };
  const rmArgs = (/** @type {string[]} */ args) => [join(main, "loops/commands/rm.sh"), ...args];
  const rm = (/** @type {string[]} */ args, extra = {}) =>
    runGroup("bash", rmArgs(args), { cwd: main, encoding: "utf8", env: { ...env, ...extra } });
  /** A process that runs, as a claim or a record names it; OLD: from well before the rm. */
  const running = (old = false) => ({
    pid: Number(spawnGroup("sleep", ["600"], { stdio: "ignore" }).pid),
    started: new Date(Date.now() - (old ? 30_000 : 0)).toISOString(),
  });
  /** An executable of LINES, by its folder and path. */
  const script = (/** @type {string} */ name, /** @type {string} */ lines) => {
    const dir = testTempDir("rm-hold-");
    writeFileSync(join(dir, name), `#!/bin/sh\n${lines}\n`, { mode: 0o755 });
    return { dir, path: join(dir, name) };
  };
  /** The environment that has git run LINES as it reads a worktree's status. */
  const atStatus = (/** @type {string} */ lines) => ({
    GIT_CONFIG_COUNT: "1",
    GIT_CONFIG_KEY_0: "core.fsmonitor",
    GIT_CONFIG_VALUE_0: script("fsmonitor", `${lines}\nexit 1`).path,
  });

  it("by its own process from its checks on, though its caller is killed, and lets go at its end", async () => {
    const t = made("held");
    const [seen, go, pid, code] = ["seen", "go", "pid", "code"].map((n) => join(root, `hold-${n}`));
    const wait = `echo > "${seen}"; while [ ! -e "${go}" ] && [ -d "${root}" ]; do sleep 0.1; done`;
    const caller = `(bash -c 'echo $$ > "${pid}"; exec bash "$@"' _ "$@"; echo $? > "${code}") & wait`;
    const child = spawnGroup("bash", ["-c", caller, "_", ...rmArgs([t.name])], {
      ...{ cwd: main, stdio: "ignore", env: { ...env, ...atStatus(wait) } },
    });
    await vi.waitFor(() => expect(existsSync(seen)).toBe(true), scaledWait(30_000));
    const gone = new Promise((done) => child.on("exit", done));
    process.kill(Number(child.pid), "SIGKILL");
    await gone;
    expect(removalOf(sessions, t.dir)).toContain(`(pid ${readFileSync(pid, "utf8").trim()})`);
    writeFileSync(go, "");
    const ended = () => existsSync(code) && readFileSync(code, "utf8").trim();
    await vi.waitFor(() => expect(ended()).toBe("0"), scaledWait(60_000));
    expect([existsSync(t.dir), existsSync(t.hold)]).toEqual([false, false]);
  });

  it("keeps it beside a start of any name in it, --force too, and lets go of nothing of that one's", () => {
    const t = made("starting");
    const start = running();
    const claim = join(sessions, "side-tides.pending");
    writeFileSync(claim, JSON.stringify({ ...start, dir: realpathSync(t.dir) }));
    const r = rm([t.name, "--force"]);
    expect([r.status, existsSync(t.dir), existsSync(claim), existsSync(t.hold)]).toEqual([
      3,
      true,
      true,
      false,
    ]);
    expect(r.stderr).toEqual(lineWith(/\bside-tides\b.*\bstarting\b/, `pid ${start.pid}`));
    rmSync(claim);
  });

  it("keeps it for a session whose start, begun long before, wrote its record as rm checked", () => {
    const t = made("published");
    const s = running(true);
    const text = JSON.stringify({ kind: "hotfix", dir: t.dir, ...s, opened: "NOW" });
    const now = "$(date -u +%Y-%m-%dT%H:%M:%SZ)";
    const r = rm([t.name], atStatus(`echo '${text}' | sed "s/NOW/${now}/" > "${t.record}"`));
    expect([r.status, existsSync(t.dir)], r.stderr).toEqual([3, true]);
    expect(r.stderr).toEqual(lineWith(t.name, /\bjust started\b/, `${s.pid}`));
  });

  it("keeps it for a session that is back after the checks took it for gone", () => {
    const t = made("back");
    const s = running(true);
    const gone = { kind: "hotfix", dir: t.dir, started: s.started };
    writeFileSync(t.record, JSON.stringify({ ...gone, pid: 999_999 }));
    // rm lists the listeners left in the folder after its checks, before the folder goes.
    const { dir } = script(
      "lsof",
      `echo '${JSON.stringify({ ...gone, pid: s.pid })}' > "${t.record}"; exit 1`,
    );
    const r = rm([t.name], { PATH: `${dir}:${env.PATH}` });
    expect([r.status, existsSync(t.dir), existsSync(t.hold)], r.stderr).toEqual([3, true, false]);
    expect(JSON.parse(readFileSync(t.record, "utf8")).removing).toBeUndefined();
  });

  it("goes with its caller's close, and not once that no longer holds the session's start", () => {
    const t = made("close");
    const close = running();
    writeFileSync(t.record, JSON.stringify({ kind: "hotfix", dir: t.dir, ...running() }));
    expect(rm([t.name, `--held-by=${close.pid}`]).status).toBe(3);
    writeFileSync(t.claim, JSON.stringify(close));
    const r = rm([t.name, `--held-by=${close.pid}`]);
    expect([r.status, existsSync(t.dir), existsSync(t.claim)], r.stderr).toEqual([0, false, true]);
  });

  it("gives up where the end of the one judged hangs, removing nothing (RISA-5585)", () => {
    const t = made("hangs");
    const s = running(true);
    const fields = { headless: "true", bgId: "ab12cd34", launchId: "job" };
    writeFileSync(t.record, JSON.stringify({ kind: "hotfix", dir: t.dir, ...fields, ...s }));
    const row = JSON.stringify([{ id: fields.bgId, pid: s.pid, kind: "background" }]);
    const stub = script(
      "claude-stub",
      `[ "$1" != agents ] || echo '${row}'\n[ "$1" != stop ] || exec sleep 600`,
    );
    const judged = `--judged=${t.name}:job.${s.pid}:${s.pid}:0`;
    const r = rm([t.name, judged, "--end-within=1"], { RISA_CLAUDE_BIN: stub.path });
    expect([r.status, existsSync(t.dir), existsSync(t.hold)], r.stderr).toEqual([1, true, false]);
    expect(r.stderr).toEqual(lineWith(t.name, /\bcouldn't end\b.*\bnothing\b/));
  });

  it("ends the very process its caller judged idle, and keeps the worktree of any other, changed or not", () => {
    const t = made("judged");
    const [was, other] = [running(true), running(true)];
    writeFileSync(t.record, JSON.stringify({ kind: "hotfix", dir: t.dir, ...other }));
    writeFileSync(join(t.dir, "wip.txt"), "a takeover's edit\n");
    const judged = (/** @type {{ pid: number }} */ s) => `--judged=${t.name}:${s.pid}.${s.pid}:${s.pid}:0`;
    // Its edits are no failure of the finish's: the session is asked about first.
    for (const arg of [judged(was), `--judged=${t.name}`]) {
      const r = rm([t.name, arg]);
      expect([r.status, existsSync(t.dir), existsSync(t.hold)], r.stderr).toEqual([3, true, false]);
      expect(r.stderr).toEqual(lineWith(t.name, /\banother session\b/, `${other.pid}`));
    }
    // Its own refusals come before the session's end.
    const dirty = rm([t.name, judged(other)]);
    expect([dirty.status, existsSync(t.hold)], dirty.stderr).toEqual([1, false]);
    expect(() => process.kill(other.pid, 0)).not.toThrow();
  });
});

// RISA-2110: a headless slice idles after its hand-off; removing its worktree ends its live session.
describe("removing a slice worktree ends its headless slice session", () => {
  const STOP_STUB = `#!/usr/bin/env bash
printf '%s\\n' "$*" >> "$STOP_CALLS"
[[ $1 != stop ]] || exit "\${STOP_CODE:-0}"
[[ $1 != agents ]] || printf '%s\\n' "\${AGENTS_ROWS:-}"
`;
  /** A slice/w/<n> worktree with nothing past dev; its session record, when given, live or not. */
  const slice = (n, rec) => {
    git(main, "worktree", "add", "-q", "-b", `slice/w/${n}`, join(loops, `w-${n}`), "dev");
    if (!rec) return;
    mkdirSync(sessions, { recursive: true });
    writeFileSync(
      join(sessions, `slice-w-${n}.json`),
      JSON.stringify({ kind: "slice", headless: "true", ...rec }),
    );
  };
  const liveRec = () => {
    const child = spawnGroup("sleep", ["600"], { stdio: "ignore" });
    // Up before rm began: one that came up as it did keeps the worktree (RISA-5882).
    const started = new Date(Date.now() - 30_000).toISOString();
    return { pid: child.pid, started, bgId: "ab12cd34", configDir: "" };
  };
  /** The claude stand-in, and the file of its calls. */
  const claude = () => {
    const dir = testTempDir("rm-slice-stub-");
    const bin = join(dir, "claude-stub");
    writeFileSync(bin, STOP_STUB, { mode: 0o755 });
    return { bin, calls: join(dir, "calls") };
  };
  const rm = (n, extra = {}) => {
    const { bin, calls } = claude();
    const r = runGroup("bash", [join(main, "loops/commands/rm.sh"), `w-${n}`], {
      cwd: main,
      encoding: "utf8",
      env: { ...env, RISA_CLAUDE_BIN: bin, STOP_CALLS: calls, ...extra },
    });
    const stops = existsSync(calls)
      ? readFileSync(calls, "utf8")
          .split("\n")
          .filter((l) => l.startsWith("stop"))
      : [];
    return { ...r, stops };
  };

  it("removes the worktree of a dead one the daemon read fails on, its end not recorded; it is once the daemon has no row for it (RISA-3500)", async () => {
    slice(7, { pid: 999_999, started: "2026-01-01T00:00:00Z", bgId: "dead0000" });
    const r = rm(7);
    expect([r.status, r.stops, existsSync(join(loops, "w-7"))], r.stderr).toEqual([0, [], false]);
    const ended = () => JSON.parse(readFileSync(join(sessions, "slice-w-7.json"), "utf8")).ended;
    expect(ended()).toBeUndefined();
    // The step of rm that records it, asked again.
    const { runSteps } = await import("./rm-steps.ts");
    const steps = { main, dir: join(loops, "w-7"), name: "w-7", "slice-record": "slice-w-7", sessions };
    const { bin, calls } = claude();
    const none = { ...env, RISA_CLAUDE_BIN: bin, STOP_CALLS: calls, AGENTS_ROWS: "[]" };
    expect((await inProcess(() => runSteps(steps), { env: none, cwd: main })).status).toBe(0);
    expect(ended()).toBeTruthy();
    expect(readFileSync(calls, "utf8")).not.toMatch(/^stop/m);
  });

  it("holds the worktree in the pinned records folder, where there is one (RISA-5882), and ends its live session there, once, through claude stop", () => {
    slice(10);
    const pinned = testTempDir("rm-pinned-");
    const [claim, record] = [join(pinned, "slice-w-10.pending"), join(pinned, "slice-w-10.json")];
    const rec = { kind: "slice", headless: "true", ...liveRec() };
    // With no folder, as a release before this one writes it.
    writeFileSync(claim, JSON.stringify({ pid: rec.pid, started: rec.started }));
    const at = { RISA_SESSIONS_DIR: pinned };
    expect([rm(10, at).status, existsSync(join(loops, "w-10"))]).toEqual([3, true]);
    rmSync(claim);
    writeFileSync(record, JSON.stringify(rec));
    const r = rm(10, at);
    expect([r.status, r.stops, existsSync(join(loops, "w-10"))], r.stderr).toEqual([
      0,
      ["stop ab12cd34"],
      false,
    ]);
    expect(r.stdout).toEqual(lineWith(/^rm: ended\b.*\bslice-w-10\b/));
    expect(JSON.parse(readFileSync(record, "utf8")).ended).toBeTruthy();
  });

  it("when the stop fails, ends the record's own process itself and removes the worktree (RISA-3458)", () => {
    const rec = liveRec();
    slice(8, rec);
    const r = rm(8, { STOP_CODE: "1" });
    expect(r.status).toBe(0);
    expect(r.stops).toEqual(["stop ab12cd34"]);
    expect(JSON.parse(readFileSync(join(sessions, "slice-w-8.json"), "utf8")).ended).toBeTruthy();
    expect(existsSync(join(loops, "w-8"))).toBe(false);
  });
});
