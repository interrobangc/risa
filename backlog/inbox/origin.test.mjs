// The origin writer and the inbox commands (`pnpm backlog inbox add|move|edit|remove`,
// `inbox`, `ingest`'s pickup), against a throwaway main checkout, a bare origin
// and a second clone standing in for another device. The scripts are copied
// into the checkout, and the fixture project's config with them (the pickup runs
// only on the checkout its config is in); nothing here reaches the real
// repository, its origin or its asks.
import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { removeTemp, tempDir } from "../../loops/test-support/test-temp.mjs";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { FIXTURE_CONFIG } from "../../loops/test-support/config-fixture.mjs";
import { loadConfig } from "../../loops/config/config.ts";
import { useCompileCache } from "../../loops/test-support/compile-cache.ts";
import { ENTRY_POINTS, copyBacklog } from "../../loops/test-support/test-backlog-files.mjs";
import { copyLoops } from "../../loops/test-support/test-loops-files.mjs";

const HERE = new URL(".", import.meta.url).pathname;
const INBOX = "plans/inbox.md";
const BASE_INBOX = [
  "# Inbox",
  "",
  "Add anything here.",
  "",
  "## Bugs/Nits",
  "",
  "- Timeline jumps on scroll",
  "",
  "## Feature requests",
  "",
  "- Dark mode for the calendar",
  "  and the timeline",
  "- Dark mode for the settings",
  "",
  "## Questions",
  "",
].join("\n");

/**
 * The scripts into DIR: what backlog.mjs imports, landing-lib.sh (the pickup sources it) and the
 * fixture project's config, not all of loops/ (RISA-3994).
 */
const copyScripts = (dir) => {
  copyBacklog(dir);
  copyLoops(dir, { roots: ENTRY_POINTS, extra: ["landing/landing-lib.sh"] });
  cpSync(join(HERE, "../../loops/fixture-project"), join(dir, "loops/fixture-project"), { recursive: true });
};

/** The copied scripts, git-ignored: the fixtures' commits carry only their own files. */
const SCRIPTS_IGNORED = "scripts/\nloops/\nbacklog/\n";

let root, repo, other, origin;
const gitIn = (dir, ...a) =>
  execFileSync("git", ["-C", dir, ...a], { encoding: "utf8", stdio: "pipe" }).trim();
const git = (...a) => gitIn(repo, ...a);
const put = (dir, files) => {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
};
const commitIn = (dir, files, msg) => {
  put(dir, files);
  gitIn(dir, "add", "-A");
  gitIn(dir, "commit", "-qm", msg);
  return gitIn(dir, "rev-parse", "HEAD");
};
/** A commit on origin/dev from the other clone. */
const remote = (edit, msg = "chore: from elsewhere") => {
  gitIn(other, "pull", "-q", "origin", "dev");
  const sha = commitIn(other, edit(readFileSync(join(other, INBOX), "utf8")), msg);
  gitIn(other, "push", "-q", "origin", "dev");
  return sha;
};
/** The fixture project's config, as copied into the checkout. */
const repoConfig = () => join(repo, "loops/fixture-project/risa.json");
const compileCache = useCompileCache();
const cli = (args, env = {}, script = join(repo, "loops/commands/backlog-front.ts")) => {
  const r = spawnSync("node", [script, ...args], {
    cwd: repo,
    encoding: "utf8",
    env: {
      ...process.env,
      ...compileCache(root),
      BACKLOG_BY: "",
      GIT_AUTHOR_NAME: "T",
      GIT_COMMITTER_NAME: "T",
      RISA_CONFIG: repoConfig(),
      // The temp repo is the main checkout, named: never found through `git worktree list` (RISA-3665).
      RISA_MAIN: repo,
      // Else the pickup's `bash -c`, a socket on its stdin, sources ~/.bashrc, whose PATH can hide a
      // git shim (RISA-4629; runGroup's rule, loops/test-support/test-temp.mjs).
      SHLVL: "1",
      ...env,
    },
  });
  return { status: r.status, out: r.stdout.trim(), err: r.stderr.trim() };
};
const off = { BACKLOG_PICKUP: "off" };
const onOrigin = (rel = INBOX) => gitIn(origin, "show", `dev:${rel}`);
const read = () => readFileSync(join(repo, INBOX), "utf8");
/** Everything of the main checkout's that the writer must leave alone. */
const snapshot = () => ({
  head: git("rev-parse", "HEAD"),
  status: git("status", "--porcelain"),
  staged: git("diff", "--cached"),
  unstaged: git("diff"),
  inbox: read(),
  merging: existsSync(join(repo, ".git/MERGE_HEAD")),
});

