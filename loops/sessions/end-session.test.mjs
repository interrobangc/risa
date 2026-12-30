// end-session.sh's node starts (RISA-4651) and what still guards its kill, against a throwaway
// repo with the scripts copied in and a stub claude (RISA_CLAUDE_BIN, named claude-stub so no
// walk up finds a real claude). What each path says and ends: sessions.test.mjs,
// loops/headless-open.test.mjs.
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import "../test-support/config-fixture.mjs";
import { lineWith } from "../test-support/line-with.ts";
import { useCompileCache } from "../test-support/compile-cache.ts";
import { BASE, scaledWait } from "../test-support/test-limits.mjs";
import { copyLoops } from "../test-support/test-loops-files.mjs";
import { alive, removeTemp, runShort, spawnGroup, tempDir } from "../test-support/test-temp.mjs";
import { launchFiles } from "../providers/codex/files.ts";
import { readRecord, writeRecord } from "./record.ts";

vi.setConfig({ hookTimeout: scaledWait(BASE.hookTimeout) });

// Answers the daemon's calls, RETAKEN_BY taking prd-own's record as it is asked; else a session: with STUB_END it runs end-session.sh once told to go.
const STUB = `#!/usr/bin/env bash
case \${1:-} in
  agents)
    if [[ -n \${RETAKEN_BY:-} ]]; then
      f=$RISA_SESSIONS_DIR/prd-own.json
      sed "s/\\"pid\\": [0-9]*/\\"pid\\": $RETAKEN_BY/" "$f" > "$f.stub" && mv "$f.stub" "$f"
    fi
    cat "$STUB_STATE/rows.json"
    exit "\${AGENTS_EXIT:-0}"
    ;;
  stop) echo "$*" >> "$STUB_STATE/stops"; [[ -z \${STOP_KILLS:-} ]] || kill -KILL "$STOP_KILLS"; [[ -z \${STOP_MOVES:-} ]] || echo "$STOP_MOVES" > "$STUB_STATE/rows.json"; exit "\${STOP_EXIT:-0}" ;;
esac
if [[ -n \${STUB_END:-} ]]; then
  until [[ -e $STUB_STATE/go || ! -d $STUB_STATE ]]; do sleep 0.02; done
  bash "$STUB_END" \${STUB_END_ARGS:-} > "$STUB_STATE/end.out" 2>&1
  echo "exit $?" >> "$STUB_STATE/end.out"
  exit 0
fi
touch "$STUB_STATE/ready"
sleep 300 < /dev/null > /dev/null 2>&1
`;
// Preloaded into every node the script starts, however it starts it: one line a process. As the
// first one that isn't sessions.ts target goes, SWAP_PID takes the record's pid.
const COUNTER = `import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { isMainThread } from "node:worker_threads";
const { STUB_STATE: state, SWAP_PID: swap, SWAP_RECORD: file } = process.env;
if (isMainThread) {
  appendFileSync(state + "/starts", process.argv.slice(1).join(" ").replace(/\\n/g, " ") + "\\n");
  if (swap && process.argv[2] !== "target" && !existsSync(state + "/swapped"))
    process.on("exit", () => {
      writeFileSync(state + "/swapped", "");
      writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, "utf8")), pid: Number(swap) }));
    });
}
`;
// Preloaded where a stop gives a process its whole time to go: each of its waits between two looks counts as a second.
const LEAP = `const { now } = Date;
const { wait } = Atomics;
let ahead = 0;
Atomics.wait = (...args) => ((ahead += 1000), wait(...args));
Date.now = () => now() + ahead;
`;
const ROWS = [
  { topic: "other", state: "planned", waitingIds: ["RISA-9"] },
  { topic: "own", state: "planned", waitingIds: ["RISA-1", "RISA-2"] },
  { topic: "gone", state: "planned", waitingIds: [] },
  { topic: "fixes", state: "planned", flags: ["standing"], waitingIds: [] },
];
// With TAKEN_BY, that pid takes prd-own's record while they are read. With READ_WAITS, they are read only once told
// to go on, the pid of who asked for them left meanwhile.
const BACKLOG = `import { existsSync, readFileSync, writeFileSync } from "node:fs";
if (process.env.READ_WAITS) {
  writeFileSync(process.env.STUB_STATE + "/asker", String(process.ppid));
  while (!existsSync(process.env.STUB_STATE + "/read-on")) await new Promise((r) => setTimeout(r, 20));
}
const { TAKEN_BY: pid, RISA_SESSIONS_DIR: dir } = process.env;
if (pid) {
  const file = dir + "/prd-own.json";
  writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, "utf8")), pid: Number(pid) }));
}
console.log(${JSON.stringify(JSON.stringify({ rows: ROWS, items: {} }))});
`;
// Run by the stub claude: each case's record written in a folder of its own, then the end's first reads as
// end-session.sh makes them, a few at once, and what the record and the reads say after.
const CASES = `import { spawn } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
const { STUB_STATE: state, RISA_MAIN: main } = process.env;
const { cases, front } = JSON.parse(readFileSync(join(state, "cases.json"), "utf8"));
const out = {};
const one = async ({ label, name, args, fields, env: own }) => {
  const dir = join(state, label);
  mkdirSync(dir);
  const file = join(dir, name + ".json");
  writeFileSync(file, JSON.stringify({ pid: Number(process.argv[2]), ...fields }));
  const env = { ...process.env, RISA_SESSIONS_DIR: dir, ...own };
  const child = spawn(process.execPath, [front, args[0], main, ...args.slice(1)], { env });
  const said = { stdout: "", stderr: "" };
  for (const k of ["stdout", "stderr"]) child[k].on("data", (d) => (said[k] += d));
  const status = await new Promise((r) => child.on("close", r));
  out[label] = { status, ...said, record: JSON.parse(readFileSync(file, "utf8")) };
};
const lane = async () => {
  while (cases.length) await one(cases.shift());
};
await Promise.all([lane(), lane(), lane(), lane()]);
writeFileSync(join(state, "out.json"), JSON.stringify(out));
`;

