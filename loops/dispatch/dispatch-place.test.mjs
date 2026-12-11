// The placement (fleet-placement-2, US 5-7): placeTick as unit cases, and the tick in this
// process through the dispatch fixture, with the real home.mjs on a temp bare repo standing
// in for the inbox store: its homes file names another machine (mac-b) as the home, mac-b's
// digest offers gamma, and this machine's (mac-a) record lists the project ready. The
// fixture's main checkout gets an origin of its own (a temp bare repo) holding gamma's plan.
// All projects, machines, accounts, topics and sessions are fictional; nothing touches a real
// store or a real Claude.
import { execFileSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { storeFor } from "../../backlog/inbox-store.mjs";
import { FIXTURE_CONFIG } from "../test-support/config-fixture.mjs";
import {
  T0,
  calls,
  deadRecord,
  env as fixtureEnv,
  root as fixtureRoot,
  loops as fixtureLoops,
  main as fixtureMain,
  openCalls,
  scripts,
  setRows,
  useDispatchRepo,
  worktree,
} from "./dispatch-fixture.mjs";
import {
  CLAIMS_FILE,
  claimIn,
  claimTopic,
  claimsNow,
  dropIn,
  parseClaims,
  renderClaims,
} from "../fleet/fleet-claims.mjs";
import { DIGEST_V } from "../fleet/fleet-digest.mjs";
import { machineFileFor } from "../fleet/fleet-machine.mjs";
import { awayFacts, hereOf, placeTick, queueNow } from "../fleet/fleet-queue.mjs";
import { HOMES_FILE, homeTick } from "../fleet/home.mjs";
import { readinessOf } from "./ready.mjs";
import { tempDir, removeTemp } from "../test-support/test-temp.mjs";

// ---- placeTick -----------------------------------------------------------------

describe("placeTick", () => {
  const entry = (/** @type {string} */ project, /** @type {string} */ topic) => ({
    project,
    topic,
    at: "2026-11-29T10:00:00.000Z",
    needs: [],
    share: 1,
    running: 0,
  });
  const QUEUE = [entry("bakery", "oven-timer"), entry("cellar", "wine-rack")];
  /** Every check passes but a home on CELLAR. */
  const here = (/** @type {any} */ e) => ({
    machine: "mac-a",
    records: {
      "mac-a": { machine: "mac-a", projects: [{ project: e.project, ready: true, why: [] }] },
    },
    home: "mac-home",
    gate: { busy: false },
    laneRoom: { cap: null, running: 0 },
    tags: [],
    published: true,
    dispatcher: { ok: true, why: null },
  });
  const OK = { ok: true, why: null };
  /** Effects that pass, each call recorded; OVER replaces some. */
  const effects = (/** @type {Record<string, any>} */ over = {}) => {
    /** @type {string[]} */
    const log = [];
    const step = (/** @type {string} */ name) => (/** @type {any} */ e) => {
      log.push(`${name} ${e.topic}`);
      return over[name] ? over[name](e) : OK;
    };
    return {
      log,
      claim: (/** @type {any} */ e, /** @type {any} */ o) => {
        log.push(`claim ${e.topic} ${o.at}`);
        return over.claim ? over.claim(e) : { ok: true, holder: "mac-a" };
      },
      onTrunk: step("onTrunk"),
      fastForward: step("fastForward"),
      ready: step("ready"),
      start: step("start"),
      drop: (/** @type {any} */ e) => {
        log.push(`drop ${e.topic}`);
        if (over.drop) over.drop(e);
      },
    };
  };
  const NOW = Date.parse("2026-11-29T12:00:00.000Z");

  it("claims and starts the first runnable entry", () => {
    const fx = effects();
    const r = placeTick({ project: "bakery", queue: QUEUE, here, ...fx, now: NOW });
    expect(r.placed).toBe("oven-timer");
    expect(fx.log).toEqual([
      "claim oven-timer 2026-11-29T12:00:00.000Z",
      "onTrunk oven-timer",
      "fastForward oven-timer",
      "ready oven-timer",
      "start oven-timer",
    ]);
    expect(r.lines).toEqual(["fleet: placed bakery/oven-timer here (claimed from the queue)"]);
  });

  it("skips an entry this machine can't run for the next one", () => {
    const fx = effects();
    const r = placeTick({
      project: "cellar",
      queue: QUEUE,
      here: (e) => ({ ...here(e), home: e.project === "bakery" ? "mac-a" : "mac-home" }),
      ...fx,
      now: NOW,
    });
    expect(r.placed).toBe("wine-rack");
  });

  it("does nothing for another project's entry, or with none runnable", () => {
    const fx = effects();
    expect(placeTick({ project: "cellar", queue: QUEUE, here, ...fx, now: NOW })).toEqual({
      placed: null,
      entry: null,
      lines: [],
    });
    const busy = placeTick({
      project: "bakery",
      queue: QUEUE,
      here: (e) => ({ ...here(e), gate: { busy: true } }),
      ...fx,
      now: NOW,
    });
    expect(busy.placed).toBeNull();
    expect(fx.log).toEqual([]);
  });

  it("does nothing past a refused claim but name the holder", () => {
    const fx = effects({ claim: () => ({ ok: false, holder: "mac-c" }) });
    const r = placeTick({ project: "bakery", queue: QUEUE, here, ...fx, now: NOW });
    expect(r.placed).toBeNull();
    expect(r.lines).toEqual(["fleet: bakery/oven-timer is claimed by mac-c; not placed"]);
    expect(fx.log).toEqual(["claim oven-timer 2026-11-29T12:00:00.000Z"]);
  });

  it("says a claim with no holder couldn't be written, blaming no machine (RISA-1862)", () => {
    const fx = effects({ claim: () => ({ ok: false, holder: null }) });
    const r = placeTick({ project: "bakery", queue: QUEUE, here, ...fx, now: NOW });
    expect(r.placed).toBeNull();
    expect(r.lines).toEqual([
      "fleet: bakery/oven-timer: the claim couldn't be written (hub down?); not placed",
    ]);
    expect(fx.log).toEqual(["claim oven-timer 2026-11-29T12:00:00.000Z"]);
  });

  it("drops the claim at the step that fails, naming it, and runs no later step", () => {
    const cases = [
      ["onTrunk", "the trunk check", "the main checkout isn't on main (on side)"],
      ["onTrunk", "the trunk check", "the main checkout has uncommitted changes"],
      ["fastForward", "the fast-forward", "fatal: Not possible to fast-forward, aborting."],
      ["ready", "the readiness", "its work switch is off"],
      ["start", "the start", "no room"],
    ];
    const order = ["onTrunk", "fastForward", "ready", "start"];
    for (const [name, label, why] of cases) {
      const fx = effects({ [name]: () => ({ ok: false, why }) });
      const r = placeTick({ project: "bakery", queue: QUEUE, here, ...fx, now: NOW });
      expect(r.placed).toBeNull();
      expect(r.lines).toEqual([
        `fleet: placing bakery/oven-timer stopped at ${label} (${why}); its claim dropped`,
      ]);
      const ran = order.slice(0, order.indexOf(name) + 1).map((s) => `${s} oven-timer`);
      expect(fx.log).toEqual(["claim oven-timer 2026-11-29T12:00:00.000Z", ...ran, "drop oven-timer"]);
      // A trunk off the branch or dirty runs no fast-forward.
      if (name === "onTrunk") expect(fx.log.some((l) => l.startsWith("fastForward"))).toBe(false);
    }
  });

  it("a step that throws is its failure, and a drop that throws is named", () => {
    const fx = effects({
      fastForward: () => {
        throw new Error("git died");
      },
      drop: () => {
        throw new Error("store gone");
      },
    });
    const r = placeTick({ project: "bakery", queue: QUEUE, here, ...fx, now: NOW });
    expect(r.lines).toEqual([
      "fleet: placing bakery/oven-timer stopped at the fast-forward (git died); dropping its claim failed (store gone)",
    ]);
  });
});

// ---- the tick away from home ------------------------------------------------------

describe("the placement in the tick away from home", () => {
  useDispatchRepo();

  const ME = "mac-a";
  const HOME = "mac-b";
  const PROJECT = "fixture";
  const TOPIC = "gamma";
  const root = realpathSync(tempDir("dispatch-place-"));
  const remote = join(root, "store.git");
  const origin = join(root, "origin.git");
  const config = { ...JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8")), inbox: { repo: remote } };
  // The store's and the origin's commits need a git identity: the temp HOME hides the user's.
  const IDENTITY = {
    GIT_AUTHOR_NAME: "Fleet Test",
    GIT_AUTHOR_EMAIL: "fleet@example.invalid",
    GIT_COMMITTER_NAME: "Fleet Test",
    GIT_COMMITTER_EMAIL: "fleet@example.invalid",
  };
  const AT = new Date(T0 * 1000 - 60_000).toISOString();
  const plainMachine = join(root, "machine-plain.json");
  const accountsMachine = join(root, "machine-accounts.json");
  /** @type {NodeJS.ProcessEnv} */
  let saved;
  /** @type {string} */
  let cwd;
  /** @type {NodeJS.ProcessEnv} */
  let tickEnv;
  const usageDir = () => join(fixtureLoops, ".usage");
  const git = (/** @type {string} */ dir, /** @type {string[]} */ args) =>
    execFileSync("git", ["-C", dir, ...args], {
      encoding: "utf8",
      env: { ...process.env, ...IDENTITY },
      stdio: "pipe",
    }).trim();

  /** The store's FILE as TEXT, written from a writer clone of its own. */
  const put = (/** @type {string} */ file, /** @type {string} */ text) =>
    storeFor(remote, { env: { ...process.env, ...IDENTITY, RISA_INBOX_STORE: join(root, "writer") } }).write(
      file,
      () => text,
      `edit ${file}`,
      { log: () => {} },
    );
  const json = (/** @type {unknown} */ v) => `${JSON.stringify(v, null, 2)}\n`;
  const HOMES = json({ [PROJECT]: { machine: HOME } });
  /** The store's claims now, read from a fresh clone. */
  const storeClaims = () =>
    parseClaims(
      storeFor(remote, {
        env: { ...process.env, RISA_INBOX_STORE: join(root, `reader-${Math.random()}`) },
      }).read(CLAIMS_FILE),
    ).claims;

  beforeAll(() => {
    execFileSync("git", ["init", "-q", "--bare", "-b", "main", remote]);
    put(HOMES_FILE, HOMES);
    put(
      `${PROJECT}.status.json`,
      json({
        v: DIGEST_V,
        project: PROJECT,
        machine: HOME,
        at: AT,
        lanes: { running: [], cap: null },
        offer: { topic: TOPIC, at: AT, needs: [] },
      }),
    );
    put(
      machineFileFor(ME),
      json({
        v: 1,
        machine: ME,
        at: AT,
        load: { five: 1, cores: 8, busy: false },
        lanes: { cap: null, running: 0 },
        accounts: [],
        tags: [],
        projects: [{ project: PROJECT, ready: true, why: [] }],
      }),
    );
    // The main checkout's origin, its trunk holding gamma's plan; its config beside it (untracked).
    execFileSync("git", ["init", "-q", "--bare", "-b", "dev", origin]);
    mkdirSync(join(fixtureMain, "plans"), { recursive: true });
    writeFileSync(join(fixtureMain, "plans", `${TOPIC}-plan.md`), "# Gamma\n");
    git(fixtureMain, ["add", "plans"]);
    git(fixtureMain, ["commit", "-q", "-m", "docs: gamma's plan"]);
    git(fixtureMain, ["remote", "add", "origin", origin]);
    git(fixtureMain, ["push", "-q", "origin", "dev"]);
    git(fixtureMain, ["fetch", "-q", "origin"]);
    copyFileSync(FIXTURE_CONFIG, join(fixtureMain, "risa.json"));
    writeFileSync(plainMachine, JSON.stringify({ repos: [{ path: fixtureMain }] }));
    writeFileSync(
      accountsMachine,
      JSON.stringify({
        repos: [{ path: fixtureMain }],
        accounts: [
          { name: "harbor", dir: "/acct/harbor" },
          { name: "lantern", dir: "/acct/lantern" },
        ],
      }),
    );
  });
  afterAll(() => removeTemp(root));
  beforeEach(() => {
    saved = { ...process.env };
    Object.assign(process.env, fixtureEnv, IDENTITY);
    cwd = process.cwd();
    process.chdir(fixtureMain);
    tickEnv = {
      ...fixtureEnv,
      ...IDENTITY,
      HOME: join(root, "home"),
      RISA_MACHINE_NAME: ME,
      RISA_MACHINE_CONFIG: plainMachine,
      RISA_ACCOUNT_STATE: join(root, "account.json"),
      RISA_INBOX_STORE: join(root, `clones-${Date.now()}-${Math.random()}`),
      STUB_NEW_MAKE: "1",
    };
    rmSync(usageDir(), { recursive: true, force: true });
    writeFileSync(join(fixtureRoot, "load"), "1 1 1");
    put(HOMES_FILE, HOMES);
    put(CLAIMS_FILE, renderClaims({ v: 1, claims: [] }));
    setRows([]);
  });
  afterEach(() => {
    process.chdir(cwd);
    for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
    Object.assign(process.env, saved);
  });

  /** The real home step on the temp store's config. */
  const home = {
    homeTick: (/** @type {Parameters<typeof homeTick>[0]} */ f) => homeTick({ ...f, config }),
  };
  /** A stand-in fleet module: the temp store as the target, the real claims, queue and readiness, no digest. */
  const fleet = () => ({
    targetOf: (/** @type {any} */ _c, /** @type {NodeJS.ProcessEnv} */ env) => ({
      store: storeFor(remote, { env }),
      project: PROJECT,
    }),
    claimsNow,
    claimIn,
    dropIn,
    awayFacts,
    placeTick,
    queueNow,
    hereOf,
    readinessOf,
    charterOf: () => null,
    digestOf: (/** @type {any} */ i) => i,
    digestStep: (/** @type {any} */ o) => ({ lines: [], state: o.state ?? {} }),
  });
  /** One tick in this process. */
  const tickOnce = async (/** @type {NodeJS.ProcessEnv} */ extra = {}, dryRun = false) => {
    const { pathsOf, tick } = await import(scripts("dispatch.mjs"));
    const env = { ...tickEnv, ...extra };
    // The stubs the start runs read this process's environment.
    for (const [k, v] of Object.entries(env)) if (k.startsWith("STUB_")) process.env[k] = v;
    return tick(pathsOf(fixtureMain, env), { env, say: () => {}, home, fleet: fleet(), dryRun });
  };
  const setState = (/** @type {object} */ s) =>
    writeFileSync(join(fixtureLoops, ".dispatch.json"), JSON.stringify(s));
  /** A current 5-hour reading of ACCOUNT's at PERCENT, from a session of its own. */
  const reading = (
    /** @type {string} */ session,
    /** @type {string | null} */ account,
    /** @type {number} */ percent,
  ) => {
    mkdirSync(usageDir(), { recursive: true });
    writeFileSync(
      join(usageDir(), `${session}.json`),
      JSON.stringify({
        session,
        ...(account ? { account } : {}),
        windows: {
          fiveHour: {
            percent,
            at: new Date(T0 * 1000).toISOString(),
            resetsAt: new Date((T0 + 3600) * 1000).toISOString(),
          },
        },
      }),
    );
  };
  const nothingPlaced = (/** @type {any} */ r) => {
    expect(r.action).not.toBe("start");
    expect(calls("new")).toEqual([]);
    expect(openCalls()).toEqual([]);
    expect(storeClaims()).toEqual([]);
  };

  it("claims the offer, fast-forwards the trunk, makes the worktree and opens prd-gamma on the headroom account", async () => {
    // origin's trunk a commit ahead: the placement fast-forwards it first.
    const other = join(root, "other");
    execFileSync("git", ["clone", "-q", origin, other]);
    writeFileSync(join(other, "notes.md"), "a later line\n");
    git(other, ["add", "notes.md"]);
    git(other, ["commit", "-q", "-m", "docs: a later line"]);
    git(other, ["push", "-q", "origin", "dev"]);
    git(fixtureMain, ["fetch", "-q", "origin"]);
    reading("prd-x", "/acct/harbor", 80);
    reading("prd-y", "/acct/lantern", 10);

    const r = await tickOnce({ RISA_MACHINE_CONFIG: accountsMachine });
    expect(r.lines).toContain("fleet: placed fixture/gamma here (claimed from the queue)");
    expect(r.action).toBe("start");
    expect(git(fixtureMain, ["rev-parse", "dev"])).toBe(git(fixtureMain, ["rev-parse", "origin/dev"]));
    expect(calls("new")).toEqual([`prd ${TOPIC}`]);
    expect(existsSync(join(fixtureLoops, TOPIC))).toBe(true);
    expect(openCalls().at(-1)?.slice(2)).toEqual(["--title", `prd-${TOPIC}`, "--background"]);
    const record = JSON.parse(readFileSync(join(fixtureLoops, ".sessions", `prd-${TOPIC}.json`), "utf8"));
    expect(record).toMatchObject({ kind: "prd", topic: TOPIC, managed: true, account: "lantern" });
    expect(r.lines.some((/** @type {string} */ l) => l.includes(`prd-${TOPIC}: on account lantern`))).toBe(
      true,
    );
    expect(storeClaims()).toEqual([
      expect.objectContaining({
        project: PROJECT,
        topic: TOPIC,
        machine: ME,
        account: "lantern",
        state: "running",
      }),
    ]);
  });

  it("with the main checkout on another branch nothing moves and the claim is dropped", async () => {
    git(fixtureMain, ["checkout", "-q", "-b", "side"]);
    try {
      const r = await tickOnce();
      expect(r.lines).toContain(
        "fleet: placing fixture/gamma stopped at the trunk check (the main checkout isn't on dev (on side)); its claim dropped",
      );
      nothingPlaced(r);
    } finally {
      git(fixtureMain, ["checkout", "-q", "dev"]);
      git(fixtureMain, ["branch", "-q", "-D", "side"]);
    }
  });

  it("a failed start gives the claim back", async () => {
    const r = await tickOnce({ STUB_NEW_FAIL: "1" });
    expect(r.action).toBe("start");
    expect(r.lines.some((/** @type {string} */ l) => l.includes("its claim on fixture/gamma dropped"))).toBe(
      true,
    );
    expect(storeClaims()).toEqual([]);
    expect(openCalls()).toEqual([]);
  });

  it("a tick that reopens a claimed lane places nothing", async () => {
    put(
      CLAIMS_FILE,
      renderClaims(
        claimTopic(parseClaims(null), { project: PROJECT, topic: "alpha", machine: ME, at: AT }).claims,
      ),
    );
    worktree("alpha", "prd/alpha");
    setRows([{ topic: "alpha", state: "running" }]);
    deadRecord("prd-alpha", { kind: "prd", topic: "alpha" });
    const r = await tickOnce();
    expect(r.action).toBe("reopen");
    expect(r.laneCare).toBe(true);
    expect(calls("new")).toEqual([]);
    expect(storeClaims().map((/** @type {any} */ c) => c.topic)).toEqual(["alpha"]);
  });

  it("paused places nothing", async () => {
    setState({ paused: true });
    nothingPlaced(await tickOnce());
  });

  it("limited or draining places nothing, its summary naming the drain; none reads normal (RISA-3395)", async () => {
    reading("reader", null, 100);
    const limited = await tickOnce({ RISA_USAGE_WATCH: "" });
    nothingPlaced(limited);
    expect(limited.summary.drain).toBe("limited");
    reading("reader", null, 98.5);
    const draining = await tickOnce({ RISA_USAGE_WATCH: "" });
    nothingPlaced(draining);
    expect(draining.summary.drain).toBe("draining");
    rmSync(usageDir(), { recursive: true, force: true });
    expect((await tickOnce({}, true)).summary.drain).toBe("normal");
  });

  it("a busy load gate places nothing", async () => {
    writeFileSync(join(fixtureRoot, "load"), "20 20 20");
    nothingPlaced(await tickOnce());
  });

  it("a homes file that can't be read places nothing", async () => {
    put(HOMES_FILE, "{ not json\n");
    nothingPlaced(await tickOnce());
  });

  it("RISA_FLEET_PLACEMENT=off places nothing", async () => {
    nothingPlaced(await tickOnce({ RISA_FLEET_PLACEMENT: "off" }));
  });

  it("--dry-run says what it would place and writes no claim", async () => {
    const r = await tickOnce({}, true);
    expect(r.lines).toContain(
      "fleet: would place fixture/gamma here (claim it, fast-forward dev to origin's, check its readiness, start it)",
    );
    nothingPlaced(r);
  });
});

// ---- a stray .loops folder at a start (RISA-2232) --------------------------------

describe("a start on a .loops folder that isn't the topic's worktree", () => {
  useDispatchRepo();

  /** @type {NodeJS.ProcessEnv} */
  let saved;
  /** @type {string} */
  let cwd;
  beforeEach(() => {
    saved = { ...process.env };
    Object.assign(process.env, fixtureEnv, { STUB_NEW_MAKE: "1" });
    cwd = process.cwd();
    process.chdir(fixtureMain);
  });
  afterEach(() => {
    process.chdir(cwd);
    for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
    Object.assign(process.env, saved);
  });
  /** One tick in this process. */
  const tickOnce = async () => {
    const { pathsOf, tick } = await import(scripts("dispatch.mjs"));
    const env = { ...fixtureEnv, STUB_NEW_MAKE: "1" };
    return tick(pathsOf(fixtureMain, env), { env, say: () => {} });
  };
  const listed = (/** @type {string} */ dir) =>
    execFileSync("git", ["-C", fixtureMain, "worktree", "list", "--porcelain"], { encoding: "utf8" })
      .split("\n")
      .includes(`worktree ${dir}`);

  it("removes a leftover holding only node_modules, makes the worktree and opens one orchestrator", async () => {
    const dir = join(fixtureLoops, "t");
    mkdirSync(join(dir, "node_modules", "left"), { recursive: true });
    setRows([{ topic: "t", state: "planned" }]);
    const r = await tickOnce();
    expect(r.action).toBe("start");
    expect(calls("new")).toEqual(["prd t"]);
    expect(listed(dir)).toBe(true);
    expect(existsSync(join(dir, "node_modules"))).toBe(false);
    expect(openCalls()).toHaveLength(1);
  });

  it("refuses a folder holding anything else: no launch, the refusal logged once, forgotten once it's gone", async () => {
    const dir = join(fixtureLoops, "u");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "notes.txt"), "mine\n");
    setRows([{ topic: "u", state: "planned" }]);
    try {
      const first = await tickOnce();
      const second = await tickOnce();
      const naming = (/** @type {any} */ r) => r.lines.filter((/** @type {string} */ l) => l.includes(dir));
      expect(naming(first)).toHaveLength(1);
      expect(naming(second)).toEqual([]);
      expect(calls("new")).toEqual([]);
      expect(openCalls()).toEqual([]);
      expect(readFileSync(join(dir, "notes.txt"), "utf8")).toBe("mine\n");
      rmSync(dir, { recursive: true, force: true });
      setRows([]);
      await tickOnce();
      expect(
        JSON.parse(readFileSync(join(fixtureLoops, ".dispatch.json"), "utf8")).strayFolders,
      ).toBeUndefined();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

// ---- a start the coordinator ordered whose commands/new.sh fails (RISA-2257) ---------------

describe("a start the coordinator ordered whose commands/new.sh fails", () => {
  useDispatchRepo();

  /** @type {NodeJS.ProcessEnv} */
  let saved;
  /** @type {string} */
  let cwd;
  beforeEach(() => {
    saved = { ...process.env };
    Object.assign(process.env, fixtureEnv, { STUB_NEW_FAIL: "1" });
    cwd = process.cwd();
    process.chdir(fixtureMain);
  });
  afterEach(() => {
    process.chdir(cwd);
    for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
    Object.assign(process.env, saved);
  });
  /** Two ticks in this process, on BY's wave go for t: the coordinator mailbox messages they send. */
  const twoTicks = async (/** @type {string} */ by) => {
    const { pathsOf, tick } = await import(scripts("dispatch.mjs"));
    const { writeGo } = await import(scripts("dispatch/wave-min.mjs"));
    writeGo(join(fixtureLoops, ".wave-go"), "t", { by, why: "one bug", at: "2026-12-06T00:00:00Z" });
    setRows([{ topic: "t", state: "planned" }]);
    const env = { ...fixtureEnv, STUB_NEW_FAIL: "1" };
    /** @type {string[]} */
    const told = [];
    for (let i = 0; i < 2; i++)
      await tick(pathsOf(fixtureMain, env), {
        env,
        say: () => {},
        tell: (/** @type {string} */ t) => told.push(t),
      });
    rmSync(join(fixtureLoops, ".wave-go"), { recursive: true, force: true });
    return told;
  };

  it("tells the coordinator's mailbox once over two ticks, with commands/new.sh's reason; a user's go tells none", async () => {
    const told = await twoTicks("coordinator");
    expect(calls("new")).toEqual(["prd t", "prd t"]);
    expect(told).toHaveLength(1);
    expect(told[0]).toContain("no room");
    expect(await twoTicks("user")).toEqual([]);
  });
});

// ---- a start the coordinator ordered whose tab fails (RISA-2277) ----------------

describe("a start the coordinator ordered whose tab never opens or whose session ends at once", () => {
  useDispatchRepo();

  /** @type {NodeJS.ProcessEnv} */
  let saved;
  /** @type {string} */
  let cwd;
  beforeEach(() => {
    saved = { ...process.env };
    cwd = process.cwd();
    process.chdir(fixtureMain);
  });
  afterEach(() => {
    process.chdir(cwd);
    for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
    Object.assign(process.env, saved);
  });
  /** TICKS ticks in this process on BY's wave go for t, the opener failing with EXIT: the mailbox messages. */
  const ticks = async (/** @type {string} */ by, /** @type {number} */ n, /** @type {string} */ exit) => {
    const { pathsOf, tick } = await import(scripts("dispatch.mjs"));
    const { writeGo } = await import(scripts("dispatch/wave-min.mjs"));
    const env = { ...fixtureEnv, STUB_NEW_MAKE: "1", STUB_OPEN_FAIL: "prd-t", STUB_OPEN_EXIT: exit };
    Object.assign(process.env, env);
    writeGo(join(fixtureLoops, ".wave-go"), "t", { by, why: "one bug", at: "2026-12-06T00:00:00Z" });
    setRows([{ topic: "t", state: "planned" }]);
    /** @type {string[]} */
    const told = [];
    try {
      for (let i = 0; i < n; i++)
        await tick(pathsOf(fixtureMain, env), {
          env,
          say: () => {},
          tell: (/** @type {string} */ t) => told.push(t),
        });
      return { told, goLeft: existsSync(join(fixtureLoops, ".wave-go", "t.json")) };
    } finally {
      rmSync(join(fixtureLoops, ".wave-go"), { recursive: true, force: true });
      if (existsSync(join(fixtureLoops, "t")))
        execFileSync("git", ["-C", fixtureMain, "worktree", "remove", "--force", join(fixtureLoops, "t")]);
    }
  };

  it("a tab that never opens tells once over two ticks with the reason and keeps the go; a user's go tells none", async () => {
    const r = await ticks("coordinator", 2, "1");
    expect(calls("new")).toEqual(["prd t", "prd t"]);
    expect(r.told).toHaveLength(1);
    expect(r.told[0]).toContain("start t ");
    expect(r.told[0]).toContain("no tab");
    expect(r.goLeft).toBe(true);
    expect((await ticks("user", 2, "1")).told).toEqual([]);
  });

  it("a session that ends at once (66) below the wave minimum tells once after its go is spent", async () => {
    const r = await ticks("coordinator", 1, "66");
    expect(r.goLeft).toBe(false);
    expect(r.told).toHaveLength(1);
    expect(r.told[0]).toContain("no tab");
  });
});
