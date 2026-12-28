// `land` in a landing's own worktree (RISA_LANDING_TREE, landing-tree.ts): what it judges, tests and merges
// is that worktree's branch, while the builder goes on in its own. Each case is a landing of land.sh end to
// end on its own copy of land-fixture.mjs's throwaway repo, and the stubs work in the builder's worktree
// while the landing runs them.
// Tests ./land.sh
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "vitest";

import { GH_CI, GH_RUNS, useLandCases } from "../test-support/land-fixture.mjs";
import { BASE, scaledWait } from "../test-support/test-limits.mjs";

const LANDING = { timeout: scaledWait(4 * BASE.testTimeout) };
const BRANCH = "prd/throwaway-x";
const REF = `landing/${BRANCH}`;

/** GitHub: one open PR, whose head is origin's branch and whose merge puts it in dev. */
const GH = `#!/usr/bin/env bash
${GH_RUNS}case "$1 $2" in
  "repo view") echo o/r ;;
  "pr list") echo 7 ;;
  "pr merge") git push -q origin "$(git ls-remote origin refs/heads/prd/throwaway-x | cut -f1):refs/heads/dev" || exit 1; echo merged >> "$GH_MERGE_LOG" ;;
  "pr view") if [[ " $* " != *" state "* ]]; then echo https://example.test/pr/7
    elif [[ -s "$GH_MERGE_LOG" ]]; then echo MERGED; else echo OPEN; fi ;;
  "run list" | "run view" | "run download" | "run cancel" | "api -X") gh_runs "$@" ;;
  "api graphql") head=$(git ls-remote origin refs/heads/prd/throwaway-x | cut -f1)
    printf '{"data":{"repository":{"pullRequest":{"number":7,"url":"https://example.test/pr/7","state":"OPEN","headRefName":"prd/throwaway-x","headRefOid":"%s","reviews":{"nodes":[]},"reviewThreads":{"nodes":[]},"comments":{"nodes":[]},"reactions":{"nodes":[]}}}}}' "$head" ;;
  *) echo "unexpected gh $*" >&2; exit 1 ;;
esac
`;
/** The builder at work: a commit of $1.txt in its worktree, and an edit it doesn't commit. */
const BUILDER = `#!/usr/bin/env bash
unset $(git rev-parse --local-env-vars) # a hook runs it too
cd "$BUILDER_WT" && echo "$1" > "$1.txt" && git add "$1.txt" && BUILDER_AT_WORK=1 git commit -qm "later $1" && echo "$1" >> loops/throwaway-tool.sh
`;
const TOOLING = `#!/usr/bin/env bash
echo "$(git rev-parse HEAD) \${RISA_LANDING_TREE-unset}" >> "$TOOLING_LOG"
bash "$BUILDER_SH" gate
`;
const PNPM = `#!/usr/bin/env bash
echo "$1 \${RISA_LANDING_TREE-unset}" >> "$TOOLING_LOG"
bash "$BUILDER_SH" typecheck
exit 0
`;

const landCase = useLandCases((c) => {
  const bin = { gh: GH, pnpm: PNPM };
  for (const [name, text] of Object.entries(bin)) {
    writeFileSync(join(c.root, "bin", name), text);
    chmodSync(join(c.root, "bin", name), 0o755);
  }
  writeFileSync(join(c.root, "gh-ci.mjs"), GH_CI);
  writeFileSync(join(c.root, "tooling.sh"), TOOLING);
  writeFileSync(join(c.root, "builder.sh"), BUILDER);
  writeFileSync(join(c.root, "fixture.json"), JSON.stringify({ byCommit: {} }));
  writeFileSync(join(c.repo, ".git", "info", "exclude"), ".loops/\nto-test/\n");
  const config = JSON.parse(readFileSync(c.config, "utf8"));
  config.commands = { ...config.commands, toolingTests: 'bash "$TOOLING_SH"' };
  writeFileSync(c.config, JSON.stringify(config));
  c.branch({ "loops/throwaway-tool.sh": "#!/usr/bin/env bash\necho tool\n" });
  c.git("push", "-q", "origin", BRANCH);
});

