// What `risa sync` does about a landing's own worktree (landing/landing-tree.ts): run in one, and run in
// the builder's after a landing that couldn't hand back what it added. Each case is the front door
// on a throwaway repo.
// Tests ./arms-checkout.ts
import {
  chmodSync,
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { SAMPLE_CONFIG } from "../sample-project/repo.mjs";
import { forgetLocalBranches, landingsOf } from "../landing/door.ts";
import { nameWriter } from "../shared/processes.ts";
import { installTool } from "../test-support/sync-tool.ts";
import { removeTemp, runGroup, runShort, tempDir, testTempDir } from "../test-support/test-temp.mjs";
import { useCompileCache } from "../test-support/compile-cache.ts";

const compileCache = useCompileCache();

const SAMPLE = JSON.parse(readFileSync(SAMPLE_CONFIG, "utf8"));
const TRUNK = SAMPLE.branches.trunk;
const BRANCH = `${SAMPLE.branches.prefixes.prd}t`;
const LANDING = `landing/${BRANCH}`;
/** @type {string} */ let main;
/** @type {string} */ let home;
/** @type {string} */ let tree;

const git = (/** @type {string} */ dir, /** @type {string[]} */ ...a) => {
  const r = runShort("git", ["-C", dir, ...a], { encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${a.join(" ")}: ${r.stderr}`);
  return String(r.stdout).trim();
};
const commit = (/** @type {string} */ dir, /** @type {string} */ file, /** @type {string} */ text) => {
  mkdirSync(dirname(join(dir, file)), { recursive: true });
  writeFileSync(join(dir, file), text);
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", `change ${file}`);
  return git(dir, "rev-parse", "HEAD");
};
const at = (/** @type {string} */ ref) => git(main, "for-each-ref", "--format=%(objectname)", ref);
const holds = (/** @type {string} */ ref, /** @type {string} */ sha) =>
  runGroup("git", ["-C", main, "merge-base", "--is-ancestor", sha, ref]).status === 0;

function sync(/** @type {string} */ cwd, /** @type {string[]} */ ...args) {
  return syncWith({}, cwd, ...args);
}
/** A sync with MORE in its environment. */
function syncWith(
  /** @type {Record<string, string>} */ more,
  /** @type {string} */ cwd,
  /** @type {string[]} */ ...args
) {
  const kept = Object.entries(process.env).filter(([k]) => !k.startsWith("RISA_") && !k.startsWith("GIT_"));
  // No machine config, in a home of its own: the command must know no project but this one.
  const root = dirname(main);
  const own = { HOME: root, NVM_DIR: join(root, "nvm"), TMPDIR: root, CDPATH: "", RISA_LOAD_GATE: "off" };
  const git_ = { GIT_AUTHOR_NAME: "Test", GIT_AUTHOR_EMAIL: "test@example.com" };
  Object.assign(git_, { GIT_COMMITTER_NAME: "Test", GIT_COMMITTER_EMAIL: "test@example.com" });
  const env = {
    ...{ ...Object.fromEntries(kept), ...own, ...git_, ...compileCache(root) },
    ...{ RISA_MACHINE_CONFIG: "", RISA_NO_PIN: "1", RISA_INBOX_STORE: join(root, "clones") },
    ...more,
  };
  const r = runGroup(process.execPath, [join(main, "loops/commands/cli.ts"), "sync", ...args], {
    ...{ cwd, encoding: "utf8", limit: 60 },
    env: /** @type {NodeJS.ProcessEnv} */ (/** @type {unknown} */ (env)),
  });
  return { code: r.status, said: `${r.stdout}${r.stderr}` };
}
/** The landing's worktree, with a commit of its own on its branch. */
const landingAdds = (/** @type {string} */ file, /** @type {string} */ text) => {
  git(main, "worktree", "add", "-q", "-b", LANDING, tree, BRANCH);
  return commit(tree, file, text);
};

/** The trunk with the tool in it, made once: each case works on a copy. */
/** @type {string} */ let template;
beforeAll(() => {
  template = tempDir("sync-landing-template-");
  main = join(template, "repo");
  mkdirSync(main);
  git(main, "init", "-q", "-b", TRUNK);
  for (const rel of [SAMPLE.paths.checkPlanRules, SAMPLE.paths.tierData]) {
    mkdirSync(dirname(join(main, rel)), { recursive: true });
    copyFileSync(join(dirname(SAMPLE_CONFIG), rel), join(main, rel));
  }
  installTool(main);
  writeFileSync(join(main, ".gitignore"), ".loops/\n");
  commit(main, "risa.json", JSON.stringify(SAMPLE));
});
afterAll(() => removeTemp(template));

beforeEach(() => {
  main = join(realpathSync(testTempDir("sync-landing-")), "repo");
  cpSync(join(template, "repo"), main, { recursive: true });
  home = join(main, ".loops/t");
  tree = join(main, ".loops/.land-t");
  git(main, "worktree", "add", "-q", "-b", BRANCH, home);
  commit(home, "web/own.ts", "// own\n");
});

it("in the landing's worktree, the trunk is merged into its branch and the builder's stays", () => {
  const made = landingAdds("web/made.ts", "// made\n");
  const before = at(`refs/heads/${BRANCH}`);
  const trunk = commit(main, "web/dev.ts", "// dev\n");
  const r = sync(tree, "--force");
  expect(r, r.said).toMatchObject({ code: 0 });
  expect([holds(LANDING, trunk), holds(LANDING, made)]).toEqual([true, true]);
  expect(at(`refs/heads/${BRANCH}`)).toBe(before);
  expect(git(tree, "status", "--porcelain")).toBe("");
});

it("in the builder's worktree, what a landing over since added is merged in and its branch goes", () => {
  const made = landingAdds("web/made.ts", "// made\n");
  git(main, "worktree", "remove", "--force", tree);
  const own = commit(home, "web/later.ts", "// later\n");
  const r = sync(home);
  expect(r, r.said).toMatchObject({ code: 0 });
  expect([holds(BRANCH, made), holds(BRANCH, own), at(`refs/heads/${LANDING}`)]).toEqual([true, true, ""]);
});

it("a conflict with it stops the sync as the trunk's does, the landing's branch kept", () => {
  const made = landingAdds("web/own.ts", "// theirs\n");
  git(main, "worktree", "remove", "--force", tree);
  commit(home, "web/own.ts", "// ours\n");
  const r = sync(home);
  expect(r.code).toBe(1);
  expect(git(home, "diff", "--name-only", "--diff-filter=U")).toBe("web/own.ts");
  expect(at(`refs/heads/${LANDING}`)).toBe(made);
});

it("while the landing runs its branch is left alone", () => {
  const made = landingAdds("web/made.ts", "// made\n");
  mkdirSync(join(main, ".loops/.landing-trees"));
  nameWriter(join(main, `.loops/.landing-trees/t.${process.pid}`));
  const before = at(`refs/heads/${BRANCH}`);
  const r = sync(home);
  expect(r, r.said).toMatchObject({ code: 0 });
  expect(r.said).toContain(String(process.pid));
  expect([at(`refs/heads/${BRANCH}`), at(`refs/heads/${LANDING}`)]).toEqual([before, made]);
});

it("what a landing added comes in after it landed too, and the landing is the branch's before and after", () => {
  const made = landingAdds("web/made.ts", "// made\n");
  git(main, "worktree", "remove", "--force", tree);
  const own = commit(home, "web/later.ts", "// later\n");
  git(main, "merge", "-q", "--no-ff", "-m", "feat(t): landed", made);
  const merge = git(main, "rev-parse", "HEAD");
  const landed = () => landingsOf(main, BRANCH, TRUNK);
  expect(landed()).toEqual([{ sha: merge, tip: made }]);
  const r = sync(home);
  expect(r, r.said).toMatchObject({ code: 0 });
  expect([holds(BRANCH, made), holds(BRANCH, own), at(`refs/heads/${LANDING}`)]).toEqual([true, true, ""]);
  expect(landed()).toEqual([{ sha: merge, tip: made }]);
});

it("a landing that landed but still runs comes in with the trunk, and stays the branch's when its own branch goes", () => {
  const made = landingAdds("web/made.ts", "// made\n");
  mkdirSync(join(main, ".loops/.landing-trees"));
  nameWriter(join(main, `.loops/.landing-trees/t.${process.pid}`));
  commit(home, "web/later.ts", "// later\n");
  git(main, "merge", "-q", "--no-ff", "-m", "feat(t): landed", made);
  const merge = git(main, "rev-parse", "HEAD");
  const r = sync(home, "--force");
  expect(r, r.said).toMatchObject({ code: 0 });
  expect(holds(BRANCH, made)).toBe(true);
  git(main, "worktree", "remove", "--force", tree);
  git(main, "branch", "-D", LANDING);
  forgetLocalBranches(main);
  expect(landingsOf(main, BRANCH, TRUNK)).toEqual([{ sha: merge, tip: made }]);
});

it("a landing that lands while the sync judges the trunk is left to the next one, and stays the branch's", () => {
  const made = landingAdds("web/made.ts", "// made\n");
  mkdirSync(join(main, ".loops/.landing-trees"));
  nameWriter(join(main, `.loops/.landing-trees/t.${process.pid}`));
  commit(home, "web/later.ts", "// later\n");
  // The trunk has drifted already; the landing lands as the sync starts its merge.
  const drift = commit(main, "web/dev.ts", "// dev\n");
  const real = runGroup("bash", ["-c", "type -P git"], { encoding: "utf8" }).stdout.trim();
  const bin = join(dirname(main), "bin");
  mkdirSync(bin);
  writeFileSync(
    join(bin, "git"),
    `#!/bin/sh
case " $* " in *" merge --no-ff --no-commit "*)
  [ -e "${bin}/landed" ] || { touch "${bin}/landed"; ${real} -C "${main}" merge -q --no-ff -m "feat(t): landed" ${made}; } ;;
esac
exec ${real} "$@"
`,
  );
  chmodSync(join(bin, "git"), 0o755);
  const r = syncWith({ PATH: `${bin}:${process.env.PATH}` }, home, "--force");
  expect(r, r.said).toMatchObject({ code: 0 });
  expect(existsSync(join(bin, "landed"))).toBe(true);
  expect([holds(BRANCH, drift), holds(BRANCH, made)]).toEqual([true, false]);
  const again = sync(home, "--force");
  expect(again, again.said).toMatchObject({ code: 0 });
  git(main, "worktree", "remove", "--force", tree);
  git(main, "branch", "-D", LANDING);
  forgetLocalBranches(main);
  expect(landingsOf(main, BRANCH, TRUNK).map((l) => l.tip)).toEqual([made]);
});

it("an idle builder's sync beside a landing that landed keeps the landing the branch's too", () => {
  const made = landingAdds("web/made.ts", "// made\n");
  mkdirSync(join(main, ".loops/.landing-trees"));
  nameWriter(join(main, `.loops/.landing-trees/t.${process.pid}`));
  git(main, "merge", "-q", "--no-ff", "-m", "feat(t): landed", made);
  const r = sync(home);
  expect(r, r.said).toMatchObject({ code: 0 });
  git(main, "worktree", "remove", "--force", tree);
  git(main, "branch", "-D", LANDING);
  forgetLocalBranches(main);
  expect(landingsOf(main, BRANCH, TRUNK).map((l) => l.tip)).toEqual([made]);
});

it("a landing over since that added nothing brings back no commit the builder took back", () => {
  const start = at(`refs/heads/${BRANCH}`);
  git(main, "update-ref", `refs/heads/${LANDING}`, start);
  git(main, "update-ref", `refs/risa/landing-start/${BRANCH}`, start);
  git(home, "commit", "-q", "--amend", "-m", "another");
  const r = sync(home);
  expect(r, r.said).toMatchObject({ code: 0 });
  expect([holds(BRANCH, start), at(`refs/heads/${LANDING}`)]).toEqual([false, ""]);
});

it("one that added commits to it stops the sync, saying how to keep or drop both", () => {
  const start = at(`refs/heads/${BRANCH}`);
  const made = landingAdds("web/made.ts", "// made\n");
  git(main, "worktree", "remove", "--force", tree);
  git(main, "update-ref", `refs/risa/landing-start/${BRANCH}`, start);
  git(home, "commit", "-q", "--amend", "-m", "another");
  const r = sync(home);
  expect(r.code).toBe(1);
  expect(r.said).toContain(`git branch -D ${LANDING}`);
  expect([holds(BRANCH, start), at(`refs/heads/${LANDING}`)]).toEqual([false, made]);
});

it("a trunk whose commit can't be read stops the sync, nothing merged", () => {
  commit(main, "web/dev.ts", "// dev\n");
  const before = at(`refs/heads/${BRANCH}`);
  const bin = join(dirname(main), "unread");
  mkdirSync(bin);
  const real = String(runGroup("bash", ["-c", "command -v git"], { encoding: "utf8" }).stdout).trim();
  writeFileSync(
    join(bin, "git"),
    `#!/bin/bash\n[[ " $* " != *" rev-parse --verify --quiet ${TRUNK}^{commit} "* ]] || exit 128\nexec "${real}" "$@"\n`,
  );
  chmodSync(join(bin, "git"), 0o755);
  const r = syncWith({ PATH: `${bin}:${process.env.PATH}` }, home, "--force");
  expect(r.code).toBe(1);
  expect(r.said).toContain(`the commit ${TRUNK} is at can't be read`);
  expect(at(`refs/heads/${BRANCH}`)).toBe(before);
});
