// ship.ts: the pure next-phase decision and report text, and `prd ship`: runShip in this process
// (`ship`), or the command itself (`shipCli`) for its arguments, a kill and one whole run, on a throwaway repo whose config's ship hooks are a stub script (it
// prints facts and records its calls). RISA_SHIPS_DIR, RISA_ASKS_DIR and HOME are
// temp folders and there's no machine config: nothing tags, pushes or touches the
// real .loops or ~/.risa.
import { execFileSync, spawn, spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { FIXTURE_CONFIG } from "../test-support/config-fixture.mjs";
import { loadConfig } from "../config/config.ts";
import { groupAlive } from "../shared/run-group.ts";
import { runShip } from "./ship.ts";
import { nextPhases, PHASES, takeLock } from "./ship-record.ts";
import { runPhase } from "./ship-phases.ts";
import { reportText } from "./ship-report.ts";
import { scaledWait } from "../test-support/test-limits.mjs";
import { runGroup, tempDir } from "../test-support/test-temp.mjs";

const HERE = new URL(".", import.meta.url).pathname;
const AT = "2026-11-28T10:00:00.000Z";
const phase = (name, extra = {}) => ({ name, ok: true, at: AT, facts: [], tail: [], ...extra });

describe("nextPhases", () => {
  const failedAtSmoke = {
    version: "1.2.3",
    startedAt: AT,
    phases: [phase("check"), phase("ship"), phase("smoke", { ok: false, tail: ["boom"] })],
    doneAt: null,
  };
  const finished = {
    version: "1.2.3",
    startedAt: AT,
    phases: ["check", "ship", "smoke", "notify", "record"].map((n) => phase(n)),
    doneAt: AT,
  };

  it("runs every phase, in order, with no record", () => {
    expect(PHASES.map((p) => [p.name, p.hook])).toEqual([
      ["check", "shipCheck"],
      ["ship", "ship"],
      ["smoke", "shipSmoke"],
      ["notify", "shipNotify"],
      ["record", null],
    ]);
    expect(nextPhases(null)).toEqual({ kept: [], run: ["check", "ship", "smoke", "notify", "record"] });
  });

  it("resumes a failed record at the phase that failed", () => {
    expect(nextPhases(failedAtSmoke)).toEqual({
      kept: failedAtSmoke.phases.slice(0, 2),
      run: ["smoke", "notify", "record"],
    });
  });

  it("--from drops that phase's result and every later one", () => {
    expect(nextPhases(failedAtSmoke, { from: "ship" })).toEqual({
      kept: failedAtSmoke.phases.slice(0, 1),
      run: ["ship", "smoke", "notify", "record"],
    });
  });

  it("refuses a finished record, and --from notify runs notify again", () => {
    expect(nextPhases(finished)).toEqual({ refused: expect.stringMatching(/1\.2\.3 is shipped/) });
    expect(nextPhases(finished, { from: "notify" })).toEqual({
      kept: finished.phases.slice(0, 3),
      run: ["notify", "record"],
    });
  });

  it("refuses an unknown phase, and a --from past a phase that hasn't passed", () => {
    expect(nextPhases(null, { from: "deploy" })).toEqual({
      refused: expect.stringMatching(/no phase deploy/),
    });
    expect(nextPhases(failedAtSmoke, { from: "notify" })).toEqual({
      refused: "--from notify: smoke hasn't passed yet",
    });
  });
});

describe("reportText", () => {
  const project = { name: "fixture", cmd: "risa" };
  it("names each phase, the hooks' facts and a skipped phase for a finished ship", () => {
    const text = reportText(
      {
        version: "1.2.3",
        startedAt: AT,
        phases: [
          phase("check", { facts: ["tip=abc"] }),
          phase("ship", { facts: ["tag=v1.2.3", "commit=def"] }),
          phase("smoke", { skipped: true }),
          phase("notify", { facts: ["notified=a (0.1.0)", "notified=b (0.2.0)"] }),
        ],
        doneAt: AT,
      },
      project,
    );
    expect(text).toBe(
      [
        "fixture 1.2.3 shipped.",
        "- check: ok: tip=abc",
        "- ship: ok: tag=v1.2.3, commit=def",
        "- smoke: skipped (no hooks.shipSmoke)",
        "- notify: ok: notified=a (0.1.0), notified=b (0.2.0)",
        "Skipped: smoke.",
      ].join("\n"),
    );
  });

  it("ends a finished ship's report with the hooks' step= facts, off their phase's line (RISA-1316)", () => {
    const text = reportText(
      {
        version: "1.2.3",
        startedAt: AT,
        phases: [
          phase("check", { facts: ["tip=abc"] }),
          phase("notify", {
            facts: ["notified=a (0.1.0)", "step=pinned below v1.2.3: a (v0.1.0)", "step=link it"],
          }),
        ],
        doneAt: AT,
      },
      project,
    );
    expect(text.split("\n")).toEqual([
      "fixture 1.2.3 shipped.",
      "- check: ok: tip=abc",
      "- notify: ok: notified=a (0.1.0)",
      "pinned below v1.2.3: a (v0.1.0)",
      "link it",
    ]);
  });

  it("names the failed phase, its tail and the resume command for a failed ship", () => {
    const text = reportText(
      {
        version: "1.2.3",
        startedAt: AT,
        phases: [
          phase("check", { facts: ["tip=abc"] }),
          phase("ship", { ok: false, tail: ["push refused", "exit 1"] }),
        ],
        doneAt: null,
      },
      project,
    );
    expect(text).toBe(
      [
        "fixture 1.2.3: the ship stopped at ship.",
        "- check: ok: tip=abc",
        "- ship: failed",
        "ship's last lines:",
        "  push refused",
        "  exit 1",
        "Resume: risa ship 1.2.3",
      ].join("\n"),
    );
  });
});

describe("prd ship", () => {
  let root, repo, stub;
  let ships, asks, log, atLog, records;

  /** Writes the repo's config with these ship hooks (stub phases), unset ones left out. */
  const configure = (/** @type {string[]} */ hooks = ["shipCheck", "ship", "shipSmoke", "shipNotify"]) => {
    const raw = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));
    raw.hooks = Object.fromEntries(hooks.map((h) => [h, `bash ${stub} ${h}`]));
    writeFileSync(join(repo, "risa.json"), JSON.stringify(raw, null, 2));
  };
  const env = (/** @type {Record<string, string>} */ extra = {}) => ({
    ...process.env,
    RISA_CONFIG: join(repo, "risa.json"),
    RISA_CONFIG_FOUND: "",
    RISA_MACHINE_CONFIG: join(root, "no-machine.json"),
    RISA_SHIPS_DIR: ships,
    RISA_ASKS_DIR: asks,
    HOME: join(root, "home"),
    STUB_LOG: log,
    STUB_FAIL: "",
    STUB_PEEK: "",
    STUB_SLEEP: "",
    STUB_STEP: "",
    STUB_TIP: "",
    RISA_SHIP_AT: "",
    STUB_AT_LOG: atLog,
    STUB_PEEK_OUT: join(root, "peek.json"),
    RISA_SESSION_NAME: "",
    RISA_SESSION: "",
    RISA_SESSIONS_DIR: records,
    ...extra,
  });
  const shipCli = (
    /** @type {string[]} */ args,
    /** @type {Record<string, string>} */ extra = {},
    cwd = repo,
  ) =>
    spawnSync(process.execPath, [join(HERE, "../commands/cli.ts"), "ship", ...args], {
      cwd,
      encoding: "utf8",
      env: env(extra),
    });
  /**
   * The same in this process, under that environment and in that folder: ship-front.ts's call of runShip,
   * its status and what it printed. ARGS: a version, then options with a value, or --dry-run.
   */
  const ship = async (
    /** @type {string[]} */ [version, ...args],
    /** @type {Record<string, string>} */ extra = {},
    cwd = repo,
  ) => {
    const given = (/** @type {string} */ flag) =>
      args.includes(flag) ? args[args.indexOf(flag) + 1] : undefined;
    const forId = given("--for");
    const [was, wasIn, want] = [{ ...process.env }, process.cwd(), env(extra)];
    const swap = (/** @type {NodeJS.ProcessEnv} */ from, /** @type {NodeJS.ProcessEnv} */ to) => {
      for (const k of Object.keys(from)) if (to[k] === undefined) delete process.env[k];
      for (const [k, v] of Object.entries(to)) if (v !== undefined && from[k] !== v) process.env[k] = v;
    };
    const r = { status: 0, stdout: "", stderr: "" };
    const heard = (/** @type {"stdout" | "stderr"} */ to) =>
      vi.spyOn(process[to], "write").mockImplementation((text) => {
        r[to] += text;
        return true;
      });
    const spies = [heard("stdout"), heard("stderr")];
    swap(was, want);
    process.chdir(cwd);
    try {
      r.status = await runShip(version, {
        dryRun: args.includes("--dry-run"),
        from: given("--from"),
        at: given("--at"),
        by: given("--by") ?? "user",
        ...(forId ? { for: forId } : {}),
        handed: {
          asker: "dispatch",
          urgentTopic: "fixes-urgent",
          cli: fileURLToPath(new URL("../commands/cli.ts", import.meta.url)),
          send: () => {
            throw new Error("no ship here has a project to tell");
          },
        },
      });
    } finally {
      process.chdir(wasIn);
      swap(want, was);
      for (const spy of spies) spy.mockRestore();
    }
    return r;
  };
  /** A machine config listing DIR alone, so the command and the dev-sync it runs take DIR as the repo, never this checkout. */
  const listing = (/** @type {string} */ dir) => {
    const file = join(mkdtempSync(join(root, "machine-")), "machine.json");
    writeFileSync(file, JSON.stringify({ repos: [{ path: dir }] }));
    return { RISA_MACHINE_CONFIG: file, RISA_MAIN: dir };
  };
  const calls = () => (existsSync(log) ? readFileSync(log, "utf8").split("\n").filter(Boolean) : []);
  const reports = () =>
    existsSync(asks)
      ? readdirSync(asks)
          .filter((f) => /^a\d+\.json$/.test(f))
          .map((f) => JSON.parse(readFileSync(join(asks, f), "utf8")))
      : [];
  const record = (v) => JSON.parse(readFileSync(join(ships, `${v}.json`), "utf8"));
  const git = (/** @type {string} */ cwd, /** @type {string[]} */ ...a) =>
    execFileSync("git", ["-C", cwd, ...a], { encoding: "utf8", stdio: "pipe" }).trim();

  beforeAll(() => {
    root = realpathSync(tempDir("ship-test-"));
    repo = join(root, "repo");
    mkdirSync(repo);
    mkdirSync(join(root, "home"));
    git(repo, "init", "-q");
    stub = join(root, "stub.sh");
    // The stub: records "<hook> <arg> <RISA_SHIP_VERSION>" (and "<hook> <RISA_SHIP_AT>"
    // apart), prints a fact (shipCheck a tip= as asked), fails as asked.
    writeFileSync(
      stub,
      [
        "hook=$1; shift",
        'echo "$hook ${RISA_SHIP_AT:-none}" >> "$STUB_AT_LOG"',
        'echo "ran $hook"',
        'echo "fact_$hook=$1"',
        // After its words: a case that kills the runner once it sees the call would break the pipe they go to (RISA-4823).
        'echo "$hook $1 $RISA_SHIP_VERSION" >> "$STUB_LOG"',
        'if [[ $STUB_PEEK == "$hook" ]]; then cp "$RISA_SHIPS_DIR/$1.json" "$STUB_PEEK_OUT"; fi',
        'if [[ $STUB_FAIL == "$hook" ]]; then echo "$hook broke" >&2; exit 4; fi',
        'if [[ $STUB_SLEEP == "$hook" ]]; then sleep 600; fi',
        'if [[ -n $STUB_STEP && $hook == shipNotify ]]; then echo "step=$STUB_STEP"; fi',
        'if [[ -n $STUB_TIP && $hook == shipCheck ]]; then echo "tip=$STUB_TIP"; fi',
        "",
      ].join("\n"),
    );
  });
  afterAll(() => rmSync(root, { recursive: true, force: true }));
  beforeEach(() => {
    ships = mkdtempSync(join(root, "ships-"));
    asks = mkdtempSync(join(root, "asks-"));
    records = mkdtempSync(join(root, "sessions-"));
    log = join(mkdtempSync(join(root, "log-")), "calls");
    atLog = join(dirname(log), "at");
    configure();
  });

  it("a config with the four ship hooks loads", () => {
    const { config } = loadConfig({ path: join(repo, "risa.json") });
    expect(Object.keys(config.hooks)).toEqual(["shipCheck", "ship", "shipSmoke", "shipNotify"]);
  });

  it("runs the four hooks in order with the version, exits 0 and files one report", () => {
    const r = shipCli(["1.2.3"]);
    expect(r.status, r.stderr).toBe(0);
    expect(calls()).toEqual([
      "shipCheck 1.2.3 1.2.3",
      "ship 1.2.3 1.2.3",
      "shipSmoke 1.2.3 1.2.3",
      "shipNotify 1.2.3 1.2.3",
    ]);
    expect(r.stdout).toMatch(
      /ship 1\.2\.3: check \(hooks\.shipCheck\)\nran shipCheck\nfact_shipCheck=1\.2\.3\n/,
    );
    const filed = reports();
    expect(filed).toHaveLength(1);
    expect(filed[0]).toMatchObject({ kind: "report", topic: "ship" });
    expect(filed[0].text).toContain("fixture 1.2.3 shipped.");
    expect(filed[0].text).toContain("- ship: ok: fact_ship=1.2.3");
    expect(record("1.2.3").doneAt).toBeTruthy();
    expect(existsSync(join(ships, ".lock"))).toBe(false);
  });

  it("prints a hook's line while the hook still runs, once (RISA-5410)", async () => {
    const go = join(ships, "go");
    const script = join(ships, "slow.sh");
    // It ends well only when its first line was printed, which writes GO.
    writeFileSync(
      script,
      `echo "fact=waiting"; for _ in {1..200}; do [[ -e "${go}" ]] && { printf over; exit 0; }; sleep 0.05; done; exit 1\n`,
    );
    const config = { hooks: { shipSmoke: `bash ${script}` } };
    const raw = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));
    writeFileSync(join(repo, "risa.json"), JSON.stringify({ ...raw, ...config }));
    vi.stubEnv("RISA_CONFIG", join(repo, "risa.json"));
    let printed = "";
    const spy = vi.spyOn(process.stdout, "write").mockImplementation((text) => {
      printed += text;
      if (printed.includes("fact=waiting")) writeFileSync(go, "");
      return true;
    });
    try {
      const r = await runPhase({ name: "smoke", hook: "shipSmoke" }, "1.2.3", config, ships);
      expect(r).toMatchObject({ ok: true, facts: ["fact=waiting"] });
    } finally {
      spy.mockRestore();
      vi.unstubAllEnvs();
    }
    expect(printed.split("fact=waiting")).toHaveLength(2);
    expect(printed.endsWith("over\n")).toBe(true);
  });

  it("ends its output and its report with a hook's step= line (RISA-1316)", async () => {
    const r = await ship(["1.2.3"], { STUB_STEP: "link v1.2.3" });
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout.trimEnd().split("\n").at(-1)).toBe("link v1.2.3");
    const [filed] = reports();
    expect(filed.text.split("\n").at(-1)).toBe("link v1.2.3");
    expect(filed.text).toContain("- notify: ok: fact_shipNotify=1.2.3\n");
  });

  it("prints skipped for a missing shipSmoke and names it in the report", async () => {
    configure(["shipCheck", "ship", "shipNotify"]);
    const r = await ship(["1.2.3"]);
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toMatch(/^smoke: skipped$/m);
    expect(calls()).toEqual(["shipCheck 1.2.3 1.2.3", "ship 1.2.3 1.2.3", "shipNotify 1.2.3 1.2.3"]);
    expect(reports()[0].text).toContain("- smoke: skipped (no hooks.shipSmoke)");
  });

  it("says which ship record it couldn't read and still reads the others", async () => {
    writeFileSync(join(ships, "1.0.0.json"), "{");
    writeFileSync(join(ships, "1.2.2.json"), JSON.stringify({ version: "1.2.2", doneAt: AT, phases: [] }));
    const r = await ship(["1.2.4", "--by", "coordinator", "--for", "RISA-1"]);
    expect(r.status).toBe(2);
    expect(r.stderr).toContain("ship: ship record 1.0.0.json unread");
    // 1.2.2's record still counts as the last ship.
    expect(r.stderr).toContain("isn't the next patch of 1.2.2");
  });

  it("exits 2 before any hook with no hooks.ship, or a bad version", async () => {
    configure(["shipCheck", "shipSmoke", "shipNotify"]);
    const none = await ship(["1.2.3"]);
    expect(none.status).toBe(2);
    expect(none.stderr).toContain("no hooks.ship");
    configure();
    const bad = await ship(["v1.2"]);
    expect(bad.status).toBe(2);
    expect(bad.stderr).toContain("isn't a version");
    expect(shipCli([]).status).toBe(2);
    expect(calls()).toEqual([]);
    expect(reports()).toEqual([]);
  });

  it("a failing shipSmoke exits 1 with a failure report, and a re-run calls only smoke and notify", async () => {
    const r = shipCli(["1.2.3"], { STUB_FAIL: "shipSmoke" });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("shipSmoke broke");
    const [report] = reports();
    expect(report.text).toContain("the ship stopped at smoke");
    expect(report.text).toContain("  shipSmoke broke");
    expect(report.text).toContain("Resume: pnpm prd ship 1.2.3");
    expect(record("1.2.3").doneAt).toBeNull();
    writeFileSync(log, "");
    const again = await ship(["1.2.3"]);
    expect(again.status, again.stderr).toBe(0);
    expect(calls()).toEqual(["shipSmoke 1.2.3 1.2.3", "shipNotify 1.2.3 1.2.3"]);
    expect(reports()).toHaveLength(2);
  });

  it("refuses a finished version with 2, and --from notify notifies again", async () => {
    expect((await ship(["1.2.3"])).status).toBe(0);
    writeFileSync(log, "");
    const r = await ship(["1.2.3"]);
    expect(r.status).toBe(2);
    expect(r.stderr).toContain("1.2.3 is shipped");
    expect(calls()).toEqual([]);
    const n = await ship(["1.2.3", "--from", "notify"]);
    expect(n.status, n.stderr).toBe(0);
    expect(calls()).toEqual(["shipNotify 1.2.3 1.2.3"]);
  });

  it("gives every hook after check RISA_SHIP_AT, check's tip= fact, a resumed record's too (RISA-1453)", async () => {
    const tip = "0123456789abcdef0123456789abcdef01234567";
    const ats = () => readFileSync(atLog, "utf8").split("\n").filter(Boolean);
    const r = await ship(["1.2.3"], { STUB_TIP: tip, STUB_FAIL: "shipSmoke" });
    expect(r.status).toBe(1);
    expect(ats()).toEqual(["shipCheck none", `ship ${tip}`, `shipSmoke ${tip}`]);
    writeFileSync(atLog, "");
    const again = await ship(["1.2.3"]);
    expect(again.status, again.stderr).toBe(0);
    expect(ats()).toEqual([`shipSmoke ${tip}`, `shipNotify ${tip}`]);
  });

  it("--at <sha> sets RISA_SHIP_AT for every hook, check's too (RISA-1453)", () => {
    const r = shipCli(["1.2.3", "--at", "abc1234"], { STUB_TIP: "fedcba9876" });
    expect(r.status, r.stderr).toBe(0);
    expect(readFileSync(atLog, "utf8").split("\n").filter(Boolean)).toEqual([
      "shipCheck abc1234",
      "ship abc1234",
      "shipSmoke abc1234",
      "shipNotify abc1234",
    ]);
    const bad = shipCli(["1.2.4", "--at"]);
    expect(bad.status).toBe(2);
    expect(bad.stderr).toContain("--at needs a sha");
  });

  describe("a pinned coordinator ship checks its range up to the pin, not HEAD (RISA-1877)", () => {
    /** A repo tagged v1.0.0, then a commit per subject: its folder and each commit's sha. */
    const pinRepo = (/** @type {string[]} */ subjects) => {
      const dir = mkdtempSync(join(root, "pin-"));
      const g = (/** @type {string[]} */ ...a) => git(dir, ...a);
      g("init", "-q");
      const item = "\n### B-1 · bug · x\n\n- status: landed\n- prd: fixes-urgent\n- owner:\n- commit:\n";
      mkdirSync(join(dir, "plans"));
      writeFileSync(join(dir, "plans", "backlog.md"), `# Backlog\n\n## Items\n${item}`);
      // The machine config lists the repo, so the command reads its backlog, not the tool's.
      writeFileSync(join(dir, "risa.json"), readFileSync(join(repo, "risa.json")));
      writeFileSync(join(dir, "machine.json"), JSON.stringify({ repos: [{ path: dir }] }));
      const commit = (/** @type {string} */ s) => {
        g("-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "--allow-empty", "-m", s);
        return g("rev-parse", "HEAD");
      };
      commit("chore: start");
      g("tag", "v1.0.0");
      return { dir, shas: subjects.map(commit) };
    };
    // The command itself: the backlog it reads is the one of the project its process starts in.
    const coord = (/** @type {string} */ dir, /** @type {string[]} */ more = []) =>
      shipCli(
        ["1.0.1", "--by", "coordinator", "--for", "B-1", ...more],
        { RISA_CONFIG: join(dir, "risa.json"), RISA_MACHINE_CONFIG: join(dir, "machine.json") },
        dir,
      );

    it("refuses an item whose fix lands after the pin, and passes at HEAD", () => {
      const { dir, shas } = pinRepo(["chore: plain", "fix: x (B-1)"]);
      const before = coord(dir, ["--at", shas[0]]);
      expect(before.status).toBe(2);
      expect(before.stderr).toContain("isn't among the commits since v1.0.0");
      expect(calls()).toEqual([]);
      const head = coord(dir, ["--at", shas[1]]);
      expect(head.status, head.stderr).toBe(0);
    });

    it("refuses a breaking commit at or before the pin, not one after it", () => {
      const { dir, shas } = pinRepo(["fix: x (B-1)", "feat!: y"]);
      const at = coord(dir, ["--at", shas[1]]);
      expect(at.status).toBe(2);
      expect(at.stderr).toContain("is breaking");
      const before = coord(dir, ["--at", shas[0]]);
      expect(before.status, before.stderr).toBe(0);
    });

    it("a resume without --at checks up to its record's check tip=", () => {
      const { dir, shas } = pinRepo(["chore: plain", "fix: x (B-1)"]);
      const resumable = (/** @type {string} */ tip) =>
        writeFileSync(
          join(ships, "1.0.1.json"),
          JSON.stringify({
            version: "1.0.1",
            startedAt: AT,
            phases: [phase("check", { facts: [`tip=${tip}`] }), phase("ship", { ok: false })],
            doneAt: null,
          }),
        );
      resumable(shas[0]);
      const pinned = coord(dir);
      expect(pinned.status).toBe(2);
      expect(pinned.stderr).toContain("isn't among the commits since v1.0.0");
      resumable(shas[1]);
      const tip = coord(dir);
      expect(tip.status, tip.stderr).toBe(0);
      expect(calls()[0]).toBe("ship 1.0.1 1.0.1");
    });

    it("refuses an --at git can't resolve, naming it, before the lock", () => {
      const { dir } = pinRepo(["fix: x (B-1)"]);
      const bad = "0badc0ffee0badc0ffee0badc0ffee0badc0ffee";
      const r = coord(dir, ["--at", bad]);
      expect(r.status).toBe(2);
      expect(r.stderr).toContain(bad);
      expect(existsSync(join(ships, ".lock"))).toBe(false);
      expect(readdirSync(ships)).toEqual([]);
      expect(calls()).toEqual([]);
    });
  });

  it("--dry-run runs only shipCheck, writing no record and filing no report", async () => {
    const r = shipCli(["1.2.3", "--dry-run"]);
    expect(r.status, r.stderr).toBe(0);
    expect(calls()).toEqual(["shipCheck 1.2.3 1.2.3"]);
    expect(readdirSync(ships)).toEqual([]);
    expect(reports()).toEqual([]);
    expect((await ship(["1.2.3", "--dry-run"], { STUB_FAIL: "shipCheck" })).status).toBe(1);
    expect(reports()).toEqual([]);
  });

  it("refuses with 2 while another ship holds the lock, for any version, and takes over a dead one's", async () => {
    const live = spawn("sleep", ["30"]);
    try {
      writeFileSync(join(ships, ".lock"), `${live.pid} 1.2.3\n`);
      for (const v of ["1.2.3", "1.2.4"]) {
        const r = await ship([v]);
        expect(r.status).toBe(2);
        expect(r.stderr).toContain(`a ship of 1.2.3 is running (pid ${live.pid})`);
      }
      expect(calls()).toEqual([]);
    } finally {
      live.kill();
    }
    const dead = spawnSync("bash", ["-c", "echo $$"], { encoding: "utf8" }).stdout.trim();
    writeFileSync(join(ships, ".lock"), `${dead} 1.2.3\n`);
    const r = await ship(["1.2.4"]);
    expect(r.status, r.stderr).toBe(0);
    expect(calls()).toHaveLength(4);
    expect(existsSync(join(ships, ".lock"))).toBe(false);
  });

  it("refuses a backlog session's ship before the lock while a coordinator is live (RISA-1779)", async () => {
    // A live coordinator: this test's own process, started when it did (liveness.ts isLive).
    const live = JSON.stringify({
      kind: "coordinator",
      pid: process.pid,
      started: new Date(Date.now() - process.uptime() * 1000).toISOString(),
    });
    try {
      writeFileSync(join(records, "coordinator.json"), live);
      for (const name of ["backlog", "backlog-20261202-174140-10db"]) {
        const r = await ship(["1.2.3"], { RISA_SESSION_NAME: name });
        expect(r.status).toBe(2);
        expect(r.stderr).toMatch(/a coordinator is live and ships/);
        expect(existsSync(join(ships, ".lock"))).toBe(false);
      }
      expect(shipCli(["1.2.3"], { RISA_SESSION: "backlog" }).status).toBe(2);
      expect(calls()).toEqual([]);
      // A dry run is never refused.
      expect((await ship(["1.2.3", "--dry-run"], { RISA_SESSION_NAME: "backlog" })).status).toBe(0);
      expect(calls()).toEqual(["shipCheck 1.2.3 1.2.3"]);
      // The user's shell (no session variable) ships with a coordinator live.
      const user = await ship(["1.2.4"]);
      expect(user.status, user.stderr).toBe(0);
      expect(calls()).toHaveLength(5);
      // No coordinator: the backlog session ships as before.
      rmSync(join(records, "coordinator.json"));
      const own = await ship(["1.2.5"], { RISA_SESSION_NAME: "backlog" });
      expect(own.status, own.stderr).toBe(0);
      expect(calls()).toHaveLength(9);
    } finally {
      rmSync(join(records, "coordinator.json"), { force: true });
    }
  });

  it("an unreadable records folder doesn't refuse a backlog session's ship (RISA-1779)", async () => {
    writeFileSync(
      join(records, "coordinator.json"),
      JSON.stringify({ kind: "coordinator", pid: process.pid, started: new Date().toISOString() }),
    );
    chmodSync(records, 0o000);
    try {
      const r = await ship(["1.2.3"], { RISA_SESSION_NAME: "backlog" });
      expect(r.status, r.stderr).toBe(0);
      expect(calls()).toHaveLength(4);
    } finally {
      chmodSync(records, 0o755);
    }
  });

  const alive = (/** @type {number} */ pid) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };
  const until = async (/** @type {() => any} */ fn, ms = 10_000) => {
    for (const end = Date.now() + ms; Date.now() < end; await delay(20)) {
      const v = fn();
      if (v) return v;
    }
    throw new Error("timed out waiting");
  };

  for (const signal of /** @type {const} */ (["SIGTERM", "SIGKILL"]))
    it(
      `a runner killed with ${signal} mid-hook leaves a lock refused until the hook is gone`,
      async () => {
        // Its own group, so the test can end every process it started.
        const first = spawn(process.execPath, [join(HERE, "../commands/cli.ts"), "ship", "1.2.3"], {
          cwd: repo,
          env: env({ STUB_SLEEP: "ship" }),
          stdio: "ignore",
          detached: true,
        });
        const pgid = /** @type {number} */ (first.pid);
        try {
          const lockFile = join(ships, ".lock");
          // The ship hook (it sleeps) has started: the lock names it, not shipCheck's.
          await until(() => calls().includes("ship 1.2.3 1.2.3"));
          const m = await until(() => {
            const text = existsSync(lockFile) ? readFileSync(lockFile, "utf8") : "";
            return /^(\d+) 1\.2\.3 hook=(\d+)\n$/.exec(text);
          });
          const [runner, hook] = [Number(m[1]), Number(m[2])];
          process.kill(runner, signal);
          await until(() => !alive(runner));
          expect(alive(hook)).toBe(true);
          for (const v of ["1.2.3", "1.2.4"]) {
            const r = await ship([v]);
            expect(r.status).toBe(2);
            expect(r.stderr).toContain(`a hook of the ship of 1.2.3 is still running (pid ${hook};`);
          }
          expect(calls()).toEqual(["shipCheck 1.2.3 1.2.3", "ship 1.2.3 1.2.3"]);
          process.kill(-pgid, "SIGKILL");
          await until(() => !groupAlive(pgid));
          const r = await ship(["1.2.3"]);
          expect(r.status, r.stderr).toBe(0);
          expect(calls().slice(2)).toEqual([
            "ship 1.2.3 1.2.3",
            "shipSmoke 1.2.3 1.2.3",
            "shipNotify 1.2.3 1.2.3",
          ]);
          expect(existsSync(lockFile)).toBe(false);
        } finally {
          if (groupAlive(pgid)) process.kill(-pgid, "SIGKILL");
        }
      },
      scaledWait(30_000),
    );

  it("names the hook in the lock while it runs and clears it after", async () => {
    const peek = join(root, "peek-lock");
    writeFileSync(
      join(root, "peek-lock.sh"),
      `cp "$RISA_SHIPS_DIR/.lock" ${JSON.stringify(peek)}; echo "$PPID $$" >> ${JSON.stringify(peek)}\n`,
    );
    const raw = JSON.parse(readFileSync(join(repo, "risa.json"), "utf8"));
    raw.hooks.shipSmoke = `bash ${join(root, "peek-lock.sh")}`;
    writeFileSync(join(repo, "risa.json"), JSON.stringify(raw, null, 2));
    const r = await ship(["1.2.3"]);
    expect(r.status, r.stderr).toBe(0);
    const [lock, pids] = readFileSync(peek, "utf8").split("\n");
    const [, hookPid] = /** @type {RegExpExecArray} */ (/^\d+ 1\.2\.3 hook=(\d+)$/.exec(lock));
    // The lock names the hook's shell: the hook script itself, or its parent.
    expect(pids.split(" ")).toContain(hookPid);
    expect(existsSync(join(ships, ".lock"))).toBe(false);
  });

  it("holds the landing line through every phase, and leaves it when the ship ends or fails (RISA-4851)", () => {
    const file = join(root, "line.json");
    const seen = join(root, "line-seen");
    writeFileSync(
      join(root, "line.sh"),
      `echo "$RISA_SHIP_LINE_ID $(tr -d '\\n' < ${JSON.stringify(file)})" >> ${JSON.stringify(seen)}\n[[ $2 != 1.2.4 ]]\n`,
    );
    const raw = JSON.parse(readFileSync(join(repo, "risa.json"), "utf8"));
    for (const h of Object.keys(raw.hooks)) raw.hooks[h] = `bash ${join(root, "line.sh")} ${h}`;
    writeFileSync(join(repo, "risa.json"), JSON.stringify(raw, null, 2));
    const extra = {
      RISA_LAND_QUEUE_FILE: file,
      RISA_LAND_QUEUE_POLL: "0.05",
      ...listing(repo),
      RISA_LANDING_DIR: join(root, "landing"),
    };
    const left = () => JSON.parse(readFileSync(file, "utf8")).entries;

    const r = shipCli(["1.2.3"], extra);
    expect(r.status, r.stderr).toBe(0);
    const during = readFileSync(seen, "utf8").trim().split("\n");
    expect(during).toHaveLength(4);
    for (const l of during) {
      const [, id, line] = /** @type {RegExpExecArray} */ (/^(\d+) (.*)$/.exec(l));
      const { entries } = JSON.parse(line);
      expect(entries).toMatchObject([{ id: Number(id), branch: "release/v1.2.3", kind: "ship" }]);
      // Begun: no hot landing passes it.
      expect(entries[0].mergingAt).toBeTruthy();
    }
    expect(left()).toEqual([]);

    expect(shipCli(["1.2.4"], extra).status).toBe(1);
    expect(left()).toEqual([]);
  });

  it("brings the main checkout up to origin before the first hook runs from it (RISA-4851)", () => {
    const trunk = loadConfig({ path: join(repo, "risa.json") }).config.branches?.trunk ?? "dev";
    const dir = mkdtempSync(join(root, "behind-"));
    const main = join(dir, "main");
    const origin = join(dir, "origin.git");
    git(dir, "init", "-q", "--bare", "-b", trunk, origin);
    git(dir, "init", "-q", "-b", trunk, main);
    const g = (/** @type {string[]} */ ...a) =>
      git(
        main,
        "-c",
        "user.name=t",
        "-c",
        "user.email=t@example.com",
        "-c",
        "core.hooksPath=/dev/null",
        ...a,
      );
    g("remote", "add", "origin", origin);
    g("commit", "-q", "--allow-empty", "-m", "chore: start");
    writeFileSync(join(main, "landed.txt"), "landed\n");
    g("add", "landed.txt");
    g("commit", "-q", "-m", "feat: landed elsewhere");
    g("push", "-q", "origin", trunk);
    g("reset", "-q", "--hard", "HEAD~1");
    const seen = join(dir, "seen");
    const raw = JSON.parse(readFileSync(join(repo, "risa.json"), "utf8"));
    raw.hooks.shipCheck = `ls ${JSON.stringify(main)} > ${JSON.stringify(seen)}; true`;
    writeFileSync(join(main, "risa.json"), JSON.stringify(raw, null, 2));
    const r = shipCli(
      ["1.2.3"],
      {
        RISA_CONFIG: join(main, "risa.json"),
        RISA_LAND_QUEUE_FILE: join(dir, "line.json"),
        ...listing(main),
        RISA_LANDING_DIR: join(dir, "landing"),
      },
      main,
    );
    expect(r.status, r.stderr).toBe(0);
    expect(readFileSync(seen, "utf8"), r.stderr + r.stdout).toContain("landed.txt");
  });

  it("takes over a dead ship's lock whose hook is gone too", async () => {
    const dead = () => spawnSync("bash", ["-c", "echo $$"], { encoding: "utf8" }).stdout.trim();
    writeFileSync(join(ships, ".lock"), `${dead()} 1.2.3 hook=${dead()}\n`);
    const r = await ship(["1.2.4"]);
    expect(r.status, r.stderr).toBe(0);
    expect(calls()).toHaveLength(4);
    expect(existsSync(join(ships, ".lock"))).toBe(false);
  });

  it("writes the rewound record before the first hook it reruns", async () => {
    const peek = join(root, "peek.json");
    expect((await ship(["1.2.3"], { STUB_FAIL: "shipSmoke" })).status).toBe(1);
    // --from ship on a record failed at smoke: the ship hook sees no ship result there.
    expect((await ship(["1.2.3", "--from", "ship"], { STUB_PEEK: "ship" })).status).toBe(0);
    const during = JSON.parse(readFileSync(peek, "utf8"));
    expect(during.phases.map((p) => p.name)).toEqual(["check"]);
    expect(during.doneAt).toBeNull();
    // --from notify on the finished record: notify sees no notify result and no doneAt.
    expect((await ship(["1.2.3", "--from", "notify"], { STUB_PEEK: "shipNotify" })).status).toBe(0);
    const again = JSON.parse(readFileSync(peek, "utf8"));
    expect(again.phases.map((p) => p.name)).toEqual(["check", "ship", "smoke"]);
    expect(again.doneAt).toBeNull();
    expect(record("1.2.3").doneAt).toBeTruthy();
  });

  it("refuses an empty or unparsable lock instead of taking it over", async () => {
    for (const text of ["", "garbage\n"]) {
      writeFileSync(join(ships, ".lock"), text);
      const r = await ship(["1.2.3"]);
      expect(r.status).toBe(2);
      expect(r.stderr).toContain("names no pid");
      expect(readFileSync(join(ships, ".lock"), "utf8")).toBe(text);
      expect(takeLock(ships, "1.2.3")).toMatchObject({ ok: false });
    }
    expect(calls()).toEqual([]);
  });

  it(
    "gives the lock to one of many racers, its content whole as soon as it exists",
    async () => {
      const shipUrl = new URL("./ship-record.ts", import.meta.url).href;
      // Each racer takes the lock, or reports why not; a holder keeps it a moment.
      const code = `import { takeLock } from ${JSON.stringify(shipUrl)};
      const r = takeLock(process.argv[1], "1.2." + process.pid);
      console.log(JSON.stringify(r));
      if (r.ok) setTimeout(() => {}, 1500);`;
      const racers = Array.from(
        { length: 12 },
        () =>
          new Promise((resolve) => {
            const c = spawn("node", ["--input-type=module", "-e", code, ships], { env: env() });
            let out = "";
            c.stdout.on("data", (d) => (out += d));
            c.on("exit", () => resolve(JSON.parse(out.trim())));
          }),
      );
      const results = await Promise.all(racers);
      expect(results.filter((r) => r.ok)).toHaveLength(1);
      for (const r of results.filter((r) => !r.ok)) expect(r.why).toMatch(/is running \(pid \d+\)/);
    },
    scaledWait(30_000),
  );
});

