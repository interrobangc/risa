// landing/land.sh on an unsynced tip, the landing itself (land.test.mjs has the rest): the
// throwaway repo and helpers are test-support/land-unsynced-fixture.mjs's. Its syncs are in
// land-unsynced-sync and land-unsynced-sync-instead, CI verdicts and dev brakes in land-unsynced-brake, and the
// worktree's state (restored, left over, missing) in land-unsynced-worktree.
import { execFileSync, spawnSync } from "node:child_process";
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
import { runGroup } from "./test-support/test-temp.mjs";

useUnsyncedRepo();

describe("landing/land.sh on an unsynced tip", () => {
  it("lands over drift on other files: typegen then typecheck, the line printed and in --body", () => {
    started();
    toDev({ "web/dev.ts": "d" });
    const r = go();
    expect(r.status, r.stdout + r.stderr).toBe(0);
    expect(steps()).toEqual(["typegen", "typecheck"]);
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
      "landed on an unsynced tip: `dev` had 1 commit since the last sync, sharing no file with it; only the merged result's typecheck ran",
    );
    expect(r.stdout).toMatch(/--body Landed\\? on\\? an\\? unsynced\\? tip:/);
    atTip();
  });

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

  it("runs the config's typegen and typecheck", () => {
    started();
    toDev({ "lib/dev.ts": "d" });
    const conf = sample((c) =>
      Object.assign(c.commands, { typegen: "pnpm gen:types", typecheck: "pnpm tsc -b" }),
    );
    const r = go(conf);
    expect(r.status, r.stdout + r.stderr).toBe(0);
    expect(steps()).toEqual(["gen:types", "tsc"]);
    atTip();
  });

  // RISA-1455: the ESLint config's rule says "unsynced": "lint", and the config has a lint command.
  const lintRule = () => {
    const conf = sample((c) => (c.commands.lint = "pnpm lint"));
    const rules = join(root, JSON.parse(readFileSync(conf.RISA_CONFIG, "utf8")).paths.checkPlanRules);
    const raw = JSON.parse(readFileSync(rules, "utf8"));
    for (const r of raw.reachesCode) if (r.match.includes("eslint")) r.unsynced = "lint";
    writeFileSync(rules, JSON.stringify(raw));
    return conf;
  };

  it("lands over a lint rule's file once the merge typechecks and lints, and says so", () => {
    started();
    toDev({ "eslint.config.js": "export default [];" });
    const r = go(lintRule());
    expect(r.status, r.stdout + r.stderr).toBe(0);
    expect(steps()).toEqual(["typegen", "typecheck", "lint"]);
    expect(r.stdout).toContain(
      "landed on an unsynced tip: `dev` had 1 commit since the last sync, sharing no file with it; only the merged result's typecheck and lint ran",
    );
    expect(r.stdout).toMatch(
      /--body Landed\\? on\\? an\\? unsynced\\? tip:.*typecheck\\? and\\? lint\\? ran/,
    );
    atTip();
  });

  it("refuses a lint rule's file with the drift refusal when the merge doesn't lint", () => {
    started();
    toDev({ "eslint.config.js": "export default [];" });
    const r = go({ ...lintRule(), PNPM_LINT_FAIL: "1" });
    expect(r.status).not.toBe(0);
    expect(steps()).toEqual(["typegen", "typecheck", "lint"]);
    expect(r.stderr).toContain("has moved since prd/throwaway-x last synced");
    expect(r.stderr).toContain("the merged result doesn't pass its typecheck and lint");
    expect(r.stdout).not.toContain("landed on an unsynced tip");
    atTip();
  });

  // RISA-1482: Markdown both sides changed isn't shared, but the merge takes it.
  const MD_LINE =
    "sharing no code file with it (the merge also took 1 Markdown file both changed: docs/a.md)";

  it("names the Markdown both sides changed in the landing's report", () => {
    started({ [OWN]: "own", "docs/a.md": "same\n" });
    toDev({ "web/dev.ts": "d", "docs/a.md": "same\n" });
    const r = go();
    expect(r.status, r.stdout + r.stderr).toBe(0);
    expect(r.stdout).toContain(
      `landed on an unsynced tip: \`dev\` had 1 commit since the last sync, ${MD_LINE}; only the merged result's typecheck ran`,
    );
    expect(r.stdout).not.toContain("sharing no file with it");
    atTip();
  });

  it("takes --fixes in the config's id form", () => {
    started();
    const conf = sample((c) => (c.backlog.idPrefix = "RISA"));
    const r = go(conf, "--fixes", "B-9");
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain("--fixes takes backlog ids: --fixes RISA-1,RISA-2");
    expect(go(conf, "--fixes", "RISA-9,RISA-10").stderr).not.toContain("--fixes takes");
    // With a former prefix, its ids are read too.
    const former = sample((c) => Object.assign(c.backlog, { idPrefix: "RISA", formerIdPrefix: "B" }));
    expect(go(former, "--fixes", "B-9,RISA-10").stderr).not.toContain("--fixes takes");
    expect(go(former, "--fixes", "C-9").stderr).toContain("--fixes takes backlog ids: --fixes RISA-1,RISA-2");
  });

  // A Markdown-only branch: the count is the same with the typecheck or without,
  // and the typecheck (a worktree merge in a check lease) doubled the landing,
  // which a loaded full run then took past the limit read as this file started
  // (RISA-1175).
  it("counts only the commits that are drift", () => {
    branch({ "docs/x.md": "d" });
    toDev({ "plans/backlog.md": "b" });
    toDev({ "web/dev.ts": "d" });
    const r = go();
    expect(r.status, r.stdout + r.stderr).toBe(0);
    expect(r.stdout).toContain("`dev` had 1 commit since");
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

  // One risky kind is enough here: which files are risky is check-plan.test.mjs's (riskyKind).
  it.each([["a migration", "db/migrations/0001_x.sql"]])(
    "refuses dev bringing %s to a branch with no CI tier, naming it",
    (_kind, file) => {
      started();
      toDev({ [file]: "x" });
      const r = go();
      expect(r.status).not.toBe(0);
      expect(r.stderr).toContain(file);
      expect(steps()).toEqual([]);
    },
  );

  it("keeps the drift refusal with --fixes and with RISA_UNSYNCED=off", () => {
    started();
    toDev({ "web/dev.ts": "d" });
    const refused = [go({}, "--fixes", "B-9"), go({ RISA_UNSYNCED: "off" })];
    for (const r of refused) {
      expect(r.status).not.toBe(0);
      expect(r.stderr).toContain("has moved since");
    }
    expect(steps()).toEqual([]);
  });

  it("refuses when dev moves onto a shared file during the typecheck", () => {
    started();
    toDev({ "web/dev.ts": "d" });
    const other = join(root, "other");
    execFileSync("git", ["clone", "-q", "-b", "dev", join(root, "origin.git"), other]);
    mkdirSync(join(other, "loops"), { recursive: true });
    writeFileSync(join(other, OWN), "theirs");
    execFileSync("git", ["-C", other, "add", "-A"]);
    execFileSync("git", [
      "-C",
      other,
      "-c",
      "user.email=t@example.com",
      "-c",
      "user.name=T",
      "commit",
      "-qm",
      "moved",
    ]);
    const r = go({ PNPM_ON_TYPECHECK: `git -C ${other} push -q origin dev` });
    expect(r.status).not.toBe(0);
    expect(r.stdout).toContain("judging it once more");
    expect(r.stderr).toContain(`changed ${OWN}`);
    atTip();
  });

  it("typechecks once more when dev moves onto other files, then lands", () => {
    started();
    toDev({ "web/dev.ts": "d" });
    const other = join(root, "other");
    execFileSync("git", ["clone", "-q", "-b", "dev", join(root, "origin.git"), other]);
    writeFileSync(join(other, "web/later.ts"), "later");
    execFileSync("git", ["-C", other, "add", "-A"]);
    execFileSync("git", [
      "-C",
      other,
      "-c",
      "user.email=t@example.com",
      "-c",
      "user.name=T",
      "commit",
      "-qm",
      "moved",
    ]);
    const once = join(root, "once");
    const r = go({
      PNPM_ON_TYPECHECK: `[[ -e ${once} ]] || { touch ${once}; git -C ${other} push -q origin dev; }`,
    });
    expect(r.status, r.stdout + r.stderr).toBe(0);
    expect(steps()).toEqual(["typegen", "typecheck", "typegen", "typecheck"]);
    expect(r.stdout).toContain("`dev` had 2 commits since");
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

  it("lands on when dev moves just before the push onto a file the branch doesn't touch", () => {
    started();
    const r = moveAtPrRead("web/later.ts");
    expect(r.status, r.stdout + r.stderr).toBe(0);
    expect(r.stderr).not.toContain("checks didn't see (web/later.ts…): nothing landed");
    expect(readFileSync(join(root, "merge.log"), "utf8")).toContain("merged");
    // The picked-up dev's merge was typechecked, as an unsynced landing's is.
    expect(steps()).toEqual(["typegen", "typecheck"]);
  });

  it("refuses a move onto other files when the merge with it doesn't typecheck", () => {
    started();
    const r = moveAtPrRead("web/later.ts", { PNPM_FAIL: "1" });
    expect(r.status).not.toBe(0);
    expect(steps()).toEqual(["typegen", "typecheck"]);
    expect(r.stderr).toContain("checks didn't see (web/later.ts…): nothing landed");
    expect(existsSync(join(root, "merge.log"))).toBe(false);
    atTip();
  });

  it("lints the merge when the move brings a lint rule's file, refusing when it fails", () => {
    started();
    const r = moveAtPrRead("eslint.config.js", { ...lintRule(), PNPM_LINT_FAIL: "1" });
    expect(r.status).not.toBe(0);
    expect(steps()).toEqual(["typegen", "typecheck", "lint"]);
    expect(r.stderr).toContain("checks didn't see (eslint.config.js…): nothing landed");
  });

  it("refuses when dev moves just before the push onto a file the branch changed", () => {
    started();
    const r = moveAtPrRead(OWN);
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain(
      `origin/dev brought changes this landing's checks didn't see (${OWN}…): nothing landed`,
    );
  });

  // RISA-1481: the unsynced line read as a success when a later step refused.
  it("doesn't name an unsynced landing that then refuses", () => {
    started();
    toDev({ "web/dev.ts": "d" });
    const r = moveAtPrRead(OWN);
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain("nothing landed");
    expect(r.stdout).not.toContain("landed on an unsynced tip");
  });

  it("names an unsynced landing after its Landed line once it has merged", () => {
    started();
    toDev({ "web/dev.ts": "d" });
    const r = moveAtPrRead("web/later.ts");
    expect(r.status, r.stdout + r.stderr).toBe(0);
    const landed = r.stdout.indexOf("Landed prd/throwaway-x in");
    expect(landed).toBeGreaterThan(-1);
    expect(r.stdout.indexOf("landed on an unsynced tip")).toBeGreaterThan(landed);
  });

  it("lands a Markdown-only branch with no worktree and no typecheck", () => {
    branch({ "docs/x.md": "d" });
    toDev({ "web/dev.ts": "d" });
    const r = go();
    expect(r.status, r.stdout + r.stderr).toBe(0);
    expect(steps()).toEqual([]);
    expect(r.stdout).toContain("Markdown only, so no typecheck ran");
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
