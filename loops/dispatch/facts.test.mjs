// A dispatch tick's process table and lander child (RISA-3006): one `ps -A` a tick however many
// steps read it, read again after a step ends a session (RISA-3046), and no lander tick child
// with no marker and no running mark. On
// dispatch-fixture.mjs's throwaway repo, with a stand-in ps and lander.ts. All fictional.
import { chmodSync, existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it, vi } from "vitest";
import {
  T0,
  answer,
  askFile,
  asks,
  calls,
  deadRecord,
  env,
  git,
  loops,
  main,
  ok,
  root,
  scripts,
  sessions,
  setClock,
  setRows,
  state,
  useDispatchRepo,
  worktree,
} from "./dispatch-fixture.mjs";
import { spawnGroup, testTempDir } from "../test-support/test-temp.mjs";
import { tickProcesses, urgentItemsOf } from "./facts.ts";
import { landerWork, namedJobs, writeMarker } from "../build/lander-store.ts";

useDispatchRepo();

// A ps and a git that record their arguments in $STUB_STATE/<name>.calls, then run the real one.
let psBin = "";
beforeAll(() => {
  psBin = join(root, "ps-bin");
  mkdirSync(psBin);
  for (const name of ["ps", "git"]) {
    const real = (process.env.PATH ?? "")
      .split(":")
      .map((d) => join(d, name))
      .find((f) => existsSync(f));
    writeFileSync(
      join(psBin, name),
      `#!/bin/sh\necho "$*" >> "$STUB_STATE/${name}.calls"\nexec ${real} "$@"\n`,
    );
    chmodSync(join(psBin, name), 0o755);
  }
});

// A stand-in for the lander's front (what the tick starts): records its arguments.
const LANDER_STUB = `import { appendFileSync } from "node:fs";
appendFileSync(process.env.STUB_STATE + "/lander.calls", process.argv.slice(2).join(" ") + "\\n");
`;

describe("tickProcesses", () => {
  it("reads once and hands every later call the same table, or the same failure", () => {
    let reads = 0;
    const table = new Map([[7, { ppid: 1, args: "oven" }]]);
    const processes = tickProcesses(() => (reads++, table));
    expect([processes(), processes()]).toEqual([table, table]);
    expect(reads).toBe(1);

    let fails = 0;
    const refused = tickProcesses(() => {
      fails++;
      throw new Error("ps refused");
    });
    expect(() => refused()).toThrow("ps refused");
    expect(() => refused()).toThrow("ps refused");
    expect(fails).toBe(1);
  });
});

