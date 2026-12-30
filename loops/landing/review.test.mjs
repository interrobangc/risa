// review.sh's run log: Codex's answer on a head is recorded once per PR and
// head, however often it's polled, and out of credits apart; --json's stdout is
// only the verdict; --again alone only asks (exit 2); --again --wait times out when Codex never takes it up;
// --wait on a stale verdict asks again once per head itself; a clean verdict carries
// over docs-only commits after it. A throwaway repo
// with these scripts copied in and a stubbed `gh` serving a fixture PR state
// (codex-review.fixtures/); the run log is a temp file. The repo is built once per
// file, its .loops/ emptied before each case, and one more with a branch's commits for the cases
// that add to them. Every node start shares the file's compile cache: a run is several TS node
// starts, recompiled per case without it (RISA-4498).
import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import "../test-support/config-fixture.mjs";
import { sayModules } from "../test-support/test-backlog-files.mjs";
import { listAsks } from "../attention/door.ts";
import { useCompileCache } from "../test-support/compile-cache.ts";
import { scaledWait } from "../test-support/test-limits.mjs";
import { removeTemp, runGroup, spawnGroup, tempDir } from "../test-support/test-temp.mjs";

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
/** The file's folder (its stubs in bin/, its repos), a case's own in it, and the repo the case runs in. */
let shared, root, repo, plain;
const compileCache = useCompileCache();

/** A repo in the file's folder with a copy of loops/. */
const newRepo = (name) => {
  const dir = join(shared, name);
  execFileSync("git", ["init", "-q", "-b", "dev", dir]);
  cpSync(join(HERE, ".."), join(dir, "loops"), {
    recursive: true,
    filter: (src) => !src.endsWith(".test.mjs"),
  });
  sayModules(dir);
  return dir;
};
beforeAll(() => {
  shared = realpathSync(tempDir("review-"));
  mkdirSync(join(shared, "bin"));
  writeFileSync(join(shared, "bin", "gh"), GH);
  chmodSync(join(shared, "bin", "gh"), 0o755);
  // A filed report's desktop notification: stubs, never a real one.
  for (const stub of ["osascript", "notify-send"]) {
    writeFileSync(join(shared, "bin", stub), "#!/bin/sh\n");
    chmodSync(join(shared, "bin", stub), 0o755);
  }
  plain = newRepo("repo");
});
afterAll(() => removeTemp(shared));
beforeEach(() => {
  root = mkdtempSync(join(shared, "case-"));
  repo = plain;
  rmSync(join(repo, ".loops"), { recursive: true, force: true });
});

