// `risa job start` with a landing: which command is waited on until it says it has begun
// (jobs/control.ts), on a stand-in `risa` that says so once a file is there.
// Tests ./job-front.ts
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { dir, env, until, useJobs } from "../jobs/job-fixture.ts";
import { patchRecord, readRecord, readRecords, runnerAlive } from "../jobs/record.ts";
import { Processes } from "../queueing/lease-files.ts";
import { ownRecord } from "../queueing/lease-marks.ts";
import { startOf } from "../shared/processes.ts";
import { useCompileCache } from "../test-support/compile-cache.ts";
import { copyLoops } from "../test-support/test-loops-files.mjs";
import { alive, runGroup, spawnGroup } from "../test-support/test-temp.mjs";
import { lineWith } from "../test-support/line-with.ts";

useJobs();
const compileCache = useCompileCache();
const FRONT = new URL("./job-front.ts", import.meta.url).pathname;
const QUEUED = new URL("./queued-job.ts", import.meta.url).pathname;

/** @type {string} */ let risa;
beforeEach(() => {
  risa = join(dir, "risa");
  writeFileSync(
    risa,
    `#!/bin/bash\n[[ -z $RISA_JOB_BEGUN ]] || { until [[ -e "${dir}/held" || ! -d "${dir}" ]]; do sleep 0.05; done; touch "$RISA_JOB_BEGUN"; }\necho "ran $*"\n`,
  );
  chmodSync(risa, 0o755);
});
/** @param {string[]} cmd */
const start = (...cmd) => {
  const own = /** @type {NodeJS.ProcessEnv} */ ({ ...env });
  return spawnGroup(process.execPath, [FRONT, "start", "--", ...cmd], { cwd: dir, env: own });
};

it("a landing's id comes only once it has begun, however the command is named", async () => {
  for (const words of [[risa], [risa, "--no-pin"]]) {
    const child = start(...words, "check-and-land", "lamp", "-m", "feat: a lamp");
    let [said, told] = ["", ""];
    child.stdout.on("data", (/** @type {Buffer} */ d) => (said += d));
    child.stderr.on("data", (/** @type {Buffer} */ d) => (told += d));
    const ended = new Promise((resolve) => child.on("close", resolve));
    await until(() => told.includes("its id comes once"));
    const [held] = readRecords(dir).filter((r) => r.state === "running");
    expect([said, told.includes(held.id)]).toEqual(["", false]);
    writeFileSync(join(dir, "held"), "");
    expect(await ended).toBe(0);
    const id = said.trim();
    expect(readRecord(dir, id).cmd).toEqual([...words, "check-and-land", "lamp", "-m", "feat: a lamp"]);
    expect(existsSync(join(dir, `${id}.d`, "begun"))).toBe(true);
    runGroup("rm", [join(dir, "held")]);
  }
});

it("a command that only names it is started as any other, its words untouched", async () => {
  for (const cmd of [
    ["git", "grep", "check-and-land"],
    [risa, "land", "check-and-land"],
    ["echo", "risa", "check-and-land"],
  ]) {
    const r = runGroup(process.execPath, [FRONT, "start", "--", ...cmd], {
      ...{ cwd: dir, encoding: "utf8" },
      env: /** @type {NodeJS.ProcessEnv} */ ({ ...env }),
    });
    expect(r.status, r.stderr).toBe(0);
    expect(r.stderr).not.toContain("begun");
    const id = r.stdout.trim();
    expect(readRecord(dir, id).cmd).toEqual(cmd);
    expect(existsSync(join(dir, `${id}.d`))).toBe(false);
  }
});

/** The front run to its end on ARGS, with MORE in its environment. @param {string[]} args @param {object} [more] */
const front = (args, more = {}) =>
  runGroup(process.execPath, [FRONT, ...args], {
    ...{ cwd: dir, encoding: "utf8" },
    env: /** @type {NodeJS.ProcessEnv} */ ({ ...env, ...more }),
  });

it("a run's timeout holds while its landing hasn't begun: 75, the job going on", () => {
  const r = front(["run", "--timeout", "1", "--", risa, "check-and-land", "lamp"]);
  expect(r.status, r.stderr).toBe(75);
  expect(r.stderr).toContain("hasn't begun yet");
  expect(readRecords(dir).map((j) => j.state)).toEqual(["running"]);
});

