// A lost agent job (RISA-1223, RISA-2178): the clean-up it gave jobs (agent-job.ts `lost`), run by
// the real `risa job tick` and `risa job stop`, against stub sessions (no Claude session) and a temp
// asks folder. agent-job.test.mjs loses a job it really started.
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { jobFolder, readRecord, readRecords } from "../jobs/door.ts";
import { scaledWait } from "../test-support/test-limits.mjs";
import { jobsIn, writeRecord } from "../test-support/job-record.ts";
import { alive, removeTemp, runGroup, spawnGroup, tempDir } from "../test-support/test-temp.mjs";
import { processOf } from "../shared/processes.ts";

const CLI = new URL("../commands/job-front.ts", import.meta.url).pathname;
const AGENT_JOB = new URL("./agent-job.ts", import.meta.url).pathname;

/** @type {string} */ let root;
/** @type {string} */ let dir;
/** @type {string} */ let asks;
/** @type {string} */ let sessions;
/** @type {Record<string, string | undefined>} */ let env;

const cli = (/** @type {string[]} */ args) => {
  const r = runGroup("node", [CLI, ...args], { encoding: "utf8", env });
  return { status: r.status, out: String(r.stdout), err: String(r.stderr).trim() };
};
const kill = (/** @type {number} */ pid) => {
  try {
    process.kill(pid, "SIGKILL");
  } catch {
    // gone
  }
};
/**
 * Waits for OK (at most MS, scaled for the load), letting the event loop reap the
 * test's own exited children meanwhile; WHAT says, at a timeout, what is still unmet.
 */
const waitUntil = async (/** @type {() => unknown} */ ok, what = () => "it", ms = 15_000) => {
  for (const end = Date.now() + scaledWait(ms); Date.now() < end; await new Promise((r) => setTimeout(r, 50)))
    if (ok()) return;
  throw new Error(`timed out waiting for ${what()}`);
};
const reports = () =>
  readdirSync(asks, { recursive: true })
    .map(String)
    .filter((f) => f.endsWith(".json"))
    .map((f) => readFileSync(join(asks, f), "utf8"))
    .filter((t) => t.includes('"report"'));

beforeEach(() => {
  root = tempDir("risa-jobs-tick-");
  dir = join(root, "jobs");
  asks = join(root, "asks");
  sessions = join(root, "sessions");
  const stubs = join(root, "bin");
  for (const d of [dir, asks, sessions, stubs]) mkdirSync(d);
  for (const name of ["osascript", "notify-send"]) {
    writeFileSync(join(stubs, name), "#!/bin/sh\nexit 0\n");
    chmodSync(join(stubs, name), 0o755);
  }
  env = {
    ...process.env,
    PATH: `${stubs}:${process.env.PATH}`,
    RISA_JOBS_DIR: dir,
    RISA_ASKS_DIR: asks,
    RISA_SESSIONS_DIR: sessions,
    RISA_JOB_POLL_MS: "50",
    RISA_JOB_KILL_GRACE: "2",
    RISA_SIGNAL: "off",
  };
  for (const k of ["RISA_SESSION_NAME", "RISA_SESSION", "RISA_ASK_NOTIFY"]) delete env[k];
});
afterEach(() => {
  for (const r of readRecords(jobsIn(dir))) {
    if (r.pid) kill(-r.pid);
    if (r.runnerPid) kill(r.runnerPid);
  }
  removeTemp(root);
});