const log = () => join(root, "run-log.jsonl");
const asksDir = () => join(root, "asks");
const env = () => {
  const e = {
    ...process.env,
    PATH: `${join(shared, "bin")}:${process.env.PATH}`,
    RISA_RUN_LOG: log(),
    RISA_ASKS_DIR: asksDir(),
    ...compileCache(shared),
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
  it("polling one head twice records one verdict; --json --wait prints only the verdict on stdout, and a clean one asks nothing", () => {
    expect(review("clean").status).toBe(0);
    const ghLog = join(root, "gh.log");
    const waited = reviewWith({ GH_LOG: ghLog }, "clean", "--json", "--wait", "1");
    expect(waited.status).toBe(0);
    expect(JSON.parse(waited.stdout)).toMatchObject({ state: "clean", headSha: headOf("clean") });
    expect(existsSync(ghLog)).toBe(false);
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

  it("findings count, out of credits apart, and a waiting head records nothing and leaves the credits mark be", () => {
    expect(review("findings").status).toBe(1);
    expect(review("out-of-credits").status).toBe(4);
    const mark = join(repo, ".loops", ".codex-credits.json");
    const marked = readFileSync(mark, "utf8");
    expect(review("waiting").status).toBe(2);
    expect(readFileSync(mark, "utf8")).toBe(marked);
    expect(listAsks(asksDir(), { all: true })).toHaveLength(1); // the first out of credits' own
    const [found, credits, ...more] = events();
    expect(more).toEqual([]);
    expect(found).toMatchObject({ head: headOf("findings"), state: "findings", answer: "review" });
    expect(found.findings).toBeGreaterThan(0);
    expect(credits).toMatchObject({ head: headOf("out-of-credits"), answer: "out-of-credits" });
  });
});

describe("review.sh's output and waits", () => {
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

  it("a waiting verdict asks nothing and waits as before", () => {
    const waiting = waitOn({ RISA_REVIEW_POLL: "61" }, "waiting");
    expect(waiting.status).toBe(75);
    expect(waiting.stderr).toContain("no review of the head within 1 min");
    expect(comments()).toEqual([]);
  });
});

describe("review.sh over commits after Codex's approval", () => {
  let branched, base, reviewed;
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

  beforeAll(() => {
    repo = branched = newRepo("branched");
    git("config", "user.email", "t@example.com");
    git("config", "user.name", "T");
    git("config", "core.hooksPath", "/dev/null");
    writeFileSync(join(repo, ".gitignore"), "loops/\n.loops/\n");
    base = commit({ "mine.txt": "base\n" }, "base");
    git("checkout", "-qb", "prd/throwaway-x");
    reviewed = commit({ "mine.txt": "work\n" }, "work");
  });
  beforeEach(() => {
    repo = branched;
    rmSync(join(repo, ".loops"), { recursive: true, force: true });
    git("checkout", "-qf", "-B", "prd/throwaway-x", reviewed);
  });
  /** The branch with one Markdown commit past dev, nothing else: its tip. */
  const docsOnly = () => {
    git("checkout", "-q", "-B", "prd/throwaway-x", base);
    return commit({ "notes.md": "n\n" }, "docs");
  };

  it("reads clean when only a .md commit came after the approved one, and --wait asks nothing then", () => {
    const head = commit({ "notes.md": "## Status\n\nwave 1 landed\n" }, "status");
    const gh = join(root, "gh.log");
    const r = spawnSync("bash", ["loops/landing/review.sh", "throwaway-x", "--json", "--wait", "1"], {
      cwd: repo,
      encoding: "utf8",
      env: { ...env(), PR_FIXTURE: prAt(head, reviewed), GH_LOG: gh },
    });
    expect(r.status).toBe(0);
    expect(existsSync(gh)).toBe(false);
    expect(JSON.parse(r.stdout)).toMatchObject({
      state: "clean",
      headSha: head,
      carriedFrom: reviewed,
      carriedOver: "docs",
    });
  });

  // RISA-4124: land lands a Markdown-only prd/ diff without a verdict.
  it("says a Markdown-only PR needs no review and exits 0, asking nothing", () => {
    const head = docsOnly();
    const gh = join(root, "gh.log");
    const r = runGroup("bash", ["loops/landing/review.sh", "throwaway-x", "--wait", "1"], {
      cwd: repo,
      encoding: "utf8",
      env: { ...env(), PR_FIXTURE: prAt(head, reviewed), GH_LOG: gh },
    });
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toMatch(/needs no Codex review: .*ordinary docs/);
    expect(existsSync(gh)).toBe(false);
  });

  it("says it of a hotfix too, --json as not-needed (RISA-5778)", () => {
    const head = docsOnly();
    git("checkout", "-q", "-B", "hotfix/throwaway-y");
    const r = runGroup("bash", ["loops/landing/review.sh", "hotfix/throwaway-y", "--wait", "1", "--json"], {
      cwd: repo,
      encoding: "utf8",
      env: { ...env(), PR_FIXTURE: prAt(head, reviewed), GH_LOG: join(root, "gh.log") },
    });
    expect(r.status, r.stderr).toBe(0);
    expect(JSON.parse(r.stdout.trim().split("\n").at(-1) ?? "")).toMatchObject({ state: "not-needed" });
    expect(existsSync(join(root, "gh.log"))).toBe(false);
  });

  it("a hotfix's Markdown that agents act on waits for no Codex, and is left to its code review (RISA-5872)", () => {
    git("checkout", "-q", "-B", "hotfix/throwaway-y", base);
    mkdirSync(join(repo, "skills/x"), { recursive: true });
    const head = commit({ "skills/x/SKILL.md": "s\n" }, "skill");
    const r = runGroup("bash", ["loops/landing/review.sh", "hotfix/throwaway-y", "--wait", "1", "--json"], {
      cwd: repo,
      encoding: "utf8",
      env: { ...env(), PR_FIXTURE: prAt(head, reviewed), GH_LOG: join(root, "gh.log") },
    });
    expect(r.status, r.stderr).toBe(0);
    expect(JSON.parse(r.stdout.trim().split("\n").at(-1) ?? "")).toMatchObject({ state: "not-needed" });
    expect(r.stdout + r.stderr).toContain("skeptic record --kind code");
    expect(existsSync(join(root, "gh.log"))).toBe(false);
  });

  // RISA-4567: a type `codexReview` turns off has no verdict to wait for; a fix topic's
  // exit is out of credits' (the lander then lands on the code skeptic's go).
  it.each([
    [{ topic: false, fixTopic: false }, "throwaway-x", 0],
    [{ hotfix: false }, "hotfix/throwaway-y", 4],
  ])("with %j, %s --wait exits %s, asking nothing", (codexReview, what, exit) => {
    const head = commit({ "off.ts": "1" }, "work");
    const gh = join(root, "gh.log");
    const file = join(root, "machine.json");
    writeFileSync(file, JSON.stringify({ repos: [], codexReview }));
    const r = runGroup("bash", ["loops/landing/review.sh", what, "--wait", "1"], {
      cwd: repo,
      encoding: "utf8",
      env: { ...env(), PR_FIXTURE: prAt(head, reviewed), GH_LOG: gh, RISA_MACHINE_CONFIG: file },
    });
    expect(r.status, r.stderr).toBe(exit);
    expect(r.stdout).toContain("in the machine config");
    expect(existsSync(gh)).toBe(false);
  });

  // A code commit pushed from another machine: the local branch is Markdown
  // only, the PR's head isn't the local tip, so the verdict path reads the PR.
  it("takes the verdict path when the PR's head isn't the local Markdown-only tip", () => {
    docsOnly();
    const r = runGroup("bash", ["loops/landing/review.sh", "throwaway-x", "--json"], {
      cwd: repo,
      encoding: "utf8",
      env: { ...env(), PR_FIXTURE: prAt("0123456789abcdef0123456789abcdef01234567", reviewed) },
    });
    expect(r.stdout + r.stderr).not.toMatch(/needs no Codex review|not-needed/);
    expect(JSON.parse(r.stdout)).toMatchObject({ headSha: "0123456789abcdef0123456789abcdef01234567" });
  });

  it("a wait that GitHub first showed the head before the push ends once it shows the Markdown-only tip", () => {
    const head = docsOnly();
    const r = runGroup("bash", ["loops/landing/review.sh", "throwaway-x", "--wait", "1", "--json"], {
      cwd: repo,
      encoding: "utf8",
      env: {
        ...{ ...env(), GH_LOG: join(root, "gh.log"), RISA_REVIEW_POLL: "0" },
        // The stub's state changes after the wait's first ask.
        PR_FIXTURE: prAt("0123456789abcdef0123456789abcdef01234567", reviewed),
        // A review of that very tip has ended: its verdict isn't what ends the wait (RISA-5955).
        PR_FIXTURE_ASKED: prAt(head, head),
      },
    });
    expect(r.status, r.stderr).toBe(0);
    expect(JSON.parse(r.stdout.trim().split("\n").at(-1) ?? "")).toMatchObject({ state: "not-needed" });
  });

  it("a wait ends once a push during it leaves Markdown alone", async () => {
    const code = commit({ "mine.txt": "more work\n" }, "more work");
    // Read once the wait has asked Codex about the code: it holds the wait until the push below.
    const asked = join(root, "asked.fifo");
    runGroup("mkfifo", [asked]);
    const child = spawnGroup("bash", ["loops/landing/review.sh", "throwaway-x", "--wait", "1", "--json"], {
      cwd: repo,
      env: {
        ...{ ...env(), GH_LOG: join(root, "gh.log"), RISA_REVIEW_POLL: "0" },
        ...{ PR_FIXTURE: prAt(code, reviewed), PR_FIXTURE_ASKED: asked },
      },
    });
    let said = "";
    child.stdout.on("data", (/** @type {Buffer} */ d) => (said += d));
    const ended = new Promise((resolve) => child.on("close", resolve));
    await vi.waitFor(() => expect(existsSync(join(root, "gh.log"))).toBe(true), {
      timeout: scaledWait(10_000),
    });
    const head = docsOnly();
    await writeFile(asked, readFileSync(prAt(head, reviewed)));
    expect(await ended).toBe(0);
    expect(JSON.parse(said.trim().split("\n").at(-1) ?? "")).toMatchObject({ state: "not-needed" });
  });

  it("--again on a Markdown-only PR asks Codex anyway", () => {
    const head = docsOnly();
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

  it("--reply X text --resolve X sends the reply first, printing replied <id>, then resolves; a reply with no text exits 3", () => {
    const r = run("--resolve", "PRRT_b2", "--reply", "PRRT_b2", "fixed in the next commit");
    expect(r.status).toBe(0);
    expect(r.stdout).toMatch(/^replied PRRT_b2$/m);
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
  it("an acting call exits 0 whatever the verdict, still printing it, so an && chain runs every step", () => {
    const call = (...a) => ["bash", "loops/landing/review.sh", "throwaway-x", ...a].join(" ");
    const r = runGroup(
      "bash",
      ["-c", `${call("--reply", "A", "t")} && ${call("--resolve", "A")}`],
      opts("findings"),
    );
    expect(r.status).toBe(0);
    expect(mutations()).toEqual(["reply id=A body=t", "resolve id=A body="]);
    expect(r.stdout).toContain(findingsThread);

    expect(runOn("waiting", "--reply", "X", "t", "--resolve", "X").status).toBe(0);
    expect(mutations().slice(2)).toEqual(["reply id=X body=t", "resolve id=X body="]);
  });

  it("--again alone resolves first, then exits 2 (asked, no answer yet)", () => {
    const again = runOn("findings", "--resolve", "X", "--again");
    expect(again.status).toBe(2);
    expect(mutations()).toEqual(["resolve id=X body="]);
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
