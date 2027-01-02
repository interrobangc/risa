// The landing check (loops/landing/land-fence.ts): check() with an injected hub, store and config, and
// land.sh on the land fixture's throwaway repo (test-support/land-fixture.mjs) with a hub (freshHub: a test
// Postgres database, else a `pglite:` folder) and a temp inbox store whose marker lists `claims`. Projects and machines are fictional
// (fixture, galley, pantry).
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { storeFor } from "../store/private-store-write.ts";
import { FIXTURE_CONFIG } from "../test-support/config-fixture.mjs";
import { loadConfig } from "../config/config.ts";
import { CLAIMS_CACHE, HUB_STATE } from "../store/live-backend.ts";
import { HubDown, HubOld } from "../store/hub-db.ts";
import { check, fenceRefusal, run } from "./land-fence.ts";
import {
  root,
  repo,
  git,
  commit,
  config,
  landWith,
  branch,
  GH_CI,
  useLandRepo,
} from "../test-support/land-fixture.mjs";
import { childEnv } from "../test-support/test-env.mjs";
import { freshHub, setClaims } from "../test-support/test-hub.ts";
import { BASE, scaledWait } from "../test-support/test-limits.mjs";
import { removeTemp, tempDir, testTempDir } from "../test-support/test-temp.mjs";
import { lineWith } from "../test-support/line-with.ts";

// A landing's limit: a case that lands runs near the default even on an idle machine.
vi.setConfig({ testTimeout: scaledWait(3 * BASE.testTimeout) });

const AT = "2026-11-30T09:00:00.000Z";
const claim = (topic, machine, extra = {}) => ({
  project: "fixture",
  topic,
  machine,
  account: null,
  at: AT,
  renewedAt: AT,
  state: "running",
  ...extra,
});
const listOf = (...claims) => ({ v: 1, claims });

const FIXTURE = loadConfig({ path: FIXTURE_CONFIG, env: {} }).config;
const withStore = { ...FIXTURE, inbox: { repo: "/nowhere/store.git" } };

describe("who holds the topic", () => {
  const at = { project: "fixture", topic: "x", me: "galley" };
  const refusal = (...claims) => fenceRefusal(claims, at);

  it("another machine's running claim refuses, naming it and its fence, or that it has none", () => {
    expect(refusal(claim("x", "pantry", { fence: 7 }))).toEqual(lineWith("pantry", "fixture/x", "fence 7"));
    expect(refusal(claim("x", "pantry"))).toContain("fence ?");
  });

  it.each([
    ["no claim", []],
    ["another topic's", [claim("y", "pantry")]],
    ["another project's", [claim("x", "pantry", { project: "other" })]],
    ["this machine's own", [claim("x", "galley")]],
    ["one that isn't running", [claim("x", "pantry", { state: "landed" })]],
  ])("%s lets it land", (_, claims) => {
    expect(refusal(...claims)).toBeNull();
  });
});

