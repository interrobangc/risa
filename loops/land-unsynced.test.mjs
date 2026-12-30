// landing/land.sh on an unsynced tip, the landing itself (land.test.mjs has the rest): the
// throwaway repo and helpers are test-support/land-unsynced-fixture.mjs's. Its syncs are in
// land-unsynced-sync and land-unsynced-sync-instead, CI verdicts and dev brakes in land-unsynced-brake, and the
// worktree's state (restored, left over, missing) in land-unsynced-worktree.
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";

import { root, repo, config, git, commit, branch } from "./test-support/land-fixture.mjs";
import {
  OWN,
  steps,
  go,
  toDev,
  started,
  atTip,
  env,
  useUnsyncedRepo,
} from "./test-support/land-unsynced-fixture.mjs";
import { FRESH } from "./landing/tip-judge.ts";
import { runGroup } from "./test-support/test-temp.mjs";

useUnsyncedRepo();

describe("landing/land.sh on an unsynced tip", () => {
  // A sample config with other commands and another id prefix: the landing runs
  // and takes what it says.
  const sample = (change) => {
    const raw = JSON.parse(readFileSync(config, "utf8"));
    change(raw);
    writeFileSync(join(root, "sample.json"), JSON.stringify(raw));
    // Its paths start from its own folder: the tier data and rules the check plan reads go there too.
    for (const rel of [raw.paths.tierData, raw.paths.checkPlanRules]) {
      mkdirSync(dirname(join(root, rel)), { recursive: true });
      cpSync(join(dirname(config), rel), join(root, rel));
    }
    return { RISA_CONFIG: join(root, "sample.json") };
  };

  // RISA-1455: the ESLint config's rule says "unsynced": "lint", and the config has a lint command.
  const lintRule = () => {
    const conf = sample((c) =>
      Object.assign(c.commands, { typegen: "pnpm gen:types", typecheck: "pnpm tsc -b", lint: "pnpm lint" }),
    );
    const rules = join(root, JSON.parse(readFileSync(conf.RISA_CONFIG, "utf8")).paths.checkPlanRules);
    const raw = JSON.parse(readFileSync(rules, "utf8"));
    for (const r of raw.reachesCode) if (r.match.includes("eslint")) r.unsynced = "lint";
    writeFileSync(rules, JSON.stringify(raw));
    return conf;
  };

  it("lands over a lint rule's file once the config's own typegen, typecheck and lint pass, and says so", () => {
    started();
    toDev({ "eslint.config.js": "export default [];" });
    const r = go(lintRule());
    expect(r.status, r.stdout + r.stderr).toBe(0);
    expect(steps()).toEqual(["gen:types", "tsc", "lint"]);
    // The landing's end is recorded after the unsynced typecheck too (land_log_end re-armed).
    const kinds = readFileSync(process.env.RISA_RUN_LOG, "utf8")
      .split("\n")
      .filter(Boolean)
      .map((l) => JSON.parse(l))
      .map((e) => [e.kind, e.exit]);
    expect(kinds).toEqual([
      ["land-start", undefined],
      ["land-end", 0],
    ]);
    expect(r.stdout).toContain(
      "landed on an unsynced tip: `dev` had 1 commit since the last sync, sharing no file with it; only the merged result's typecheck and lint ran",
    );
    expect(r.stdout).toMatch(
      /--body Landed\\? on\\? an\\? unsynced\\? tip:.*typecheck\\? and\\? lint\\? ran/,
    );
    atTip();
  });

  it("takes --fixes in the config's id form", () => {
    started();
    // Each run stops at its words: a gone option after --fixes ends the ones whose ids are read.
    const read = (r) => expect(r.stderr.trim()).toMatch(/--recheck is gone/);
    const conf = sample((c) => (c.backlog.idPrefix = "RISA"));
    const r = go(conf, "--fixes", "B-9");
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain("--fixes takes backlog ids: --fixes RISA-1,RISA-2");
    read(go(conf, "--fixes", "RISA-9,RISA-10", "--recheck"));
    // With a former prefix, its ids are read too.
    const former = sample((c) => Object.assign(c.backlog, { idPrefix: "RISA", formerIdPrefix: "B" }));
    read(go(former, "--fixes", "B-9,RISA-10", "--recheck"));
    expect(go(former, "--fixes", "C-9").stderr).toContain("--fixes takes backlog ids: --fixes RISA-1,RISA-2");
  });

  // RISA-3116: commitsBrought (landing/trunk-drift.ts) and land_push_trunk skip what the config's
  // DRIFT_SKIP_KEYS name (driftSkipped; drift_skipped in landing-lib.sh), not a list of their own: with that
  // set to a file no other list names, both pass a commit to it over and still see one to another file.
  const BROUGHT = `
import { loadConfig } from "./loops/config/config.ts";
import { driftSkipped } from "./loops/landing/ci-paths.ts";
import { gitIn } from "./loops/landing/phase-run.ts";
import { commitsBrought } from "./loops/landing/trunk-drift.ts";
const { config } = loadConfig();
const skipped = driftSkipped({ ...config, paths: { ...config.paths, inbox: "only.txt" } });
console.log(commitsBrought(gitIn("."), process.argv[1], process.argv[2], skipped));`;
  it("skips just drift_skipped's files in both drift callers", () => {
    const base = git("rev-parse", "dev");
    commit({ "only.txt": "o" }, "skipped");
    const skipped = git("rev-parse", "dev");
    commit({ "web/dev.ts": "d" }, "drift");
    const tip = git("rev-parse", "dev");
    const script = [
      "source loops/landing/landing-lib.sh",
      "drift_skipped=(only.txt)",
      `brought() { node --input-type=module -e '${BROUGHT}' "$1" "$2"; }`,
      // push_trunk stubbed: pick moves dev from $1 to $2, as a pickup would.
      'push_trunk() { git -C "$main" update-ref "refs/heads/$trunk" "$to"; }',
      'pick() { git -C "$main" update-ref "refs/heads/$trunk" "$1"; to=$2; (land_push_trunk) >/dev/null 2>&1; echo "push $?"; }',
      `brought ${base} ${skipped}`,
      `brought ${base} ${tip}`,
      `pick ${base} ${skipped}`,
      `pick ${skipped} ${tip}`,
    ].join("\n");
    const r = spawnSync("bash", ["-c", script], {
      cwd: repo,
      encoding: "utf8",
      env: { ...process.env, ...env() },
    });
    expect(r.stdout.trim().split("\n"), r.stderr).toEqual(["0", "1", "push 0", "push 1"]);
  });

  // RISA-1519: origin's dev moves after land judged the drift (here, as gh reads
  // the PR), so land_push_trunk's pickup brings it. The real merge: gh's merge
  // merges the branch into origin's dev from a second clone.
  const moveAtPrRead = (file, extra = {}) => {
    const other = join(root, "other");
    runGroup("git", ["clone", "-q", "-b", "dev", join(root, "origin.git"), other]);
    mkdirSync(dirname(join(other, file)), { recursive: true });
    writeFileSync(join(other, file), "theirs");
    const id = ["-c", "user.email=t@example.com", "-c", "user.name=T"];
    runGroup("git", ["-C", other, "add", "-A"]);
    runGroup("git", ["-C", other, ...id, "commit", "-qm", "moved"]);
    const gh = join(root, "bin", "gh");
    renameSync(gh, `${gh}-stub`);
    const once = join(root, "moved");
    writeFileSync(
      gh,
      `#!/usr/bin/env bash
if [[ "$1 $2" == "api graphql" && ! -e ${once} ]]; then touch ${once}; git -C ${other} push -q origin dev; fi
if [[ "$1 $2" == "pr merge" ]]; then
  git -C ${other} ${id.join(" ")} pull -q --no-rebase --no-edit "$PWD" prd/throwaway-x && git -C ${other} push -q origin dev && echo merged >> "$GH_MERGE_LOG"
  exit
fi
exec ${gh}-stub "$@"
`,
    );
    chmodSync(gh, 0o755);
    return go({ RISA_PR_THROWAWAY: "", GH_MERGE_LOG: join(root, "merge.log"), ...extra });
  };

  it("checks the merge with the move, linted for a lint rule's file, and refuses when it fails, naming no unsynced landing", () => {
    started();
    toDev({ "web/dev.ts": "d" });
    const r = moveAtPrRead("eslint.config.js", { ...lintRule(), PNPM_LINT_FAIL: "1" });
    expect(r.status).not.toBe(0);
    // Linted for the move alone, not for the drift before it.
    expect(steps()).toEqual(["gen:types", "tsc", "gen:types", "tsc", "lint"]);
    // RISA-1481: the unsynced line read as a success when a later step refused.
    expect(r.stdout).not.toContain("landed on an unsynced tip");
    expect(r.stderr).toContain("checks didn't see (eslint.config.js…): nothing landed");
    expect(existsSync(join(root, "merge.log"))).toBe(false);
    atTip();
  });

  // The stage land_push_trunk asks (tip-acts.ts pickup): its no is the refusal above.
  it("a dev picked up at the push with a file the branch changed isn't taken, and nothing is typechecked", () => {
    started();
    toDev({ [OWN]: "theirs" });
    const out = join(root, "pickup");
    const words = {
      ...{ out, state: JSON.stringify(FRESH), sha: git("rev-parse", "dev"), branch: "prd/throwaway-x" },
      ...{
        path: "pr",
        main: repo,
        loops: join(repo, ".loops"),
        worktree: join(repo, ".loops", "throwaway-x"),
      },
      ...{ trunk: "dev", base: "dev", docs: "\\.md$" },
    };
    const args = Object.entries(words).map(([k, v]) => `--${k}=${v}`);
    const r = runGroup("node", ["loops/landing/tip-acts.ts", "pickup", ...args], {
      cwd: repo,
      encoding: "utf8",
      env: { ...process.env, ...env() },
    });
    expect(r.status, String(r.stderr)).toBe(0);
    expect(readFileSync(out, "utf8").split("\n")).toEqual(
      expect.arrayContaining(["outcome=go", "pickup=no"]),
    );
    expect(steps()).toEqual([]);
  });

  it("lands on when dev moves just before the push onto another file, naming the unsynced landing after its Landed line", () => {
    started();
    toDev({ "web/dev.ts": "d" });
    const r = moveAtPrRead("web/later.ts");
    expect(r.status, r.stdout + r.stderr).toBe(0);
    expect(readFileSync(join(root, "merge.log"), "utf8")).toContain("merged");
    // The picked-up dev's merge is typechecked too, as the unsynced landing's was.
    expect(steps()).toEqual(["typegen", "typecheck", "typegen", "typecheck"]);
    expect(r.stdout).toContain(
      "landed on an unsynced tip: `dev` had 1 commit since the last sync, sharing no file with it; only the merged result's typecheck ran",
    );
    const landed = r.stdout.indexOf("Landed prd/throwaway-x in");
    expect(landed).toBeGreaterThan(-1);
    expect(r.stdout.indexOf("landed on an unsynced tip")).toBeGreaterThan(landed);
  });

  it("lands a Markdown-only branch with no worktree and no typecheck, counting only the commits that are drift", () => {
    branch({ "docs/x.md": "d" });
    toDev({ "plans/backlog.md": "b" });
    toDev({ "web/dev.ts": "d" });
    const r = go();
    expect(r.status, r.stdout + r.stderr).toBe(0);
    expect(steps()).toEqual([]);
    expect(r.stdout).toContain("Markdown only, so no typecheck ran");
    expect(r.stdout).toContain("`dev` had 1 commit since");
  });

  it("the local path's merge commit and the to-test file carry the line", () => {
    git("checkout", "-qb", "hotfix/throwaway-y");
    commit({ [OWN]: "own" }, "fix it");
    git("checkout", "-q", "dev");
    git("worktree", "add", "-q", join(repo, ".loops", "hotfix-throwaway-y"), "hotfix/throwaway-y");
    commit({ "web/dev.ts": "d" }, "dev work");
    const r = spawnSync(
      "bash",
      ["loops/landing/land.sh", "hotfix/throwaway-y", "--local", "-m", "fix(web): c"],
      {
        cwd: repo,
        encoding: "utf8",
        env: { ...process.env, ...env(), PATH: `${join(root, "bin")}:${process.env.PATH}` },
      },
    );
    expect(r.status, r.stdout + r.stderr).toBe(0);
    expect(git("log", "-1", "--format=%s")).toBe("fix(web): c");
    expect(git("log", "-1", "--format=%b")).toContain(
      "Landed on an unsynced tip: dev had 1 commit since the last sync, sharing no file with it",
    );
    const [file] = readdirSync(join(repo, "to-test"));
    expect(readFileSync(join(repo, "to-test", file), "utf8")).toContain("landed on an unsynced tip");
  });
});
