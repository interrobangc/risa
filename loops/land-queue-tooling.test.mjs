// landing/land.sh's tooling gate (landing-queue-2, slice 4; RISA-1585): with the landing queue
// live, a tier-none landing whose diff check-plan calls tooling runs the project's
// tooling tests at the head, on the branch's tip, and their exit code is the gate's
// verdict; docs only, or not live (land-to-test.test.mjs's local landing), runs none. On test-support/land-fixture.mjs's throwaway repo
// with the queue on a file (useLandRepo({ queue: true })); the config's
// commands.toolingTests is a fixture script that logs the commit it ran on and copies the
// queue file, exiting $TOOLING_RC. The stub gh answers for PR #7 (prd/throwaway-x), a
// merge pushing the branch to origin's dev and logging it. Every child the test starts
// (git, landing/land.sh) runs through runGroup.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { BASE, scaledWait } from "./test-support/test-limits.mjs";
import { runGroup } from "./test-support/test-temp.mjs";
import { root, repo, config, queueFile, GH_CI, GH_RUNS, useLandRepo } from "./test-support/land-fixture.mjs";
import { lineWith } from "./test-support/line-with.ts";

useLandRepo({ queue: true });
// One or two landings a test: four times the base, as the other landing-queue tests.
vi.setConfig({
  testTimeout: scaledWait(4 * BASE.testTimeout),
  hookTimeout: scaledWait(BASE.hookTimeout),
});

const GH = `#!/usr/bin/env bash
${GH_RUNS}case "$1 $2" in
  "repo view") echo o/r ;;
  "pr list") echo 7 ;;
  "pr merge") git push -q origin prd/throwaway-x:dev || exit 1; echo prd/throwaway-x >> "$GH_MERGE_LOG" ;;
  "pr view") if [[ " $* " != *" state "* ]]; then echo https://example.test/pr/7
    elif [[ -s "$GH_MERGE_LOG" ]]; then echo MERGED; else echo OPEN; fi ;;
  "run list" | "run view" | "run download" | "run cancel" | "api -X") gh_runs "$@" ;;
  "api graphql") head=$(git ls-remote origin refs/heads/prd/throwaway-x | cut -f1)
    printf '{"data":{"repository":{"pullRequest":{"number":7,"url":"https://example.test/pr/7","state":"OPEN","headRefName":"prd/throwaway-x","headRefOid":"%s","reviews":{"nodes":[]},"reviewThreads":{"nodes":[]},"comments":{"nodes":[]},"reactions":{"nodes":[]}}}}}' "$head" ;;
  *) echo "unexpected gh $*" >&2; exit 1 ;;
esac
`;

// The project's tooling tests: the commit and folder they ran in, the queue as it stood.
const TOOLING = `#!/usr/bin/env bash
echo "$(git rev-parse HEAD) $PWD" >> "$TOOLING_LOG"
[[ ! -e "$RISA_LAND_QUEUE_FILE" ]] || cp "$RISA_LAND_QUEUE_FILE" "$TOOLING_QUEUE"
echo "tooling suite: 1 test ran"
[[ \${TOOLING_RC:-0} == 0 ]] || echo "tooling suite: fixture-tool.test.mjs failed"
[[ -z \${TOOLING_ONCE:-} || -e "$TOOLING_LOG.once" ]] || { touch "$TOOLING_LOG.once"; bash -c "$TOOLING_ONCE" || exit 9; }
[[ -z \${TOOLING_COMMIT:-} ]] || { echo moved >> loops/roles/words/throwaway.md; git commit -qam "moved under the tests"; }
exit "\${TOOLING_RC:-0}"
`;

/** CMD ARGS through runGroup: its stdout, trimmed; a failure throws. */
const run = (cmd, args) => {
  const r = runGroup(cmd, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], limit: 60 });
  if (r.status !== 0) throw new Error(`${cmd} ${args.join(" ")}: exit ${r.status}: ${r.stderr}`);
  return String(r.stdout).trim();
};
const git = (...a) => run("git", ["-C", repo, ...a]);
const lines = (f) => (existsSync(f) ? readFileSync(f, "utf8").trim().split("\n").filter(Boolean) : []);
const merges = () => lines(join(root, "merges.log"));
const ran = () => lines(join(root, "tooling.log"));
const entries = () => (existsSync(queueFile) ? JSON.parse(readFileSync(queueFile, "utf8")).entries : []);
const originDev = () => git("ls-remote", "origin", "refs/heads/dev").split(/\s+/)[0];
const runLog = (kind) =>
  lines(join(root, "run-log.jsonl"))
    .map((l) => JSON.parse(l))
    .filter((e) => e.kind === kind);
