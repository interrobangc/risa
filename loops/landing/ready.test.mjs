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

  let server;
  const listen = async () => {
    server = createServer();
    await new Promise((done) => server.listen(0, "127.0.0.1", done));
    return server.address().port;
  };
  const close = () =>
    new Promise((done) => (server ? server.close(() => done()) : done())).then(() => (server = undefined));
  afterEach(close);

  // One branch, reported as it is, past its doc budget, then with what blocks it. RISA-3343: a server serve
  // started, with no web_port fact from the stack hook: the port is the config's stack.portEnv file's
  // WEB_PORT (the fixture's app/.env).
  it("reports a synced branch with a clean worktree ready to land, its port not running and no landing named for another topic's merge; then a doc budget breach, with the port's server running; then refuses: dev moved past it, and no worktree", async () => {
    // Another topic's landing, which the branch is cut after.
    git("checkout", "-qb", "prd/other");
    commit({ "web/o.ts": "o" }, "other work");
    git("checkout", "-q", "dev");
    git("merge", "-q", "--no-ff", "-m", "land other", "prd/other");
    prd({ "web/a.ts": "2" });
    const port = await listen();
    await close();
    const wt = join(repo, ".loops", "throwaway-x");
    appendFileSync(join(repo, ".git", "info", "exclude"), "app/.env\n");
    mkdirSync(join(wt, "app"), { recursive: true });
    writeFileSync(join(wt, "app", ".env"), `WEB_PORT=${port}\n`);
    expect(JSON.parse(readFileSync(config, "utf8")).hooks.docBudget).toBeUndefined();
    let r = ready();
    expect(r.stderr).toBe("");
    expect(r.status).toBe(0);
    const tip = git("rev-parse", "--short", "prd/throwaway-x");
    expect(r.stdout).toContain("# prd/throwaway-x is ready to land");
    expect(r.stdout).toContain(
      `\`prd/throwaway-x\` at \`${tip}\`: 1 commit(s) ahead of \`dev\`, up to date with it.`,
    );
    expect(r.stdout).toContain("- no PR yet");
    expect(r.stdout).not.toContain("landed as");
    expect(r.stdout).toMatch(/\*\*Features\*\*\n\n- B-1 A throwaway feature/);
    expect(r.stdout).toContain("- B-2 A follow-up bug (triaged)");
    expect(r.stdout).toContain(`- work (\`${tip}\`)`);
    expect(r.stdout).toContain('Say **"land throwaway-x"**');
    expect(r.stdout).not.toMatch(/budget|⚠/);
    expect(r.stdout).toMatch(
      new RegExp(`- http://localhost:${port} \\(not running: \`.*serve throwaway-x\`\\)`),
    );

    // RISA-1575: the doc budget land holds it to, run as land runs it: a warning, no blocker.
    const raw = JSON.parse(readFileSync(config, "utf8"));
    raw.hooks.docBudget = `sh -c 'echo "docs/x.md: 900 bytes, budget 800 ($1 $2 $3 $4)"; exit 1' budget`;
    writeFileSync(config, JSON.stringify(raw));
    const served = await listen();
    writeFileSync(join(wt, "app", ".env"), `WEB_PORT=${served}\n`);
    r = ready();
    expect(r.stderr).toBe("");
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("- ⚠ docs/x.md: 900 bytes, budget 800 (land dev --head prd/throwaway-x)");
    expect(r.stdout).toMatch(/⚠ warning: prd\/throwaway-x .*past its budget.*docBudget/);
    expect(r.stdout).toContain('Say **"land throwaway-x"**');
    expect(r.stdout).toContain(`**http://localhost:${served}** (running)`);
    expect(r.stdout).not.toContain("No dev server");

    commit({ "web/a.ts": "changed" }, "dev work");
    r = ready();
    expect(r.status).toBe(1);
    expect(r.stdout).toContain("# prd/throwaway-x isn't ready to land yet");
    expect(r.stdout).toMatch(/- ✗ dev has newer work \(1 file\(s\) changed\): run `.*sync`/);
    expect(r.stdout).not.toContain("## To land it");

    git("reset", "-q", "--hard", "HEAD~1");
    git("worktree", "remove", "--force", wt);
    r = ready();
    expect(r.status).toBe(1);
    expect(r.stdout).toContain("- ✗ no worktree at");
    expect(r.stdout).not.toContain("newer work");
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

    // RISA-4673: three gits per landed item took minutes on a topic with hundreds.
    it("names the merged PR and lists the items the landing brought in, starting no more gits for many than for a few; with no merged PR from GitHub, the landing's merge", () => {
      const { merge, env } = landed();
      const few = JSON.parse(env.BACKLOG_EXTRA);
      const more = Array.from({ length: 12 }, (_, i) => ({ ...few[i % 2], id: `B-${20 + i}` }));
      const run = (extra, name) => {
        const trace = join(root, name);
        const r = ready({ BACKLOG_EXTRA: JSON.stringify(extra), MERGED_SHA: merge, GIT_TRACE2_EVENT: trace });
        const gits = readFileSync(trace, "utf8").split("\n");
        return {
          r,
          ids: [...r.stdout.matchAll(/^- (B-\d+) Fixed/gm)].map((m) => m[1]),
          gits: gits.filter((l) => l.includes('"event":"start"')).length,
        };
      };
      const a = run(few, "few.trace");
      expect(a.r.stderr).toBe("");
      expect(a.r.stdout).toContain("- https://github.com/o/r/pull/9");
      expect(a.r.stdout).not.toContain("no PR yet");
      expect(a.r.stdout).toMatch(
        new RegExp(`Landed in \`${merge.slice(0, 7)}\`:[\\s\\S]*- B-10 Fixed by this landing`),
      );
      expect(a.r.stdout).not.toContain("B-11");
      expect(a.r.stdout).not.toContain("B-3");
      expect(a.r.stdout).not.toContain("marked done");
      const b = run([...few, ...more], "many.trace");
      expect(a.ids).toEqual(["B-10"]);
      expect(b.ids).toEqual(["B-10", "B-20", "B-22", "B-24", "B-26", "B-28", "B-30"]);
      expect(a.gits).toBeGreaterThan(0);
      expect(b.gits).toBe(a.gits);

      const none = ready(env);
      expect(none.stdout).toContain(`- landed as \`${merge.slice(0, 7)}\``);
      expect(none.stdout).not.toContain("github.com");
      expect(none.stdout).not.toContain("no PR yet");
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
    it("reads clean when only a .md file changed since Codex's approval, and stale once a code file has", () => {
      prd({ "web/b.ts": "2" });
      const wt = join(repo, ".loops", "throwaway-x");
      const reviewed = git("rev-parse", "prd/throwaway-x");
      writeFileSync(join(root, "bin", "gh"), GH_PR);
      const readyAfter = (file, text) => {
        mkdirSync(join(wt, file, ".."), { recursive: true });
        writeFileSync(join(wt, file), text);
        git("-C", wt, "add", file);
        git("-C", wt, "commit", "-qm", "after the review");
        const head = git("rev-parse", "prd/throwaway-x");
        return { r: ready({ PR_REVIEWED: reviewed, PR_HEAD: head }), head: head.slice(0, 7) };
      };
      const from = reviewed.slice(0, 7);
      const docs = readyAfter("docs/x.md", "## Status\n\nwave 1 landed\n");
      expect(docs.r.stdout).toContain("- https://github.com/o/r/pull/7");
      expect(docs.r.stdout).toContain(
        `- codex: clean on ${docs.head} (approved on ${from}: only docs changed since)`,
      );
      const code = readyAfter("web/c.ts", "3");
      expect(code.r.stdout).toContain(
        `- codex: stale (last reviewed ${from}, head ${code.head}; not carried: `,
      );
      expect(code.r.stdout).not.toContain("codex: clean");
    });
  });
});