describe("the command where no config loads", () => {
  const FRONT = join(HERE, "..", "commands", "ship-front.ts");
  /** `ship-front.ts 1.2.3` with RISA_CONFIG at FILE: its exit, its first line and the ships folder's files. */
  const ship = (dir, file) => {
    const ships = join(dir, "ships");
    const r = runGroup(process.execPath, [FRONT, "1.2.3"], {
      cwd: dir,
      encoding: "utf8",
      env: {
        ...process.env,
        HOME: dir,
        RISA_CONFIG: file,
        RISA_SHIPS_DIR: ships,
        RISA_ASKS_DIR: join(dir, "asks"),
      },
    });
    return {
      code: r.status,
      line: r.stderr.split("\n")[0],
      wrote: existsSync(ships) ? readdirSync(ships) : [],
    };
  };

  it("a missing config: one line naming the file, exit 2, no record", () => {
    const dir = realpathSync(tempDir("ship-no-config-"));
    const file = join(dir, "risa.json");
    const r = ship(dir, file);
    expect(r.line).toContain(`ship: ${file}: no project config (risa.json) there`);
    expect(r).toMatchObject({ code: 2, wrote: [] });
  });

  it("a config that isn't JSON: one line naming the file, exit 2, no record", () => {
    const dir = realpathSync(tempDir("ship-bad-config-"));
    const file = join(dir, "risa.json");
    writeFileSync(file, "{ not json");
    const r = ship(dir, file);
    expect(r.line.startsWith(`ship: ${file}: `)).toBe(true);
    expect(r).toMatchObject({ code: 2, wrote: [] });
  });
});
