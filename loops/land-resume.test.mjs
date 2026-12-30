// landing/land.sh's --resume (land.test.mjs has the rest; land-force has --force and --no-review):
// the throwaway repo is test-support/land-fixture.mjs's.
import { spawnSync } from "node:child_process";
import {
  appendFileSync,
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
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { storeFor } from "./store/private-store-write.ts";
import { loadConfig } from "./config/config.ts";
import { recordStep } from "./landing/journal-files.ts";
import { journalOf } from "./landing/journal-store.ts";
import { root, repo, config, git, commit, branch, useLandRepo } from "./test-support/land-fixture.mjs";
import { freshHub } from "./test-support/test-hub.ts";
import { BASE, scaledWait } from "./test-support/test-limits.mjs";
import { removeTemp, runGroup, tempDir } from "./test-support/test-temp.mjs";
import { lineWith } from "./test-support/line-with.ts";

useLandRepo();
// A case that kills a landing runs it nearly whole, and its resumes after: its limit is a
// landing's, scaled for the load (RISA-4076).
const LANDING = { timeout: scaledWait(4 * BASE.testTimeout) };
// The hub client packages at their real folders (pnpm's .pnpm/ copies), as land-fence.test.mjs links them.
const NODE_MODULES = fileURLToPath(new URL("../node_modules", import.meta.url));
const HUB_CLIENTS = ["postgres", "@electric-sql/pglite"].map((name) => [
  name,
  realpathSync(join(NODE_MODULES, name)),
]);

describe("landing/land.sh --resume", () => {
  const board = () => join(root, "notices");
  const mergeLog = () => join(root, "merges.log");
  const journal = (b = "prd-throwaway-x") => join(root, "landing", `${b}.json`);
  const notices = () =>
    existsSync(board()) ? readdirSync(board()).filter((f) => /^n\d+\.json$/.test(f)) : [];
  const toTest = () => (existsSync(join(repo, "to-test")) ? readdirSync(join(repo, "to-test")) : []);
  const merges = () => (existsSync(mergeLog()) ? readFileSync(mergeLog(), "utf8").trim().split("\n") : []);
  const run = (args, extra = {}) =>
    spawnSync("bash", ["loops/landing/land.sh", ...args], {
      cwd: repo,
      encoding: "utf8",
      env: {
        ...process.env,
        PATH: `${join(root, "bin")}:${process.env.PATH}`,
        PR_HEAD: spawnSync("git", ["-C", repo, "rev-parse", "prd/throwaway-x"], {
          encoding: "utf8",
        }).stdout.trim(),
        RISA_NOTICES_DIR: board(),
        GH_MERGE_LOG: mergeLog(),
        ...extra,
      },
    });
  const PRD = ["throwaway-x", "-m", "feat(throwaway-x): t (B-1)", "--force", "--no-review", "--by-user"];
  const HOTFIX = ["hotfix/throwaway-y", "--local", "--force", "--by-user", "-m", "fix(web): c"];
  const killedAt = (args, step, extra = {}) => {
    const r = run(args, { ...extra, RISA_LAND_KILL_AT: step });
    expect(r.signal, r.stderr + r.stdout).toBe("SIGKILL");
    return r;
  };
  const resume = (b, extra) => run(["--resume", b], extra);
  /** The step the journal names. */
  const recorded = (b) => JSON.parse(readFileSync(journal(b), "utf8")).step;
  /** A resume of B killed just before STEP: the journal names the one before it, AT. */
  const cutAgain = (b, step, at) => {
    killedAt(["--resume", b], step);
    expect(recorded(b.replace("/", "-"))).toBe(at);
  };
  const has = (ref, tip) =>
    spawnSync("git", ["-C", repo, "merge-base", "--is-ancestor", tip, ref]).status === 0;
  const hotfix = () => {
    git("checkout", "-qb", "hotfix/throwaway-y");
    commit({ "web/c.ts": "3" }, "fix it");
    git("checkout", "-q", "dev");
    return git("rev-parse", "hotfix/throwaway-y");
  };

  describe("on the PR path", () => {
    let tip;
    beforeEach(() => {
      branch({ "web/b.ts": "2" });
      tip = git("rev-parse", "prd/throwaway-x");
    });

    // One landing, cut off again at each step past its merge: each kill leaves the journal land.sh had
    // written by then, and the next resume goes on from it (v0.45.1's below are written by hand).
    it(
      "a landing killed before each step past its merge resumes there: one merge, one report, one notice, a synced dev",
      LANDING,
      () => {
        killedAt(PRD, "mark");
        expect(recorded()).toBe("merge");
        cutAgain("prd/throwaway-x", "to-test", "mark");
        expect(toTest()).toEqual([]);
        cutAgain("prd/throwaway-x", "notice", "to-test");
        const report = join(repo, "to-test", toTest()[0]);
        const written = readFileSync(report, "utf8");
        git("fetch", "-q", "origin");
        expect(written).toContain(`as \`${git("rev-parse", "--short", "origin/dev")}\``);
        // The user's own words in the report outlive the resumes.
        appendFileSync(report, "- tried it\n");
        cutAgain("prd/throwaway-x", "dev-sync", "notice");
        expect(notices()).toHaveLength(1);
        expect(has("dev", tip)).toBe(false);
        cutAgain("prd/throwaway-x", "flakes", "dev-sync");
        expect(has("dev", tip)).toBe(true);
        const r = resume("prd/throwaway-x");
        expect(r.status, r.stderr + r.stdout).toBe(0);
        expect(r.stdout).toContain("finish:");
        expect(merges()).toEqual(["merged"]);
        expect(git("rev-parse", "dev")).toBe(git("rev-parse", "origin/dev"));
        expect(toTest()).toHaveLength(1);
        expect(readFileSync(report, "utf8").startsWith(`${written}- tried it\n`)).toBe(true);
        expect(notices()).toHaveLength(1);
        expect(readdirSync(join(root, "landing"))).toEqual([]);
      },
    );

    // Cut off before its merge, then, landed again, before its first step. RISA-1821: a resume with no journal
    // rescued nothing, so it isn't counted toward rescueDue; one that finds a cut-off landing's journal is.
    it(
      "killed before the GitHub merge, a resume asks while GitHub's state is unknown, then undoes it, and it goes through land again; killed there before its first step, there's nothing to resume",
      LANDING,
      () => {
        const log = process.env.RISA_RUN_LOG;
        const rescues = () =>
          readFileSync(log, "utf8")
            .split("\n")
            .filter((l) => l.trim() && JSON.parse(l).kind === "rescue").length;
        killedAt(PRD, "merge");
        expect(merges()).toEqual([]);
        const asks = resume("prd/throwaway-x", { GH_PR_STATE: "WEIRD" });
        expect(asks.status).toBe(3);
        expect(asks.stdout + asks.stderr).toContain("ask");
        expect(existsSync(journal())).toBe(true);
        expect(merges()).toEqual([]);
        expect(rescues()).toBe(1);

        const r = resume("prd/throwaway-x");
        expect(r.status, r.stderr + r.stdout).toBe(0);
        expect(r.stdout).toContain("undone");
        expect(rescues()).toBe(2);
        expect(readdirSync(join(root, "landing"))).toEqual([]);
        expect(merges()).toEqual([]);
        expect(toTest()).toEqual([]);

        // Past every refusal and gate again, up to its first step.
        killedAt(PRD, "push");
        expect(existsSync(journal())).toBe(false);
        const none = resume("prd/throwaway-x");
        expect(none.status, none.stderr + none.stdout).toBe(0);
        expect(none.stdout).toEqual(lineWith("no cut-off", "prd/throwaway-x"));
        expect(rescues()).toBe(2);
      },
    );

    // A journal that can't be read (here its folder is a file) never reads as "no record".
    it("a journal that can't be read stops the landing and the resume, merging nothing", () => {
      const notAFolder = join(root, "not-a-folder");
      writeFileSync(notAFolder, "x\n");
      const r = run(PRD, { RISA_LANDING_DIR: notAFolder });
      expect(r.status, r.stderr + r.stdout).toBe(1);
      expect(r.stderr).toContain("ENOTDIR");
      expect(merges()).toEqual([]);
      git("fetch", "-q", "origin");
      expect(has("origin/dev", tip)).toBe(false);
      const again = resume("prd/throwaway-x", { RISA_LANDING_DIR: notAFolder });
      expect(again.status).toBe(3);
      expect(again.stderr).toContain("ENOTDIR");
    });

    it("a refusal at the push drops the journal: nothing landed", () => {
      // A move onto the branch's own file: one an unsynced landing can't take
      // either, so the push still refuses (RISA-1519).
      git("checkout", "-q", "dev");
      commit({ "web/b.ts": "o" }, "elsewhere");
      git("push", "-q", "origin", "dev");
      git("reset", "-q", "--hard", "HEAD^");
      const r = run(PRD);
      expect(r.status).not.toBe(0);
      expect(r.stderr).toEqual(lineWith("didn't see", "web/b.ts", "nothing landed"));
      expect(existsSync(journal())).toBe(false);
    });
  });

  // The journals of v0.45.1's land.sh, in its own bytes, but for the paths, the tip and the pid: a landing
  // cut off by an earlier release is finished by this one, whatever this one writes itself. The steps
  // between these are the killed landings' and land-journal.test.mjs's.
  describe("from a journal v0.45.1 wrote", () => {
    const body = () => join(root, "landing", "prd-throwaway-x.to-test.md");
    const report = () => join(repo, "to-test", "2026-12-23-1529-throwaway-x.md");
    /** Its journal of PATH cut off right after its STEP, with the lines after `at`. */
    const wrote = (path, step, tip, after = "", flakes = "") => `{
  "started": "2026-12-23T20:29:44.788Z",
  "branch": "prd/throwaway-x",
  "path": "${path}",
  "tip": "${tip}",
  "msg": "feat(throwaway-x): t (B-1)",
  "topic": "throwaway-x",
  "number": "${path === "pr" ? "7" : ""}",
  "url": "${path === "pr" ? "https://example.test/pr/7" : ""}",
  "wantToTest": "1",
  "toTest": "${report()}",
  "toTestStem": "",
  "toTestBody": "${body()}",
  "changed": "web/b.ts",
  "gateFlakes": "${flakes}",
  "gateBase": "",
  "gateRun": "",
  "pid": "1",
  "closing": "${path === "pr" ? "B-1" : ""}",
  "step": "${step}",
  "at": "2026-12-23T20:29:46.626Z"${after}
}
`;
    const NOTICED = `,\n  "noticed": "1"`;
    it.each([
      ["pr", "mark", "merge", ""],
      ["pr", "dev-sync, with flakes to file", "notice", NOTICED, "1"],
      ["local", "splits", "flakes", NOTICED],
    ])(
      "the %s path, cut off at %s: finished, each step after it done once",
      (path, at, step, after, flakes) => {
        const filed = join(root, "filed");
        if (flakes)
          commit(
            {
              "ci/ci.mjs": `import { appendFileSync } from "node:fs";\nappendFileSync(${JSON.stringify(filed)}, process.argv.slice(2, 4).join(" ") + "\\n");\n`,
            },
            "a filing that says it ran",
          );
        branch({ "web/b.ts": "2" });
        const tip = git("rev-parse", "prd/throwaway-x");
        const old = git("rev-parse", "dev");
        git("merge", "-q", "--no-ff", "-m", "feat(throwaway-x): t (B-1)", "prd/throwaway-x");
        const landed = git("rev-parse", "dev");
        git("push", "-q", "origin", "dev");
        // GitHub made the PR's merge: the main checkout has it from dev-sync on.
        if (path === "pr") git("reset", "-q", "--hard", old);
        mkdirSync(dirname(body()), { recursive: true });
        writeFileSync(body(), "# Landed: x\n\nas `@@LANDED_AS@@`\n");
        const written = at !== "mark";
        if (written) {
          mkdirSync(dirname(report()), { recursive: true });
          writeFileSync(report(), "written before the cut\n");
        }
        writeFileSync(journal(), wrote(path, step, tip, after, flakes));
        const r = resume("prd/throwaway-x", { GH_PR_STATE: "MERGED" });
        expect(r.status, r.stderr + r.stdout).toBe(0);
        expect(r.stdout).toEqual(lineWith("cut off", `${step} step`, `${path} path`));
        expect(git("rev-parse", "dev")).toBe(landed);
        expect(readFileSync(report(), "utf8")).toBe(
          written
            ? "written before the cut\n"
            : `# Landed: x\n\nas \`${git("rev-parse", "--short", landed)}\`\n`,
        );
        expect(notices()).toHaveLength(after ? 0 : 1);
        expect(existsSync(filed) && readFileSync(filed, "utf8")).toBe(
          flakes ? "file prd/throwaway-x\n" : false,
        );
        expect(merges()).toEqual([]);
        expect(readdirSync(join(root, "landing"))).toEqual([]);
      },
    );
  });

  describe("on the local path", () => {
    let tip;
    beforeEach(() => {
      tip = hotfix();
    });

    const originDev = () => git("ls-remote", "origin", "refs/heads/dev").split(/\s+/)[0];
    // RISA-1563: cut off between its merge and its push, a local landing's resume pushes the trunk.
    it(
      "a landing killed before its push, then before each step after it, resumes there: one merge, on origin, one report, one notice",
      LANDING,
      () => {
        const before = originDev();
        killedAt(HOTFIX, "push");
        expect(has("dev", tip)).toBe(true);
        expect(originDev()).toBe(before);
        cutAgain("hotfix/throwaway-y", "mark", "merge");
        expect(originDev()).toBe(git("rev-parse", "dev"));
        cutAgain("hotfix/throwaway-y", "to-test", "mark");
        cutAgain("hotfix/throwaway-y", "notice", "to-test");
        cutAgain("hotfix/throwaway-y", "flakes", "notice");
        const r = resume("hotfix/throwaway-y");
        expect(r.status, r.stderr + r.stdout).toBe(0);
        expect(r.stdout + r.stderr).not.toContain("push origin dev");
        expect(git("rev-list", "--merges", "--count", "dev")).toBe("1");
        expect(toTest()).toHaveLength(1);
        expect(notices()).toHaveLength(1);
        expect(readdirSync(join(root, "landing"))).toEqual([]);
      },
    );

    it("cut off before its push with origin refusing, its resume keeps the merge local and prints the publish line", () => {
      git("merge", "-q", "--no-ff", "-m", "fix(web): c", "hotfix/throwaway-y");
      const file = journal("hotfix-throwaway-y");
      recordStep(file, "merge", { branch: "hotfix/throwaway-y", path: "local", tip, pid: "1" });
      const hook = join(root, "origin.git", "hooks", "pre-receive");
      writeFileSync(hook, "#!/usr/bin/env bash\nexit 1\n");
      chmodSync(hook, 0o755);
      const before = originDev();
      const r = resume("hotfix/throwaway-y");
      expect(r.status, r.stderr + r.stdout).toBe(0);
      expect(originDev()).toBe(before);
      expect(r.stdout).toContain("push origin dev");
      expect(r.stdout).toEqual(lineWith("merge", "dev only"));
    });

    // A landing cut off inside `git merge`: the journal at merge, MERGE_HEAD the tip, nothing pushed.
    const midMerge = () => {
      killedAt(HOTFIX, "push");
      git("reset", "-q", "--hard", "HEAD^");
      git("merge", "-q", "--no-ff", "--no-commit", "hotfix/throwaway-y");
    };
    const mergeHead = () => join(git("rev-parse", "--absolute-git-dir"), "MERGE_HEAD");

    it("killed mid-merge, it never aborts a MERGE_HEAD other than the recorded tip; its own it aborts, leaving nothing of it", () => {
      midMerge();
      const before = git("rev-parse", "dev");
      git("merge", "--abort");
      git("checkout", "-qb", "other");
      const other = commit({ "web/d.ts": "4" }, "other work");
      git("checkout", "-q", "dev");
      git("merge", "-q", "--no-ff", "--no-commit", "other");
      const asks = resume("hotfix/throwaway-y");
      expect(asks.status).toBe(3);
      expect(asks.stdout).toContain("never aborted");
      expect(readFileSync(mergeHead(), "utf8").trim()).toBe(other);
      expect(existsSync(journal("hotfix-throwaway-y"))).toBe(true);

      git("merge", "--abort");
      git("merge", "-q", "--no-ff", "--no-commit", "hotfix/throwaway-y");
      const r = resume("hotfix/throwaway-y");
      expect(r.status, r.stderr + r.stdout).toBe(0);
      expect(r.stdout).toEqual(lineWith("aborted", tip.slice(0, 7)));
      expect(existsSync(mergeHead())).toBe(false);
      expect(git("rev-parse", "dev")).toBe(before);
      expect(git("status", "--porcelain", "--untracked-files=no")).toBe("");
      expect(readdirSync(join(root, "landing"))).toEqual([]);
    });
  });
  // Slice 7 (landing-queue-3): a project with an inbox store keeps
  // its journal on the hub (freshHub), never in the landing folder.
  describe("on a hub-backed project", () => {
    const hubRoot = tempDir("land-resume-hub-");
    let hubUrl = "";
    let dropHub = async () => {};
    let onHub = {};
    beforeAll(async () => {
      ({ url: hubUrl, drop: dropHub } = await freshHub(join(hubRoot, "hub")));
    });
    afterAll(() => dropHub());
    afterAll(() => removeTemp(hubRoot));
    const hubRecord = (b) =>
      journalOf({ config: loadConfig().config, env: { ...process.env, ...onHub } }).get(b);
    const folderRecords = () =>
      existsSync(join(root, "landing"))
        ? readdirSync(join(root, "landing")).filter((f) => f.endsWith(".json"))
        : [];
    let tip;
    beforeEach(() => {
      // The copied loops/ resolve the hub clients above the repo: this test's own node_modules.
      for (const [name, dir] of HUB_CLIENTS) {
        const link = join(root, "node_modules", name);
        mkdirSync(dirname(link), { recursive: true });
        symlinkSync(dir, link);
      }
      // The inbox store, fetched into the clones land reads.
      const store = join(root, "store.git");
      runGroup("git", ["init", "-q", "--bare", store]);
      const clones = join(root, "clones");
      storeFor(store, { env: { RISA_INBOX_STORE: clones } }).writeFiles(
        ["README.md"],
        () => ({ "README.md": "the fixture store\n" }),
        "fixture",
        { log: () => {} },
      );
      const raw = JSON.parse(readFileSync(config, "utf8"));
      writeFileSync(config, JSON.stringify({ ...raw, inbox: { repo: store } }, null, 2));
      onHub = { RISA_INBOX_STORE: clones, RISA_HUB_URL: hubUrl, RISA_MACHINE_NAME: "galley" };
      if (hubUrl.startsWith("pglite:")) onHub.RISA_LAND_QUEUE_FILE = join(root, "land-queue.json");
      branch({ "web/b.ts": "2" });
      tip = git("rev-parse", "prd/throwaway-x");
    });

    // The one landing cut off late by itself: above, it is a resume that is killed past the first step.
    it(
      "cut off near its end, it resumes from the hub record and drops it, writing no file: one report, one notice",
      LANDING,
      () => {
        killedAt(PRD, "flakes", onHub);
        expect(merges()).toEqual(["merged"]);
        expect(hubRecord("prd/throwaway-x")).toMatchObject({ step: "dev-sync", tip });
        expect(folderRecords()).toEqual([]);
        const refused = run(PRD, onHub);
        expect(refused.status).not.toBe(0);
        expect(refused.stderr).toContain("pnpm prd land --resume prd/throwaway-x");
        const r = resume("prd/throwaway-x", onHub);
        expect(r.status, r.stderr + r.stdout).toBe(0);
        expect(merges()).toEqual(["merged"]);
        git("fetch", "-q", "origin");
        expect(has("origin/dev", tip)).toBe(true);
        expect(toTest()).toHaveLength(1);
        expect(notices()).toHaveLength(1);
        expect(hubRecord("prd/throwaway-x")).toBeNull();
        expect(folderRecords()).toEqual([]);
      },
    );

    it("with its hub unreachable, it stops at its first journal call, merging nothing", () => {
      const r = run(PRD, { ...onHub, RISA_HUB_URL: "postgres://127.0.0.1:1/none" });
      expect(r.status, r.stderr + r.stdout).not.toBe(0);
      expect(r.stderr).toContain("landing journal");
      expect(r.stderr).toContain("hub");
      expect(merges()).toEqual([]);
      git("fetch", "-q", "origin");
      expect(has("origin/dev", tip)).toBe(false);
      expect(folderRecords()).toEqual([]);
    });
  });
});