// ps as the machine's, but failing for a node whose command line has PS_FAILS in it, on those of its calls (1, 2, …)
// that PS_CALLS matches, or, with PS_CALLS "stopped", once a stop was asked for. The pid PS_GHOST always runs.
const PS = `#!/usr/bin/env bash
if [[ -n \${PS_GHOST:-} && "$*" == *"-p $PS_GHOST" ]]; then
  echo "S 00:30"
  exit 0
fi
if [[ -n \${PS_FAILS:-} && $(/bin/ps -o args= -p "$PPID") == *"$PS_FAILS"* ]]; then
  echo >> "$STUB_STATE/ps-calls"
  if [[ $PS_CALLS == stopped && -e $STUB_STATE/stops || $(($(wc -l < "$STUB_STATE/ps-calls"))) =~ ^($PS_CALLS)$ ]]; then
    touch "$STUB_STATE/ps-failed"
    exit 2
  fi
fi
exec /bin/ps "$@"
`;

const compileCache = useCompileCache();
let root, main, sessions, state, stub, env;
/** @type {ReturnType<typeof spawnGroup>[]} */
let children = [];

const start = (cmd, args, extra = {}) => {
  const child = spawnGroup(cmd, args, { cwd: main, env: { ...env, ...extra }, stdio: "ignore" });
  children.push(child);
  return { pid: /** @type {number} */ (child.pid), done: new Promise((r) => child.on("close", r)) };
};
/** end-session.sh ARGS to its end: its exit code and what it said. */
const end = async (args, extra = {}) => {
  const out = join(state, "end.out");
  const script = join(main, "loops/sessions/end-session.sh");
  const status = await start("bash", ["-c", 'bash "$0" "$@" > "$STUB_STATE/end.out" 2>&1', script, ...args], {
    NODE_OPTIONS: `--import ${join(root, "counter.mjs")}`,
    ...extra,
  }).done;
  return { status, out: readFileSync(out, "utf8") };
};
const starts = () => readFileSync(join(state, "starts"), "utf8").trim().split("\n");
const until = async (what) => {
  const limit = Date.now() + scaledWait(10_000);
  while (!what()) {
    if (Date.now() > limit) throw new Error("timed out waiting");
    await new Promise((r) => setTimeout(r, 20));
  }
};
const record = (name, pid, more = {}) =>
  writeRecord(sessions, name, { pid, kind: "prd", started: new Date().toISOString(), dir: main, ...more });
/** A live stub claude in the main checkout, under no session.sh: its record's folder alone ties it. */
const session = async () => {
  const s = start(stub, []);
  await until(() => existsSync(join(state, "ready")));
  return s;
};

