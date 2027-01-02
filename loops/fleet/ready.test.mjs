// ready.ts: a project's readiness on this machine. A fictional project ("harbor")
// whose main checkout tracks a temp bare origin; the machine config lists it.
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { FIXTURE_CONFIG } from "../test-support/config-fixture.mjs";
import { checkoutFit, readinessOf, readyAll, readyCli, reasonsAll } from "./ready.ts";
import { runGroup, tempDir } from "../test-support/test-temp.mjs";

describe("ready.ts, a project's readiness here", () => {
  /** @type {string} */ let t;
  /** @type {string} */ let main;
  /** @type {Record<string, string | undefined>} */ let env;
  const run = (/** @type {string} */ dir, /** @type {string[]} */ args) =>
    execFileSync("git", ["-C", dir, ...args], { encoding: "utf8", stdio: "pipe", env }).trim();
  const save = (/** @type {string} */ path, /** @type {string} */ text) => {
    mkdirSync(dirname(join(main, path)), { recursive: true });
    writeFileSync(join(main, path), text);
  };
  const commitHere = (/** @type {string} */ path, /** @type {string} */ text) => {
    save(path, text);
    run(main, ["add", "-A"]);
    run(main, ["commit", "-qm", `edit ${path}`]);
  };
  const machine = (/** @type {Record<string, unknown>} */ extra = {}) =>
    writeFileSync(env.RISA_MACHINE_CONFIG ?? "", JSON.stringify({ repos: [{ path: main, ...extra }] }));
  const config = (/** @type {Record<string, unknown>} */ extra = {}) =>
    JSON.stringify({ ...JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8")), name: "harbor", ...extra });
  const one = (/** @type {Record<string, unknown>} */ opts = {}) => readinessOf({ main, env, ...opts });

  beforeEach(() => {
    t = realpathSync(tempDir("ready-"));
    main = join(t, "harbor");
    env = {
      ...process.env,
      HOME: t,
      RISA_MACHINE_CONFIG: join(t, "machine.json"),
      RISA_RELEASES_DIR: join(t, "releases"),
      RISA_WORK_SELF: undefined,
      GIT_AUTHOR_NAME: "Ready Test",
      GIT_AUTHOR_EMAIL: "ready@example.test",
      GIT_COMMITTER_NAME: "Ready Test",
      GIT_COMMITTER_EMAIL: "ready@example.test",
    };
    execFileSync("git", ["init", "-q", "--bare", "-b", "dev", join(t, "origin.git")]);
    execFileSync("git", ["init", "-q", "-b", "dev", main]);
    run(main, ["config", "core.hooksPath", "/dev/null"]);
    run(main, ["remote", "add", "origin", join(t, "origin.git")]);
    commitHere("risa.json", config());
    run(main, ["push", "-q", "origin", "dev"]);
    run(main, ["fetch", "-q", "origin"]);
    machine();
  });
  afterEach(() => rmSync(t, { recursive: true, force: true }));

  it("reads a clean trunk equal to origin's ready", () => {
    expect(one()).toEqual({ project: "harbor", main, ready: true, why: [] });
    expect(readyAll({ env })).toEqual([{ project: "harbor", main, ready: true, why: [] }]);
  });

  it("names a missing checkout, and a folder that isn't a git repo", () => {
    const gone = join(t, "gone");
    expect(readinessOf({ main: gone, env })).toEqual({
      project: "gone",
      main: gone,
      ready: false,
      why: [`no checkout at ${gone}`],
    });
    const plain = join(t, "plain");
    mkdirSync(plain);
    expect(readinessOf({ main: plain, env }).why).toEqual([`${plain} isn't a git repo`]);
  });

  it("names a project config that doesn't load", () => {
    writeFileSync(join(main, "risa.json"), "{");
    const r = one();
    expect(r.ready).toBe(false);
    expect(r.why).toHaveLength(1);
    expect(r.why[0]).toMatch(/^its project config doesn't load \(.*not JSON/);
  });

  it("names a work switch that's off, with its why", () => {
    machine({ work: false });
    expect(one().why).toEqual([
      `its work switch is off ("work": false for ${main} in ${env.RISA_MACHINE_CONFIG})`,
    ]);
  });

  it("names a pinned release that isn't installed, and reads ready once it is", () => {
    commitHere("risa.json", config({ risaVersion: "0.4.2" }));
    run(main, ["push", "-q", "origin", "dev"]);
    const dir = join(t, "releases", "v0.4.2");
    expect(one().why).toEqual([`the release it pins isn't installed (${dir}): \`risa install 0.4.2\``]);
    mkdirSync(dir, { recursive: true });
    expect(one().ready).toBe(true);
  });

  it("names a dirty trunk, leaving untracked files be", () => {
    save("notes.txt", "untracked");
    expect(one().ready).toBe(true);
    save("risa.json", config({ name: "harbor" }) + "\n");
    expect(one().why).toEqual(["its checkout has uncommitted changes (1 file(s))"]);
  });

  it("names a checkout off the trunk", () => {
    run(main, ["checkout", "-qb", "side"]);
    expect(one().why).toEqual(["it isn't on dev (on side)"]);
  });

  it("names the commits ahead of origin's trunk, and behind it after a fetch", () => {
    commitHere("a.txt", "1");
    commitHere("b.txt", "2");
    expect(one().why).toEqual(["dev is 2 commit(s) ahead of origin/dev"]);
    run(main, ["push", "-q", "origin", "dev"]);
    run(main, ["reset", "-q", "--hard", "HEAD~2"]);
    expect(one({ fetch: false }).why).toEqual(["dev is 2 commit(s) behind origin/dev"]);
    // Another clone moves origin on: only a fetch sees it.
    const other = join(t, "other");
    execFileSync("git", ["clone", "-q", join(t, "origin.git"), other], { env });
    run(other, ["config", "core.hooksPath", "/dev/null"]);
    writeFileSync(join(other, "c.txt"), "3");
    run(other, ["add", "-A"]);
    run(other, ["commit", "-qm", "more"]);
    run(other, ["push", "-q", "origin", "dev"]);
    expect(one({ fetch: false }).why).toEqual(["dev is 2 commit(s) behind origin/dev"]);
    expect(one().why).toEqual(["dev is 3 commit(s) behind origin/dev"]);
  });

  it("names every failing check at once, through injected probes", () => {
    const r = one({
      probes: { fetch: () => {}, dirty: () => 2, branch: () => null, counts: () => null },
    });
    expect(r.why).toEqual([
      "its checkout has uncommitted changes (2 file(s))",
      "it isn't on dev (no branch checked out)",
      "no origin/dev to compare dev with",
    ]);
  });

  describe("the reasons, for a check of the machine (RISA-6341)", () => {
    const given = (/** @type {Record<string, unknown>} */ extra = {}) => ({
      env,
      machine: { path: env.RISA_MACHINE_CONFIG ?? "", repos: [{ path: main, ...extra }] },
    });
    const softs = (/** @type {Record<string, unknown>} */ extra = {}) =>
      Object.fromEntries(reasonsAll(given(extra))[0].reasons.map((r) => [r.id, r.soft]));

    it("are soft for the switch and a trunk only behind, not for one that diverged", () => {
      expect(softs()).toEqual({});
      commitHere("a.txt", "1");
      run(main, ["push", "-q", "origin", "dev"]);
      run(main, ["reset", "-q", "--hard", "HEAD~1"]);
      expect(softs({ work: false })).toEqual({ switch: true, behind: true });
      commitHere("b.txt", "2");
      expect(softs()).toEqual({ ahead: false, behind: false });
    });

    it("have a failed fetch as one of their own, which readyAll only reads past", () => {
      run(main, ["remote", "set-url", "origin", join(t, "gone.git")]);
      expect(softs()).toEqual({ fetch: false });
      expect(readyAll({ env })).toEqual([{ project: "harbor", main, ready: true, why: [] }]);
    });

    it("hold nothing against a repo with no origin to follow", () => {
      run(main, ["remote", "remove", "origin"]);
      expect(softs()).toEqual({});
    });

    it("say of a project that can't be read that it can't, and go on with the next", () => {
      const dirty = () => {
        throw new Error("dubious ownership");
      };
      const all = reasonsAll({ ...given(), probes: { dirty } });
      expect(all.map((p) => p.reasons.map((r) => r.id))).toEqual([["unread"]]);
    });
  });

  it("prints one object per repo with --json, and exits 1 on any unready", () => {
    const gone = join(t, "gone");
    writeFileSync(env.RISA_MACHINE_CONFIG ?? "", JSON.stringify({ repos: [{ path: main }, { path: gone }] }));
    const r = readyCli(["--json", "--no-fetch"], { env });
    expect(r.code).toBe(1);
    expect(r.out.map((l) => JSON.parse(l))).toEqual([
      { project: "harbor", main, ready: true, why: [] },
      { project: "gone", main: gone, ready: false, why: [`no checkout at ${gone}`] },
    ]);
    expect(readyCli(["harbor", "--json"], { env })).toEqual({
      out: [JSON.stringify({ project: "harbor", main, ready: true, why: [] })],
      err: [],
      code: 0,
    });
    expect(readyCli(["nowhere"], { env }).code).toBe(2);
  });

  // The command: `risa fleet ready` is fleet-front.ts's `ready` verb, which wins over a
  // project named "ready" as the other verbs do.
  const fleet = (/** @type {string[]} */ args) =>
    spawnSync(
      "node",
      [fileURLToPath(new URL("../commands/fleet-front.ts", import.meta.url)), ...args, "--main", main],
      {
        encoding: "utf8",
        env,
      },
    );

  it("runs as `fleet ready`: its lines, and exit 1 on any unready", () => {
    const gone = join(t, "gone");
    writeFileSync(env.RISA_MACHINE_CONFIG ?? "", JSON.stringify({ repos: [{ path: main }, { path: gone }] }));
    const r = fleet(["ready", "--no-fetch"]);
    expect(r.stderr).toBe("");
    expect(r.status).toBe(1);
    expect(r.stdout).toBe(`✓ harbor  ${main}\n✗ gone  ${gone}\n  - no checkout at ${gone}\n`);
    const named = fleet(["ready", "harbor", "--json"]);
    expect(named.status).toBe(0);
    expect(named.stdout).toBe(`${JSON.stringify({ project: "harbor", main, ready: true, why: [] })}\n`);
    const unknown = fleet(["ready", "nowhere"]);
    expect(unknown.status).toBe(2);
    expect(unknown.stderr).toBe(`ready: no project nowhere in ${env.RISA_MACHINE_CONFIG}\n`);
  });
  describe("checkoutFit, the gate before a claim", () => {
    /** Another clone pushes N commits to origin's trunk. */
    const originMoves = (n = 1) => {
      const other = join(t, "other");
      runGroup("git", ["clone", "-q", join(t, "origin.git"), other], { env });
      run(other, ["config", "core.hooksPath", "/dev/null"]);
      for (let i = 0; i < n; i++) {
        writeFileSync(join(other, `there-${i}.txt`), String(i));
        run(other, ["add", "-A"]);
        run(other, ["commit", "-qm", `there ${i}`]);
      }
      run(other, ["push", "-q", "origin", "dev"]);
      return run(other, ["rev-parse", "HEAD"]);
    };
    /** The checkout's refs and its tracked and untracked state, to compare before and after. */
    const state = () => [
      run(main, ["for-each-ref"]),
      run(main, ["status", "--porcelain"]),
      run(main, ["symbolic-ref", "HEAD"]),
    ];
    /** Not fit, for a reason holding WORD, and nothing in the checkout changed but what a fetch brings. */
    const refused = (/** @type {RegExp} */ word) => {
      const before = state();
      const r = checkoutFit(main, "dev");
      expect(r).toMatchObject({ fit: false });
      expect(/** @type {{ why: string }} */ (r).why).toMatch(word);
      const after = state();
      expect(run(main, ["rev-parse", "refs/heads/dev"])).toBe(run(main, ["rev-parse", "HEAD"]));
      expect([after[1], after[2]]).toEqual([before[1], before[2]]);
      expect(after[0].split("\n").filter((l) => !l.includes("refs/remotes/"))).toEqual(
        before[0].split("\n").filter((l) => !l.includes("refs/remotes/")),
      );
    };

    it("is fit when equal to origin's, and fast-forwards a checkout that is behind", () => {
      expect(checkoutFit(main, "dev")).toEqual({ fit: true, forwarded: false });
      const tip = originMoves(2);
      expect(checkoutFit(main, "dev")).toEqual({ fit: true, forwarded: true });
      expect(run(main, ["rev-parse", "HEAD"])).toBe(tip);
    });

    it("refuses a checkout ahead of origin, and one that diverged, repairing neither", () => {
      commitHere("here.txt", "1");
      refused(/ahead/);
      originMoves();
      refused(/diverged/);
    });

    it("refuses tracked dirt, and lets an untracked file be", () => {
      save("stray.txt", "untracked");
      expect(checkoutFit(main, "dev").fit).toBe(true);
      save("risa.json", config({ name: "harbour" }));
      refused(/uncommitted/);
    });

    it("refuses a checkout on another branch, and one in the middle of a merge", () => {
      run(main, ["checkout", "-q", "-b", "side"]);
      refused(/isn't on dev/);
      commitHere("a.txt", "side");
      run(main, ["checkout", "-q", "dev"]);
      commitHere("a.txt", "trunk");
      runGroup("git", ["-C", main, "merge", "side"], { env, stdio: "ignore" });
      refused(/merge/);
    });

    it("refuses when origin can't be reached, and is fit as it stands with no origin at all", () => {
      run(main, ["remote", "set-url", "origin", join(t, "gone.git")]);
      refused(/couldn't be fetched/);
      run(main, ["remote", "remove", "origin"]);
      commitHere("local.txt", "1");
      expect(checkoutFit(main, "dev")).toEqual({ fit: true, forwarded: false });
    });
  });
});