/** A case's repo with the builder's worktree and the landing's, both at the branch's tip. */
function twoTrees(/** @type {import("vitest").TestContext} */ context, { queue = true } = {}) {
  const c = landCase(context);
  const { root, repo, git } = c;
  const home = join(repo, ".loops", "throwaway-x");
  const tree = join(repo, ".loops", ".land-throwaway-x");
  git("worktree", "add", "-q", home, BRANCH);
  git("worktree", "add", "-q", "-b", REF, tree, BRANCH);
  const env = c.env({
    ...{ RISA_PR_THROWAWAY: "", RISA_LANDING_TREE: tree },
    ...{ GH_CI: join(root, "gh-ci.mjs"), GH_CI_FIXTURE: join(root, "fixture.json") },
    ...{
      GH_MERGE_LOG: join(root, "merges.log"),
      ...(queue && { RISA_LAND_QUEUE_FILE: join(root, "land-queue.json") }),
    },
    ...{ TOOLING_SH: join(root, "tooling.sh"), TOOLING_LOG: join(root, "tooling.log") },
    ...{ BUILDER_SH: join(root, "builder.sh"), BUILDER_WT: home },
    ...{ RISA_CI_POLL: "0", RISA_LAND_WATCH: "off", RISA_LAND_HEAD_SLEEP: "0", RISA_LAND_QUEUE_POLL: "0.2" },
    ...{ RISA_NOTICES_DIR: join(root, "notices"), RISA_LEASE_ROOT: join(root, "leases") },
    RISA_LOAD_GATE: "off",
  });
  const log = join(root, "tooling.log");
  const landWith = (/** @type {Record<string, string>} */ more, /** @type {string[]} */ ...args) =>
    c.run("bash", ["loops/landing/land.sh", "throwaway-x", "-m", "feat(throwaway-x): t (B-1)", ...args], {
      env: { ...env, ...more },
    });
  return {
    ...{ ...c, home, tree },
    ran: () => (existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : []),
    land: (/** @type {string[]} */ ...args) => landWith({}, ...args),
    landWith,
    /** DEV's own commit of FILES, on origin too. */
    toDev: (/** @type {Record<string, string>} */ files) => {
      c.commit(files, "dev work");
      git("push", "-q", "origin", "dev");
    },
    /** The files dev holds, and the report's text. */
    dev: () => git("ls-tree", "-r", "--name-only", "dev").split("\n"),
    report: () =>
      readdirSync(join(repo, "to-test"))
        .map((f) => readFileSync(join(repo, "to-test", f), "utf8"))
        .join("\n"),
    /** The check record in the builder's git folder, as `check` leaves it. */
    record: async (/** @type {string} */ line) => {
      const script = 'source loops/shared/lib.sh && checked_file "$1"';
      const r = await c.run("bash", ["-c", script, "_", home], { env });
      writeFileSync(r.stdout.trim(), `${line}\n`);
    },
    later: (/** @type {string} */ name) => ({
      committed: git("-C", home, "log", "--format=%s").split("\n").includes(`later ${name}`),
      edited: readFileSync(join(home, "loops/throwaway-tool.sh"), "utf8").split("\n").includes(name),
    }),
  };
}
const out = (/** @type {{ stdout: string, stderr: string }} */ r) => r.stdout + r.stderr;
const KEPT = { committed: true, edited: true };