beforeAll(async () => {
  root = realpathSync(tempDir("end-session-test-"));
  main = join(root, "repo");
  state = join(root, "state");
  sessions = join(main, ".loops/.sessions");
  stub = join(root, "claude-stub");
  writeFileSync(stub, STUB);
  chmodSync(stub, 0o755);
  writeFileSync(join(root, "counter.mjs"), COUNTER);
  writeFileSync(join(root, "leap.mjs"), LEAP);
  mkdirSync(join(root, "bin"));
  writeFileSync(join(root, "bin/ps"), PS);
  chmodSync(join(root, "bin/ps"), 0o755);
  const git = (/** @type {string[]} */ ...args) => {
    const by = ["-c", "user.name=T", "-c", "user.email=t@example.com", "-c", "core.hooksPath=/dev/null"];
    const r = runShort("git", ["-C", main, ...by, ...args], { encoding: "utf8" });
    expect(r.status, r.stderr).toBe(0);
  };
  expect(runShort("git", ["init", "-q", "-b", "dev", main]).status).toBe(0);
  git("commit", "-q", "--allow-empty", "-m", "chore: first");
  git("worktree", "add", "-q", "-b", "prd/own", join(main, ".loops/own"));
  copyLoops(main, {
    roots: ["loops/sessions/sessions.ts", "loops/sessions/headless.ts", "loops/commands/message-pickup.ts"],
    extra: ["shared/lib.sh", "backlog-config.sh", "sessions/end-session.sh"],
  });
  writeFileSync(join(main, "loops/commands/rest-read.ts"), BACKLOG);
  env = {
    ...process.env,
    ...compileCache(root),
    TRUNK: "dev",
    RISA_MAIN: main,
    RISA_CLAUDE_BIN: stub,
    RISA_SESSIONS_DIR: sessions,
    STUB_STATE: state,
    PATH: `${join(root, "bin")}:${process.env.PATH}`,
    CLAUDE_JOB_DIR: "",
    CLAUDE_PID: "",
    CLAUDE_CODE_SESSION_ID: "",
    CLAUDE_CONFIG_DIR: "",
  };
  // The project config's dump, kept on disk from here on as on a machine in use (lib.sh cache_get).
  mkdirSync(state);
  expect((await end(["none"])).out).toContain("no session record none");
}, scaledWait(60_000));
beforeEach(() => {
  rmSync(state, { recursive: true, force: true });
  rmSync(sessions, { recursive: true, force: true });
  mkdirSync(state);
});
afterEach(async () => {
  for (const c of children) c.stopGroup();
  await until(() => children.every((c) => c.exitCode !== null || c.signalCode !== null));
  children = [];
});
afterAll(() => removeTemp(root));

