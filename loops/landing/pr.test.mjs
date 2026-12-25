// pr.sh: it pushes the branch and opens its PR into dev, or updates the open
// one, titled with the landing subject and listing the backlog items; it
// refuses a plan/ branch and a branch dev has moved past. The throwaway repo is
// test-support/land-fixture.mjs's (RISA_PR_THROWAWAY: dev is never pushed), with a `gh` that
// logs what pr.sh asks of it; no GitHub.
import { chmodSync, cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { execFileSync, spawnSync } from "node:child_process";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { beforeEach, describe, expect, it } from "vitest";

import { root, repo, config, git, commit, branch, useLandRepo } from "../test-support/land-fixture.mjs";
import { runGroup } from "../test-support/test-temp.mjs";

useLandRepo();
// The open PR is $PR_NUMBER (none when empty), its head prd/throwaway-x's tip and
// $PR_COMMENTS its comments (Codex's summary); create and edit log their call to
// $GH_LOG and their --title and --body to $GH_LOG.title and $GH_LOG.body; a
// comment ("@codex review") logs to $GH_LOG.comment. The
// first $CREATE_FAILS creates fail with $CREATE_ERR; with $CREATE_LEAVES a failed
// create still leaves PR #9 open. With $GH_NOISE each call first prints gh's
// event-subscriptions preview warning on stderr.
const GH = `#!/usr/bin/env bash
[[ -z \${GH_NOISE:-} ]] || echo "Event subscriptions are in preview and may not be enabled for your account" >&2
keep() { echo "$1 $2" >> "$GH_LOG"; while (($#)); do case $1 in --title) printf '%s' "$2" > "$GH_LOG.title" ;; --body) printf '%s' "$2" > "$GH_LOG.body" ;; esac; shift; done; }
case "$1 $2" in
  "repo view") echo o/r ;;
  "pr list") if [[ -n \${CREATE_LEAVES:-} ]] && grep -qs '^pr create' "$GH_LOG"; then echo 9; else echo "$PR_NUMBER"; fi ;;
  "pr create") keep "$@"
    if (($(grep -c '^pr create' "$GH_LOG") <= \${CREATE_FAILS:-0})); then echo "\${CREATE_ERR:-GraphQL: Something went wrong}" >&2; exit 1; fi
    echo https://example.test/pr/8 ;;
  "pr edit") keep "$@" ;;
  "pr view") echo "https://example.test/pr/$3" ;;
  "pr comment") echo "pr comment" >> "$GH_LOG.comment" ;;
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
const read = (suffix = "") => (existsSync(ghLog() + suffix) ? readFileSync(ghLog() + suffix, "utf8") : "");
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
      // A topic's row (land-fixture's stub answers a standing one by default).
      PRD_ROW: JSON.stringify({ flags: [] }),
      ...env,
    },
  });
const onOrigin = (ref) => git("ls-remote", "origin", `refs/heads/${ref}`).split(/\s+/)[0];

describe("pr.sh", () => {
  it("pushes the branch and opens its PR into dev, titled with the landing subject", () => {
    branch({ "web/b.ts": "2" });
    const r = pr({}, "throwaway-x");
    expect(r.stderr).toBe("");
    expect(r.status).toBe(0);
    expect(onOrigin("prd/throwaway-x")).toBe(git("rev-parse", "prd/throwaway-x"));
    expect(r.stdout).toContain("opened https://example.test/pr/8");
    // Codex is asked once on every PR type (RISA-4567; pr-codex-ask.test.mjs).
    expect(read()).toBe("pr create\n");
    expect(read(".comment")).toBe("pr comment\n");
    // The stub backlog ignores --status, so every item is named.
    expect(read(".title")).toMatch(/^feat\(throwaway-x\): land prd\/throwaway-x \(B-1\b/);
    const body = read(".body");
    expect(body).toContain("- B-1 (feature): A throwaway feature");
    expect(body).toMatch(/\*\*Tier:\*\* \w+ \(proposed /);
  });

  it("told of a landing's worktree, pushes its commit under the branch's name, and never the builder's newer one (RISA-4996)", () => {
    branch({ "web/b.ts": "2" });
    const name = "prd/throwaway-x";
    const landing = git("rev-parse", name);
    git("branch", `landing/${name}`, landing);
    const tree = join(repo, ".loops/.land-throwaway-x");
    git("worktree", "add", "-q", tree, `landing/${name}`);
    git("branch", "-f", name, git("commit-tree", `${name}^{tree}`, "-p", name, "-m", "the builder's next"));
    expect(git("rev-parse", name)).not.toBe(landing);
    const r = pr({ RISA_LANDING_TREE: tree }, "throwaway-x");
    expect(r.status, r.stderr).toBe(0);
    expect(onOrigin(name)).toBe(landing);
    expect(onOrigin(`landing/${name}`)).toBe("");
  });

  it("updates the open PR instead, with -m as its title", () => {
    branch({ "web/b.ts": "2" });
    const r = pr({ PR_NUMBER: "7" }, "throwaway-x", "-m", "fix(throwaway-x): a subject");
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("updated PR #7: https://example.test/pr/7");
    expect(read()).toBe("pr edit\n");
    expect(read(".title")).toBe("fix(throwaway-x): a subject");
  });

  it("tries a create again after a transient GitHub error, and opens the PR", () => {
    branch({ "web/b.ts": "2" });
    const r = pr({ CREATE_FAILS: "2" }, "throwaway-x");
    expect(r.status).toBe(0);
    expect(r.stderr).toContain("GraphQL: Something went wrong");
    expect(r.stdout).toContain("opened https://example.test/pr/8");
    expect(read()).toBe("pr create\npr create\npr create\n");
  });

  it("stops after one try on an error that isn't transient", () => {
    branch({ "web/b.ts": "2" });
    const r = pr(
      {
        CREATE_FAILS: "3",
        CREATE_ERR: "pull request create failed: GraphQL: No commits between dev and prd/throwaway-x",
      },
      "throwaway-x",
    );
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain("couldn't open a PR from prd/throwaway-x");
    expect(read()).toBe("pr create\n");
  });

  it("gives up after three transient errors", () => {
    branch({ "web/b.ts": "2" });
    const r = pr({ CREATE_FAILS: "3", CREATE_ERR: "HTTP 502: Bad Gateway" }, "throwaway-x");
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain("couldn't open a PR");
    expect(read()).toBe("pr create\npr create\npr create\n");
  });

  it("reuses a PR a failed create opened anyway, never opening a second", () => {
    branch({ "web/b.ts": "2" });
    const r = pr({ CREATE_FAILS: "1", CREATE_LEAVES: "1" }, "throwaway-x");
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("opened https://example.test/pr/9");
    expect(read()).toBe("pr create\n");
  });

  // RISA-2462: a concurrent run opened the PR between the lookup and the create.
  const exists =
    "pull request create failed: GraphQL: A pull request already exists for owner/repo:prd/throwaway-x";
  it("reuses the PR another run opened when the create says one already exists, trying once", () => {
    branch({ "web/b.ts": "2" });
    const r = pr(
      { CREATE_FAILS: "1", CREATE_LEAVES: "1", CREATE_ERR: exists, RISA_PR_RETRY_SLEEP: "9" },
      "throwaway-x",
    );
    expect(r.status).toBe(0);
    expect(r.stderr).not.toContain("trying again");
    expect(r.stdout).toContain("PR #9 was opened by another run");
    expect(r.stdout).toContain("opened https://example.test/pr/9");
    expect(read()).toBe("pr create\n");
  });

  it("still fails when the create says a PR exists but none is listed", () => {
    branch({ "web/b.ts": "2" });
    const r = pr({ CREATE_FAILS: "1", CREATE_ERR: exists }, "throwaway-x");
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain("couldn't open a PR from prd/throwaway-x");
    expect(read()).toBe("pr create\n");
  });

  // RISA-1575, RISA-2657: the doc budget land holds it to, run as land runs it, refuses ahead of land.
  const budgetHook = (code) => {
    const raw = JSON.parse(readFileSync(config, "utf8"));
    raw.hooks.docBudget = `sh -c 'echo "docs/x.md: 900 bytes, budget 800 ($1 $2 $3 $4)"; exit ${code}' budget`;
    writeFileSync(config, JSON.stringify(raw));
  };
  it("refuses a branch that grows a doc past its budget before any push or gh call, naming the doc, size and budget", () => {
    branch({ "docs/x.md": "d" });
    budgetHook(1);
    // Any gh call at all leaves its marker.
    const marker = join(root, "gh-called");
    writeFileSync(join(root, "bin", "gh"), `#!/bin/sh\necho "$*" >> ${marker}\nexit 1\n`);
    const r = pr({}, "throwaway-x");
    expect(r.status).not.toBe(0);
    expect(r.stdout).toContain("docs/x.md: 900 bytes, budget 800 (land dev --head prd/throwaway-x)");
    expect(r.stderr).toContain("prd/throwaway-x grows a doc past its budget");
    expect(existsSync(marker)).toBe(false);
    expect(onOrigin("prd/throwaway-x")).toBe("");
  });

  it("opens the PR as before when the hook finds the docs within budget", () => {
    branch({ "docs/x.md": "d" });
    budgetHook(0);
    const r = pr({}, "throwaway-x");
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).not.toMatch(/warning/);
    expect(r.stdout).toContain("opened https://example.test/pr/8");
    expect(read()).toBe("pr create\n");
  });

  it("warns of a docBudget hook killed by a signal and opens the PR, never reading it as a breach (RISA-2683)", () => {
    branch({ "docs/x.md": "d" });
    const raw = JSON.parse(readFileSync(config, "utf8"));
    raw.hooks.docBudget = "kill -TERM $$;:";
    writeFileSync(config, JSON.stringify(raw));
    const r = pr({}, "throwaway-x");
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toContain("the config's docBudget hook) failed to run (exit 143)");
    expect(r.stdout + r.stderr).not.toContain("past its budget");
    expect(r.stdout).toContain("opened https://example.test/pr/8");
  });

  it("prints nothing of a budget with no docBudget hook", () => {
    branch({ "docs/x.md": "d" });
    const raw = JSON.parse(readFileSync(config, "utf8"));
    expect(raw.hooks.docBudget).toBeUndefined();
    const r = pr({}, "throwaway-x");
    expect(r.status).toBe(0);
    expect(r.stdout).not.toMatch(/budget/);
    expect(r.stdout).not.toMatch(/warning/);
    expect(r.stdout.split("\n").slice(0, 3)).toEqual([
      "RISA_PR_THROWAWAY: dev is never pushed; prd/throwaway-x is measured against origin/dev",
      `pushed prd/throwaway-x (${git("rev-parse", "--short", "prd/throwaway-x")})`,
      "opened https://example.test/pr/8",
    ]);
  });

  // RISA-2684: on a tip the trunk has moved past, the budget reads the merge with the
  // trunk, as land does. The hook measures docs/x.md at the head it is given: 12 bytes at most.
  describe("on a tip the trunk has moved past", () => {
    const sizeHook = () => {
      const raw = JSON.parse(readFileSync(config, "utf8"));
      raw.hooks.docBudget = `sh -c 'n=$(git -C "$6" show "$4:docs/x.md" | wc -c | tr -d " "); echo "docs/x.md: $n bytes, budget 12 ($2)"; [ "$n" -le 12 ] || exit 1' budget`;
      writeFileSync(config, JSON.stringify(raw));
      commit({ "docs/x.md": "a\nb\nc\nd\ne\nf\n" }, "doc");
      git("push", "-q", "origin", "dev");
    };
    // The trunk trims (or doesn't) the doc's head; the branch grows its tail; the queue
    // is live, so pr goes on unsynced.
    const diverge = (trunkText) => {
      sizeHook();
      branch({ "docs/x.md": "a\nb\nc\nd\ne\nf\ng\nh\ni\n" });
      commit({ "docs/x.md": trunkText }, "trim");
      git("push", "-q", "origin", "dev");
      return pr({ RISA_LAND_QUEUE_FILE: join(root, "queue.json") }, "throwaway-x");
    };

    it("goes on when the merge is within the budget, though the tip alone is over it", () => {
      const r = diverge("d\ne\nf\n");
      expect(r.status, r.stderr).toBe(0);
      expect(r.stdout).toContain("read on the merge of prd/throwaway-x with origin/dev");
      expect(r.stdout).toContain("docs/x.md: 12 bytes, budget 12 (origin/dev)");
      expect(r.stdout).toContain("opened https://example.test/pr/8");
    });

    it("refuses when the merge is still over the budget", () => {
      const r = diverge("b\nc\nd\ne\nf\n");
      expect(r.status).not.toBe(0);
      expect(r.stdout).toContain("docs/x.md: 16 bytes, budget 12 (origin/dev)");
      expect(r.stderr).toContain("prd/throwaway-x grows a doc past its budget");
      expect(onOrigin("prd/throwaway-x")).toBe("");
    });

    it("reads the tip itself once it is synced", () => {
      sizeHook();
      branch({ "docs/x.md": "a\nb\nc\nd\ne\nf\ng\nh\ni\n" });
      const r = pr({}, "throwaway-x");
      expect(r.status).not.toBe(0);
      expect(r.stdout).not.toContain("read on the merge");
      expect(r.stdout).toContain("docs/x.md: 18 bytes, budget 12 (dev)");
    });
  });

  // RISA-1451: gh's own preview warning never reaches pr.sh's stderr; its errors still do.
  it("drops gh's event-subscriptions warning and still shows a gh failure's own line", () => {
    branch({ "web/b.ts": "2" });
    const r = pr({ GH_NOISE: "1" }, "throwaway-x");
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("opened https://example.test/pr/8");
    expect(r.stderr).not.toMatch(/Event subscriptions/);
    expect(r.stderr).toBe("");
    const failed = pr(
      { GH_NOISE: "1", CREATE_FAILS: "3", CREATE_ERR: "pull request create failed: a gh failure" },
      "throwaway-x",
    );
    expect(failed.status).not.toBe(0);
    expect(failed.stderr).toContain("pull request create failed: a gh failure");
    expect(failed.stderr).not.toMatch(/Event subscriptions/);
  });

  // RISA-1738: a forced landing at --tier none passes --why, and pr.sh opens its PR.
  it("opens the PR at --tier none with --why, its Tier line naming none, the proposal and the reason", () => {
    branch({ "web/b.ts": "2" });
    const r = pr({}, "throwaway-x", "--tier", "none", "--why", "a forced landing");
    expect(r.stderr).toBe("");
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("opened https://example.test/pr/8");
    expect(read()).toBe("pr create\n");
    expect(read(".body")).toMatch(
      /\*\*Tier:\*\* none \(proposed (?!none)\w+: .+\); below the proposal because: a forced landing\n/,
    );
  });

  it("refuses --tier none without --why, naming --why, and pushes nothing", () => {
    branch({ "web/b.ts": "2" });
    const r = pr({}, "throwaway-x", "--tier", "none");
    expect(r.status).not.toBe(0);
    expect(r.stderr).toMatch(/--tier none skips the gate, and this diff proposes \w+ .*add --why/);
    expect(onOrigin("prd/throwaway-x")).toBe("");
    expect(read()).toBe("");
  });

  // RISA-2252: a fix topic's push says it needs a Codex review only when the verdict doesn't carry.
  describe("a fix topic's push", () => {
    const NEEDS = "a new push needs a Codex review";
    const standing = { PR_NUMBER: "7", PRD_ROW: JSON.stringify({ flags: ["standing"] }) };
    // Codex finished clean on the branch's tip; then the branch gets FILES.
    const reviewedThen = (files) => {
      branch({ "web/b.ts": "2" });
      const sha = git("rev-parse", "prd/throwaway-x");
      git("checkout", "-q", "prd/throwaway-x");
      commit(files, "after the review");
      git("checkout", "-q", "dev");
      const body = `<!-- codex-review-state:v1 ${JSON.stringify({ code_review: { commit_sha: sha, status: "completed" } })} -->`;
      const at = "2026-01-01T00:00:00Z";
      return {
        ...standing,
        PR_COMMENTS: JSON.stringify([
          { author: { login: "chatgpt-codex-connector" }, body, createdAt: at, updatedAt: at },
        ]),
      };
    };

    it("says a clean verdict carries over a docs-only push, and asks for no review", () => {
      const r = pr(reviewedThen({ "docs/x.md": "d" }), "throwaway-x");
      expect(r.status).toBe(0);
      expect(r.stdout).toMatch(/verdict carries \(codex: clean on \w+ \(approved on \w+/);
      expect(r.stdout).not.toContain(NEEDS);
    });

    // RISA-4124: land lands a Markdown-only prd/ diff without a verdict, so pr asks none.
    it("asks no review of a Markdown-only diff, saying why; one code file still asks", () => {
      branch({ "docs/x.md": "d" });
      const r = pr(standing, "throwaway-x");
      expect(r.status, r.stderr).toBe(0);
      expect(r.stdout).toContain("updated PR #7");
      expect(r.stdout).toMatch(/no Codex review: .*Markdown only/);
      expect(read(".comment")).toBe("");
      git("checkout", "-q", "prd/throwaway-x");
      commit({ "web/c.ts": "3" }, "code");
      git("checkout", "-q", "dev");
      const code = pr(standing, "throwaway-x");
      expect(code.status, code.stderr).toBe(0);
      expect(code.stdout).toContain(NEEDS);
      expect(read(".comment")).toBe("pr comment\n");
    });

    it("says a code push needs a review", () => {
      const r = pr(reviewedThen({ "web/c.ts": "3" }), "throwaway-x");
      expect(r.status).toBe(0);
      expect(r.stdout).toContain(NEEDS);
      expect(r.stdout).not.toMatch(/the verdict carries \(/);
    });
  });

  // RISA-1681, RISA-1647: a push that drops once is tried again; a rejection stops at once, saying why.
  describe("the branch's push", () => {
    const hits = () => join(root, "push-hits");
    /** origin's pre-receive hook: counts each push, and fails it when FAILS says so. */
    const hook = (fails) => {
      const file = join(root, "origin.git", "hooks", "pre-receive");
      writeFileSync(
        file,
        `#!/usr/bin/env bash\necho x >> "${hits()}"\nn=$(wc -l < "${hits()}")\n${fails}\nexit 0\n`,
      );
      chmodSync(file, 0o755);
    };
    const tries = () => readFileSync(hits(), "utf8").split("\n").filter(Boolean).length;

    it("tries again after a transient failure, and the branch reaches origin", () => {
      hook(`if ((n == 1)); then echo "fatal: Could not read from remote repository." >&2; exit 1; fi`);
      branch({ "web/b.ts": "2" });
      const r = pr({ RISA_PUSH_RETRY_SLEEP: "0" }, "throwaway-x");
      expect(r.status, r.stderr).toBe(0);
      expect(tries()).toBe(2);
      expect(onOrigin("prd/throwaway-x")).toBe(git("rev-parse", "prd/throwaway-x"));
    });

    it("stops after one try on a non-fast-forward rejection, naming git's reason", () => {
      hook(`echo "the tip is behind: non-fast-forward" >&2; exit 1`);
      branch({ "web/b.ts": "2" });
      const r = pr({ RISA_PUSH_RETRY_SLEEP: "0" }, "throwaway-x");
      expect(r.status).not.toBe(0);
      expect(tries()).toBe(1);
      expect(r.stderr).toMatch(
        /couldn't push prd\/throwaway-x to origin: .*the tip is behind: non-fast-forward/,
      );
      expect(read()).toBe("");
    });
  });

  it("refuses a plan/ branch: it lands locally", () => {
    const r = pr({}, "plan/throwaway-x");
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain("lands locally");
    expect(read()).toBe("");
  });

  it("refuses a branch dev has moved past, and pushes nothing", () => {
    branch({ "web/a.ts": "2" });
    commit({ "web/a.ts": "changed" }, "dev work");
    git("push", "-q", "origin", "dev");
    const r = pr({}, "throwaway-x");
    expect(r.status).not.toBe(0);
    expect(r.stderr).toMatch(/has moved since prd\/throwaway-x last synced/);
    expect(onOrigin("prd/throwaway-x")).toBe("");
    expect(read()).toBe("");
  });
});

// git_push_retry (landing-lib.sh): with no GIT_SSH_COMMAND of the operator's, ssh gets timeouts
// and batch mode (RISA-1681); the operator's own wins. A stub git prints what it was given.
describe("git_push_retry", () => {
  const LIB = fileURLToPath(new URL("./landing-lib.sh", import.meta.url));
  const sshFor = (/** @type {Record<string, string>} */ env) => {
    const bin = join(root, "stub-bin");
    mkdirSync(bin, { recursive: true });
    // `git config core.sshCommand` answers $SSH_CONF; any other call prints the env it got.
    writeFileSync(
      join(bin, "git"),
      `#!/usr/bin/env bash\nif [[ $1 == config ]]; then echo "$SSH_CONF"; exit; fi\necho "ssh=$GIT_SSH_COMMAND"\n`,
    );
    chmodSync(join(bin, "git"), 0o755);
    const { GIT_SSH_COMMAND: _operator, ...rest } = process.env;
    const r = runGroup("bash", ["-c", `source "${LIB}" && git_push_retry push origin x`], {
      encoding: "utf8",
      env: { ...rest, PATH: `${bin}:${process.env.PATH}`, ...env },
    });
    expect(r.status, r.stderr).toBe(0);
    return r.stdout.trim();
  };

  it("sets ssh's timeouts when GIT_SSH_COMMAND is unset, and leaves the operator's alone", () => {
    const set = sshFor({});
    for (const opt of [
      "BatchMode=yes",
      "ConnectTimeout=20",
      "ServerAliveInterval=15",
      "ServerAliveCountMax=4",
    ])
      expect(set).toContain(opt);
    expect(sshFor({ GIT_SSH_COMMAND: "ssh -i my-key" })).toBe("ssh=ssh -i my-key");
  });

  it("leaves GIT_SSH_COMMAND unset when core.sshCommand or GIT_SSH names the operator's ssh", () => {
    expect(sshFor({ SSH_CONF: "ssh -i my-key" })).toBe("ssh=");
    expect(sshFor({ GIT_SSH: "/usr/local/bin/my-ssh" })).toBe("ssh=");
  });
});

// backlog_run (lib.sh), pr.sh's and ready.sh's backlog call: the config `risa backlog`
// takes (backlog-config.sh, shared with bin/risa), not the worktree's own risa.json.
describe("backlog_run", () => {
  const LIB = fileURLToPath(new URL("../shared/lib.sh", import.meta.url));
  const FIXTURE = fileURLToPath(new URL("../fixture-project", import.meta.url));
  const backlog = (title) =>
    `# Backlog\n\n## PRDs\n\n## Items\n\n### B-1 · bug · ${title}\n\n- status: ready\n- prd: x\n- owner:\n- commit:\n`;
  /** A project at DIR: the fixture project's files, its backlog's one item TITLE. */
  const project = (dir, title) => {
    cpSync(FIXTURE, dir, { recursive: true });
    writeFileSync(join(dir, "plans", "backlog.md"), backlog(title));
    writeFileSync(join(dir, "plans", "backlog-archive.md"), "# Backlog archive\n\n## Items\n");
  };
  const titles = (cwd, env) => {
    const r = spawnSync("bash", ["-c", `source "${LIB}" && backlog_run list --all --prd x --json`], {
      cwd,
      encoding: "utf8",
      env: { ...process.env, RISA_CONFIG: "", RISA_CONFIG_FOUND: "", ...env },
    });
    expect(r.stderr).toBe("");
    return JSON.parse(r.stdout).map((i) => i.title);
  };

  it("reads the main checkout's backlog from a worktree whose config names another, and a pin's", () => {
    const main = join(root, "main");
    project(main, "Main's item");
    const g = (...a) => execFileSync("git", ["-C", main, ...a], { encoding: "utf8", stdio: "pipe" });
    g("init", "-q", "-b", "dev");
    g("add", "-A");
    g("-c", "user.email=t@example.com", "-c", "user.name=T", "commit", "-q", "-m", "init");
    const wt = join(main, ".loops", "x");
    g("worktree", "add", "-q", "-b", "prd/x", wt);
    // The worktree's config moves the backlog (RISA-1001's repro), to a file that is there.
    const config = JSON.parse(readFileSync(join(wt, "risa.json"), "utf8"));
    config.paths.backlog = "plans/new-backlog.md";
    writeFileSync(join(wt, "risa.json"), JSON.stringify(config));
    writeFileSync(join(main, "plans", "new-backlog.md"), backlog("The worktree's item"));
    const machine = join(root, "machine.json");
    writeFileSync(machine, JSON.stringify({ repos: [{ path: main }] }));
    expect(titles(wt, { RISA_MACHINE_CONFIG: machine })).toEqual(["Main's item"]);
    // The found mark is no pin: still the main checkout's.
    const found = join(wt, "risa.json");
    expect(
      titles(wt, { RISA_MACHINE_CONFIG: machine, RISA_CONFIG: found, RISA_CONFIG_FOUND: found }),
    ).toEqual(["Main's item"]);
    // A pin stays: its backlog (the backlog's paths are the main checkout's).
    const pin = join(root, "pin.json");
    writeFileSync(
      pin,
      JSON.stringify({ ...config, paths: { ...config.paths, backlog: "plans/pin-backlog.md" } }),
    );
    writeFileSync(join(main, "plans", "pin-backlog.md"), backlog("The pin's item"));
    expect(titles(wt, { RISA_MACHINE_CONFIG: machine, RISA_CONFIG: pin })).toEqual(["The pin's item"]);
  });
});