/** Points the globals at AT (realpath'd): the main checkout, the other clone and their bare origin. */
const at = (dir) => {
  root = realpathSync(dir);
  repo = join(root, "repo");
  other = join(root, "other");
  origin = join(root, "origin.git");
};

// The fixture is built once and copied per case, its clones' origin pointed at the copy's:
// building it (two inits, a commit, a push and a clone) in every case was about a second each
// (RISA-3994).
let template;
beforeAll(() => {
  template = tempDir("inbox-origin-template-");
  at(template);
  execFileSync("git", ["init", "-q", "--bare", "-b", "dev", origin]);
  execFileSync("git", ["init", "-q", "-b", "dev", repo]);
  for (const [k, v] of [
    ["user.email", "t@example.com"],
    ["user.name", "T"],
    ["core.hooksPath", "/dev/null"],
    ["commit.gpgsign", "false"],
  ])
    git("config", k, v);
  git("remote", "add", "origin", origin);
  copyScripts(repo);
  // The scripts stay untracked (a project runs Risa's from an install, never its own commits),
  // so no commit, push, clone or status walks loops/ (RISA-3994).
  put(repo, { ".gitignore": SCRIPTS_IGNORED });
  commitIn(
    repo,
    { [INBOX]: BASE_INBOX, "plans/backlog.md": "# Backlog\n\n## Items\n", "a.txt": "a\n" },
    "base",
  );
  git("push", "-q", "-u", "origin", "dev");
  execFileSync("git", ["clone", "-q", "-b", "dev", origin, other]);
  for (const [k, v] of [
    ["user.email", "t@example.com"],
    ["user.name", "T"],
    ["core.hooksPath", "/dev/null"],
  ])
    gitIn(other, "config", k, v);
});
afterAll(() => removeTemp(template));

beforeEach(() => {
  at(tempDir("inbox-origin-"));
  cpSync(template, root, { recursive: true });
  gitIn(repo, "remote", "set-url", "origin", origin);
  gitIn(other, "remote", "set-url", "origin", origin);
});
afterEach(() => removeTemp(root));