const env = (extra = {}) => ({
  ...process.env,
  PATH: `${join(root, "bin")}:${process.env.PATH}`,
  GH_CI: join(root, "gh-ci.mjs"),
  GH_CI_FIXTURE: join(root, "fixture.json"),
  GH_MERGE_LOG: join(root, "merges.log"),
  TOOLING_SH: join(root, "tooling.sh"),
  TOOLING_LOG: join(root, "tooling.log"),
  TOOLING_QUEUE: join(root, "at-tooling.json"),
  RISA_CI_POLL: "0",
  RISA_LAND_WATCH: "off",
  RISA_LAND_QUEUE_POLL: "0.2",
  RISA_NOTICES_DIR: join(root, "notices"),
  RISA_LEASE_ROOT: join(root, "leases"),
  RISA_LOAD_GATE: "off",
  ...extra,
});
const ARGS = ["throwaway-x", "-m", "feat(throwaway-x): t (B-1)", "--no-review", "--by-user"];
const land = (extra = {}) =>
  runGroup("bash", ["loops/landing/land.sh", ...ARGS], {
    cwd: repo,
    encoding: "utf8",
    env: env(extra),
    limit: 90,
  });
const out = (r) => r.stdout + r.stderr;

/** prd/throwaway-x changing FILES, its worktree at .loops/throwaway-x, pushed (its PR's head); its tip. */
const prdBranch = (files) => {
  git("checkout", "-qb", "prd/throwaway-x");
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(repo, path)), { recursive: true });
    writeFileSync(join(repo, path), text);
  }
  git("add", "-A");
  git("commit", "-qm", "work on throwaway-x");
  git("checkout", "-q", "dev");
  git("worktree", "add", "-q", join(repo, ".loops", "throwaway-x"), "prd/throwaway-x");
  git("push", "-q", "origin", "prd/throwaway-x");
  return git("rev-parse", "prd/throwaway-x");
};
const TOOL = { "loops/throwaway-tool.sh": "#!/usr/bin/env bash\necho tool\n" };

beforeEach(() => {
  writeFileSync(join(root, "bin", "gh"), GH);
  writeFileSync(join(root, "gh-ci.mjs"), GH_CI);
  writeFileSync(join(root, "tooling.sh"), TOOLING);
  writeFileSync(join(root, "fixture.json"), JSON.stringify({ byCommit: {} }));
  writeFileSync(join(repo, ".git", "info", "exclude"), ".loops/\nto-test/\n");
  const c = JSON.parse(readFileSync(config, "utf8"));
  writeFileSync(
    config,
    JSON.stringify({ ...c, commands: { ...c.commands, toolingTests: 'bash "$TOOLING_SH"' } }),
  );
});