describe("end-session.sh", () => {
  it("ends a named session in at most five node starts", async () => {
    const s = await session();
    record("prd-t", s.pid);
    const r = await end(["prd-t"]);
    expect(r.status, r.out).toBe(0);
    expect(r.out).toEqual(lineWith("prd-t", `pid ${s.pid}`, "record"));
    await s.done;
    expect(starts().length, starts().join("\n")).toBeLessThanOrEqual(5);
  });

  it("ends the caller's own headless session in at most five, its topic at rest first", async () => {
    const s = start(stub, [], {
      STUB_END: join(main, "loops/sessions/end-session.sh"),
      NODE_OPTIONS: `--import ${join(root, "counter.mjs")}`,
    });
    const bgId = "c50cd7df";
    writeFileSync(join(state, "rows.json"), JSON.stringify([{ pid: s.pid, id: bgId, kind: "background" }]));
    record("prd-own", s.pid, { topic: "own", headless: "true", bgId, managed: true });
    writeFileSync(join(state, "go"), "");
    await s.done;
    const out = readFileSync(join(state, "end.out"), "utf8");
    expect(out).toMatch(/^Ending prd-own \(headless, through claude stop\)\.$[\s\S]*^exit 0$/m);
    expect(readFileSync(join(state, "stops"), "utf8")).toBe(`stop ${bgId}\n`);
    const after = readRecord(sessions, "prd-own");
    expect(after?.idleEnd).toMatchObject({ self: true, items: ["RISA-1", "RISA-2"] });
    expect(Date.parse(String(after?.selfEnded))).toBeLessThanOrEqual(Date.parse(String(after?.ended)));
    expect(starts().length, starts().join("\n")).toBeLessThanOrEqual(5);
  });

  it("ends a Codex session by its own word in at most five, its driver asked on its socket", async () => {
    const s = await session();
    record("prd-own", s.pid, { topic: "own", cli: "codex", headless: true, managed: true, launchId: "l-1" });
    // The files of its launch; a plain file is no socket, so the ask is made and refused, and it is signalled.
    const files = launchFiles(join(sessions, ".headless"), "prd-own");
    mkdirSync(dirname(files.specFile), { recursive: true });
    const socket = join(state, "socket");
    writeFileSync(socket, "");
    writeFileSync(files.specFile, JSON.stringify({ socket, state: join(state, "driver.json") }));
    const r = await end(["prd-own"], { RISA_SESSION_NAME: "prd-own", RISA_SESSION_ID: "l-1" });
    expect(r.status, r.out).toBe(0);
    await s.done;
    expect(readRecord(sessions, "prd-own")?.idleEnd).toMatchObject({ self: true });
    const all = starts();
    expect(all.length, all.join("\n")).toBeLessThanOrEqual(5);
    expect(all.join("\n")).toContain("message-pickup");
  });

  it("leaves the topic at rest on a session's own end, and marks no other", async () => {
    writeFileSync(join(root, "cases.mjs"), CASES);
    const runner = join(root, "cases.sh");
    writeFileSync(runner, `node ${join(root, "cases.mjs")} "$PPID"\n`);
    const stray = start("sleep", ["300"]);
    const at = new Date().toISOString();
    const own = { kind: "prd", topic: "own", managed: true, dir: main, started: at };
    const base = { name: "prd-own", args: ["own"], fields: own };
    const named = (/** @type {string} */ topic, more = {}) => ({
      name: `prd-${topic}`,
      args: ["own"],
      fields: { ...own, topic, ...more },
    });
    const launched = { ...own, pid: stray.pid, headless: true, launchId: "launch-1" };
    const byLaunch = { RISA_SESSION_NAME: "prd-own", RISA_SESSION_ID: "launch-1" };
    const cases = [
      { label: "own", ...base },
      { label: "named", ...base, args: ["named", "prd-own"] },
      // Codex's: no walk up the processes finds it, only what its launch put in its environment.
      { label: "by its launch", ...base, args: ["own", "prd-own"], fields: launched, env: byLaunch },
      { label: "by hand", ...base, fields: { ...own, managed: false } },
      { label: "signing off", ...base, fields: { ...own, bye: at } },
      { label: "being removed", ...base, fields: { ...own, removing: at } },
      { label: "being rotated", ...base, fields: { ...own, rotating: true, rotatingAt: at } },
      { label: "the lander's", ...base, fields: { ...own, lander: "running" } },
      { label: "a planner", ...base, name: "plan-own", fields: { ...own, kind: "plan" } },
      { label: "standing", ...named("fixes") },
      { label: "unread", ...named("gone") },
      { label: "another shell", ...base, args: ["own", "prd-own"], fields: { ...own, pid: stray.pid } },
      { label: "another's end", ...base, args: ["named", "prd-own"], fields: { ...own, pid: stray.pid } },
    ];
    writeFileSync(
      join(state, "cases.json"),
      JSON.stringify({ cases, front: join(main, "loops/commands/end-front.ts") }),
    );
    const s = start(stub, [], { STUB_END: runner });
    writeFileSync(join(state, "go"), "");
    await s.done;
    const got = JSON.parse(readFileSync(join(state, "out.json"), "utf8"));
    for (const label of ["own", "named", "by its launch"]) {
      const { record: after, stderr } = got[label];
      expect(after.idleEnd, `${label}: ${stderr}`).toEqual({
        at: after.selfEnded,
        items: ["RISA-1", "RISA-2"],
        self: true,
      });
      expect(after).not.toHaveProperty("selfEndItems");
    }
    for (const { label } of cases.slice(3)) {
      expect(got[label].status, got[label].stderr).toBe(0);
      expect(got[label].stdout, label).toContain("end_found=");
      expect(got[label].record, label).not.toHaveProperty("idleEnd");
      if (label !== "another's end") expect(got[label].record, label).toHaveProperty("selfEnded");
    }
    expect(got["another's end"].record).not.toHaveProperty("selfEnded");
    expect(got["another shell"].stderr).not.toBe("");
    // Its worktree is gone: said, and the end goes on.
    expect(got.unread.stderr).toContain("gone");
  });

  it.each([true, false])(
    "with --after-turn and no message ends its caller, never what took its name meanwhile (headless: %s)",
    async (headless) => {
      const stray = start("sleep", ["300"]);
      const s = start(stub, [], {
        STUB_END: join(main, "loops/sessions/end-session.sh"),
        STUB_END_ARGS: "--after-turn",
        TAKEN_BY: String(stray.pid),
      });
      const bgId = "c50cd7df";
      writeFileSync(join(state, "rows.json"), JSON.stringify([{ pid: s.pid, id: bgId, kind: "background" }]));
      record("prd-own", s.pid, {
        topic: "own",
        ...(headless ? { headless, bgId, launchId: "launch-1" } : {}),
      });
      writeFileSync(join(state, "go"), "");
      await s.done;
      const out = readFileSync(join(state, "end.out"), "utf8");
      expect(out).toMatch(/prd-own is another process's now; nothing was ended\nexit 1$/m);
      expect([alive(stray.pid), existsSync(join(state, "stops"))]).toEqual([true, false]);
      const after = readRecord(sessions, "prd-own");
      expect([after?.pid, after?.selfEnded, after?.ended]).toEqual([stray.pid, undefined, undefined]);
    },
  );

  it("marks the caller's own session, which the daemon moved to another pid", async () => {
    const s = await session();
    const gone = start("true", []);
    await gone.done;
    const row = { pid: s.pid, id: "c50cd7df", kind: "background", startedAt: Date.now() };
    writeFileSync(join(state, "rows.json"), JSON.stringify([row]));
    record("prd-own", gone.pid, { topic: "own", headless: true, bgId: row.id });
    await start(process.execPath, [join(main, "loops/commands/end-front.ts"), "own", main, "prd-own"]).done;
    expect(readRecord(sessions, "prd-own")?.selfEnded).toBeTruthy();
  });

  it("never stops a job that runs again under another pid than the process it is to end", async () => {
    const s = await session();
    const gone = start("true", []);
    await gone.done;
    const row = { pid: s.pid, id: "c50cd7df", kind: "background", startedAt: Date.now() };
    writeFileSync(join(state, "rows.json"), JSON.stringify([row]));
    const bye = new Date().toISOString();
    record("prd-own", gone.pid, {
      headless: true,
      launchId: "launch-1",
      bgId: row.id,
      bye,
      idleEnd: { at: bye, items: [], self: true },
    });
    const was = `launch-1.${gone.pid}`;
    const stopped = () => existsSync(join(state, "stops"));
    const r = await end(["prd-own", "--turn-over", was]);
    expect([r.status, stopped()], r.out).toEqual([1, false]);
    // It goes on, so not as one that ended itself or signed off.
    const after = readRecord(sessions, "prd-own");
    expect([after?.selfEnded, after?.idleEnd, after?.bye]).toEqual([undefined, undefined, undefined]);
    const stop = [join(main, "loops/sessions/headless.ts"), "stop", "prd-own", was];
    expect([await start(process.execPath, [...stop, String(gone.pid)]).done, stopped()]).toEqual([3, false]);
    expect([(await end(["prd-own", "--judged", was, `${gone.pid}`])).status, stopped()]).toEqual([3, false]);
    expect([await start(process.execPath, [...stop, String(s.pid)]).done, stopped()]).toEqual([0, true]);
  });

  it("leaves no mark of an end cut off while it looks at the topic", async () => {
    const runner = join(root, "cut-off.sh");
    const script = join(main, "loops/sessions/end-session.sh");
    writeFileSync(
      runner,
      `bash "${script}" & echo $! > "$STUB_STATE/script.new"
mv "$STUB_STATE/script.new" "$STUB_STATE/script"
wait $!
`,
    );
    const s = start(stub, [], { STUB_END: runner, READ_WAITS: "1" });
    record("prd-own", s.pid, { topic: "own", managed: true });
    writeFileSync(join(state, "go"), "");
    await until(() => existsSync(join(state, "asker")) && readFileSync(join(state, "asker"), "utf8"));
    process.kill(Number(readFileSync(join(state, "script"), "utf8")), "SIGKILL");
    const asker = Number(readFileSync(join(state, "asker"), "utf8"));
    expect(alive(asker)).toBe(true);
    writeFileSync(join(state, "read-on"), "");
    await until(() => !alive(asker));
    const after = readRecord(sessions, "prd-own");
    expect([after?.pid, after?.selfEnded, after?.idleEnd]).toEqual([s.pid, undefined, undefined]);
  });

  it("takes its marks back from a session it then refuses to end", async () => {
    const stray = start("sleep", ["300"]);
    const s = start(stub, [], {
      STUB_END: join(main, "loops/sessions/end-session.sh"),
      STUB_END_ARGS: "plan-own",
      NODE_OPTIONS: `--import ${join(root, "counter.mjs")}`,
      SWAP_PID: String(stray.pid),
      SWAP_RECORD: join(sessions, "plan-own.json"),
    });
    const bye = new Date().toISOString();
    record("plan-own", s.pid, { kind: "plan", bye });
    writeFileSync(join(state, "go"), "");
    await s.done;
    const out = readFileSync(join(state, "end.out"), "utf8");
    expect(out).toMatch(/isn't its claude[\s\S]*^exit 1$/m);
    expect(starts().join("\n")).toContain("not-ended");
    const after = readRecord(sessions, "plan-own");
    expect([after?.pid, after?.selfEnded, after?.bye]).toEqual([stray.pid, undefined, undefined]);
  });

  const HOSTED = { headless: true, bgId: "c50cd7df" };
  const DRIVEN = { headless: true, cli: "codex", launchId: "l-1" };
  const LATER = "[3-9]|[1-9][0-9]+";
  it.each([
    ["its state can't be told", "headless.ts stop", "1", "", HOSTED, /can't be told/],
    [
      "its stop fails and its process can't be read",
      "headless.ts stop",
      "stopped",
      "",
      HOSTED,
      /couldn't stop/,
    ],
    ["its driver can't be read before its stop", "headless.ts stop", LATER, "", DRIVEN, /couldn't stop/],
    [
      "its process can't be read once it was looked at",
      "headless.ts stop",
      "2",
      "",
      DRIVEN,
      /can't be told \(ps/,
    ],
    ["its process can't be read", "sessions.ts target", "1", "plan-own", {}, /can't be told/],
    ["no session is found to end", "end-front.ts own", "1", "", {}, /no session to end/],
  ])("refuses, leaving no mark, when %s", async (_, asker, calls, args, fields, says) => {
    const s = start(stub, [], {
      STUB_END: join(main, "loops/sessions/end-session.sh"),
      STUB_END_ARGS: args,
      PS_FAILS: asker,
      PS_CALLS: calls,
      STOP_EXIT: "1",
      NODE_OPTIONS: `--import ${join(root, "counter.mjs")}`,
    });
    const row = { pid: s.pid, id: HOSTED.bgId, kind: "background", startedAt: Date.now() };
    writeFileSync(join(state, "rows.json"), JSON.stringify("bgId" in fields ? [row] : []));
    record("plan-own", s.pid, { kind: "plan", ...fields });
    writeFileSync(join(state, "go"), "");
    await s.done;
    const out = readFileSync(join(state, "end.out"), "utf8");
    expect(existsSync(join(state, "ps-failed")), out).toBe(true);
    expect(out).toMatch(says);
    expect(out).toMatch(/^exit 1$/m);
    // It was marked, and is no more.
    expect(starts().join("\n")).toContain("not-ended");
    const after = readRecord(sessions, "plan-own");
    expect([after?.pid, after?.selfEnded, after?.ended]).toEqual([s.pid, undefined, undefined]);
  });

  it("refuses to end a session its service moved to another pid when its stop fails", async () => {
    const s = await session();
    const gone = start("true", []);
    await gone.done;
    const row = { pid: s.pid, id: "c50cd7df", kind: "background", startedAt: Date.now() };
    writeFileSync(join(state, "rows.json"), JSON.stringify([row]));
    record("prd-own", gone.pid, { headless: true, bgId: row.id });
    const r = await end(["prd-own"], { STOP_EXIT: "1" });
    expect(r.status, r.out).toBe(1);
    expect(r.out).toContain(`it still runs as pid ${s.pid}`);
    expect([alive(s.pid), readRecord(sessions, "prd-own")?.ended]).toEqual([true, undefined]);
  });

  it("never stops a job that a new process took during the look at it", async () => {
    const s = await session();
    const stray = start("sleep", ["300"]);
    const row = { pid: s.pid, id: "c50cd7df", kind: "background", startedAt: Date.now() };
    writeFileSync(join(state, "rows.json"), JSON.stringify([row]));
    record("prd-own", s.pid, { headless: true, launchId: "launch-1", bgId: row.id });
    const taken = { RETAKEN_BY: String(stray.pid) };
    const stop = [
      join(main, "loops/sessions/headless.ts"),
      "stop",
      "prd-own",
      `launch-1.${s.pid}`,
      String(s.pid),
    ];
    expect(await start(process.execPath, stop, taken).done).toBe(3);
    expect([alive(s.pid), alive(stray.pid), existsSync(join(state, "stops"))]).toEqual([true, true, false]);
    expect(readRecord(sessions, "prd-own")?.ended).toBeUndefined();
  });

  it.each([
    ["its record can't be read", HOSTED, "{", {}],
    ["its record is gone", HOSTED, null, {}],
    [
      "its driver can't be read after the look",
      DRIVEN,
      "",
      { PS_FAILS: "headless.ts stop", PS_CALLS: LATER },
    ],
  ])("says that no stop was asked when %s (RISA-5708)", async (_, fields, text, fails) => {
    const s = await session();
    const row = { pid: s.pid, id: HOSTED.bgId, kind: "background", startedAt: Date.now() };
    writeFileSync(join(state, "rows.json"), JSON.stringify([row]));
    record("prd-own", s.pid, { launchId: "l-1", ...fields });
    const file = join(sessions, "prd-own.json");
    if (text === null) rmSync(file);
    else if (text) writeFileSync(file, text);
    const stop = [join(main, "loops/sessions/headless.ts"), "stop", "prd-own", `l-1.${s.pid}`, String(s.pid)];
    expect(await start(process.execPath, stop, fails).done).toBe(5);
    expect(existsSync(join(state, "ps-failed"))).toBe("PS_FAILS" in fails);
    expect([alive(s.pid), existsSync(join(state, "stops"))]).toEqual([true, false]);
  });

  it("asks no second stop of a judged one whose process went at the first, and leaves its end to be recorded by who judged it (RISA-5882)", async () => {
    const s = await session();
    const row = { pid: s.pid, id: "c50cd7df", kind: "background", startedAt: Date.now() };
    const rows = (/** @type {object[]} */ list) =>
      writeFileSync(join(state, "rows.json"), JSON.stringify(list));
    rows([row]);
    // Its account's folder is one of two its stop is asked under.
    const configDir = join(state, "account");
    record("prd-own", s.pid, { headless: true, launchId: "l-1", bgId: row.id, configDir });
    const judged = ["prd-own", "--judged", `l-1.${s.pid}`, String(s.pid)];
    // Its job runs as another process by now, the one judged still there beside it.
    rows([{ ...row, pid: start("sleep", ["300"]).pid }]);
    expect([(await end(judged)).status, existsSync(join(state, "stops"))]).toEqual([3, false]);
    // Or it is moved there as the first stop fails.
    rows([row]);
    const moved = JSON.stringify([{ ...row, pid: start("sleep", ["300"]).pid }]);
    const first = await end(judged, { STOP_EXIT: "1", STOP_MOVES: moved });
    const stops = () => readFileSync(join(state, "stops"), "utf8").trim().split("\n").length;
    expect([first.status, stops(), alive(s.pid)], first.out).toEqual([3, 1, true]);
    rows([row]);
    const r = await end(judged, { STOP_EXIT: "1", STOP_KILLS: String(s.pid) });
    expect([r.status, stops()], r.out).toEqual([3, 2]);
    // Dropped by its service, which may list it again.
    rows([]);
    expect((await end(judged)).status).toBe(0);
    expect(readRecord(sessions, "prd-own")?.ended).toBeUndefined();
  });

  it("records no end where a new process took the record during the look and the old one reads dead (RISA-5709)", async () => {
    const s = await session();
    process.kill(s.pid, "SIGKILL");
    await s.done;
    const stray = start("sleep", ["300"]);
    writeFileSync(join(state, "rows.json"), "[]");
    record("prd-own", s.pid, { headless: true, launchId: "launch-1", bgId: "c50cd7df" });
    const stop = [join(main, "loops/sessions/headless.ts"), "stop", "prd-own", "--if-live"];
    expect(await start(process.execPath, stop, { RETAKEN_BY: String(stray.pid) }).done).toBe(3);
    expect([alive(stray.pid), existsSync(join(state, "stops"))]).toEqual([true, false]);
    expect(readRecord(sessions, "prd-own")).toMatchObject({ pid: stray.pid });
    expect(readRecord(sessions, "prd-own")?.ended).toBeUndefined();
  });

  it("records no end of a process that outlives the kill, though its service has no job of it (RISA-5710)", async () => {
    const s = await session();
    writeFileSync(join(state, "rows.json"), "[]");
    record("prd-own", s.pid, { headless: true, bgId: "c50cd7df" });
    const stop = `"$0" "$1" stop prd-own > "$STUB_STATE/stop.out" 2>&1`;
    const args = ["-c", stop, process.execPath, join(main, "loops/sessions/headless.ts")];
    const env = {
      STOP_EXIT: "1",
      PS_GHOST: String(s.pid),
      NODE_OPTIONS: `--import ${join(root, "leap.mjs")}`,
    };
    expect(await start("bash", args, env).done).toBe(1);
    expect(readFileSync(join(state, "stop.out"), "utf8")).toContain(`its process ${s.pid} outlived a kill`);
    expect(readRecord(sessions, "prd-own")?.ended).toBeUndefined();
  });

  it("ends its caller by signal when its stop fails, and lives to see it gone", async () => {
    // The stub's bash holds a TERM back until the end it waits for is over, so only the kill ends it.
    const s = start(stub, [], { STUB_END: join(main, "loops/sessions/end-session.sh"), STOP_EXIT: "1" });
    const row = { pid: s.pid, id: "c50cd7df", kind: "background", startedAt: Date.now() };
    writeFileSync(join(state, "rows.json"), JSON.stringify([row]));
    record("plan-own", s.pid, { kind: "plan", headless: true, bgId: row.id });
    writeFileSync(join(state, "go"), "");
    await s.done;
    await until(() => readRecord(sessions, "plan-own")?.ended);
    expect(readRecord(sessions, "plan-own")?.selfEnded).toBeTruthy();
  });

  it("says so when its stop fails, its process is ended and its service can't be asked", async () => {
    const s = await session();
    writeFileSync(join(state, "rows.json"), "[]");
    record("prd-own", s.pid, { headless: true, bgId: "c50cd7df" });
    const r = await end(["prd-own"], { STOP_EXIT: "1", AGENTS_EXIT: "1" });
    expect(r.status, r.out).toBe(0);
    expect(r.out).toContain("its service can't say it is gone");
    expect([alive(s.pid), !!readRecord(sessions, "prd-own")?.ended]).toEqual([false, true]);
  });

  it("stops no fresh launch that takes the name during a plain end's look", async () => {
    const s = await session();
    const stray = start("sleep", ["300"]);
    const row = { pid: s.pid, id: "c50cd7df", kind: "background", startedAt: Date.now() };
    writeFileSync(join(state, "rows.json"), JSON.stringify([row]));
    record("prd-own", s.pid, { headless: true, launchId: "launch-1", bgId: row.id });
    const r = await end(["prd-own"], { RETAKEN_BY: String(stray.pid) });
    expect(r.status, r.out).toBe(1);
    expect(r.out).toContain("taken by another process");
    expect([alive(s.pid), alive(stray.pid), existsSync(join(state, "stops"))]).toEqual([true, true, false]);
    const after = readRecord(sessions, "prd-own");
    expect([after?.pid, after?.ended]).toEqual([stray.pid, undefined]);
  });

  it("refuses a record whose pid changed after the first read, signalling neither process", async () => {
    const s = await session();
    record("prd-t", s.pid);
    const stray = start("sleep", ["300"]);
    const r = await end(["prd-t"], {
      SWAP_PID: String(stray.pid),
      SWAP_RECORD: join(sessions, "prd-t.json"),
    });
    expect(r.status, r.out).toBe(1);
    expect(r.out).toContain(`end: pid ${stray.pid} in prd-t's record isn't its claude`);
    expect([s.pid, stray.pid].map(alive)).toEqual([true, true]);
  });
});