describe("inbox add", () => {
  it("pushes one inbox-only commit with the trailer to origin/dev, leaving the main checkout alone", () => {
    put(repo, {
      [INBOX]: BASE_INBOX.replace("## Questions\n", "## Questions\n\n- Typed here\n"),
      "a.txt": "x\n",
    });
    git("add", "a.txt");
    const before = snapshot();
    const tip = gitIn(origin, "rev-parse", "dev");
    const r = cli(["inbox", "add", "bug", "Doses", "list", "empty", "--details", "seen by a viewer"], off);
    expect(r.status, r.err).toBe(0);
    expect(r.out).toMatch(/^added under Bugs\/Nits on origin\/dev as [0-9a-f]{7}: Doses list empty$/);
    expect(onOrigin()).toContain(
      "- Timeline jumps on scroll\n- Doses list empty\n  seen by a viewer\n\n## Feature requests",
    );
    expect(gitIn(origin, "rev-parse", "dev^")).toBe(tip);
    expect(gitIn(origin, "diff-tree", "--no-commit-id", "--name-only", "-r", "dev")).toBe(INBOX);
    const msg = gitIn(origin, "log", "-1", "--format=%B", "dev");
    expect(msg).toMatch(/^chore\(backlog\): inbox: add \(bug\) Doses list empty\n/);
    expect(msg).toMatch(/\nBacklog-Tool: inbox add$/);
    expect(snapshot()).toEqual(before);
    expect(git("rev-parse", "refs/remotes/origin/dev")).toBe(gitIn(origin, "rev-parse", "dev"));
  });

  it("with the pickup on, the line arrives in dev and an uncommitted local line stays uncommitted", () => {
    put(repo, { [INBOX]: BASE_INBOX.replace("## Questions\n", "## Questions\n\n- Typed here\n") });
    const r = cli(["inbox", "add", "question", "Who", "sees", "the", "notes?"]);
    expect(r.status, r.err).toBe(0);
    expect(r.err).toContain("dev-sync: fast-forwarded dev");
    expect(git("rev-parse", "dev")).toBe(gitIn(origin, "rev-parse", "dev"));
    expect(read()).toContain("- Who sees the notes?");
    expect(read()).toContain("- Typed here");
    expect(git("show", `dev:${INBOX}`)).not.toContain("Typed here");
    expect(git("status", "--porcelain")).toBe(`M ${INBOX}`);
  });

  it("with the pickup on, reads each ref, fetch and blob once (a git shim counts them)", () => {
    const realGit = (process.env.PATH ?? "")
      .split(":")
      .map((d) => join(d, "git"))
      .find((f) => existsSync(f));
    const bin = join(root, "shim");
    const log = join(root, "git.log");
    mkdirSync(bin);
    writeFileSync(join(bin, "git"), `#!/bin/sh\nprintf '%s\\n' "$*" >> "${log}"\nexec "${realGit}" "$@"\n`);
    chmodSync(join(bin, "git"), 0o755);
    const r = cli(["inbox", "add", "bug", "Foo"], { PATH: `${bin}:${process.env.PATH}` });
    expect(r.status, r.err).toBe(0);
    expect(r.err).toContain("dev-sync: fast-forwarded dev");
    // A read's key: its subcommand and what it names, -C and flags dropped (a flags-only read keeps them).
    const keys = readFileSync(log, "utf8")
      .trim()
      .split("\n")
      .map((l) => l.replace(/^-C \S+ /, "").split(" "))
      .filter(
        ([cmd, sub]) => ["rev-parse", "fetch", "show"].includes(cmd) || `${cmd} ${sub}` === "worktree list",
      )
      .map((a) => {
        const named = a.filter((w) => !w.startsWith("-"));
        return (named.length > 1 ? named : a).join(" ");
      });
    const repeats = keys.filter((k, i) => keys.indexOf(k) !== i);
    // Local dev, read under the writer's lock, is read again under dev-sync's: it guards the move.
    expect(repeats).toEqual(["rev-parse refs/heads/dev"]);
  });

  it("works with the main checkout mid-merge or on another branch; the pickup says why it skipped", () => {
    git("switch", "-q", "-c", "side");
    commitIn(repo, { "a.txt": "side\n" }, "side");
    git("switch", "-q", "dev");
    commitIn(repo, { "a.txt": "dev\n" }, "feat: mine");
    expect(spawnSync("git", ["-C", repo, "merge", "-q", "side"]).status).not.toBe(0);
    const before = snapshot();
    expect(before.merging).toBe(true);
    let r = cli(["inbox", "add", "bug", "Calendar", "export", "fails"]);
    expect(r.status, r.err).toBe(0);
    expect(r.err).toMatch(/pickup skipped: .*middle of a merge/);
    expect(onOrigin()).toContain("- Calendar export fails");
    expect(snapshot()).toEqual(before);

    git("merge", "--abort");
    git("switch", "-q", "side");
    r = cli(["inbox", "add", "bug", "Shared", "notes", "vanish"]);
    expect(r.status, r.err).toBe(0);
    expect(r.err).toMatch(/pickup skipped: .*isn't on dev/);
    expect(onOrigin()).toContain("- Shared notes vanish");
    expect(git("branch", "--show-current")).toBe("side");
  });

  it("pushes unpushed backlog commits first, so the pickup is a fast-forward", () => {
    expect(cli(["add", "chore", "Rename", "the", "scripts"]).status).toBe(0);
    const local = git("rev-parse", "dev");
    const r = cli(["inbox", "add", "feature", "Print", "the", "medication", "list"]);
    expect(r.status, r.err).toBe(0);
    expect(r.err).toContain("pushed 1 backlog commit(s) of dev first");
    expect(gitIn(origin, "rev-parse", "dev^")).toBe(local);
    expect(r.err).toContain("dev-sync: fast-forwarded");
    expect(git("rev-parse", "dev")).toBe(gitIn(origin, "rev-parse", "dev"));
  });

  it("never pushes a commit of the user's own: the inbox commit goes on origin's tip, the pickup merges", () => {
    const tip = gitIn(origin, "rev-parse", "dev");
    const mine = commitIn(repo, { "a.txt": "mine\n" }, "feat: my own");
    const r = cli(["inbox", "add", "feature", "Print", "the", "medication", "list"]);
    expect(r.status, r.err).toBe(0);
    expect(r.err).toContain("a commit of your own that isn't pushed");
    expect(gitIn(origin, "rev-parse", "dev^")).toBe(tip);
    expect(spawnSync("git", ["-C", origin, "merge-base", "--is-ancestor", mine, "dev"]).status).not.toBe(0);
    expect(r.err).toContain("dev-sync: merged origin/dev");
    expect(git("rev-list", "--parents", "-n", "1", "dev").split(" ")).toHaveLength(3);
    expect(git("show", `dev:${INBOX}`)).toContain("- Print the medication list");
  });

  it("stops on a look-alike, an item or an unfiled line, and pushes nothing; --anyway pushes", () => {
    expect(cli(["add", "bug", "Doses", "list", "shows", "nothing"]).status).toBe(0);
    git("push", "-q", "origin", "dev");
    const tip = gitIn(origin, "rev-parse", "dev");
    const before = snapshot();
    let r = cli(["inbox", "add", "bug", "Doses", "list", "shows", "nothing", "today"], off);
    expect(r.status).toBe(3);
    expect(r.err).toMatch(/B-1 +inbox +no topic +Doses list shows nothing/);
    r = cli(["inbox", "add", "feature", "Dark", "mode", "for", "calendar"], off);
    expect(r.status).toBe(3);
    expect(r.err).toContain("unfiled inbox line  Dark mode for the calendar");
    expect(gitIn(origin, "rev-parse", "dev")).toBe(tip);
    expect(snapshot()).toEqual(before);
    r = cli(["inbox", "add", "feature", "Dark", "mode", "for", "calendar", "--anyway"], off);
    expect(r.status, r.err).toBe(0);
    expect(onOrigin()).toContain("- Dark mode for calendar");
  });

  it("rebuilds a rejected push on the new tip, keeping both changes", () => {
    raceHook(1);
    const before = snapshot();
    const r = cli(["inbox", "add", "bug", "Lost", "connection", "banner"], off);
    expect(r.status, r.err).toBe(0);
    expect(r.err).toContain("moved; building the edit on its new tip");
    expect(onOrigin()).toContain("- Raced 1");
    expect(onOrigin()).toContain("- Lost connection banner");
    expect(snapshot()).toEqual(before);
  });

  it("after five rejections it fails, says nothing was written, and leaves the checkout alone", () => {
    raceHook(99);
    const before = snapshot();
    const r = cli(["inbox", "add", "bug", "Lost", "connection", "banner"], off);
    expect(r.status).toBe(1);
    expect(r.err).toMatch(/refused 5 pushes.*nothing was written/);
    expect(onOrigin()).toContain("- Raced 5");
    expect(onOrigin()).not.toContain("Lost connection banner");
    expect(snapshot()).toEqual(before);
    const name = loadConfig().config.name;
    expect(readdirSync(join(repo, ".git")).filter((f) => f.startsWith(`${name}-inbox-index-`))).toEqual([]);
  });
});

/** A pre-push hook that, on each of its first `n` runs, pushes a line from the other clone first. */
function raceHook(n) {
  const hooks = join(root, "hooks");
  mkdirSync(hooks);
  const hook = join(hooks, "pre-push");
  writeFileSync(
    hook,
    `#!/usr/bin/env bash
unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE
c=$(cat "${root}/count" 2>/dev/null || echo 0)
(( c < ${n} )) || exit 0
c=$((c + 1)); echo $c > "${root}/count"
git -C "${other}" pull -q origin dev
printf -- '- Raced %s\\n' "$c" >> "${other}/${INBOX}"
git -C "${other}" commit -qam "raced $c"
git -C "${other}" push -q origin dev
`,
  );
  chmodSync(hook, 0o755);
  git("config", "core.hooksPath", hooks);
}

describe("inbox move", () => {
  it("moves an unfiled bullet with its details to another heading", () => {
    const before = snapshot();
    const r = cli(["inbox", "move", "dark", "mode", "for", "the", "calendar", "bug"], off);
    expect(r.status, r.err).toBe(0);
    expect(r.out).toMatch(/^moved to Bugs\/Nits on origin\/dev as [0-9a-f]{7}: Dark mode for the calendar$/);
    expect(onOrigin()).toContain(
      "- Timeline jumps on scroll\n- Dark mode for the calendar\n  and the timeline\n\n## Feature requests\n\n- Dark mode for the settings\n",
    );
    expect(gitIn(origin, "log", "-1", "--format=%B", "dev")).toMatch(/Backlog-Tool: inbox move$/);
    expect(snapshot()).toEqual(before);
  });

  it("refuses no match and several matches, pushing nothing", () => {
    const tip = gitIn(origin, "rev-parse", "dev");
    let r = cli(["inbox", "move", "nothing", "like", "it", "bug"], off);
    expect(r.status).toBe(1);
    expect(r.err).toMatch(/no inbox line on origin\/dev has "nothing like it"; nothing was written/);
    r = cli(["inbox", "move", "dark", "mode", "bug"], off);
    expect(r.status).toBe(1);
    expect(r.err).toMatch(/in 2 inbox lines .*give more of its words/);
    expect(gitIn(origin, "rev-parse", "dev")).toBe(tip);
  });

  it("refuses a bullet filed on origin/dev with the set line", () => {
    remote((t) => ({ [INBOX]: t.replace("- Timeline jumps on scroll", "- Timeline jumps on scroll (B-7)") }));
    const r = cli(["inbox", "move", "timeline", "jumps", "feature"], off);
    expect(r.status).toBe(1);
    expect(r.err).toContain("filed as B-7: change the item instead: pnpm backlog set B-7 type=feature");
  });

  it("refuses a bullet filed only on local dev (ingest's tag, not pushed)", () => {
    expect(cli(["ingest"], off).status).toBe(0); // tags all three locally
    commitIn(repo, { "a.txt": "mine\n" }, "feat: my own"); // so nothing local is pushed
    expect(onOrigin()).not.toContain("(B-");
    const r = cli(["inbox", "move", "timeline", "jumps", "feature"], off);
    expect(r.status).toBe(1);
    expect(r.err).toContain("filed as B-1: change the item instead: pnpm backlog set B-1 type=feature");
    expect(onOrigin()).not.toContain("(B-");
  });
});

describe("inbox edit and remove", () => {
  it("edit rewords an unfiled bullet in place, keeping its details; --details replaces them", () => {
    const before = snapshot();
    let r = cli(["inbox", "edit", "for", "the", "calendar", "--to", "Dark mode for the agenda"], off);
    expect(r.status, r.err).toBe(0);
    expect(r.out).toMatch(
      /^edited on origin\/dev as [0-9a-f]{7}: "Dark mode for the calendar" is now "Dark mode for the agenda"$/,
    );
    expect(onOrigin()).toContain(
      "- Dark mode for the agenda\n  and the timeline\n- Dark mode for the settings",
    );
    expect(gitIn(origin, "log", "-1", "--format=%B", "dev")).toMatch(/Backlog-Tool: inbox edit$/);
    r = cli(["inbox", "edit", "for", "the", "agenda", "--details", "at night"], off);
    expect(r.status, r.err).toBe(0);
    expect(onOrigin()).toContain("- Dark mode for the agenda\n  at night\n- Dark mode for the settings");
    expect(snapshot()).toEqual(before);
  });

  it("remove takes an unfiled bullet and its details out", () => {
    const before = snapshot();
    const r = cli(["inbox", "remove", "for", "the", "calendar"], off);
    expect(r.status, r.err).toBe(0);
    expect(r.out).toMatch(/^removed on origin\/dev as [0-9a-f]{7}: Dark mode for the calendar$/);
    expect(onOrigin()).toContain("## Feature requests\n\n- Dark mode for the settings\n\n## Questions");
    expect(onOrigin()).not.toContain("and the timeline");
    expect(gitIn(origin, "log", "-1", "--format=%B", "dev")).toMatch(/Backlog-Tool: inbox remove$/);
    expect(snapshot()).toEqual(before);
  });

  it("both refuse a filed bullet, on origin/dev or only local, and no match or several, pushing nothing", () => {
    remote((t) => ({ [INBOX]: t.replace("- Timeline jumps on scroll", "- Timeline jumps on scroll (B-7)") }));
    const tip = gitIn(origin, "rev-parse", "dev");
    let r = cli(["inbox", "edit", "timeline", "jumps", "--to", "Timeline jumps"], off);
    expect(r.status).toBe(1);
    expect(r.err).toContain(
      '"Timeline jumps on scroll" is filed as B-7: change the item instead, in the backlog session',
    );
    r = cli(["inbox", "remove", "timeline", "jumps"], off);
    expect(r.status).toBe(1);
    expect(r.err).toContain(
      '"Timeline jumps on scroll" is filed as B-7: drop the item instead, in the backlog session',
    );
    r = cli(["inbox", "remove", "dark", "mode"], off);
    expect(r.err).toMatch(/in 2 inbox lines .*give more of its words/);
    r = cli(["inbox", "edit", "nothing", "like", "it", "--to", "x"], off);
    expect(r.err).toMatch(/no inbox line on origin\/dev has "nothing like it"; nothing was written/);
    expect(gitIn(origin, "rev-parse", "dev")).toBe(tip);

    git("pull", "-q", "origin", "dev");
    expect(cli(["ingest"], off).status).toBe(0); // tags the other two locally
    commitIn(repo, { "a.txt": "mine\n" }, "feat: my own"); // so nothing local is pushed
    r = cli(["inbox", "remove", "dark", "mode", "for", "the", "settings"], off);
    expect(r.status).toBe(1);
    expect(r.err).toMatch(/"Dark mode for the settings" is filed as B-\d+: drop the item instead/);
    expect(gitIn(origin, "rev-parse", "dev")).toBe(tip);
  });

  it("edit needs --to or --details; neither command takes no words", () => {
    expect(cli(["inbox", "edit", "timeline"], off).err).toContain("usage: inbox edit <words…> --to TEXT");
    expect(cli(["inbox", "remove"], off).err).toContain("usage: inbox remove <words…>");
    expect(cli(["inbox", "edit", "timeline", "--to", "x (B-2)"], off).err).toContain("leave out the (B-n)");
    expect(cli(["inbox", "drop", "x"], off).err).toContain(
      'unknown inbox command "drop" (add, move, edit, remove)',
    );
  });
});

describe("the pickup and the listing", () => {
  it("ingest picks up a line that was only on origin/dev first, and never waits on its own lock", () => {
    remote((t) => ({ [INBOX]: t.replace("## Questions\n", "## Questions\n\n- Pushed from the phone\n") }));
    const r = cli(["ingest"]);
    expect(r.status, r.err).toBe(0);
    expect(r.err).not.toMatch(/locked/);
    expect(r.out).toMatch(/B-\d+ +question +Pushed from the phone/);
    expect(read()).toMatch(/- Pushed from the phone \(B-\d+\)/);
  });

  it("ingest from a script in another repo (a release install) picks up into the project, not the script's repo", () => {
    // The release: its own repo with the scripts, on dev and behind its own origin,
    // so a dev-sync run on it would move it.
    const rel = join(root, "release");
    const relOrigin = join(root, "release-origin.git");
    execFileSync("git", ["init", "-q", "--bare", "-b", "dev", relOrigin]);
    execFileSync("git", ["init", "-q", "-b", "dev", rel]);
    for (const [k, v] of [
      ["user.email", "t@example.com"],
      ["user.name", "T"],
      ["core.hooksPath", "/dev/null"],
      ["commit.gpgsign", "false"],
    ])
      gitIn(rel, "config", k, v);
    copyScripts(rel);
    commitIn(rel, { [INBOX]: BASE_INBOX, ".gitignore": SCRIPTS_IGNORED }, "release");
    gitIn(rel, "remote", "add", "origin", relOrigin);
    commitIn(rel, { "b.txt": "b\n" }, "release 2");
    gitIn(rel, "push", "-q", "-u", "origin", "dev");
    gitIn(rel, "reset", "-q", "--hard", "HEAD^");
    const relHead = gitIn(rel, "rev-parse", "dev");
    rmSync(join(repo, "loops/landing/landing-lib.sh")); // the project's own copy can't be the one that runs

    remote((t) => ({ [INBOX]: t.replace("## Questions\n", "## Questions\n\n- Pushed from the phone\n") }));
    const script = join(rel, "loops/commands/backlog-front.ts");
    const r = cli(["ingest"], {}, script);
    expect(r.status, r.err).toBe(0);
    expect(r.err).not.toMatch(/pickup skipped/);
    expect(r.err).toContain("dev-sync: fast-forwarded dev");
    expect(r.out).toMatch(/B-\d+ +question +Pushed from the phone/);
    expect(gitIn(rel, "rev-parse", "dev")).toBe(relHead);
    expect(gitIn(rel, "status", "--porcelain")).toBe("");

    // A config that names another project (not in this checkout) still skips.
    remote((t) => ({ [INBOX]: t.replace("## Questions\n", "## Questions\n\n- Pushed again\n") }));
    const other = cli(["ingest"], { RISA_CONFIG: FIXTURE_CONFIG }, script);
    expect(other.status, other.err).toBe(0);
    expect(other.err).toMatch(/pickup skipped: the config .* belongs to another checkout than /);
    expect(other.out).not.toMatch(/Pushed again/);
    expect(gitIn(rel, "rev-parse", "dev")).toBe(relHead);
    expect(read()).not.toContain("Pushed again");
    // So does a RISA_MAIN naming another checkout.
    const pinned = cli(["ingest"], { RISA_MAIN: rel }, script);
    expect(pinned.err).toMatch(/pickup skipped: RISA_MAIN \(.*\) names another checkout/);
    expect(gitIn(rel, "rev-parse", "dev")).toBe(relHead);
  });

  it("ingest files what is local when the pickup can't run, and says so", () => {
    remote((t) => ({
      [INBOX]: t.replace("## Questions\n", "## Questions\n\n- Pushed from the phone\n"),
      "a.txt": "theirs\n",
    }));
    put(repo, { "a.txt": "my unsaved edit\n" });
    const r = cli(["ingest"]);
    expect(r.status, r.err).toBe(0);
    expect(r.err).toMatch(/pickup skipped: .*uncommitted changes/);
    expect(r.out).toMatch(/Timeline jumps on scroll/);
    expect(r.out).not.toMatch(/Pushed from the phone/);
    expect(readFileSync(join(repo, "a.txt"), "utf8")).toBe("my unsaved edit\n");
  });

  it("ingest with the checkout mid-merge says the pickup skipped, and refuses as before", () => {
    git("switch", "-q", "-c", "side");
    commitIn(repo, { "a.txt": "side\n" }, "side");
    git("switch", "-q", "dev");
    commitIn(repo, { "a.txt": "dev\n" }, "feat: mine");
    spawnSync("git", ["-C", repo, "merge", "-q", "side"]);
    const r = cli(["ingest"]);
    expect(r.status).toBe(1);
    expect(r.err).toMatch(/pickup skipped: .*middle of a merge/);
    expect(r.err).toMatch(/backlog: the main checkout is in the middle of a merge/);
  });

  it("inbox lists unfiled lines from origin/dev merged with the working copy", () => {
    remote((t) => ({ [INBOX]: t.replace("## Questions\n", "## Questions\n\n- Pushed from the phone\n") }));
    put(repo, {
      [INBOX]: BASE_INBOX.replace("- Timeline jumps on scroll", "- Timeline jumps on scroll\n- Typed here"),
    });
    const r = cli(["inbox"]);
    expect(r.status, r.err).toBe(0);
    expect(r.out).toMatch(/question +Pushed from the phone/);
    expect(r.out).toMatch(/bug +Typed here/);
    expect(r.out).toContain("5 not filed yet");
    expect(read()).not.toContain("Pushed from the phone"); // a listing writes nothing
  });

  it("an inbox commit picked up into dev leaves a synced branch synced (pr's drift rule)", () => {
    git("branch", "prd/x", "dev");
    expect(cli(["inbox", "add", "bug", "Drift", "check"]).status).toBe(0);
    expect(git("rev-parse", "dev")).not.toBe(git("rev-parse", "prd/x"));
    const r = spawnSync(
      "bash",
      [
        "-c",
        'source loops/landing/landing-lib.sh && node loops/landing/trunk-drift.ts drift . prd/x dev "${drift_skipped[@]}"',
      ],
      {
        cwd: repo,
        encoding: "utf8",
      },
    );
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout.trim()).toBe("");
  });
});
