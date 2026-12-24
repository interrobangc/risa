// review.sh's run log: Codex's answer on a head is recorded once per PR and
// head, however often it's polled, and out of credits apart; --json's stdout is
// only the verdict; --again alone only asks (exit 2); --again --wait times out when Codex never takes it up;
// --wait on a stale verdict asks again once per head itself; a clean verdict carries
// over docs-only commits after it. A throwaway repo
// with these scripts copied in and a stubbed `gh` serving a fixture PR state
// (codex-review.fixtures/); the run log is a temp file. loops/ is copied once per
// file and each case's repo takes that copy, and every node start shares the file's
// compile cache: a run is several TS node starts, recompiled per case without it (RISA-4498).
import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import "../test-support/config-fixture.mjs";
import { listAsks } from "../attention/door.ts";
import { useCompileCache } from "../test-support/compile-cache.ts";
import { removeTemp, runGroup, tempDir } from "../test-support/test-temp.mjs";

const HERE = new URL(".", import.meta.url).pathname;
const fixture = (name) => join(HERE, "..", "codex-review.fixtures", `${name}.json`);
const GH = `#!/usr/bin/env bash
case "$1 $2" in
  "repo view") echo o/r ;;
  "pr list") echo "\${PR_NUMBER:-7}" ;;
  "pr comment") [[ -z \${GH_LOG:-} ]] || echo "pr comment $*" >> "$GH_LOG" ;;
  "api graphql")
    # A mutation (--reply, --resolve): log it as one line, answer as gh -q would.
    m="" id="" body=""
    for a in "$@"; do
      case $a in
        query=*addPullRequestReviewThreadReply*) m=reply ;;
        query=*resolveReviewThread*) m=resolve ;;
        id=*) id=\${a#id=} ;;
        body=*) body=\${a#body=} ;;
      esac
    done
    if [[ -n $m ]]; then
      [[ -z \${GH_FAIL_MUTATION:-} ]] || { echo "gh: mutation failed" >&2; exit 1; }
      echo "$m id=$id body=$body" >> "$GH_LOG"
      [[ $m != resolve ]] || echo "resolved $id"
      exit 0
    fi
    # The state after one "@codex review" (PR_FIXTURE_ASKED), after two (PR_FIXTURE_ASKED2).
    asks=$(grep -cs '^pr comment' "\${GH_LOG:-/dev/null}" || true)
    if [[ -n \${PR_FIXTURE_ASKED2:-} ]] && ((asks >= 2)); then cat "$PR_FIXTURE_ASKED2"
    elif [[ -n \${PR_FIXTURE_ASKED:-} ]] && ((asks >= 1)); then cat "$PR_FIXTURE_ASKED"
    else cat "$PR_FIXTURE"; fi ;;
  *) echo "unexpected gh $*" >&2; exit 1 ;;
esac
`;
let root, repo, loopsCopy;
const compileCache = useCompileCache();

beforeAll(() => {
  loopsCopy = join(tempDir("review-loops-"), "loops");
  cpSync(join(HERE, ".."), loopsCopy, { recursive: true, filter: (src) => !src.endsWith(".test.mjs") });
});
afterAll(() => removeTemp(join(loopsCopy, "..")));