describe("check", () => {
  /** @type {NodeJS.ProcessEnv} */
  let env;
  let calls;
  const hubOf = (answer) => (op, args) => {
    calls.push([op, args]);
    if (typeof answer === "function") return answer();
    return answer;
  };
  const noHub = (op) => {
    throw new Error(`the hub was called: ${op}`);
  };
  beforeEach(() => {
    calls = [];
    const home = testTempDir("land-fence-home-");
    env = { HOME: home, RISA_MACHINE_NAME: "galley", RISA_HUB_URL: "", RISA_MACHINE_CONFIG: "" };
  });

  it("passes plan/ and hotfix/ branches without asking the hub", () => {
    for (const b of ["plan/x", "hotfix/x"])
      expect(check({ branch: b, env, hub: noHub, config: withStore })).toEqual({
        ok: true,
        line: "",
      });
  });

  it("refuses every kind of branch of a session replaced in its seat, and asks nothing of a builder's hotfix", () => {
    const seat = { role: "coordinator", project: "fixture", number: 3, machine: "pantry" };
    const replaced = (/** @type {string} */ op) =>
      op === "seats.mine" ? { ready: true, mine: { seat, number: 1, current: false } } : listOf();
    const as = { ...env, RISA_SESSION_ID: "g1", RISA_SESSION_NAME: "coordinator" };
    for (const b of ["hotfix/x", "plan/x", "prd/x"]) {
      const r = check({ branch: b, env: as, hub: replaced, config: withStore });
      expect(r, b).toMatchObject({ ok: false, replaced: true });
      expect(r.line).toContain("pantry");
    }
    const builder = { ...as, RISA_SESSION_NAME: "hotfix-x" };
    expect(check({ branch: "hotfix/x", env: builder, hub: noHub, config: withStore }).ok).toBe(true);
  });

  it("passes a config with no inbox store without asking the hub", () => {
    expect(check({ branch: "prd/x", env, hub: noHub, config: FIXTURE }).ok).toBe(true);
  });

  it("refuses at once on a machine with no hub set, naming hub.url", () => {
    const r = check({ branch: "prd/x", env, config: withStore });
    expect(r.ok).toBe(false);
    expect(r.line).toContain("hub.url");
  });

  it("passes no row for the topic, this machine's running row and another machine's landed row", () => {
    const go = (list) => check({ branch: "prd/x", env, hub: hubOf(list), config: withStore });
    expect(go(listOf(claim("y", "pantry", { fence: 3 })))).toEqual({ ok: true, line: "" });
    expect(go(listOf(claim("x", "galley", { fence: 4 }))).ok).toBe(true);
    expect(go(listOf(claim("x", "pantry", { fence: 5, state: "landed" }))).ok).toBe(true);
    expect(calls).toEqual(Array(3).fill(["claims.list", { project: "fixture" }]));
  });

  it("refuses another machine's running row, naming the holder, the fence and the drop", () => {
    const r = check({
      branch: "prd/x",
      env,
      hub: hubOf(listOf(claim("x", "pantry", { fence: 7 }))),
      config: withStore,
    });
    expect(r.ok).toBe(false);
    expect(r.line).toEqual(lineWith("pantry", "fixture/x", "fence 7", AT));
    expect(r.line).toContain("(galley)");
    expect(r.line).toContain("`risa fleet claims drop fixture/x`");
  });

  it.each([
    [
      "HubDown",
      () => new HubDown("the @electric-sql/pglite package isn't installed: run risa install 0.0.0"),
    ],
    ["HubOld", () => new HubOld(2, 3)],
  ])(
    "refuses on %s at once: the landing waits for the hub, and the claims cache is never read",
    (_name, err) => {
      // A cache holding this machine's own claim: a degraded read would pass the landing.
      writeFileSync(join(env.HOME, CLAIMS_CACHE), JSON.stringify(listOf(claim("x", "galley"))));
      const r = check({
        branch: "prd/x",
        env,
        hub: hubOf(() => {
          throw err();
        }),
        config: withStore,
      });
      expect(r.ok).toBe(false);
      expect(r.line).toEqual(lineWith("land: ", "fixture/x", "hub"));
      expect(r.line).toContain("waits");
      expect(calls).toHaveLength(1);
      expect(existsSync(join(env.HOME, HUB_STATE))).toBe(false);
    },
  );

  describe("a hub that doesn't connect", () => {
    const timeout = () =>
      new HubDown("the hub at postgres://fleet:***@100.64.0.9/fleet doesn't answer: CONNECT_TIMEOUT");
    let lines;
    let slept;
    const retry = () => ({ log: (l) => lines.push(l), sleep: (ms) => slept.push(ms) });
    beforeEach(() => {
      lines = [];
      slept = [];
    });
    const go = (answer) =>
      check({ branch: "prd/x", env, hub: hubOf(answer), config: withStore, retry: retry() });

    it("passes once the hub answers, after a line a retry", () => {
      let n = 0;
      const r = go(() => {
        if (++n <= 2) throw timeout();
        return listOf(claim("x", "galley"));
      });
      expect(r).toEqual({ ok: true, line: "" });
      expect(calls).toHaveLength(3);
      expect(lines).toHaveLength(2);
      expect(slept).toHaveLength(2);
    });

    it("refuses as before once the retries are spent, within about two minutes", () => {
      const r = go(() => {
        throw timeout();
      });
      expect(r.ok).toBe(false);
      expect(r.line).toEqual(lineWith("land: ", "fixture/x", "hub"));
      expect(calls.length).toBeGreaterThan(2);
      expect(lines).toHaveLength(calls.length - 1);
      expect(slept.reduce((a, b) => a + b, 0)).toBeLessThanOrEqual(120_000);
    });

    it("refuses another machine's held claim at once, with no retry", () => {
      const r = go(listOf(claim("x", "pantry", { fence: 7 })));
      expect(r.ok).toBe(false);
      expect(r.line).toEqual(lineWith("land: pantry", "fixture/x"));
      expect(calls).toHaveLength(1);
      expect(lines).toEqual([]);
    });
  });

  it("its command: usage, and exit 0 on a branch that isn't prd/", () => {
    expect(run([]).code).toBe(2);
    const r = run(["check", "--branch", "hotfix/x"], {
      env: { ...env, RISA_CONFIG: FIXTURE_CONFIG },
      hub: noHub,
    });
    expect(r).toEqual({ out: "", code: 0 });
  });
});