describe("a dispatch tick", () => {
  it("runs ps -A once, though the keep-alive, the requests and the finish all read the table", () => {
    // RISA_PROCESS_FILE unset: the keep-alive and the requests read the real table, as on a machine.
    ok(["--once"], { PATH: `${psBin}:${env.PATH}`, RISA_PROCESS_FILE: "" });
    expect(calls("ps").filter((l) => l.split(" ").includes("-A"))).toHaveLength(1);
  });

  it("reads the table again after the stuck step rotates a session, so the keep-alive reads it ended", async () => {
    // A stand-in rotate.sh: records its arguments (where the real one ends the session). The step
    // runs it in this process's env, so its folder is written in.
    writeFileSync(
      scripts("sessions/rotate.sh"),
      `#!/usr/bin/env bash\necho "$*" >> "${state}/rotate.calls"\n`,
    );
    const child = spawnGroup("bash", ["-c", "while :; do sleep 1; done"], { stdio: "ignore" });
    const pid = child.pid;
    mkdirSync(sessions, { recursive: true });
    const record = {
      pid,
      kind: "prd",
      topic: "x",
      managed: true,
      auto: true,
      started: new Date().toISOString(),
    };
    writeFileSync(join(sessions, "prd-x.json"), JSON.stringify(record));
    const iso = new Date((T0 - 40 * 60) * 1000).toISOString();
    mkdirSync(join(loops, ".heartbeat", "prd-x"), { recursive: true });
    writeFileSync(
      join(loops, ".heartbeat", "prd-x", "session.json"),
      JSON.stringify({
        session: "prd-x",
        pid,
        agent: null,
        lastStart: iso,
        lastEnd: iso,
        stoppedAt: null,
        running: {},
      }),
    );
    // The first tick asks; "rotate it now" makes the next stuck step rotate prd-x.
    ok();
    const [asked] = readdirSync(asks).map((f) => askFile(f.replace(/\.json$/, "")));
    answer(asked.id, "rotate it now");
    setClock(T0 + 60);

    const { gather, pathsOf } = await import(scripts("dispatch.mjs"));
    const { HANDED } = await import(scripts("commands/dispatch-front.ts"));
    const { tickProcesses } = await import(scripts("dispatch/facts.ts"));
    const { processLines } = await import(scripts("dispatch/step-requests.ts"));
    const { takeStep } = await import(scripts("dispatch/step.ts"));
    const { stuckStep } = await import(scripts("dispatch/step-stuck.ts"));
    // The table as ps would show it: prd-x's claude until its rotation ends it.
    let reads = 0;
    const ps = () => {
      reads++;
      const rotated = existsSync(join(state, "rotate.calls"));
      return new Map(rotated ? [] : [[pid, { ppid: 1, args: "claude --remote-control prd-x" }]]);
    };
    const p = pathsOf(main, env);
    const g = { ...gather(p, env, { backlog: false }), processes: tickProcesses(ps) };
    const mode = {
      dryRun: false,
      paused: false,
      limited: false,
      notLead: null,
      workOff: null,
      hubDown: false,
    };
    const facts = { p, g, env, every: 60, mode, handed: HANDED };
    expect(takeStep(stuckStep, facts, { gates: {} }).result).toBe(true);
    expect(calls("rotate")).toEqual(["x --mid-wave --reason stuck"]);
    // The keep-alive's read (RISA_PROCESS_FILE unset, as on a machine): the table without prd-x.
    expect(processLines({ ...env, RISA_PROCESS_FILE: "" }, g.processes)).toEqual([]);
    processLines({ ...env, RISA_PROCESS_FILE: "" }, g.processes);
    expect(reads).toBe(2);
  });

  it("spawns no lander child with no marker and no running mark; one with a marker or a mark", () => {
    writeFileSync(scripts("commands/lander-front.ts"), LANDER_STUB);
    ok();
    expect(calls("lander")).toEqual([]);

    const marker = join(loops, ".lander", "crust.json");
    mkdirSync(join(loops, ".lander"), { recursive: true });
    writeFileSync(
      marker,
      JSON.stringify({ topic: "crust", wave: 1, startedAt: new Date(T0 * 1000).toISOString() }),
    );
    ok();
    expect(calls("lander")).toEqual(["tick --drain normal"]);
    rmSync(marker);

    deadRecord("prd-crust", { kind: "prd", topic: "crust", lander: "running" });
    ok();
    expect(calls("lander")).toHaveLength(2);
  });
});

describe("the lander's work (landerWork, read by the lander tick and the dispatcher alike)", () => {
  it("is a marker, or a prd- record marked running; nothing else", () => {
    const at = { env: { ...process.env, RISA_LANDER_DIR: join(testTempDir("lander-work-"), "lander") } };
    expect(landerWork([], at)).toBe(false);
    expect(landerWork([{ name: "prd-crust", record: { lander: "open" } }], at)).toBe(false);
    expect(landerWork([{ name: "plan-crust", record: { lander: "running" } }], at)).toBe(false);
    expect(landerWork([{ name: "prd-crust", record: { lander: "running" } }], at)).toBe(true);
    writeMarker("crust", { wave: 1, startedAt: new Date(T0 * 1000).toISOString() }, at);
    expect(landerWork([], at)).toBe(true);
  });

  it("a marker that can't be parsed still names its topic's jobs, so they are kept", () => {
    const dir = join(testTempDir("lander-named-"), "lander");
    const at = { env: { ...process.env, RISA_LANDER_DIR: dir } };
    expect(namedJobs(at)).toEqual([]);
    mkdirSync(dir);
    writeFileSync(join(dir, "loaf.json"), "{");
    writeFileSync(join(dir, "loaf.jobs"), "j-1\nj-2\n");
    writeFileSync(join(dir, "gone.jobs"), "j-3\n");
    expect(namedJobs(at)).toEqual(["j-1", "j-2"]);
  });

  it("a records folder that can't be read is one line, and the lander child runs as before", async () => {
    writeFileSync(scripts("commands/lander-front.ts"), LANDER_STUB);
    const notDir = join(root, "sessions-file");
    writeFileSync(notDir, "not a folder");
    const { landerStep, pathsOf } = await import(scripts("dispatch.mjs"));
    const e = { ...env, RISA_SESSIONS_DIR: notDir };
    /** @type {string[]} */
    const out = [];
    landerStep(pathsOf(main, e), "normal", { dryRun: false, env: e, out: (l) => out.push(l) });
    expect(out.filter((l) => l.includes("couldn't be read"))).toHaveLength(1);
    expect(calls("lander")).toEqual(["tick --drain normal"]);
  });
});