beforeEach(() => {
  root = realpathSync(tempDir("review-"));
  repo = join(root, "repo");
  mkdirSync(join(root, "bin"));
  writeFileSync(join(root, "bin", "gh"), GH);
  chmodSync(join(root, "bin", "gh"), 0o755);
  // A filed report's desktop notification: stubs, never a real one.
  for (const stub of ["osascript", "notify-send"]) {
    writeFileSync(join(root, "bin", stub), "#!/bin/sh\n");
    chmodSync(join(root, "bin", stub), 0o755);
  }
  execFileSync("git", ["init", "-q", "-b", "dev", repo]);
  cpSync(loopsCopy, join(repo, "loops"), { recursive: true });
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const log = () => join(root, "run-log.jsonl");
const asksDir = () => join(root, "asks");
const env = () => {
  const e = {
    ...process.env,
    PATH: `${join(root, "bin")}:${process.env.PATH}`,
    RISA_RUN_LOG: log(),
    RISA_ASKS_DIR: asksDir(),
    ...compileCache(root),
  };
  delete e.RISA_ASK_NOTIFY;
  return e;
};
const events = () =>
  existsSync(log())
    ? readFileSync(log(), "utf8")
        .split("\n")
        .filter(Boolean)
        .map((l) => JSON.parse(l))
    : [];
const review = (name, ...args) => reviewWith({}, name, ...args);
const reviewWith = (extra, name, ...args) =>
  spawnSync("bash", ["loops/landing/review.sh", "throwaway-x", ...args], {
    cwd: repo,
    encoding: "utf8",
    env: { ...env(), PR_FIXTURE: fixture(name), ...extra },
  });
const headOf = (name) => JSON.parse(readFileSync(fixture(name), "utf8")).headRefOid;

describe("review.sh's run log", () => {
  it("polling one head several times records one verdict", () => {
    for (let i = 0; i < 2; i++) expect(review("clean").status).toBe(0);
    expect(review("clean", "--wait", "1").status).toBe(0);
    expect(events()).toEqual([
      expect.objectContaining({
        kind: "codex",
        topic: "throwaway-x",
        pr: 7,
        head: headOf("clean"),
        answer: "review",
        state: "clean",
        findings: 0,
      }),
    ]);
  });

  it("findings count, out of credits apart, and a waiting head records nothing", () => {
    expect(review("findings").status).toBe(1);
    expect(review("findings").status).toBe(1);
    expect(review("out-of-credits").status).toBe(4);
    expect(review("waiting").status).toBe(2);
    const [found, credits, ...more] = events();
    expect(more).toEqual([]);
    expect(found).toMatchObject({ head: headOf("findings"), state: "findings", answer: "review" });
    expect(found.findings).toBeGreaterThan(0);
    expect(credits).toMatchObject({ head: headOf("out-of-credits"), answer: "out-of-credits" });
  });
});

describe("review.sh's output and waits", () => {
  it("--json prints only the verdict on stdout, progress on stderr", () => {
    const waited = review("clean", "--json", "--wait", "1");
    expect(waited.status).toBe(0);
    expect(JSON.parse(waited.stdout)).toMatchObject({ state: "clean", headSha: headOf("clean") });
  });

  // RISA-2072: the old clean is no answer to the new ask.
  it("--again alone asks once and exits 2 with no clean verdict, nor a run-log answer", () => {
    const ghLog = join(root, "gh.log");
    const asked = reviewWith({ GH_LOG: ghLog }, "clean", "--again");
    expect(asked.status).toBe(2);
    expect(readFileSync(ghLog, "utf8").split("\n").filter(Boolean)).toEqual([
      expect.stringContaining("--body @codex review"),
    ]);
    expect(asked.stdout).not.toContain("clean");
    expect(events()).toEqual([]);

    const json = review("clean", "--json", "--again");
    expect(json.status).toBe(2);
    expect(JSON.parse(json.stdout)).toMatchObject({ state: "waiting", headSha: headOf("clean") });
    expect(json.stderr).toContain("asked Codex to review PR #7 again");
    expect(json.stdout).not.toContain("asked Codex");
    expect(events()).toEqual([]);
  });

  it("--again --wait exits 75 when Codex's summary never changes, not with the old verdict", () => {
    const r = reviewWith({ REVIEW_TAKE_UP: "0" }, "clean", "--again", "--wait", "1");
    expect(r.status).toBe(75);
    expect(r.stderr).toContain("didn't take up the re-review of PR #7");
    expect(r.stdout).not.toContain("clean");
    expect(events()).toEqual([]);
  });
});

describe("review.sh --wait on a stale head (RISA-1766)", () => {
  const ghLog = () => join(root, "gh.log");
  const comments = () =>
    existsSync(ghLog())
      ? readFileSync(ghLog(), "utf8")
          .split("\n")
          .filter((l) => l.startsWith("pr comment"))
      : [];
  const waitOn = (extra, name, ...args) =>
    reviewWith({ GH_LOG: ghLog(), RISA_REVIEW_POLL: "0", ...extra }, name, "--wait", "1", ...args);

  it("a stale verdict that doesn't carry asks again once and waits for that review", () => {
    const r = waitOn({ PR_FIXTURE_ASKED: fixture("clean") }, "stale");
    expect(r.status).toBe(0);
    expect(comments()).toEqual([expect.stringContaining("--body @codex review")]);
    expect(r.stdout).toContain(
      "no review of the head under way and the last verdict doesn't carry: asked Codex to review PR #7 again",
    );
    expect(r.stdout).toContain("codex: clean");
  });

  it("a second stale read after it doesn't ask again; Codex never taking it up ends it with 75", () => {
    const r = waitOn({ REVIEW_TAKE_UP: "2", RISA_REVIEW_POLL: "1" }, "stale");
    expect(r.status).toBe(75);
    expect(comments()).toHaveLength(1);
    expect(r.stderr).toContain("didn't take up the re-review of PR #7 within 2s");
  });

  // RISA-4718: pr asked at the push, and the wait asked again four seconds later.
  it("a stale head already asked gets no second ask, unless Codex never takes the first up", () => {
    const askedPr = JSON.parse(readFileSync(fixture("stale"), "utf8"));
    const createdAt = "2026-11-21T05:00:00Z";
    askedPr.comments.nodes.push({ author: { login: "a-human" }, body: "@codex review", createdAt });
    const file = join(root, "asked.json");
    writeFileSync(file, JSON.stringify(askedPr));
    const waited = waitOn({ PR_FIXTURE: file, RISA_REVIEW_POLL: "61" }, "stale");
    expect(waited.status).toBe(75);
    expect(comments()).toEqual([]);
    const missed = { PR_FIXTURE: file, REVIEW_TAKE_UP: "0", PR_FIXTURE_ASKED: fixture("clean") };
    expect(waitOn(missed, "stale").status).toBe(0);
    expect(comments()).toHaveLength(1);
  });

  it("Codex answering with an error of its own is asked once more; a second error ends the wait (RISA-5012)", () => {
    const errored = JSON.parse(readFileSync(fixture("stale"), "utf8"));
    const body =
      "Codex Review: Something went wrong. Try again later by commenting “@codex review”.\n\n```\nUnknown error\n```";
    const createdAt = "2099-01-01T09:45:05Z";
    errored.comments.nodes.push({ author: { login: "chatgpt-codex-connector" }, body, createdAt });
    const file = join(root, "errored.json");
    writeFileSync(file, JSON.stringify(errored));
    expect(waitOn({ PR_FIXTURE: file, PR_FIXTURE_ASKED: fixture("clean") }, "stale").status).toBe(0);
    expect(comments()).toHaveLength(1);
    const r = waitOn({ PR_FIXTURE: file, PR_FIXTURE_ASKED: file }, "stale");
    expect(r.status).toBe(75);
    expect(r.stderr).toContain("an error of its own twice");
    expect(comments()).toHaveLength(2);
  });

  it("a push during the wait asks once more, for the new head, not a full timeout", () => {
    const moved = join(root, "moved.json");
    writeFileSync(
      moved,
      JSON.stringify({ ...JSON.parse(readFileSync(fixture("stale"), "utf8")), headRefOid: "f".repeat(40) }),
    );
    const r = waitOn(
      { REVIEW_TAKE_UP: "0", PR_FIXTURE_ASKED: moved, PR_FIXTURE_ASKED2: fixture("clean") },
      "stale",
    );
    expect(r.status).toBe(0);
    expect(comments()).toHaveLength(2);
  });

  it("--again --wait asks once, never a second time on a stale read", () => {
    const r = waitOn({ REVIEW_TAKE_UP: "0" }, "stale", "--again");
    expect(r.status).toBe(75);
    expect(comments()).toHaveLength(1);
  });

  it("a clean or waiting verdict asks nothing; a waiting one waits as before", () => {
    expect(waitOn({}, "clean").status).toBe(0);
    const waiting = waitOn({ RISA_REVIEW_POLL: "61" }, "waiting");
    expect(waiting.status).toBe(75);
    expect(waiting.stderr).toContain("no review of the head within 1 min");
    expect(comments()).toEqual([]);
  });
});

describe("review.sh over commits after Codex's approval", () => {
  const git = (...a) => execFileSync("git", ["-C", repo, ...a], { encoding: "utf8", stdio: "pipe" }).trim();
  const commit = (files, msg) => {
    for (const [name, text] of Object.entries(files)) writeFileSync(join(repo, name), text);
    git("add", "-A");
    git("commit", "-qm", msg);
    return git("rev-parse", "HEAD");
  };
  const state = (sha) =>
    `<!-- codex-review-state:v1 ${JSON.stringify({ code_review: { commit_sha: sha, status: "completed" } })} -->`;
  // The PR at head, with Codex's last finished review (clean) on reviewed.
  const prAt = (head, reviewed) => {
    const file = join(root, `pr-${head}.json`);
    writeFileSync(
      file,
      JSON.stringify({
        number: 7,
        url: "https://example.test/pr/7",
        headRefOid: head,
        reviews: { nodes: [] },
        reviewThreads: { nodes: [] },
        comments: {
          nodes: [
            {
              author: { login: "chatgpt-codex-connector" },
              body: state(reviewed),
              createdAt: "2026-01-01T00:00:00Z",
              updatedAt: "2026-01-01T00:09:00Z",
            },
          ],
        },
        reactions: { nodes: [] },
      }),
    );
    return file;
  };
  const reviewAt = (file, ...args) =>
    spawnSync("bash", ["loops/landing/review.sh", "throwaway-x", ...args], {
      cwd: repo,
      encoding: "utf8",
      env: { ...env(), PR_FIXTURE: file },
    });
  let reviewed;

  beforeEach(() => {
    git("config", "user.email", "t@example.com");
    git("config", "user.name", "T");
    git("config", "core.hooksPath", "/dev/null");
    writeFileSync(join(repo, ".gitignore"), "loops/\n");
    commit({ "mine.txt": "base\n" }, "base");
    git("checkout", "-qb", "prd/throwaway-x");
    reviewed = commit({ "mine.txt": "work\n" }, "work");
  });

  it("reads clean when only a .md commit came after the approved one", () => {
    const head = commit({ "notes.md": "## Status\n\nwave 1 landed\n" }, "status");
    const r = reviewAt(prAt(head, reviewed), "--json");
    expect(r.status).toBe(0);
    expect(JSON.parse(r.stdout)).toMatchObject({
      state: "clean",
      headSha: head,
      carriedFrom: reviewed,
      carriedOver: "docs",
    });
  });

  it("--wait asks nothing when a clean verdict carries over a .md commit", () => {
    const head = commit({ "notes.md": "## Status\n\nwave 1 landed\n" }, "status");
    const gh = join(root, "gh.log");
    const r = spawnSync("bash", ["loops/landing/review.sh", "throwaway-x", "--wait", "1"], {
      cwd: repo,
      encoding: "utf8",
      env: { ...env(), PR_FIXTURE: prAt(head, reviewed), GH_LOG: gh },
    });
    expect(r.status).toBe(0);
    expect(existsSync(gh) ? readFileSync(gh, "utf8") : "").not.toContain("pr comment");
  });

  // RISA-4124: land lands a Markdown-only prd/ diff without a verdict.
  it("says a Markdown-only PR needs no review and exits 0, asking nothing", () => {
    git("checkout", "-q", "dev");
    git("branch", "-qD", "prd/throwaway-x");
    git("checkout", "-qb", "prd/throwaway-x");
    const head = commit({ "notes.md": "n\n" }, "docs");
    const gh = join(root, "gh.log");
    const r = runGroup("bash", ["loops/landing/review.sh", "throwaway-x", "--wait", "1"], {
      cwd: repo,
      encoding: "utf8",
      env: { ...env(), PR_FIXTURE: prAt(head, reviewed), GH_LOG: gh },
    });
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toMatch(/needs no Codex review: .*Markdown only/);
    expect(existsSync(gh)).toBe(false);
  });

  // RISA-4567: a type `codexReview` turns off has no verdict to wait for; a fix topic's
  // exit is out of credits' (the lander then lands on the code skeptic's go).
  it.each([
    [{ topic: false, fixTopic: false }, "throwaway-x", 0],
    [{ hotfix: false }, "hotfix/throwaway-y", 4],
    [{ hotfix: false }, "throwaway-x", null],
  ])("with %j, %s --wait exits %s, asking nothing", (codexReview, what, exit) => {
    const head = commit({ "off.ts": "1" }, "work");
    const gh = join(root, "gh.log");
    const file = join(root, "machine.json");
    writeFileSync(file, JSON.stringify({ repos: [], codexReview }));
    const r = runGroup("bash", ["loops/landing/review.sh", what, ...(exit === null ? [] : ["--wait", "1"])], {
      cwd: repo,
      encoding: "utf8",
      env: { ...env(), PR_FIXTURE: prAt(head, reviewed), GH_LOG: gh, RISA_MACHINE_CONFIG: file },
    });
    if (exit === null) expect(r.stdout).not.toContain("not asked");
    else {
      expect(r.status, r.stderr).toBe(exit);
      expect(r.stdout).toContain("in the machine config");
      expect(existsSync(gh)).toBe(false);
    }
  });

  // A code commit pushed from another machine: the local branch is Markdown
  // only, the PR's head isn't the local tip, so the verdict path reads the PR.
  it("takes the verdict path when the PR's head isn't the local Markdown-only tip", () => {
    git("checkout", "-q", "dev");
    git("branch", "-qD", "prd/throwaway-x");
    git("checkout", "-qb", "prd/throwaway-x");
    commit({ "notes.md": "n\n" }, "docs");
    const r = runGroup("bash", ["loops/landing/review.sh", "throwaway-x", "--json"], {
      cwd: repo,
      encoding: "utf8",
      env: { ...env(), PR_FIXTURE: prAt("0123456789abcdef0123456789abcdef01234567", reviewed) },
    });
    expect(r.stdout + r.stderr).not.toMatch(/needs no Codex review|not-needed/);
    expect(JSON.parse(r.stdout)).toMatchObject({ headSha: "0123456789abcdef0123456789abcdef01234567" });
  });

  it("--again on a Markdown-only PR asks Codex anyway", () => {
    git("checkout", "-q", "dev");
    git("branch", "-qD", "prd/throwaway-x");
    git("checkout", "-qb", "prd/throwaway-x");
    const head = commit({ "notes.md": "n\n" }, "docs");
    const gh = join(root, "gh.log");
    const r = runGroup("bash", ["loops/landing/review.sh", "throwaway-x", "--again"], {
      cwd: repo,
      encoding: "utf8",
      env: { ...env(), PR_FIXTURE: prAt(head, reviewed), GH_LOG: gh },
    });
    expect(r.stdout + r.stderr).not.toMatch(/needs no Codex review/);
    expect(readFileSync(gh, "utf8")).toContain("pr comment");
  });

  it("still reads stale when a code commit came after it", () => {
    commit({ "notes.md": "n\n" }, "status");
    const head = commit({ "mine.txt": "more work\n" }, "more work");
    const r = reviewAt(prAt(head, reviewed), "--json");
    expect(r.status).toBe(2);
    expect(JSON.parse(r.stdout)).toMatchObject({ state: "stale", headSha: head });
    expect(JSON.parse(r.stdout).notCarried).toContain("mine.txt changed since, not only docs");
  });
});

describe("review.sh's out-of-credits mark (RISA-1458)", () => {
  const mark = () => join(repo, ".loops", ".codex-credits.json");
  const reports = () => (existsSync(asksDir()) ? listAsks(asksDir(), { all: true }) : []);
  const onPr = (pr, name) => reviewWith({ PR_NUMBER: String(pr) }, name);

  it("two PRs out of credits file one report and leave one mark; a clean review clears it", () => {
    expect(onPr(7, "out-of-credits").status).toBe(4);
    expect(onPr(8, "out-of-credits").status).toBe(4);
    const [first, ...more] = reports();
    expect(more).toEqual([]);
    expect(first).toMatchObject({ kind: "report", topic: "throwaway-x" });
    expect(first.text).toMatch(/Codex is out of credits since \S+ \(seen on PR #7, prd\/throwaway-x\)/);
    expect(first.text).toContain("--no-review (CI and the land gates still run)");
    expect(first.text).toMatch(/review throwaway-x --again/);
    expect(JSON.parse(readFileSync(mark(), "utf8"))).toMatchObject({
      pr: 7,
      head: headOf("out-of-credits"),
      branch: "prd/throwaway-x",
    });

    // A landing during the outage, then a real review on the head.
    const later = new Date(Date.now() + 60_000).toISOString();
    writeFileSync(
      log(),
      readFileSync(log(), "utf8") +
        JSON.stringify({ time: later, kind: "land-end", topic: "y", path: "pr", landed: true }) +
        "\n",
    );
    expect(onPr(9, "clean").status).toBe(0);
    expect(existsSync(mark())).toBe(false);
    const after = reports();
    expect(after).toHaveLength(2);
    expect(after[1].text).toMatch(
      /^Codex reviews again since \S+ \(PR #9, prd\/throwaway-x\); 1 landing went without it\.$/,
    );

    // Cleared: another clean review files nothing more.
    expect(onPr(9, "clean").status).toBe(0);
    expect(reports()).toHaveLength(2);
  });

  it("files nothing while the mark stands and Codex is still out of credits", () => {
    mkdirSync(join(repo, ".loops"), { recursive: true });
    const was = JSON.stringify({ since: "2026-01-01T00:00:00Z", pr: 3, head: "abc", branch: "prd/other" });
    writeFileSync(mark(), was);
    expect(onPr(7, "out-of-credits").status).toBe(4);
    expect(reports()).toEqual([]);
    expect(readFileSync(mark(), "utf8")).toBe(was);
  });

  it("a waiting head leaves the mark be", () => {
    mkdirSync(join(repo, ".loops"), { recursive: true });
    writeFileSync(mark(), "{}");
    expect(onPr(7, "waiting").status).toBe(2);
    expect(existsSync(mark())).toBe(true);
    expect(reports()).toEqual([]);
  });
});

// RISA-2279: Codex's "create an environment" answer starts no review; --wait polled 20 min for one.
describe("review.sh --wait on a repo with no Codex environment", () => {
  it("exits 5 at the first read, with no credits mark nor run-log answer; out of credits still exits 4", () => {
    // A poll past the 1 min deadline ends a wait without a sleep: a 75, not a hang.
    const wait = (name) => reviewWith({ RISA_REVIEW_POLL: "3600" }, name, "--wait", "1");
    const r = wait("no-environment");
    expect(r.status).toBe(5);
    expect(events()).toEqual([]);
    expect(existsSync(join(repo, ".loops", ".codex-credits.json"))).toBe(false);
    expect(wait("out-of-credits").status).toBe(4);
  });
});

describe("review.sh --reply (RISA-1596)", () => {
  const ghLog = () => join(root, "gh.log");
  const mutations = () =>
    existsSync(ghLog())
      ? readFileSync(ghLog(), "utf8")
          .split("\n")
          .filter((l) => /^(reply|resolve) /.test(l))
      : [];
  const opts = (name, extra = {}) => ({
    cwd: repo,
    encoding: "utf8",
    env: { ...env(), PR_FIXTURE: fixture(name), GH_LOG: ghLog(), ...extra },
  });
  const runOn = (name, ...args) =>
    runGroup("bash", ["loops/landing/review.sh", "throwaway-x", ...args], opts(name));
  const run = (...args) => runOn("clean", ...args);
  const findingsThread = JSON.parse(readFileSync(fixture("findings"), "utf8")).reviewThreads.nodes[0].id;

  it("sends the reply mutation with the thread id and body, and prints replied <id>", () => {
    const r = run("--reply", "PRRT_a1", "declined: out of scope");
    expect(r.status).toBe(0);
    expect(mutations()).toEqual(["reply id=PRRT_a1 body=declined: out of scope"]);
    expect(r.stdout).toMatch(/^replied PRRT_a1$/m);
  });

  it("--reply X text --resolve X replies first, then resolves; a reply with no text exits 3", () => {
    const r = run("--resolve", "PRRT_b2", "--reply", "PRRT_b2", "fixed in the next commit");
    expect(r.status).toBe(0);
    expect(mutations()).toEqual([
      "reply id=PRRT_b2 body=fixed in the next commit",
      "resolve id=PRRT_b2 body=",
    ]);

    const bare = run("--reply", "PRRT_c3");
    expect(bare.status).toBe(3);
    const dashed = run("--reply", "PRRT_c3", "--json");
    expect(dashed.status).toBe(3);
    expect(mutations()).toHaveLength(2);
  });

  // RISA-1996: an acting call exits 0 once its acts succeed, so && chains run through.
  it("an acting call exits 0 whatever the verdict, and still prints it", () => {
    const r = runOn("findings", "--reply", "PRRT_a1", "why");
    expect(r.status).toBe(0);
    expect(mutations()).toEqual(["reply id=PRRT_a1 body=why"]);
    expect(r.stdout).toContain(findingsThread);

    const stale = runOn("stale", "--resolve", "PRRT_b2");
    expect(stale.status).toBe(0);
    expect(mutations()).toEqual(["reply id=PRRT_a1 body=why", "resolve id=PRRT_b2 body="]);

    const waiting = runOn("waiting", "--reply", "X", "t", "--resolve", "X");
    expect(waiting.status).toBe(0);
    expect(mutations().slice(2)).toEqual(["reply id=X body=t", "resolve id=X body="]);
  });

  it("an && chain of acting calls on findings runs every step", () => {
    const call = (...a) => ["bash", "loops/landing/review.sh", "throwaway-x", ...a].join(" ");
    const r = runGroup(
      "bash",
      ["-c", `${call("--reply", "A", "t")} && ${call("--resolve", "A")} && ${call("--resolve", "B")}`],
      opts("findings"),
    );
    expect(r.status).toBe(0);
    expect(mutations()).toEqual(["reply id=A body=t", "resolve id=A body=", "resolve id=B body="]);
  });

  it("--again alone resolves first, then exits 2 (asked, no answer yet); no acts keep the verdict's status", () => {
    const again = runOn("findings", "--resolve", "X", "--again");
    expect(again.status).toBe(2);
    expect(mutations()).toEqual(["resolve id=X body="]);
    expect(runOn("findings").status).toBe(1);
    expect(runOn("stale").status).toBe(2);
  });

  it("a failed mutation exits 3, not 0", () => {
    const r = runGroup(
      "bash",
      ["loops/landing/review.sh", "throwaway-x", "--resolve", "X"],
      opts("findings", { GH_FAIL_MUTATION: "1" }),
    );
    expect(r.status).toBe(3);
    expect(r.stderr).toContain("couldn't resolve thread X");
    expect(mutations()).toEqual([]);
  });
});
