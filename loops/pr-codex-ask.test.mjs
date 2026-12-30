// landing/pr.sh's Codex ask: every PR (a topic's, a fix topic's (a `standing` row), a
// hotfix's) gets one "@codex review" comment per run unless the head's verdict carries
// (RISA-2270) or its type is off in `codexReview` (RISA-4567); a failed ask warns and
// the URL still prints. The throwaway repo is test-support/land-fixture.mjs's, with a `gh` that
// logs each call; no GitHub.
import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";

import { root, repo, git, commit, branch, useLandRepo } from "./test-support/land-fixture.mjs";
import { runGroup } from "./test-support/test-temp.mjs";

useLandRepo();
// Each call's first two words and its fifth (a comment's PR) go to $GH_LOG; with $COMMENT_FAILS a comment fails.
// The PR's state carries $PR_COMMENTS (none by default: no verdict).
const GH = `#!/usr/bin/env bash
echo "$1 $2 $5" >> "$GH_LOG"
case "$1 $2" in
  "repo view") echo o/r ;;
  "pr list") echo "$PR_NUMBER" ;;
  "pr create") echo https://example.test/pr/8 ;;
  "pr edit") ;;
  "pr view") echo "https://example.test/pr/$3" ;;
  "pr comment") [[ -z \${COMMENT_FAILS:-} ]] || { echo "comment refused" >&2; exit 1; } ;;
  "api graphql") printf '{"data":{"repository":{"pullRequest":{"number":7,"url":"https://example.test/pr/7","state":"OPEN","headRefName":"prd/throwaway-x","headRefOid":"%s","reviews":{"nodes":[]},"reviewThreads":{"nodes":[]},"comments":{"nodes":%s},"reactions":{"nodes":[]}}}}}' "$(git rev-parse prd/throwaway-x)" "\${PR_COMMENTS:-[]}" ;;
  "run list") echo "[]" ;;
  *) echo "unexpected gh $*" >&2; exit 1 ;;
esac
`;
beforeEach(() => {
  writeFileSync(join(root, "bin", "gh"), GH);
  chmodSync(join(root, "bin", "gh"), 0o755);
});

const ghLog = () => join(root, "gh.log");
const comments = () =>
  existsSync(ghLog())
    ? readFileSync(ghLog(), "utf8")
        .split("\n")
        .filter((l) => l.startsWith("pr comment"))
    : [];
const pr = (env, ...args) =>
  runGroup("bash", ["loops/landing/pr.sh", ...args], {
    cwd: repo,
    encoding: "utf8",
    env: {
      ...process.env,
      PATH: `${join(root, "bin")}:${process.env.PATH}`,
      RISA_PR_THROWAWAY: "1",
      GH_LOG: ghLog(),
      PR_NUMBER: "",
      RISA_PR_RETRY_SLEEP: "0",
      ...env,
    },
  });

/** The stub backlog's row of the topic, with FLAGS. */
const row = (flags) => ({ PRD_ROW: JSON.stringify({ topic: "throwaway-x", flags }) });
const NO_ASK = "no Codex review: turned off by codexReview";
/** A machine config with FLAGS as its `codexReview`, as the env that names it. */
const machine = (codexReview) => {
  const file = join(root, "machine.json");
  writeFileSync(file, JSON.stringify({ repos: [], codexReview }));
  return { RISA_MACHINE_CONFIG: file };
};

describe("landing/pr.sh's Codex ask", () => {
  it("asks nothing when the head's clean verdict carries, and says so; once when a code commit ends that, on a standing row's PR", () => {
    // Codex finished clean on the branch's tip; then the branch gets a doc, and then code.
    branch({ "web/b.ts": "2" });
    const sha = git("rev-parse", "prd/throwaway-x");
    const adds = (files) => {
      git("checkout", "-q", "prd/throwaway-x");
      commit(files, "after the review");
      git("checkout", "-q", "dev");
    };
    const body = `<!-- codex-review-state:v1 ${JSON.stringify({ code_review: { commit_sha: sha, status: "completed" } })} -->`;
    const at = "2026-01-01T00:00:00Z";
    const author = { login: "chatgpt-codex-connector" };
    const reviewed = {
      ...row(["standing"]),
      PR_NUMBER: "7",
      PR_COMMENTS: JSON.stringify([{ author, body, createdAt: at, updatedAt: at }]),
    };
    adds({ "docs/x.md": "d" });
    const carried = pr(reviewed, "throwaway-x");
    expect(carried.status, carried.stderr).toBe(0);
    expect(comments()).toEqual([]);
    expect(carried.stdout).toMatch(
      /no new Codex review needed: the verdict carries \(codex: clean on \w+ \(approved on \w+/,
    );
    expect(carried.stdout).not.toContain("a new push needs a Codex review");

    adds({ "web/c.ts": "3" });
    const r = pr(reviewed, "throwaway-x");
    expect(r.status, r.stderr).toBe(0);
    expect(comments()).toEqual(["pr comment 7"]);
    expect(r.stdout).toContain("asked Codex to review PR #7");
    expect(r.stdout).toContain("a new push needs a Codex review");
    expect(r.stdout).not.toMatch(/the verdict carries \(/);
    expect(r.stdout).not.toContain(NO_ASK);
  });

  // Which type a row is, each way round, is dev-brake.test.mjs's (codexFor).
  it("with the topic's type off asks nothing for a topic's row, and once for a fix topic's", () => {
    branch({ "web/b.ts": "2" });
    const off = { PR_NUMBER: "7", ...machine({ topic: false }) };
    const topic = pr({ ...off, ...row([]) }, "throwaway-x");
    expect(topic.status, topic.stderr).toBe(0);
    expect(comments()).toEqual([]);
    expect(topic.stdout).toContain(`${NO_ASK}.topic in the machine config`);
    const fix = pr({ ...off, ...row(["standing"]) }, "throwaway-x");
    expect(fix.status, fix.stderr).toBe(0);
    expect(comments()).toEqual(["pr comment 7"]);
  });

  it("asks for a hotfix's new PR, a failed ask only warned of, and nothing when its type is off", () => {
    git("checkout", "-qb", "hotfix/throwaway-y");
    commit({ "web/b.ts": "2" }, "fix");
    git("checkout", "-q", "dev");
    const none = pr(machine({ hotfix: false }), "hotfix/throwaway-y");
    expect(none.status, none.stderr).toBe(0);
    expect(comments()).toEqual([]);
    expect(none.stdout).toContain(`${NO_ASK}.hotfix`);
    const r = pr({ COMMENT_FAILS: "1" }, "hotfix/throwaway-y");
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toContain("opened https://example.test/pr/8");
    expect(comments()).toEqual(["pr comment https://example.test/pr/8"]);
    expect(r.stderr).toContain("couldn't ask Codex to review https://example.test/pr/8");
  });

  it("asks nothing for tooling and a role doc alone, and names the code review that gates it (RISA-5872)", () => {
    git("checkout", "-qb", "hotfix/throwaway-y");
    commit({ "loops/x.sh": "2", "loops/docs/x.md": "2" }, "fix");
    git("checkout", "-q", "dev");
    const r = pr({}, "hotfix/throwaway-y");
    expect(r.status, r.stderr).toBe(0);
    expect(comments()).toEqual([]);
    expect(r.stdout).toMatch(/no Codex review: turned off by .*tier none.*the code review gates it/);
  });
});
