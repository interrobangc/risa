// ready.ts: a project's readiness on this machine. A fictional project ("harbor")
// whose main checkout tracks a temp bare origin; the machine config lists it.
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { FIXTURE_CONFIG } from "../test-support/config-fixture.mjs";
import { readinessOf, readyAll, readyCli } from "./ready.ts";
import { tempDir } from "../test-support/test-temp.mjs";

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
});
