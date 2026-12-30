// `lease wait` (./wait-for.ts), both sides real: a hold taken through loops/lease.sh, a wait for it, and what the
// run recorded in its log, as testing's commands print it.
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { LEASE_SH } from "../checks/lease.ts";
import {
  GIVE_UP,
  POLLS,
  ROOT_VAR,
  SLOW,
  children,
  cli,
  env,
  hold,
  holdLine,
  root,
  sleep,
  start,
  until,
  useLeaseFixture,
} from "../test-support/lease-fixture.ts";
import { runGroup, spawnGroup } from "../test-support/test-temp.mjs";
import { lineWith } from "../test-support/line-with.ts";

const FRONT = new URL("../commands/cli.ts", import.meta.url).pathname;
const LEASE_TS = new URL("./lease.ts", import.meta.url).pathname;
useLeaseFixture();

describe("waiting for a worktree's lease to go (lease.sh wait, pnpm prd wait)", SLOW, () => {
  const wt = { lease_worktree: "wt-a" };
  // pnpm prd wait names the worktree it runs in: outside git, its directory's name.
  const prdWait = (args, extra = {}) => {
    const cwd = join(root, "wt-a");
    mkdirSync(cwd, { recursive: true });
    const child = spawnGroup(process.execPath, [FRONT, "wait", ...args], {
      cwd,
      env: { ...env, ...extra },
      stdio: ["ignore", "pipe", "pipe"],
    });
    children.push(child);
    const p = { child, out: "", err: "" };
    child.stdout.on("data", (d) => (p.out += d));
    child.stderr.on("data", (d) => (p.err += d));
    p.exit = new Promise((r) => child.once("exit", (code, signal) => r(code ?? signal)));
    return p;
  };

  // waitHelp() → risa wait --help's text, read once for the cases that read it.
  let help;
  const waitHelp = () =>
    (help ??= runGroup(process.execPath, [FRONT, "wait", "--help"], { env, encoding: "utf8" }).stdout);

  // checkLine(worktree, code, extra) → a check log line as check-run.sh writes it.
  const checkLine = (worktree, code, { step = "", failed = "" } = {}) =>
    [
      "2026-11-28T10:00:00Z",
      worktree,
      "slice/x/1",
      "slice",
      "slice hand-off",
      "42",
      "1.0",
      "1.2",
      String(code),
      "3",
      "90",
      "0",
      step,
      failed,
      "",
      "",
      "",
      "unit:40",
    ].join("\t") + "\n";

  it("returns once the worktree's check lease is released, printing the result it recorded", async () => {
    // An older result, and another worktree's, aren't this check's.
    writeFileSync(env.RISA_CHECK_LOG, checkLine("wt-a", 1, { step: "unit", failed: "old.test.mjs" }));
    const h = await hold("check", "pnpm check (quick)", wt);
    const w = start(["wait", "check", "--worktree", "wt-a", "--timeout", "30"]);
    // The holder's line comes after the waiting line, maybe in a later chunk (RISA-2682).
    await until(() => /wt-a: pnpm check \(quick\) \(pid \d+/.test(w.out));
    expect(w.out).toContain("Waiting (up to 0m30s) for wt-a's check:");
    await sleep(POLLS);
    expect(w.child.exitCode).toBeNull();
    appendFileSync(env.RISA_CHECK_LOG, checkLine("wt-b", 1) + checkLine("wt-a", 0));
    h.child.stdin.end();
    await h.exit;
    expect(await w.exit).toBe(0);
    expect(w.out).toMatch(/wt-a's check is done \(waited/);
    expect(w.out).toContain(`Its result, in ${env.RISA_CHECK_LOG}:`);
    expect(w.out).toContain('passed: the slice check "slice hand-off", 42 s, started 2026-11-28T10:00:00Z');
    expect(w.out).toContain("2026-11-28T10:00:00Z | wt-a | slice/x/1 | slice");
    expect(w.out).not.toMatch(/failed \(exit|old\.test/);
  });

  it("waits for a check that runs no test files, which holds no lease, and prints its own result (RISA-2949)", async () => {
    writeFileSync(env.RISA_CHECK_LOG, checkLine("wt-a", 1, { step: "unit", failed: "old.test.mjs" }));
    const go = join(root, "no-lease-go");
    const run = start(
      [
        "run",
        "check",
        "--worktree",
        "wt-a",
        "--label",
        "pnpm check (slice)",
        "--",
        "sh",
        "-c",
        `while [ ! -f "${go}" ] && [ -d "${root}" ]; do sleep 0.05; done`,
      ],
      { RISA_LEASE_NO_TESTS: "1" },
    );
    // The record is written before the take's line, so a wait begun at the line finds it (RISA-3707).
    const unleased = join(env[ROOT_VAR], "check", ".unleased");
    await until(() => run.err.includes("RISA-2939"));
    expect(
      readdirSync(unleased).some((p) => /^started=/m.test(readFileSync(join(unleased, p, "name"), "utf8"))),
    ).toBe(true);
    const w = start(["wait", "check", "--worktree", "wt-a", "--timeout", "30"]);
    await until(() => w.out.includes("Waiting (up to 0m30s) for wt-a's check:"));
    await sleep(POLLS);
    expect(w.child.exitCode).toBeNull();
    appendFileSync(env.RISA_CHECK_LOG, checkLine("wt-a", 0));
    writeFileSync(go, "");
    expect(await run.exit).toBe(0);
    expect(await w.exit).toBe(0);
    expect(w.out).toContain('passed: the slice check "slice hand-off"');
    expect(w.out).not.toMatch(/failed \(exit|old\.test/);
  });

  it("waits for a browser run's record from before its take, and prints the run's result (RISA-2000)", async () => {
    const event = (check, result) =>
      JSON.stringify({ time: "2026-11-28T10:00:00Z", kind: "browser", check, result, worktree: "wt-a" }) +
      "\n";
    writeFileSync(env.RISA_RUN_LOG, event("old", "pass"));
    // A run that has marked itself and not yet taken its lease (commands/browser.sh).
    const script =
      'source "$1"; lease_worktree=wt-a; lease_unleased_mark browser starting "no lease yet"; echo marked; ' +
      "read -r _; lease_unleased_drop; read -r _";
    const run = spawnGroup("bash", ["-c", script, "starting", LEASE_SH], {
      env,
      stdio: ["pipe", "pipe", "pipe"],
    });
    children.push(run);
    let ran = "";
    run.stdout.on("data", (d) => (ran += d));
    await until(() => ran.includes("marked"));
    expect(readdirSync(join(env[ROOT_VAR], "browser", ".unleased"))).toEqual([String(run.pid)]);
    const w = start(["wait", "browser", "--worktree", "wt-a", "--timeout", "30"]);
    await until(() => w.out.includes("Waiting (up to 0m30s) for wt-a's browser:"));
    await sleep(POLLS);
    expect(w.child.exitCode).toBeNull();
    appendFileSync(env.RISA_RUN_LOG, event("login", "fail"));
    run.stdin.write("\n"); // the record goes; the pid lives on
    expect(await w.exit).toBe(1);
    expect(w.out).toContain("  login: fail\n");
    expect(w.out).not.toContain('"check":"old"');
    run.stdin.end();
  });

  it("says a check that vanished recorded no result, and exits 1 (not 75)", async () => {
    writeFileSync(env.RISA_CHECK_LOG, checkLine("wt-a", 0));
    const h = await hold("check", "pnpm check (quick)", wt);
    const w = start(["wait", "check", "--worktree", "wt-a", "--timeout", "30"]);
    await until(() => w.out.includes("Waiting (up to 0m30s) for wt-a's check:"));
    h.child.kill("SIGKILL");
    await h.exit;
    expect(await w.exit).toBe(1);
    expect(w.err.trim()).toEqual(lineWith("no result"));
    expect(w.out).not.toContain("Its result");
  });

  it("prints a failed check's outcome, and with no check to wait for, the last one recorded", async () => {
    writeFileSync(
      env.RISA_CHECK_LOG,
      checkLine("wt-a", 1, { step: "unit", failed: "a.test.mjs,b.test.mjs" }),
    );
    const r = cli(["wait", "check", "--worktree", "wt-a", "--timeout", "1"]);
    expect(r.status).toBe(0);
    expect(r.out).toEqual(lineWith("wt-a", "check lease"));
    expect(r.out).toContain("Its last check result");
    expect(r.out).toContain("failed (exit 1): the slice check");
    expect(r.out).toContain("; step unit; failed: a.test.mjs,b.test.mjs");
    const none = cli(["wait", "check", "--worktree", "wt-c", "--timeout", "1"]);
    expect(none.status).toBe(0);
    expect(none.out.trim().split("\n")).toEqual([lineWith("wt-c", "check")]);
  });

  it("prints the browser checks' results from the run log", async () => {
    const event = (worktree, check, result) =>
      JSON.stringify({
        time: "2026-11-28T10:00:00Z",
        kind: "browser",
        check,
        result,
        seconds: 30,
        worktree,
      }) + "\n";
    writeFileSync(env.RISA_RUN_LOG, event("wt-a", "old", "fail"));
    const h = await hold("browser", "browser check", wt);
    const w = start(["wait", "browser", "--worktree", "wt-a", "--timeout", "30"]);
    await until(() => w.out.includes("for wt-a's browser:"));
    appendFileSync(env.RISA_RUN_LOG, event("wt-a", "login", "pass") + event("wt-b", "other", "fail"));
    h.child.stdin.end();
    await h.exit;
    expect(await w.exit).toBe(0);
    expect(w.out).toContain("  login: pass\n");
    expect(w.out).not.toMatch(/"check":"(old|other)"/);
  });

  it("reads a suite's results since its lease was taken, so a wait begun mid-suite sees an early failure", async () => {
    const event = (check, result) =>
      JSON.stringify({ time: "2026-11-28T10:00:00Z", kind: "browser", check, result, worktree: "wt-a" }) +
      "\n";
    writeFileSync(env.RISA_RUN_LOG, event("before", "fail"));
    const h = await hold("browser", "browser suite", wt);
    expect(readFileSync(join(h.path, "name"), "utf8")).toMatch(/^from=\d+$/m);
    // The suite's first check fails before anyone waits; the second passes after.
    appendFileSync(env.RISA_RUN_LOG, event("signup", "fail"));
    const w = start(["wait", "browser", "--worktree", "wt-a", "--timeout", "30"]);
    await until(() => w.out.includes("for wt-a's browser:"));
    await sleep(POLLS);
    appendFileSync(env.RISA_RUN_LOG, event("login", "pass"));
    h.child.stdin.end();
    await h.exit;
    expect(await w.exit).toBe(1);
    expect(w.out).toContain("  signup: fail\n");
    expect(w.out).toContain("  login: pass\n");
    expect(w.out).not.toContain('"check":"before"');
  });

  it("exits 75 at its timeout while the lease is held, and ignores other worktrees' holders", async () => {
    const h = await hold("check", "held by a", wt);
    const w = prdWait(["--timeout", "1"], GIVE_UP("check"));
    expect(await w.exit).toBe(75);
    expect(w.err).toMatch(/wt-a: held by a/);
    const other = cli(["wait", "check", "--worktree", "wt-b", "--timeout", "1"]);
    expect(other.status).toBe(0);
    expect(other.out).toMatch(/wt-b holds no check lease/);
    h.child.stdin.end();
    await h.exit;
    expect(cli(["wait", "check", "--worktree", "wt-a", "--timeout", "1"]).status).toBe(0);
  });

  it("defaults to a 160 s timeout, under the harness's foreground limit, and exits 75 at it", async () => {
    // The wait's clock is wall time (RISA-2239), so this reads the limit it
    // announces, then ends it by a release; the timeout test covers giving up.
    const h = await hold("check", "held by a", wt);
    const w = prdWait([]);
    await until(() => /Waiting \(up to 2m40s\) for wt-a's check:/.test(w.out));
    h.child.stdin.end();
    await h.exit;
    expect(await w.exit).toBe(1); // done, with no result recorded
    const help = waitHelp();
    expect(help).toMatch(/\(default 160 s,\s+under the harness's ~170 s foreground limit\)/);
  });

  it("counts a check still queued for a lease, and forgets it once it takes one or is killed", async () => {
    const extra = { RISA_QUEUE_SLOTS: "1" };
    const first = await hold("queue", "first", { ...extra, lease_worktree: "wt-other" });
    const queued = start(["hold", "queue", "--label", "queued"], { ...extra, ...wt });
    await until(() => queued.err.includes("All 1 queue leases are taken; waiting"));
    const w = cli(["wait", "queue", "--worktree", "wt-a", "--timeout", "1"], {
      ...extra,
      ...GIVE_UP("queue"),
    });
    expect(w.status).toBe(75);
    expect(w.err).toMatch(/wt-a: queued \(waiting for a lease\)/);

    first.child.stdin.end();
    await until(() => holdLine(queued), 8000);
    const waiting = join(env[ROOT_VAR], "queue", ".waiting");
    expect(existsSync(join(waiting, String(queued.child.pid)))).toBe(false);
    queued.child.stdin.end();
    await Promise.all([first.exit, queued.exit]);

    const blocker = await hold("queue", "blocker", { ...extra, lease_worktree: "wt-other" });
    const doomed = start(["hold", "queue", "--label", "doomed"], { ...extra, ...wt });
    await until(() => doomed.err.includes("waiting"));
    doomed.child.kill("SIGKILL");
    await doomed.exit;
    expect(cli(["wait", "queue", "--worktree", "wt-a", "--timeout", "1"], extra).status).toBe(0);
    blocker.child.stdin.end();
    await blocker.exit;
  });

  it("is in risa wait --help, defaulting to the check kind", () => {
    const help = waitHelp();
    expect(help).toMatch(/^ {4}wait \[check\|browser\|<kind>\] \[--timeout <s>\]/m);
    expect(help).toContain("never `pgrep -f`");
  });

  const holdIn = async (worktree, label, extra) => {
    const p = start(["hold", "browser", "--worktree", worktree, "--label", label], extra);
    await until(
      () => holdLine(p),
      10_000,
      () => p.err,
    );
    return { ...p, n: Number(holdLine(p)[1]) };
  };

  it("counts a live joiner of a killed holder as the worktree's in wait", async () => {
    const h = start(["hold", "joinwait", "--worktree", "wt-kill", "--label", "suite"]);
    await until(() => holdLine(h));
    const j = start(["hold", "joinwait", "--worktree", "wt-kill", "--label", "retry"]);
    await until(() => holdLine(j));
    h.child.kill("SIGKILL");
    await h.exit;
    expect(cli(["wait", "joinwait", "--worktree", "wt-kill", "--timeout", "1"]).status).toBe(75);
    j.child.stdin.end();
    await j.exit;
  });

  it("reads the results since a killed holder's lease was taken while a joiner runs on", async () => {
    const log = join(root, "join-run-log.jsonl");
    const extra = { RISA_BROWSER_LEASES: join(root, "join-from"), RISA_RUN_LOG: log };
    const event = (check, result) =>
      JSON.stringify({ time: "2026-11-28T10:00:00Z", kind: "browser", check, result, worktree: "wt-from" }) +
      "\n";
    writeFileSync(log, event("before", "fail"));
    const a = await holdIn("wt-from", "suite", extra);
    appendFileSync(log, event("signup", "fail"));
    const b = await holdIn("wt-from", "retry", extra);
    a.child.kill("SIGKILL");
    await a.exit;
    appendFileSync(log, event("login", "pass"));
    const w = start(["wait", "browser", "--worktree", "wt-from", "--timeout", "30"], extra);
    await until(
      () => w.out.includes("for wt-from's browser:"),
      10_000,
      () => w.out + w.err,
    );
    b.child.stdin.end();
    await b.exit;
    expect(await w.exit).toBe(1);
    expect(w.out).toContain("  signup: fail\n");
    expect(w.out).not.toContain('"check":"before"');
  });

  // A wait on a kind of the test's own, whose owner's commands are MODULE, with this process queued for it.
  const ovenWait = (/** @type {string} */ name, /** @type {string} */ module) => {
    const here = join(root, name);
    const queued = join(here, "leases", "oven", ".waiting", String(process.pid));
    mkdirSync(queued, { recursive: true });
    writeFileSync(join(queued, "name"), `kind=oven\nworktree=wt-a\ncheck=bake\npid=${process.pid}\n`);
    writeFileSync(join(here, "own.mjs"), module);
    const kinds = join(here, "kinds.json");
    writeFileSync(kinds, JSON.stringify({ oven: { mark: ["own.mjs", "mark"], results: ["own.mjs", "results"] } })); // prettier-ignore
    const args = ["wait", "oven", "--worktree", "wt-a", "--timeout", "1", "--root", join(here, "leases")];
    return runGroup(process.execPath, [LEASE_TS, ...args, "--kinds", kinds], {
      env: { ...env, QUEUED: queued },
      encoding: "utf8",
    });
  };

  it("asks where the results end before it looks for the run, so none recorded in between is missed", () => {
    // The queued run ends just as the mark is given: the look that follows finds it gone.
    const r = ovenWait(
      "mark-first",
      `import { rmSync } from "node:fs";
if (process.argv[2] === "mark") rmSync(process.env.QUEUED, { recursive: true });
console.log(process.argv[2] === "mark" ? 5 : "its result " + process.argv.at(-1));`,
    );
    expect(r.stdout).toMatch(/^wt-a .*\boven\b.*\nits result --last\n$/);
    expect(r.status, r.stderr).toBe(0);
  });

  it("fails, never passing off an older result, when the owner's mark can't be read", () => {
    const r = ovenWait("mark-broken", 'process.exit(process.argv[2] === "mark" ? 9 : 0);');
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("own.mjs mark gave no mark (exit 9)");
    expect(r.stdout).toBe("");
  });

  it("says the owner's results command failed, never that the run did", () => {
    const ended = `import { rmSync } from "node:fs";
if (process.argv[2] === "mark") { rmSync(process.env.QUEUED, { recursive: true }); console.log(5); }
else `;
    for (const [name, broken, exit] of [
      ["results-broken", "process.exit(9);", 9],
      ["results-thrown", 'throw new Error("no log");', 1],
    ]) {
      const r = ovenWait(String(name), ended + broken);
      expect(r.status).toBe(1);
      expect(r.stderr).toContain(`its owner's command, own.mjs results, failed (exit ${exit})`);
    }
  });
});