describe.concurrent("land in a landing's own worktree", LANDING, () => {
  it("lands its branch, synced and tested, while the builder commits and edits", async ({
    expect,
    ...context
  }) => {
    const c = twoTrees(/** @type {any} */ (context));
    // A sync's commit is made while the builder commits too.
    c.git("config", "core.hooksPath", join(c.root, "hooks"));
    mkdirSync(join(c.root, "hooks"));
    const hook = join(c.root, "hooks", "post-commit");
    writeFileSync(hook, `#!/bin/sh\n[ -n "$BUILDER_AT_WORK" ] || exec bash "$BUILDER_SH" sync\n`);
    chmodSync(hook, 0o755);
    c.toDev({ "loops/dev-tool.sh": "echo dev\n" });
    const r = await c.land("--no-review", "--by-user");
    expect(r.status, out(r)).toBe(0);
    const dev = c.dev();
    expect(dev).toEqual(expect.arrayContaining(["loops/throwaway-tool.sh", "loops/dev-tool.sh"]));
    expect([dev.includes("sync.txt"), dev.includes("gate.txt")]).toEqual([false, false]);
    expect([c.later("sync"), c.later("gate")]).toEqual([KEPT, KEPT]);
    // The tests ran on the synced tip, in the landing's worktree, which they aren't told of.
    expect(c.ran()).toEqual([`${c.git("rev-parse", REF)} unset`]);
    expect(c.report()).toContain("work");
    expect(c.report()).not.toContain("later sync");
  });

  it("a local landing on an unsynced tip typechecks the merge there, the builder at work meanwhile", async ({
    expect,
    ...context
  }) => {
    const c = twoTrees(/** @type {any} */ (context), { queue: false });
    c.toDev({ "web/dev.ts": "1" });
    const r = await c.land("--local", "--by-user");
    expect(r.status, out(r)).toBe(0);
    expect(c.dev()).toEqual(expect.arrayContaining(["loops/throwaway-tool.sh", "web/dev.ts"]));
    expect(c.dev()).not.toContain("typecheck.txt");
    expect(c.later("typecheck")).toEqual(KEPT);
    expect(c.ran()).toContain("typecheck unset");
  });

  it("reads the builder's record of its tip in place of the tooling tests, past the builder's newer commit", async ({
    expect,
    ...context
  }) => {
    const c = twoTrees(/** @type {any} */ (context));
    await c.record(`${c.git("rev-parse", REF)} full`);
    c.git("-C", c.home, "commit", "-q", "--allow-empty", "-m", "a newer commit");
    const r = await c.land("--local", "--by-user");
    expect(r.status, out(r)).toBe(0);
    expect(c.ran()).toEqual([]);
    const landed = c.git("log", "--format=%s", "dev").split("\n");
    expect([landed.includes("work"), landed.includes("a newer commit")]).toEqual([true, false]);
  });

  for (const [what, ...on] of [
    ["on no branch, whatever a check is told", "--detach"],
    ["on a branch named like it", "-b", "scratch/prd/throwaway-x"],
  ])
    it(`refuses a folder that isn't on the landing's branch: ${what}`, async ({ expect, ...context }) => {
      const c = twoTrees(/** @type {any} */ (context));
      c.git("-C", c.tree, "checkout", "-q", ...on);
      const before = c.git("rev-parse", "dev");
      const r = await c.landWith({ RISA_LANDING_BRANCH: BRANCH }, "--local", "--by-user");
      expect(r.status).toBe(1);
      expect(r.stderr).toContain("isn't the worktree of a landing of prd/throwaway-x");
      expect(c.git("rev-parse", "dev")).toBe(before);
    });

  it("is asked for on no branch by a check told which it is of, and by no other name", async ({
    expect,
    ...context
  }) => {
    const c = twoTrees(/** @type {any} */ (context));
    c.git("-C", c.tree, "checkout", "-q", "--detach");
    const script =
      'source loops/shared/lib.sh && source loops/landing/landing-lib.sh && landing_ref "$1" apart';
    const ref = async (/** @type {string} */ told) =>
      (
        await c.run("bash", ["-c", script, "_", BRANCH], {
          env: { ...c.env({ RISA_LANDING_TREE: c.tree }), RISA_LANDING_BRANCH: told },
        })
      ).stdout.trim();
    expect([await ref(BRANCH), await ref("prd/other")]).toEqual([REF, ""]);
  });
});