describe("land.sh's landing check", () => {
  useLandRepo();

  const HUB_OPS = fileURLToPath(new URL("../store/hub-ops.ts", import.meta.url));
  const NODE_MODULES = fileURLToPath(new URL("../../node_modules", import.meta.url));
  // The hub client packages at their real folders (pnpm's versioned .pnpm/ copies), read once:
  // the copy links these, never the checkout's live top-level links, which an install
  // relinks under a run beside this one (RISA-3238).
  const HUB_CLIENTS = ["postgres", "@electric-sql/pglite"].map((name) => [
    name,
    realpathSync(join(NODE_MODULES, name)),
  ]);
  const hubRoot = tempDir("land-fence-hub-");
  let hubUrl = "";
  let dropHub = async () => {};
  afterAll(() => removeTemp(hubRoot));
  afterAll(() => dropHub());
  beforeAll(async () => {
    ({ url: hubUrl, drop: dropHub } = await freshHub(join(hubRoot, "hub")));
  });

  /** Sets the hub's claims to CLAIMS (every row replaced). */
  const hubClaims = async (...claims) => {
    await setClaims(hubUrl, claims);
  };

  let env = {};
  const out = (r) => r.stdout + r.stderr;
  const passed = (r) => r.stdout.includes("every refusal passed");
  const land = (args = [], extra = {}) => landWith({ ...env, ...extra }, ...args);
  const journals = () => (existsSync(join(root, "landing")) ? readdirSync(join(root, "landing")) : []);
  const report = () => {
    const [file] = readdirSync(join(repo, "to-test"));
    return readFileSync(join(repo, "to-test", file), "utf8");
  };

  beforeEach(async () => {
    writeFileSync(join(repo, ".git", "info", "exclude"), ".loops/\nto-test/\n");
    // The hub client packages, where the copied loops/ resolve them (above the repo): this
    // test's own node_modules, holding only them.
    for (const [name, dir] of HUB_CLIENTS) {
      const link = join(root, "node_modules", name);
      mkdirSync(dirname(link), { recursive: true });
      symlinkSync(dir, link);
    }
    // The inbox store, fetched into the clones land reads.
    const store = join(root, "store.git");
    spawnSync("git", ["init", "-q", "--bare", store]);
    const clones = join(root, "clones");
    storeFor(store, { env: { RISA_INBOX_STORE: clones } }).writeFiles(
      ["README.md"],
      () => ({ "README.md": "the fixture store\n" }),
      "fixture",
      { log: () => {} },
    );
    const raw = JSON.parse(readFileSync(config, "utf8"));
    writeFileSync(config, JSON.stringify({ ...raw, inbox: { repo: store } }, null, 2));
    // gh: the fixture's, and on the PR's read ($MOVE_CLAIM set) the claim moves first.
    mkdirSync(join(root, "hook"));
    writeFileSync(
      join(root, "hook", "gh"),
      `#!/usr/bin/env bash\nif [[ "$1 $2" == "api graphql" && -n "$MOVE_CLAIM" ]]; then while read -r op; do node "${HUB_OPS}" <<< "$op" > /dev/null; done <<< "$MOVE_CLAIM"; fi\nexec "${join(root, "bin", "gh")}" "$@"\n`,
    );
    chmodSync(join(root, "hook", "gh"), 0o755);
    writeFileSync(join(root, "gh-ci.mjs"), GH_CI);
    writeFileSync(join(root, "fixture.json"), JSON.stringify({ byCommit: {} }));
    mkdirSync(join(root, "home"));
    env = childEnv({
      GH_CI: join(root, "gh-ci.mjs"),
      GH_CI_FIXTURE: join(root, "fixture.json"),
      RISA_CI_POLL: "0",
      RISA_LOAD_GATE: "off",
      RISA_NOTICES_DIR: join(root, "notices"),
      RISA_SKEPTIC_DIR: join(root, "skeptic"),
      RISA_RELEASES_DIR: join(root, "releases"),
      RISA_INBOX_STORE: clones,
      RISA_HUB_URL: hubUrl,
      RISA_MACHINE_CONFIG: join(root, "machine.json"),
      RISA_MACHINE_NAME: "galley",
      HOME: join(root, "home"),
      PATH: `${join(root, "hook")}:${join(root, "bin")}:${process.env.PATH}`,
    });
    branch({ "README.md": "plain" });
  });

  it(
    "passes this machine's claim, refuses at the second call when it moves after the first, leaving no journal to resume, then at the first; --force --by-user skips it into the report",
    async () => {
      await hubClaims(claim("throwaway-x", "galley"));
      const edit = (edit, args = {}) =>
        JSON.stringify({
          op: "claims.edit",
          args: { project: "fixture", edit, args: { topic: "throwaway-x", ...args } },
        });
      const moved = `${edit("drop")}\n${edit("claim", { machine: "pantry", at: AT })}`;
      let r = land([], { MOVE_CLAIM: moved });
      // The first call passed: land read the PR (where the claim moved) before refusing.
      expect(r.stdout).toContain("codex: ");
      expect(r.status).toBe(1);
      expect(r.stderr).toEqual(lineWith("land: pantry", "fixture/throwaway-x"));
      expect(passed(r)).toBe(false);
      expect(journals()).toEqual([]);

      r = land();
      expect(r.status).toBe(1);
      expect(out(r)).not.toContain("--resume");
      expect(r.stdout).not.toContain("codex: ");
      expect(r.stderr).toEqual(lineWith("land: pantry", "fixture/throwaway-x", "fence "));
      expect(r.stderr).toContain("`risa fleet claims drop fixture/throwaway-x`");
      expect(passed(r)).toBe(false);

      // A code file, so the landing writes its report (a Markdown-only one has none).
      git("checkout", "-q", "prd/throwaway-x");
      commit({ "web/b.ts": "2" }, "code");
      git("checkout", "-q", "dev");
      r = land(["--force", "--no-review", "--by-user"], { RISA_PR_THROWAWAY: "" });
      expect(r.status, out(r)).toBe(0);
      const skipped = lineWith(
        "check was skipped",
        "--force --by-user",
        "land: pantry",
        "fixture/throwaway-x",
      );
      expect(r.stdout).toEqual(skipped);
      expect(r.stdout.split("check was skipped")).toHaveLength(2);
      expect(report()).toEqual(skipped);
    },
    scaledWait(60_000),
  );
});