describe("one gather's children (RISA-3585)", () => {
  it("reads the branches once, not a rev-parse per topic, and one worktree list", async () => {
    // Four planned rows, one with a prd/ branch: the landed guard reads all four.
    setRows(["crust", "dough", "oven", "rye"].map((topic) => ({ topic, state: "planned" })));
    worktree("crust", "prd/crust");
    const { gather, pathsOf } = await import(scripts("dispatch.mjs"));
    // In process, as the tick runs it: its children read this process's env.
    for (const [k, v] of Object.entries({ ...env, PATH: `${psBin}:${env.PATH}` })) vi.stubEnv(k, v);
    try {
      const g = gather(pathsOf(main, env), env);
      expect(g.facts.worktrees.map((w) => w.branch)).toEqual(["prd/crust"]);
      expect(g.facts.landed).toEqual({});
    } finally {
      vi.unstubAllEnvs();
    }
    const git = calls("git").map((l) => l.replace(`-C ${main} `, "").split(" ").slice(0, 2).join(" "));
    expect(git.toSorted()).toEqual(
      [
        "worktree list",
        "for-each-ref --format=%(objectname)",
        // The trunk's history, prd/crust's own line and its count past the trunk.
        "rev-list --first-parent",
        "rev-list --first-parent",
        "rev-list --first-parent",
        "rev-list --count",
      ].toSorted(),
    );
    // The process check (psFailed): one ps, its own pid.
    expect(calls("ps")).toHaveLength(1);
  });
});

describe("a builder's code not landed (RISA-4689)", () => {
  it("names the marked standing topics whose branch holds some, and no other topic", async () => {
    const marked = ["standing", "builder"];
    const rows = { "fixes-lamp": marked, "fixes-wick": marked, "fixes-oil": ["standing"], jar: ["builder"] };
    setRows(Object.entries(rows).map(([topic, flags]) => ({ topic, flags, state: "running", waiting: 0 })));
    for (const topic of Object.keys(rows)) {
      worktree(topic, `prd/${topic}`);
      // The wick's builder has built nothing yet.
      if (topic === "fixes-wick") continue;
      const dir = join(main, ".loops", topic);
      writeFileSync(join(dir, `${topic}.ts`), "1\n");
      git(dir, "add", `${topic}.ts`);
      git(dir, "-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-qm", "fix: it");
    }
    const { gather, pathsOf } = await import(scripts("dispatch.mjs"));
    for (const [k, v] of Object.entries(env)) vi.stubEnv(k, v);
    try {
      expect(gather(pathsOf(main, env), env).facts.unlanded).toEqual(["fixes-lamp"]);
    } finally {
      vi.unstubAllEnvs();
    }
  });
});

describe("a dispatcher read that fails", () => {
  it("a refused process list ends nothing as before, and leaves a facts line (RISA-2817)", async () => {
    const { endSuperseded } = await import(scripts("dispatch/facts.ts"));
    const { pathsOf } = await import(scripts("dispatch.mjs"));
    const said = vi.spyOn(console, "error").mockImplementation(() => {});
    const refused = () => {
      throw new Error("ps refused");
    };
    expect(endSuperseded(pathsOf(main, env), env, "prd-crust", () => {}, refused)).toBe(true);
    expect(said.mock.calls).toEqual([["warning: facts: reading the process list failed: ps refused"]]);
    said.mockRestore();
  });
});

describe("urgentItemsOf", () => {
  const rows = [{ topic: "fixes-urgent", state: "idle" }];
  const claim = "- 2026-12-02 (agent): Hotfix hotfix-urgent-5 opened by agent";

  it("keeps a done urgent item with a hotfix's claim, its notes too, until its worktree goes (RISA-1746)", () => {
    const items = [
      { id: "RISA-5", status: "done", prd: "fixes-urgent", notes: claim },
      { id: "RISA-6", status: "done", prd: "fixes-urgent", notes: "- 2026-12-02 (agent): fixed" },
      { id: "RISA-7", status: "done", prd: "fixes-urgent" },
      { id: "RISA-8", status: "done", prd: "fixes-bug", notes: claim },
      { id: "RISA-9", status: "live", prd: "fixes-urgent", notes: claim },
      { id: "RISA-10", status: "triaged", prd: "fixes-urgent", notes: "x" },
    ];
    expect(urgentItemsOf(rows, items)).toEqual([
      { id: "RISA-5", status: "done", notes: claim },
      { id: "RISA-10", status: "triaged" },
    ]);
  });
});