it("a landing by a name only an unreadable config could tell is refused, nothing started", () => {
  const config = join(dir, "risa.json");
  writeFileSync(config, "{ half");
  const r = front(["start", "--", "pnpm", "lamps", "check-and-land", "lamp"], { RISA_CONFIG: config });
  expect(r.status).toBe(1);
  expect(r.stderr).toContain("is a landing can't be read");
  expect(readRecords(dir)).toEqual([]);
});

describe("a heavy command (RISA-5772)", () => {
  /** A stand-in `vitest`, with a lease root of the test's. */
  const stand = () => {
    const vitest = join(dir, "vitest");
    writeFileSync(
      vitest,
      `#!/bin/bash\ncat "$RISA_LEASE_ROOT"/check/*/name 2>/dev/null\necho "ran $*"\nexit 3\n`,
    );
    chmodSync(vitest, 0o755);
    const more = { RISA_LEASES: "", RISA_LEASE_ROOT: join(dir, "leases"), RISA_FREE_CORES: "", RISA_CHECK_STATE: "", RISA_LEASE_HELD: "", RISA_LEASE_RUN: "" }; // prettier-ignore
    return { vitest, more };
  };

  /** This process given the one check lease, and what a caller under it has in its environment. */
  const held = () => {
    const slot = join(dir, "leases", "check", "1");
    mkdirSync(slot, { recursive: true });
    writeFileSync(join(slot, "name"), `worktree=lamp\ncheck=pnpm check\npid=${process.pid}\nstarted=1\n`);
    return { RISA_CHECK_SLOTS: "1", RISA_FREE_CORES: "2", RISA_LEASE_RUN: String(process.pid) };
  };

  it("runs under a check lease, its own words kept, its exit passed on", () => {
    const { vitest, more } = stand();
    const r = front(["run", "--", vitest, "run", "apps/web"], more);
    expect([r.status, r.stderr], r.stdout).toEqual([3, expect.stringContaining("waits its turn")]);
    expect(r.stdout).toMatch(/^check=.*vitest run apps\/web$/m);
    expect(r.stdout).toContain("ran run apps/web");
    const [job] = readRecords(dir);
    expect(job.shown).toEqual([vitest, "run", "apps/web"]);
  });

  it("starts at once when it is light, leases are off, or its caller holds one", () => {
    const { vitest, more } = stand();
    mkdirSync(join(dir, "apps/web"), { recursive: true });
    writeFileSync(join(dir, "apps/web/a.test.ts"), "");
    held();
    for (const [words, set] of /** @type {[string[], object][]} */ ([
      [["run", "apps/web/a.test.ts"], more],
      [["run", "apps/web"], { ...more, RISA_LEASES: "off" }],
      [["run", "apps/web"], { ...more, RISA_LEASE_RUN: String(process.pid) }],
      [["run", "apps/web"], { ...more, RISA_LEASE_HELD: `check 1 ${process.pid}` }],
    ])) {
      const r = front(["run", "--", vitest, ...words], set);
      expect([r.status, r.stderr.includes("waits its turn"), /^check=.*vitest/m.test(r.stdout)]).toEqual([3, false, false]); // prettier-ignore
    }
  });

  it("takes its own under another kind's lease, or under one gone or given back", () => {
    const { vitest, more } = stand();
    const gone = runGroup("true", [], {}).pid;
    for (const set of [
      { RISA_LEASE_HELD: `browser 1 ${process.pid}` },
      { RISA_LEASE_RUN: String(gone), RISA_FREE_CORES: "2" },
      { RISA_LEASE_HELD: `check 1 ${process.pid}` },
    ])
      expect(front(["run", "--", vitest, "run", "apps/web"], { ...more, ...set }).stdout).toMatch(/^check=/m);
  });

  it("is refused beside a command that waits its own turn, naming the way", () => {
    const { vitest, more } = stand();
    const r = front(["run", "--", "bash", "-c", `'${vitest}' run apps/web && risa check --quick x`], more);
    expect([r.status, r.stdout, r.stderr.includes("risa lease run -- ")]).toEqual([1, "", true]);
    expect(readRecords(dir)).toEqual([]);
  });

  it("lets its lease go only once what it left running has ended", async () => {
    const { vitest, more } = stand();
    const left = join(dir, "left");
    writeFileSync(vitest, `#!/bin/bash\nsleep 600 &\necho $! > "${left}"\n`);
    expect(front(["run", "--", vitest, "run", "apps/web"], more).status).toBe(0);
    expect(alive(Number(readFileSync(left, "utf8")))).toBe(false);
    // Under its caller's lease too, which can't reach the job's own group (RISA-5817).
    const under = { ...more, ...held() };
    for (const own of [[], ["--rearm"]]) {
      rmSync(left);
      expect(front(["run", ...own, "--", vitest, "run", "apps/web"], under).status).toBe(0);
      expect(alive(Number(readFileSync(left, "utf8"))), own.join()).toBe(false);
    }
    // One beside a command that takes its own lease, never reached here, too.
    rmSync(left);
    const mixed = `'${vitest}' run apps/web && false && risa check --quick x`;
    expect(front(["run", "--", "bash", "-c", mixed], under).status).toBe(1);
    expect(alive(Number(readFileSync(left, "utf8")))).toBe(false);
  });

  it("takes its own lease when it is started, or may outlive its wait, under its caller's (RISA-5772)", async () => {
    const { vitest, more } = stand();
    const under = { ...more, RISA_FREE_CORES: "2", RISA_LEASE_RUN: String(process.pid) };
    front(["run", "--timeout", "60", "--", vitest, "run", "apps/web"], under);
    front(["start", "--", vitest, "run", "apps/api"], under);
    await until(() => readRecords(dir).every((r) => r.state === "failed"));
    for (const r of readRecords(dir))
      expect(readFileSync(join(dir, `${r.id}.log`), "utf8")).toMatch(/^check=/m);
  });

  it("one to be started again runs under its caller's lease, and takes its own once nobody waits on it (RISA-5810)", async () => {
    const { vitest, more } = stand();
    // In the one slot: a lease of its own would wait on it.
    const under = { ...more, ...held() };
    const args = ["--rearm", "--then", `'${vitest}' run apps/api`, "--", vitest, "run", "apps/web"];
    const r = front(["run", ...args], under);
    expect([r.status, r.stderr.includes("waits its turn")], r.stdout).toEqual([3, false]);
    expect(r.stdout.match(/^check=.*$/gm)).toEqual(["check=pnpm check", "check=pnpm check"]);
    expect(r.stdout).toMatch(/ran run apps\/web[^]*ran run apps\/api/);

    // Its runner lost, the tick starts it again; its caller goes on with other work under that lease.
    const [job] = readRecords(dir);
    rmSync(join(dir, `${job.id}.exit`));
    const lost = { state: "running", ended: undefined, exit: undefined, runnerPid: 999999, pid: 999999 };
    // An exit once read is kept in the record: a job cut off has none, nor its follow-up.
    patchRecord(dir, job.id, { ...lost, then: { cmd: job.then.cmd }, ...{ commandExit: undefined } });
    expect(front(["tick"], { ...more, RISA_CHECK_SLOTS: "2" }).stdout).toContain(`re-armed ${job.id}`);
    await until(() => readRecord(dir, job.id).then?.exit === 3 && readRecord(dir, job.id).state === "failed");
    const again = readFileSync(join(dir, `${job.id}.log`), "utf8").split("--- re-armed")[1] ?? "";
    expect(again.match(/^check=.*vitest.* run apps\/(web|api)$/gm)).toHaveLength(2);
  });

  it("one started again while its caller still waits runs under that caller's lease, as it had it (RISA-5816)", async () => {
    const { vitest, more } = stand();
    const [begun, go] = [join(dir, "begun"), join(dir, "go")];
    // It ends by itself, should this test be gone.
    writeFileSync(
      vitest,
      `#!/bin/bash\necho "cores=$RISA_FREE_CORES quiet=$RISA_LEASE_QUIET_RUN/$RISA_QUIET_LOAD/$RISA_QUIET root=$RISA_LEASE_ROOT config=$RISA_MACHINE_CONFIG"; cat "${dir}"/leases/check/*/name\ntouch "${begun}"; until [[ -e "${go}" || ! -d "${dir}" ]]; do ((n++ < 2400)) || break; sleep 0.05; done\nexit 3\n`,
    );
    // Its wait looks once a minute, so it hasn't seen the runner go. TMPDIR: what the killed one leaves goes with the test.
    const quiet = { RISA_LEASE_QUIET_RUN: "7", RISA_QUIET_LOAD: "12", RISA_QUIET: "" };
    // Its leases are the machine's, `leases` beside this config, not a folder it names, which would take the extra slots away.
    const machine = { RISA_LEASE_ROOT: "", RISA_MACHINE_CONFIG: join(dir, "machine.json") };
    const under = {
      ...env,
      ...more,
      ...held(),
      ...quiet,
      ...machine,
      RISA_JOB_POLL_MS: "60000",
      TMPDIR: dir,
    };
    spawnGroup(process.execPath, [FRONT, "run", "--rearm", "--", vitest, "run", "apps/web"], {
      cwd: dir,
      env: /** @type {NodeJS.ProcessEnv} */ (under),
    });
    await until(() => existsSync(begun));
    const { id } = readRecords(dir)[0];
    /** The job's runner and command lost, then what it prints as a tick with SET starts it again. @param {object} set */
    const again = async (set) => {
      rmSync(go, { force: true });
      rmSync(begun, { force: true });
      expect(front(["tick"], { ...more, ...set, TMPDIR: dir }).stdout).toContain(`re-armed ${id}`);
      await until(() => existsSync(begun));
      const said =
        readFileSync(join(dir, `${id}.log`), "utf8")
          .split("--- re-armed")
          .at(-1) ?? "";
      return said.match(/^(?:check|cores)=.*$/gm);
    };
    const lose = async () => {
      const job = readRecord(dir, id);
      process.kill(job.runnerPid, "SIGKILL");
      process.kill(-job.pid, "SIGKILL");
      // The first runner is a zombie, its parent the wait: gone, as jobs read it.
      await until(() => !runnerAlive(job) && !alive(job.pid));
    };
    await lose();
    // A tick whose leases are elsewhere, and which has a quiet run's mark of its own.
    const elsewhere = { RISA_LEASE_ROOT: join(dir, "others"), RISA_QUIET: "1" };
    expect(await again(elsewhere)).toEqual([
      `cores=2 quiet=7/12/ root= config=${machine.RISA_MACHINE_CONFIG}`,
      "check=pnpm check",
    ]);

    // The lease let go and taken anew by the same process: another's, though the caller still waits.
    await lose();
    patchRecord(dir, id, { rearmed: false });
    const name = join(dir, "leases", "check", "1", "name");
    writeFileSync(name, readFileSync(name, "utf8").replace("started=1", "started=2"));
    const [first, ...leases] = (await again({ RISA_CHECK_SLOTS: "2", RISA_LEASE_QUIET_RUN: "9" })) ?? [];
    expect([first, leases]).toEqual([expect.stringMatching(/ quiet=\/\/ /), expect.arrayContaining([expect.stringMatching(/^check=.*vitest/)])]); // prettier-ignore
    writeFileSync(go, "");
    await until(() => readRecord(dir, id).state === "failed");
  });

  it("one whose wait can't be read, `ps` failing, says so before it takes a lease of its own (RISA-5848)", () => {
    held();
    // As a lease's real holder is recorded: known by its program and its start, which ps is asked for too.
    const who = { pid: process.pid, worktree: dir, label: "vitest" };
    const { cmd, pstart } = ownRecord(who, "check", new Processes())();
    expect([cmd, pstart]).toEqual([expect.stringMatching(/./), expect.stringMatching(/:/)]);
    const name = join(dir, "leases", "check", "1", "name");
    writeFileSync(name, `${readFileSync(name, "utf8")}cmd=${cmd}\npstart=${pstart}\n`);
    // A `ps` that fails for the read that asks for FAILS, and is the machine's for any other.
    writeFileSync(
      join(dir, "ps"),
      '#!/bin/bash\n[[ -z $FAILS || "$*" != *"$FAILS"* ]] || exit 2\nexec /bin/ps "$@"\n',
    );
    chmodSync(join(dir, "ps"), 0o755);
    const looks = (/** @type {number} */ waiter, FAILS = "") => {
      const words = [
        "held",
        join(dir, "leases"),
        String(process.pid),
        "1",
        String(waiter),
        String(startOf(waiter)),
      ];
      const r = runGroup(process.execPath, [QUEUED, ...words], {
        ...{ cwd: dir, encoding: "utf8" },
        env: /** @type {NodeJS.ProcessEnv} */ ({ ...env, FAILS, PATH: `${dir}:${process.env.PATH}` }),
      });
      return [r.status, r.stderr];
    };
    expect(looks(process.pid)).toEqual([0, ""]);
    expect(looks(process.pid, "stat=")).toEqual([1, lineWith(/^job: .*\bpid \d+/, "ps failed (exit 2)")]);
    // Its holder's read failing says nothing of it: its pid runs, so the lease is still held (RISA-5858).
    expect(looks(process.pid, "command=")).toEqual([
      0,
      expect.stringMatching(/^leases: ps failed.*exit 2$/m),
    ]);
    // One that is gone is no failed read.
    expect(looks(Number(runGroup("true", [], {}).pid))).toEqual([1, ""]);
  });

  it("finds its caller's lease in the tool's checkout, with no machine config and a project it doesn't list (RISA-5847)", () => {
    const { vitest, more } = stand();
    const [tool, project] = [join(dir, "tool"), join(dir, "project")];
    for (const at of [tool, project]) expect(runGroup("git", ["init", "-q", at], { env }).status).toBe(0);
    copyLoops(tool, { roots: ["loops/commands/job-front.ts", "loops/queueing/lease.ts"], extra: ["lease-run.sh"], shell: true }); // prettier-ignore
    const slot = join(tool, ".loops", ".lease", "check", "1");
    mkdirSync(slot, { recursive: true });
    writeFileSync(join(slot, "name"), `worktree=lamp\ncheck=pnpm check\npid=${process.pid}\nstarted=1\n`);
    const under = { ...env, ...more, ...compileCache(tool), RISA_LEASE_ROOT: "", RISA_MACHINE_CONFIG: "", RISA_CHECK_SLOTS: "1", RISA_LEASE_RUN: String(process.pid) }; // prettier-ignore
    for (const own of [[], ["--rearm"]]) {
      const front = join(tool, "loops/commands/job-front.ts");
      const r = runGroup(process.execPath, [front, "run", ...own, "--", vitest, "run", "apps/web"], {
        ...{ cwd: project, encoding: "utf8" },
        env: /** @type {NodeJS.ProcessEnv} */ (under),
      });
      expect([r.status, r.stderr.includes("waits its turn")], r.stdout + r.stderr).toEqual([3, false]);
      expect(r.stdout).toContain("ran run apps/web");
    }
    expect(existsSync(join(project, ".loops", ".lease"))).toBe(false);
  });

  it("is queued as a follow-up too, its words and the job's exit kept", () => {
    const { vitest, more } = stand();
    const r = front(
      ["run", "--then", `echo "after $RISA_JOB_EXIT"; '${vitest}' run apps/web`, "--", "true"],
      more,
    );
    expect(r.stdout).toMatch(/^check=/m);
    expect(r.stdout).toContain("after 0");
    expect(r.stdout).toContain("ran run apps/web");
  });

  it("that dies on a signal says so in its record, and one that ignores a stop is killed with its job", async () => {
    const { vitest, more } = stand();
    writeFileSync(vitest, "#!/bin/bash\nkill -KILL $$\n");
    front(["run", "--", vitest, "run", "apps/web"], more);
    expect(readRecords(dir)[0]).toMatchObject({ state: "failed", signal: "SIGKILL" });
    writeFileSync(vitest, "#!/bin/bash\nkill -PIPE $$\n");
    front(["run", "--", vitest, "run", "apps/api"], more);
    writeFileSync(vitest, "#!/bin/bash\n(sleep 0.3; kill -QUIT $$) &\nexec sleep 60\n");
    front(["run", "--", vitest, "run", "apps/db"], more);
    writeFileSync(vitest, "#!/bin/bash\nexit 137\n");
    front(["run", "--", vitest, "run", "apps/lib"], more);
    const ends = readRecords(dir).map((r) => [r.signal, r.exit]);
    expect(ends).toEqual(expect.arrayContaining([["SIGPIPE", null], ["SIGQUIT", null], ["SIGKILL", null], [null, 137]])); // prettier-ignore
    const pid = join(dir, "stubborn");
    writeFileSync(
      vitest,
      `#!/bin/bash\ntrap '' TERM\necho $$ > "${pid}.tmp"; mv "${pid}.tmp" "${pid}"\nwhile [[ -d "${dir}" ]]; do sleep 0.1; done\n`,
    );
    const short = { ...more, RISA_JOB_KILL_GRACE: "0.5" };
    const id = front(["start", "--", vitest, "run", "apps/web"], short).stdout.trim();
    await until(() => existsSync(pid));
    front(["stop", id], short);
    await until(() => !alive(Number(readFileSync(pid, "utf8"))));
  });
});