describe("landing/land.sh's tooling gate at tier none", () => {
  // RISA-2813: a tip lacking the trunk is synced first, so the tests run on the landing's merge.
  /** Dev gains a commit, pushed; dev's tip. */
  const devMoves = () => {
    writeFileSync(join(repo, "web/b.ts"), "fine");
    git("add", "-A");
    git("commit", "-qm", "dev moves");
    git("push", "-q", "origin", "dev");
    return git("rev-parse", "dev");
  };
  /** The one tooling run's commit, checked to be the merge of TIP and DEV. */
  const syncedRun = (tip, dev) => {
    expect(ran()).toHaveLength(1);
    const head = ran()[0].split(" ")[0];
    expect(git("rev-parse", `${head}^1`, `${head}^2`).split("\n")).toEqual([tip, dev]);
    return head;
  };

  it("a tooling change behind a trunk its tooling passes on syncs, runs the tests once, at the head, on the synced tip, and lands (RISA-2813)", () => {
    const tip = prdBranch(TOOL);
    const dev = devMoves();
    const r = land();
    expect(r.status, out(r)).toBe(0);
    const synced = syncedRun(tip, dev);
    expect(out(r)).toContain("tier: tier none");
    // Once, in the landing's worktree, at the queue's head.
    expect(ran()).toEqual([`${synced} ${join(repo, ".loops", "throwaway-x")}`]);
    const at = JSON.parse(readFileSync(join(root, "at-tooling.json"), "utf8")).entries;
    expect(at.map((e) => e.branch)).toEqual(["prd/throwaway-x"]);
    expect(out(r)).toEqual(lineWith("check: ", 'bash "$TOOLING_SH"', "passed", synced.slice(0, 7)));
    expect(entries()).toEqual([]);
    expect(runLog("land-tooling")).toMatchObject([{ branch: "prd/throwaway-x", tip: synced, exit: 0 }]);
    expect(out(r)).toEqual(lineWith("tooling tests", "synced tip"));
    expect(merges()).toEqual(["prd/throwaway-x"]);
  });

  // Caretook's pin of Risa: dev had changed the same files, elsewhere in them.
  it("a tooling change that shares a file with the trunk is synced, not refused, and tested again when the trunk moves under its tests (RISA-6255)", () => {
    const file = "loops/throwaway-tool.sh";
    const tool = (first, last) => `# ${first}\n${"echo tool\n".repeat(9)}# ${last}\n`;
    const dev = (text) => {
      writeFileSync(join(repo, file), text);
      git("add", "-A");
      git("commit", "-qm", "dev moves");
      git("push", "-q", "origin", "dev");
    };
    contextStub();
    dev(tool("one", "one"));
    prdBranch({ [file]: tool("branch", "one"), "docs/context-map.json": '{ "contexts": [] }\n' });
    dev(tool("one", "two"));
    const r = land({
      TOOLING_ONCE: `cd '${repo}' && sed -i.bak 's/two/three/' ${file} && rm ${file}.bak && git commit -qam "dev moves again" && git push -q origin dev`,
    });
    expect(r.status, out(r)).toBe(0);
    const [first, second] = ran().map((line) => line.split(" ")[0]);
    expect(ran()).toHaveLength(2);
    expect(git("show", `${first}:${file}`)).toBe(tool("branch", "two").trim());
    expect(git("show", `${second}:${file}`)).toBe(tool("branch", "three").trim());
    // The map's check too: the trunk may have changed it since the first.
    expect(out(r)).toEqual(lineWith("check: context check", "passed", second.slice(0, 7)));
    // What landed is what was tested last.
    expect(originDev()).toBe(second);
    expect(merges()).toEqual(["prd/throwaway-x"]);
  });

  it("a landing of a prompt's words alone runs them: Markdown that tests read (RISA-2659); a red run refuses, and so does a tip that moves under them", () => {
    const tip = prdBranch({ "loops/roles/words/throwaway.md": "Clean up {{branch}}.\n" });
    const dev = originDev();
    const r = land({ TOOLING_RC: "3" });
    expect(r.status, out(r)).toBe(5);
    expect(ran()).toEqual([`${tip} ${join(repo, ".loops", "throwaway-x")}`]);
    // A red run is a red gate: nothing merged, the queue left, its last lines shown.
    expect(r.stderr).toContain("tooling suite: fixture-tool.test.mjs failed");
    expect(r.stderr).toEqual(lineWith('bash "$TOOLING_SH"', "failed", tip.slice(0, 7), "exit 3"));
    expect(merges()).toEqual([]);
    expect(originDev()).toBe(dev);
    expect(entries()).toEqual([]);
    expect(runLog("land-tooling")).toMatchObject([{ tip, exit: 3 }]);
    expect(runLog("land-end").at(-1)).toMatchObject({ landed: false, cause: "ci" });

    const moved = land({ TOOLING_COMMIT: "1" });
    expect(moved.status, out(moved)).toBe(1);
    expect(ran()).toHaveLength(2);
    expect(git("rev-parse", "prd/throwaway-x")).not.toBe(tip);
    expect(moved.stderr).toEqual(lineWith("prd/throwaway-x", "tip moved"));
    expect(merges()).toEqual([]);
    expect(originDev()).toBe(dev);
    expect(entries()).toEqual([]);
    expect(runLog("land-end").at(-1)).toMatchObject({ landed: false, cause: "tip-moved" });
  });

  // RISA-2444: the context map is docs to the tiers and the tooling tests; its context
  // check (here a stub on dev, exiting $CONTEXT_RC) runs in their place, then its format
  // check (RISA-2449; a stub exiting $FORMAT_RC).
  const contextStub = () => {
    git("checkout", "-q", "dev");
    mkdirSync(join(repo, "loops"), { recursive: true });
    const formatCheck = join(repo, "loops", "checks", "format-check.ts");
    writeFileSync(
      formatCheck,
      'console.log("format: stub " + process.argv.slice(2).join(" "));\n' +
        "process.exit(Number(process.env.FORMAT_RC ?? 0));\n",
    );
    writeFileSync(
      join(repo, "loops", "context-map.ts"),
      "export const hotPrefixes = (hot) => hot;\n" +
        "export const loadMapOrNull = () => null;\n" +
        "if (process.argv[1]?.endsWith('context-map.ts')) {\n" +
        '  console.log("contexts: stub");\n' +
        "  process.exit(Number(process.env.CONTEXT_RC ?? 0));\n" +
        "}\n",
    );
    git("add", "-A");
    git("commit", "-qm", "the context check's stub");
    git("push", "-q", "origin", "dev");
  };

  // Nothing else at tier none runs Prettier on the map.
  it("a context-map-only landing runs the context check and the map's format check, not the tooling tests: out of format, nothing merges; in format, it lands (RISA-2444, RISA-2449)", () => {
    contextStub();
    const tip = prdBranch({ "docs/context-map.json": '{ "contexts": [] }\n' });
    const red = land({ FORMAT_RC: "1" });
    expect(red.status, out(red)).toBe(5);
    expect(red.stderr).toContain("format: stub --check docs/context-map.json");
    expect(red.stderr).toEqual(lineWith("docs/context-map.json", "fails", tip.slice(0, 7)));
    expect(merges()).toEqual([]);
    const r = land();
    expect(r.status, out(r)).toBe(0);
    expect(out(r)).toContain("tier: tier none");
    expect(out(r)).toEqual(
      lineWith("check: context check", "passed", tip.slice(0, 7), "contexts: stub", "format ok"),
    );
    expect(ran()).toEqual([]);
    expect(merges()).toEqual(["prd/throwaway-x"]);
  });
});