describe("a lost agent job (RISA-1223, RISA-2178)", () => {
  /** @type {string} */ let fake;
  /** @type {string} */ let pids;
  // The job's id, its side session's name in it: a stop looks the session up machine-wide
  // (the live claude under `session.sh <name>`) and refuses two, so each copy of this file
  // running at once needs its own.
  const LOST = `agent-lost-${process.pid}`;
  const groupGone = (/** @type {number} */ pgid) => {
    try {
      process.kill(-pgid, 0);
      return false;
    } catch {
      return true;
    }
  };
  const startedOf = (/** @type {number} */ pid) => new Date(processOf(pid)?.startedMs ?? 0).toISOString();
  const pidIn = (/** @type {string} */ file) =>
    existsSync(join(pids, file)) ? Number(readFileSync(join(pids, file), "utf8").trim()) || 0 : 0;

  beforeEach(() => {
    fake = join(realpathSync(root), "fake");
    pids = join(fake, "pids");
    mkdirSync(pids, { recursive: true });
    // A stub claude (`claude` in ps) under a fake wrapper (`session.sh <name>` in ps).
    writeFileSync(
      join(fake, "claude"),
      "#!/bin/bash\ntrap 'exit 0' TERM\nwhile [[ -d $FAKE_PIDS ]]; do sleep 0.2; done\n",
    );
    chmodSync(join(fake, "claude"), 0o755);
    writeFileSync(
      join(fake, "session.sh"),
      'echo $$ > "$FAKE_PIDS/$1.wrapper"; "$FAKE_CLAUDE" & echo $! > "$FAKE_PIDS/$1"; wait\n',
    );
    // A fake session.sh start still waiting: on TERM it revokes its launcher, then lingers.
    mkdirSync(join(fake, "opener"), { recursive: true });
    writeFileSync(
      join(fake, "opener", "session.sh"),
      `trap 'mv "$1" "$1.revoked"; sleep 4; exit 143' TERM\nsleep 60 & wait $!\n`,
    );
    env = {
      ...env,
      RISA_CLAUDE_BIN: join(fake, "claude"),
      FAKE_CLAUDE: join(fake, "claude"),
      FAKE_PIDS: pids,
    };
  });

  /**
   * Writes a lost agent job (its runner gone) whose side session is SIDE: `live` (a
   * record of a running stub claude), `claim` (only a start claim, held by a fake
   * wrapper) or `none`; OPENER is a still-waiting opener's group.
   * The wrapper runs under a shell of its own (its reaper) in a managed group.
   * @param {"live" | "claim" | "none"} side @param {number} [opener]
   */
  const lostAgent = async (side, opener = 0) => {
    const id = LOST;
    const name = `side-${id}`;
    writeRecord(dir, {
      id,
      kind: "agent",
      label: "side",
      owner: "test",
      state: "running",
      started: new Date(Date.now() - 60_000).toISOString(),
      runnerPid: 999999,
      runnerCmd: null,
      pid: 999998,
      cwd: root,
      onLost: [process.execPath, AGENT_JOB, "lost", id],
      data: { session: name, prompt: "Count the fixtures.", model: "sonnet", configDir: null },
    });
    if (opener) {
      mkdirSync(jobFolder(jobsIn(dir), id));
      writeFileSync(join(jobFolder(jobsIn(dir), id), "pids.json"), JSON.stringify({ run: 999997, opener }));
    }
    writeFileSync(join(dir, `${id}.log`), "");
    if (side === "none") return { id, wrapper: 0, claude: 0 };
    spawnGroup("bash", ["-c", 'bash "$0" "$1" & wait', join(fake, "session.sh"), name], {
      env,
      stdio: "ignore",
      limit: 60,
    });
    await waitUntil(() => pidIn(name) && pidIn(`${name}.wrapper`));
    const [claude, wrapper] = [pidIn(name), pidIn(`${name}.wrapper`)];
    if (side === "live")
      writeFileSync(
        join(sessions, `${name}.json`),
        JSON.stringify({ name, pid: claude, started: startedOf(claude) }),
      );
    else
      writeFileSync(
        join(sessions, `${name}.pending`),
        JSON.stringify({ pid: wrapper, started: startedOf(wrapper) }),
      );
    return { id, wrapper, claude };
  };

  it("stops a running side session, reports it once, and a second tick does nothing", async () => {
    const { id, claude } = await lostAgent("live");
    const t = cli(["tick"]);
    expect(t.status, t.err).toBe(0);
    expect(t.out).toMatch(new RegExp(`^job tick: reported ${id}: lost: its runner is gone; .*side-${id}`));
    await waitUntil(() => !alive(claude));
    expect(readRecord(jobsIn(dir), id)).toMatchObject({ reported: true });
    expect(reports()).toHaveLength(1);
    expect(cli(["tick"]).out).toBe("");
  });

  it("stops a wrapper that holds only its start claim before stamping the job reported", async () => {
    const { id, wrapper } = await lostAgent("claim");
    const t = cli(["tick"]);
    expect(t.out).toMatch(new RegExp(`^job tick: reported ${id}: .*starting wrapper`));
    expect(alive(wrapper)).toBe(false);
    expect(readRecord(jobsIn(dir), id)).toMatchObject({ reported: true });
  });

  it("reports one with nothing running, having nothing to stop", async () => {
    const { id } = await lostAgent("none");
    expect(cli(["tick"]).out).toBe(`job tick: reported ${id}: lost: its runner is gone\n`);
    expect(readRecord(jobsIn(dir), id)).toMatchObject({ reported: true });
  });

  it("stops a still-waiting opener (its launcher revoked) and reports only on the tick after it is gone", async () => {
    const launcher = join(sessions, `side-${LOST}.1.launch`);
    writeFileSync(launcher, "exit 0\n");
    // The opener leads its managed group, as a job's opener does.
    const opener = Number(
      spawnGroup("bash", [join(fake, "opener", "session.sh"), launcher], {
        env,
        stdio: "ignore",
        limit: 60,
      }).pid,
    );
    await waitUntil(() => processOf(opener));
    const { id } = await lostAgent("none", opener);
    expect(cli(["tick"]).out).toMatch(
      new RegExp(
        `^job tick: cleaning up after ${id}; stopped side-${id}'s opener .*left for the next tick\\n$`,
      ),
    );
    expect(existsSync(launcher)).toBe(false);
    expect(existsSync(`${launcher}.revoked`)).toBe(true);
    expect(readRecord(jobsIn(dir), id).reported).toBeUndefined();
    await waitUntil(() => groupGone(opener));
    expect(cli(["tick"]).out).toMatch(new RegExp(`^job tick: reported ${id}: `));
    expect(readRecord(jobsIn(dir), id)).toMatchObject({ reported: true });
  });

  it("risa job stop on it stops its running side session", async () => {
    const { id, claude } = await lostAgent("live");
    const r = cli(["stop", id]);
    expect(r.status, r.err).toBe(0);
    await waitUntil(() => !alive(claude));
    expect(readRecord(jobsIn(dir), id).state).toBe("stopped");
  });

  it("--dry-run says it would stop it and stops nothing", async () => {
    const { id, claude } = await lostAgent("live");
    expect(cli(["tick", "--dry-run"]).out).toMatch(new RegExp(`^job tick: would report ${id}: `));
    expect(alive(claude)).toBe(true);
    expect(readRecord(jobsIn(dir), id).reported).toBeUndefined();
  });
});
