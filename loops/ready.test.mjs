// ready.sh: the "ready to land" report for a PRD branch. A synced branch with a
// clean worktree is ready (exit 0): its commits, the items it addresses and the
// PR line; a branch dev has moved past isn't (exit 1), and says to sync. The
// throwaway repo is land-fixture.mjs's, with a `gh` that knows no PR; no GitHub.
import { execFileSync, spawnSync } from "node:child_process";
import {
  appendFileSync,
  chmodSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { FIXTURE_CONFIG } from "./config-fixture.mjs";
import { root, repo, config, git, commit, branch, useLandRepo } from "./land-fixture.mjs";
import { readinessOf, readyAll, readyCli } from "./ready.mjs";
import { tempDir } from "./test-temp.mjs";

describe("ready.sh, the land report", () => {
  useLandRepo();
  const GH = `#!/usr/bin/env bash
case "$1 $2" in
  "repo view") echo o/r ;;
  "pr list") ;;
  "run list") echo "[]" ;;
  *) echo "unexpected gh $*" >&2; exit 1 ;;
esac
`;
  beforeEach(() => {
    writeFileSync(join(root, "bin", "gh"), GH);
    chmodSync(join(root, "bin", "gh"), 0o755);
  });

  const ready = () =>
    spawnSync("bash", ["loops/ready.sh", "throwaway-x"], {
      cwd: repo,
      encoding: "utf8",
      env: { ...process.env, PATH: `${join(root, "bin")}:${process.env.PATH}` },
    });
  // The PRD's branch, checked out in its worktree (kept out of the repo's own commits).
  const prd = (files) => {
    branch(files);
    appendFileSync(join(repo, ".git", "info", "exclude"), ".loops/\n");
    git("worktree", "add", "-q", join(repo, ".loops", "throwaway-x"), "prd/throwaway-x");
  };

  describe("ready.sh", () => {
    it("reports a synced branch with a clean worktree ready to land", () => {
      prd({ "web/b.ts": "2" });
      const r = ready();
      expect(r.stderr).toBe("");
      expect(r.status).toBe(0);
      const tip = git("rev-parse", "--short", "prd/throwaway-x");
      expect(r.stdout).toContain("# prd/throwaway-x is ready to land");
      expect(r.stdout).toContain(
        `\`prd/throwaway-x\` at \`${tip}\`: 1 commit(s) ahead of \`dev\`, up to date with it.`,
      );
      expect(r.stdout).toContain("- no PR yet");
      expect(r.stdout).toMatch(/\*\*Features\*\*\n\n- B-1 A throwaway feature/);
      expect(r.stdout).toContain("- B-2 A follow-up bug (triaged)");
      expect(r.stdout).toContain(`- work (\`${tip}\`)`);
      expect(r.stdout).toContain('Say **"land throwaway-x"**');
    });

    // RISA-1575: the doc budget land holds it to, run as land runs it: a warning, no blocker.
    it("prints a doc budget breach and the warning, and still reports", () => {
      prd({ "docs/x.md": "d" });
      const raw = JSON.parse(readFileSync(config, "utf8"));
      raw.hooks.docBudget = `sh -c 'echo "docs/x.md: 900 bytes, budget 800 ($1 $2 $3 $4)"; exit 1' budget`;
      writeFileSync(config, JSON.stringify(raw));
      const r = ready();
      expect(r.stderr).toBe("");
      expect(r.status).toBe(0);
      expect(r.stdout).toContain("- ⚠ docs/x.md: 900 bytes, budget 800 (land dev --head prd/throwaway-x)");
      expect(r.stdout).toContain(
        "- ⚠ warning: prd/throwaway-x grows a doc past its budget (the config's docBudget hook): trim it before land",
      );
      expect(r.stdout).toContain('Say **"land throwaway-x"**');
    });

    it("prints nothing of a budget with no docBudget hook", () => {
      prd({ "docs/x.md": "d" });
      expect(JSON.parse(readFileSync(config, "utf8")).hooks.docBudget).toBeUndefined();
      const r = ready();
      expect(r.status).toBe(0);
      expect(r.stdout).not.toMatch(/budget|⚠/);
    });

    it("refuses a branch dev has moved past: sync first", () => {
      prd({ "web/a.ts": "2" });
      commit({ "web/a.ts": "changed" }, "dev work");
      const r = ready();
      expect(r.status).toBe(1);
      expect(r.stdout).toContain("# prd/throwaway-x isn't ready to land yet");
      expect(r.stdout).toMatch(/- ✗ dev has newer work \(1 file\(s\) changed\): run `.*sync`/);
      expect(r.stdout).not.toContain("## To land it");
    });

    it("refuses with no worktree to confirm the checks", () => {
      branch({ "web/b.ts": "2" });
      const r = ready();
      expect(r.status).toBe(1);
      expect(r.stdout).toContain("- ✗ no worktree at");
    });
  });

  // The Codex line on an open PR (#7): Codex finished clean on $PR_REVIEWED (its
  // summary comment) and the PR's head is $PR_HEAD. A docs-only commit after the
  // approval keeps it clean (lib.sh's docs_re, as land.sh passes it); code doesn't.
  describe("ready.sh's Codex line", () => {
    const GH_PR = `#!/usr/bin/env bash
case "$1 $2" in
  "repo view") echo o/r ;;
  "pr list") echo 7 ;;
  "run list") echo "[]" ;;
  "api graphql") state='{"code_review":{"commit_sha":"'"$PR_REVIEWED"'","status":"completed"}}'
    comment='{"author":{"login":"chatgpt-codex-connector"},"body":"<!-- codex-review-state:v1 '"\${state//\\"/\\\\\\"}"' -->","createdAt":"2026-01-01T00:00:00Z","updatedAt":"2026-01-01T00:00:00Z"}'
    printf '{"data":{"repository":{"pullRequest":{"number":7,"url":"https://example.test/pr/7","state":"OPEN","headRefName":"prd/throwaway-x","headRefOid":"%s","reviews":{"nodes":[]},"reviewThreads":{"nodes":[]},"comments":{"nodes":[%s]},"reactions":{"nodes":[]}}}}}' "$PR_HEAD" "$comment" ;;
  *) echo "unexpected gh $*" >&2; exit 1 ;;
esac
`;
    // prd/throwaway-x reviewed clean on its first commit, then `after` committed on it.
    const readyAfter = (after) => {
      git("checkout", "-qb", "prd/throwaway-x");
      const reviewed = commit({ "web/b.ts": "2" }, "work");
      const head = commit(after, "after the review");
      git("checkout", "-q", "dev");
      appendFileSync(join(repo, ".git", "info", "exclude"), ".loops/\n");
      git("worktree", "add", "-q", join(repo, ".loops", "throwaway-x"), "prd/throwaway-x");
      writeFileSync(join(root, "bin", "gh"), GH_PR);
      const r = spawnSync("bash", ["loops/ready.sh", "throwaway-x"], {
        cwd: repo,
        encoding: "utf8",
        env: {
          ...process.env,
          PATH: `${join(root, "bin")}:${process.env.PATH}`,
          PR_REVIEWED: reviewed,
          PR_HEAD: head,
        },
      });
      return { r, reviewed: reviewed.slice(0, 7), head: head.slice(0, 7) };
    };

    it("reads clean when only a .md file changed since Codex's approval", () => {
      const { r, reviewed, head } = readyAfter({ "plans/x-plan.md": "## Status\n\nwave 1 landed\n" });
      expect(r.stdout).toContain("- https://github.com/o/r/pull/7");
      expect(r.stdout).toContain(
        `- codex: clean on ${head} (approved on ${reviewed}: only docs changed since)`,
      );
    });

    it("isn't clean when a code file changed since", () => {
      const { r, reviewed, head } = readyAfter({ "web/c.ts": "3" });
      expect(r.stdout).toContain(`- codex: stale (last reviewed ${reviewed}, head ${head}; not carried: `);
      expect(r.stdout).not.toContain("codex: clean");
    });
  });
});

// ready.mjs: a project's readiness on this machine. A fictional project ("harbor")
// whose main checkout tracks a temp bare origin; the machine config lists it.
describe("ready.mjs, a project's readiness here", () => {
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

  // The command: `risa fleet ready` is fleet.mjs's `ready` verb, which wins over a
  // project named "ready" as the other verbs do.
  const fleet = (/** @type {string[]} */ args) =>
    spawnSync("node", [fileURLToPath(new URL("./fleet.mjs", import.meta.url)), ...args, "--main", main], {
      encoding: "utf8",
      env,
    });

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
