// ready.sh: the "ready to land" report for a PRD branch. A synced branch with a
// clean worktree is ready (exit 0): its commits, the items it addresses and the
// PR line; a branch dev has moved past isn't (exit 1), and says to sync. The
// throwaway repo is test-support/land-fixture.mjs's, with a `gh` that knows no PR; no GitHub.
import { spawnSync } from "node:child_process";
import { appendFileSync, chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { root, repo, config, git, commit, branch, useLandRepo } from "../test-support/land-fixture.mjs";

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

  const ready = (env = {}) =>
    spawnSync("bash", ["loops/landing/ready.sh", "throwaway-x"], {
      cwd: repo,
      encoding: "utf8",
      env: { ...process.env, PATH: `${join(root, "bin")}:${process.env.PATH}`, ...env },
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

  // RISA-3297: after a landing the PR is merged and the items landed, so ready names
  // the landing's merge, its merged PR and the items whose commit it brought in.
  describe("ready.sh after a landing", () => {
    // A gh with no open PR; for --state merged, PR 9 merged as $MERGED_SHA (when set).
    const GH_MERGED = `#!/usr/bin/env bash
case "$1 $2" in
  "repo view") echo o/r ;;
  "pr list") if [[ " $* " == *" merged "* && -n $MERGED_SHA ]]; then echo '[{"number":9,"mergeCommit":{"oid":"'"$MERGED_SHA"'"}}]'; fi ;;
  "run list") echo "[]" ;;
  *) echo "unexpected gh $*" >&2; exit 1 ;;
esac
`;
    // The PRD branch with one commit, landed into dev by a --no-ff merge.
    const landed = () => {
      const base = git("rev-parse", "--short", "dev");
      prd({ "web/b.ts": "2" });
      const work = git("rev-parse", "--short", "prd/throwaway-x");
      git("merge", "-q", "--no-ff", "-m", "land throwaway-x", "prd/throwaway-x");
      writeFileSync(join(root, "bin", "gh"), GH_MERGED);
      const extra = [
        { id: "B-10", type: "bug", status: "landed", title: "Fixed by this landing", commit: work },
        { id: "B-11", type: "bug", status: "landed", title: "Fixed long ago", commit: base },
      ];
      return { merge: git("rev-parse", "dev"), env: { BACKLOG_EXTRA: JSON.stringify(extra) } };
    };

    it("names the merged PR and lists the items the landing brought in", () => {
      const { merge, env } = landed();
      const r = ready({ ...env, MERGED_SHA: merge });
      expect(r.stderr).toBe("");
      expect(r.stdout).toContain("- https://github.com/o/r/pull/9");
      expect(r.stdout).not.toContain("no PR yet");
      expect(r.stdout).toMatch(
        new RegExp(`Landed in \`${merge.slice(0, 7)}\`:[\\s\\S]*- B-10 Fixed by this landing`),
      );
      expect(r.stdout).not.toContain("B-11");
      expect(r.stdout).not.toContain("B-3");
      expect(r.stdout).not.toContain("marked done");
    });

    // RISA-4673: three gits per landed item took minutes on a topic with hundreds.
    it("starts no more gits for many landed items than for a few, and lists the same ones", () => {
      const { merge, env } = landed();
      const few = JSON.parse(env.BACKLOG_EXTRA);
      const more = Array.from({ length: 12 }, (_, i) => ({ ...few[i % 2], id: `B-${20 + i}` }));
      const run = (extra, name) => {
        const trace = join(root, name);
        const r = ready({ BACKLOG_EXTRA: JSON.stringify(extra), MERGED_SHA: merge, GIT_TRACE2_EVENT: trace });
        const gits = readFileSync(trace, "utf8").split("\n");
        return {
          ids: [...r.stdout.matchAll(/^- (B-\d+) Fixed/gm)].map((m) => m[1]),
          gits: gits.filter((l) => l.includes('"event":"start"')).length,
        };
      };
      const a = run(few, "few.trace");
      const b = run([...few, ...more], "many.trace");
      expect(a.ids).toEqual(["B-10"]);
      expect(b.ids).toEqual(["B-10", "B-20", "B-22", "B-24", "B-26", "B-28", "B-30"]);
      expect(a.gits).toBeGreaterThan(0);
      expect(b.gits).toBe(a.gits);
    });

    it("names no landing for a branch cut after another topic's merge", () => {
      git("checkout", "-qb", "prd/other");
      commit({ "web/o.ts": "o" }, "other work");
      git("checkout", "-q", "dev");
      git("merge", "-q", "--no-ff", "-m", "land other", "prd/other");
      prd({ "web/b.ts": "2" });
      writeFileSync(join(root, "bin", "gh"), GH_MERGED);
      const r = ready();
      expect(r.stdout).toContain("- no PR yet");
      expect(r.stdout).not.toContain("landed as");
    });

    it("names the landing's merge with no merged PR from GitHub", () => {
      const { merge, env } = landed();
      const r = ready(env);
      expect(r.stdout).toContain(`- landed as \`${merge.slice(0, 7)}\``);
      expect(r.stdout).not.toContain("github.com");
      expect(r.stdout).not.toContain("no PR yet");
    });
  });

  // RISA-3343: a server serve started, with no web_port fact from the stack hook: the
  // port is the config's stack.portEnv file's WEB_PORT (the fixture's app/.env).
  describe("ready.sh's Try it from stack.portEnv", () => {
    let server;
    afterEach(() =>
      new Promise((done) => (server ? server.close(() => done()) : done())).then(() => (server = undefined)),
    );
    const withPort = (port) => {
      prd({ "web/b.ts": "2" });
      const env = join(repo, ".loops", "throwaway-x", "app", ".env");
      mkdirSync(join(env, ".."), { recursive: true });
      writeFileSync(env, `WEB_PORT=${port}\n`);
    };

    it("prints the port's server as running", async () => {
      server = createServer();
      await new Promise((done) => server.listen(0, "127.0.0.1", done));
      const { port } = server.address();
      withPort(port);
      const r = ready();
      expect(r.stdout).toContain(`**http://localhost:${port}** (running)`);
      expect(r.stdout).not.toContain("No dev server");
    });

    it("prints the port not running, with the serve command", async () => {
      server = createServer();
      await new Promise((done) => server.listen(0, "127.0.0.1", done));
      const { port } = server.address();
      await new Promise((done) => server.close(done));
      server = undefined;
      withPort(port);
      const r = ready();
      expect(r.stdout).toMatch(
        new RegExp(`- http://localhost:${port} \\(not running: \`.*serve throwaway-x\`\\)`),
      );
    });
  });

  // The Codex line on an open PR (#7): Codex finished clean on $PR_REVIEWED (its
  // summary comment) and the PR's head is $PR_HEAD. A docs-only commit after the
  // approval keeps it clean (landing-lib.sh's docs_re, as land.sh passes it); code doesn't.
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
      const r = spawnSync("bash", ["loops/landing/ready.sh", "throwaway-x"], {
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
