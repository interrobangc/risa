// land.sh joining a batch (land.batchWindow) over the land fixture's repo: its bare
// origin, a stubbed `gh` (each branch its own PR, merged by a merge commit pushed to
// origin; a PR reads merged once origin's trunk holds its head) and the repo's ci/ci.mjs
// stubbed (`gate` lands, except a batch/ ref when $BATCH_GATE_CODE is set; every call
// logged). The polls take short values through their seams; there is no window to wait
// out (RISA-1340): two landings batch by queueing behind a batch in flight, which the
// test seeds and settles.
import { execFileSync, spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { readOutcome, readQueue, writeOutcome, writeQueue } from "./land-batch.mjs";
import { commit, config, git, repo, root, useLandRepo } from "./land-fixture.mjs";
import { BASE, scaledWait } from "./test-limits.mjs";

useLandRepo();
// Two landings of dozens of node and git starts each, a window and a leader's run.
vi.setConfig({ testTimeout: scaledWait(BASE.testTimeout * 4), hookTimeout: scaledWait(BASE.hookTimeout) });

const PRS = { "prd/alpha": 11, "prd/beta": 12, "hotfix/fix-x": 13, "prd/gamma": 14 };
const GH = `#!/usr/bin/env bash
num_of() { case $1 in ${Object.entries(PRS)
  .map(([b, n]) => `${b}) echo ${n} ;;`)
  .join(" ")} esac; }
branch_of() { case $1 in ${Object.entries(PRS)
  .map(([b, n]) => `${n}) echo ${b} ;;`)
  .join(" ")} esac; }
there() { git ls-remote origin refs/heads/dev | cut -f1; }
case "$1 $2" in
  "repo view") echo o/r ;;
  "pr list") while (($#)); do [[ $1 != --head ]] || num_of "$2"; shift; done ;;
  "pr view") if git merge-base --is-ancestor "$(git rev-parse "$(branch_of "$3")")" "$(there)"; then echo MERGED; else echo OPEN; fi ;;
  "pr merge")
    n=$3 subject=""
    while (($#)); do [[ $1 != --subject ]] || subject=$2; shift; done
    b=$(branch_of "$n") tip=$(git rev-parse "$(branch_of "$n")") base=$(there)
    tree=$(git merge-tree --write-tree "$base" "$tip") || exit 1
    c=$(git commit-tree "$tree" -p "$base" -p "$tip" -m "$subject")
    git push -q origin "$c:refs/heads/dev" && git push -q origin --delete "$b" 2>/dev/null
    echo "$b" >> "$GH_MERGE_LOG" ;;
  "api graphql")
    for a in "$@"; do [[ $a != number=* ]] || n=\${a#number=}; done
    b=$(branch_of "$n")
    printf '{"data":{"repository":{"pullRequest":{"number":%s,"url":"https://example.test/pr/%s","state":"OPEN","headRefName":"%s","headRefOid":"%s","reviews":{"nodes":[]},"reviewThreads":{"nodes":[]},"comments":{"nodes":[]},"reactions":{"nodes":[]}}}}}' "$n" "$n" "$b" "$(git rev-parse "$b")" ;;
  *) echo "unexpected gh $*" >&2; exit 1 ;;
esac
`;
const CI = `import { execSync } from "node:child_process";
import { appendFileSync, writeFileSync } from "node:fs";
const [cmd, ...args] = process.argv.slice(2);
appendFileSync(process.env.CI_LOG, JSON.stringify({ cmd, args }) + "\\n");
if (cmd === "gate") {
  const ref = args[0], batch = ref.startsWith("batch/");
  const code = batch && process.env.BATCH_GATE_CODE ? Number(process.env.BATCH_GATE_CODE) : 0;
  writeFileSync(args[args.indexOf("--out") + 1], ["land=" + (code ? 0 : 1), "kind=" + (code ? "file" : "green"),
    "ranTier=" + args[args.indexOf("--tier") + 1], "commit=" + execSync("git rev-parse " + ref, { encoding: "utf8" }).trim(),
    "run=" + (batch ? 42 : 7), "flakes=0"].join("\\n") + "\\n");
  process.exit(code);
}
`;
const PNPM = `#!/usr/bin/env bash
exit 0
`;

const dir = () => join(root, "batch");
const queueFile = () => join(dir(), "queue.json");
const gates = () =>
  existsSync(join(root, "ci.log"))
    ? readFileSync(join(root, "ci.log"), "utf8")
        .trim()
        .split("\n")
        .map((l) => JSON.parse(l))
        .filter((c) => c.cmd === "gate")
        .map((c) => c.args[0])
    : [];
const ghMerges = () =>
  existsSync(join(root, "gh-merge.log"))
    ? readFileSync(join(root, "gh-merge.log"), "utf8").trim().split("\n")
    : [];
const originDev = () => git("ls-remote", "origin", "refs/heads/dev").split("\t")[0];
const onOrigin = (sha) => {
  try {
    execFileSync("git", ["-C", repo, "merge-base", "--is-ancestor", sha, originDev()], { stdio: "pipe" });
    return true;
  } catch {
    return false;
  }
};
const toTest = (name) => {
  const d = join(repo, "to-test");
  const f = existsSync(d) ? readdirSync(d).filter((x) => x.endsWith(`-${name}.md`)) : [];
  return f.length === 1 ? readFileSync(join(d, f[0]), "utf8") : null;
};
const notices = () => {
  const d = join(root, "notices");
  return existsSync(d)
    ? readdirSync(d)
        .filter((f) => /^n\d+\.json$/.test(f))
        .map((f) => JSON.parse(readFileSync(join(d, f), "utf8")))
    : [];
};
/** A batch in flight ahead of the test's landings: taken, its leader alive (this test). */
const AHEAD = "20260302T095900Z";
const AHEAD_TIP = "c".repeat(40);
const inFlight = () =>
  writeQueue(dir(), {
    windows: [
      {
        stamp: AHEAD,
        opensAt: "2026-03-02T09:59:00Z",
        takenAt: "2026-03-02T09:59:00Z",
        members: [
          { branch: "prd/ahead", tip: AHEAD_TIP, pid: process.pid, joinedAt: "2026-03-02T09:59:00Z" },
        ],
      },
    ],
    fallen: [],
  });
/** Once N landings queued behind it, the batch in flight settles. */
const settleAhead = async (n) => {
  const until = Date.now() + scaledWait(60_000);
  while ((readQueue(dir()).windows[1]?.members.length ?? 0) < n) {
    if (Date.now() > until)
      throw new Error(`${n} landings never queued: ${JSON.stringify(readQueue(dir()))}`);
    await new Promise((r) => setTimeout(r, 100));
  }
  writeOutcome(dir(), { stamp: AHEAD, members: [{ branch: "prd/ahead", tip: AHEAD_TIP, outcome: "land" }] });
};
/** Land alpha and beta queued together behind the batch in flight. */
const landTogether = async (args, extra) => {
  inFlight();
  const landings = [land("prd/alpha", args, extra), land("prd/beta", args, extra)];
  await settleAhead(2);
  return Promise.all(landings);
};
/** The config with land.batchWindow set (its minutes only turn batching on). */
const batching = () => {
  const raw = JSON.parse(readFileSync(config, "utf8"));
  writeFileSync(config, JSON.stringify({ ...raw, land: { ...raw.land, batchWindow: 1 } }, null, 2) + "\n");
};
/** A branch off dev with one commit, pushed to origin; back on dev after. */
const member = (branch, files) => {
  git("checkout", "-qb", branch, "dev");
  const tip = commit(files, `feat: work on ${branch}`);
  git("push", "-q", "origin", branch);
  git("checkout", "-q", "dev");
  return tip;
};

/** land.sh BRANCH ARGS…, run in the background: resolves to { status, stdout, stderr }. */
const land = (branch, args = [], extra = {}) =>
  new Promise((resolve) => {
    const p = spawn(
      "bash",
      ["loops/land.sh", branch, "-m", `feat(${branch.split("/")[1]}): land ${branch}`, ...args],
      {
        cwd: repo,
        env: {
          ...process.env,
          PATH: `${join(root, "bin")}:${process.env.PATH}`,
          RISA_BATCH_DIR: dir(),
          RISA_BATCH_POLL_MS: "100",
          RISA_BATCH_MERGED_WAIT: "0.3",
          RISA_BATCH_MERGED_POLL: "0.1",
          RISA_NOTICES_DIR: join(root, "notices"),
          RISA_LEASE_ROOT: join(root, "leases"),
          RISA_LEASE_POLL: "1",
          RISA_LOAD_GATE: "off",
          CI_LOG: join(root, "ci.log"),
          GH_MERGE_LOG: join(root, "gh-merge.log"),
          ...extra,
        },
      },
    );
    let stdout = "",
      stderr = "";
    p.stdout.on("data", (d) => (stdout += d));
    p.stderr.on("data", (d) => (stderr += d));
    p.on("close", (status) => resolve({ status, stdout, stderr, out: stdout + stderr }));
  });
const reviewless = ["--no-review", "--by-user"];

let alpha, beta;
beforeEach(() => {
  writeFileSync(join(root, "bin", "gh"), GH);
  writeFileSync(join(root, "bin", "pnpm"), PNPM);
  chmodSync(join(root, "bin", "pnpm"), 0o755);
  writeFileSync(join(repo, ".git", "info", "exclude"), ".loops/\nto-test/\n");
  commit({ "ci/ci.mjs": CI }, "chore: the stubbed CI command");
  git("push", "-q", "origin", "dev");
  alpha = member("prd/alpha", { "web/alpha.ts": "a" });
  beta = member("prd/beta", { "web/beta.ts": "b" });
});

describe("land.sh in a batch", () => {
  it("two prd/ landings queued together land in one batch, each with its merge, to-test file and notice", async () => {
    batching();
    const base = originDev();
    const [a, b] = await landTogether(reviewless);
    expect(a.status, a.out).toBe(0);
    expect(b.status, b.out).toBe(0);

    const stamp = /joined batch (\S+)/.exec(a.stdout)[1];
    expect(b.stdout).toContain(`joined batch ${stamp}`);
    expect(a.stdout).toMatch(
      new RegExp(
        `Landed prd/alpha in dev in batch ${stamp} with prd/beta at components \\(run 42\\): feat\\(alpha\\)`,
      ),
    );
    expect(b.stdout).toMatch(
      new RegExp(`Landed prd/beta in dev in batch ${stamp} with prd/alpha at components`),
    );
    expect(a.stdout + b.stdout).toContain("leading batch");

    // One CI run, no GitHub merge: origin's trunk holds both members' merges.
    expect(gates()).toEqual([`batch/${stamp}`]);
    expect(ghMerges()).toEqual([]);
    const o = readOutcome(dir(), stamp);
    expect(originDev()).toBe(o.sha);
    const merges = git("rev-list", "--first-parent", "--parents", `${base}..${o.sha}`);
    expect(merges).toContain(alpha);
    expect(merges).toContain(beta);
    expect(git("log", "--format=%s", `${base}..${o.sha}`, "--first-parent")).toContain(
      "feat(alpha): land prd/alpha",
    );

    for (const name of ["alpha", "beta"]) {
      const file = toTest(name);
      expect(file, name).not.toBeNull();
      expect(file).toMatch(
        new RegExp(
          `The check that ran: CI green at components on ${o.sha.slice(0, 7)} \\(run 42\\), in batch ${stamp}`,
        ),
      );
      expect(file).toContain("## What the skeptic said");
      expect(file).toContain("`--no-review`: on the user's word (--by-user)");
    }
    expect(
      notices()
        .map((n) => n.topic)
        .sort(),
    ).toEqual(["alpha", "beta"]);
    expect(readdirSync(process.env.RISA_LANDING_DIR).filter((f) => f.endsWith(".json"))).toEqual([]);
    expect(git("rev-parse", "dev")).toBe(o.sha);
  });

  it("a failing candidate falls back for both; landing again runs today's path, never unchecked", async () => {
    batching();
    const base = originDev();
    const fail = { BATCH_GATE_CODE: "2" };
    const [a, b] = await landTogether(reviewless, fail);
    for (const r of [a, b]) {
      expect(r.status, r.out).toBe(75);
      expect(r.stdout).toContain(
        "the batch fell back (the candidate's CI read branch): nothing landed; run land again",
      );
    }
    expect(originDev()).toBe(base);
    expect(ghMerges()).toEqual([]);
    expect(readdirSync(process.env.RISA_LANDING_DIR).filter((f) => f.endsWith(".json"))).toEqual([]);

    // The fallen-back tips land alone: alpha through its own gate and merge.
    const again = await land("prd/alpha", reviewless, fail);
    expect(again.status, again.out).toBe(0);
    expect(again.stdout).not.toContain("joined batch");
    expect(again.stdout).toContain("Landed prd/alpha in dev through PR #11");
    expect(gates().at(-1)).toBe("prd/alpha");
    expect(ghMerges()).toEqual(["prd/alpha"]);
    expect(onOrigin(alpha)).toBe(true);

    // beta is now unsynced against it, with no worktree to typecheck in: refused.
    const after = await land("prd/beta", reviewless, fail);
    expect(after.status, after.out).not.toBe(0);
    expect(after.stdout).not.toContain("joined batch");
    expect(after.stderr).toContain("dev has moved since prd/beta last synced");
    expect(onOrigin(beta)).toBe(false);
    expect(ghMerges()).toEqual(["prd/alpha"]);
  });

  it("a lone landing goes at once, as a batch of one, through its own gate in the same run", async () => {
    batching();
    const r = await land("prd/alpha", reviewless);
    expect(r.status, r.out).toBe(0);
    const stamp = /joined batch (\S+)/.exec(r.stdout)[1];
    expect(r.stdout).toContain(`joined batch ${stamp} with no batch ahead: it goes now`);
    expect(r.stdout).toContain(`batch ${stamp} has no other landing: landing alone through the gate`);
    expect(r.stdout).not.toContain("nothing landed");
    expect(r.stdout).toContain("Landed prd/alpha in dev through PR #11");
    expect(gates()).toEqual(["prd/alpha"]);
    expect(ghMerges()).toEqual(["prd/alpha"]);
    expect(onOrigin(alpha)).toBe(true);
    expect(readOutcome(dir(), stamp).members).toEqual([
      expect.objectContaining({ branch: "prd/alpha", outcome: "fallback", why: "a batch of one" }),
    ]);
    expect(readdirSync(process.env.RISA_LANDING_DIR).filter((f) => f.endsWith(".json"))).toEqual([]);
  });

  it("with no land.batchWindow, a prd/ landing never writes a queue", async () => {
    const r = await land("prd/alpha", reviewless);
    expect(r.status, r.out).toBe(0);
    expect(r.stdout).toContain("through PR #11");
    expect(existsSync(dir())).toBe(false);
    expect(gates()).toEqual(["prd/alpha"]);
  });

  it("a --force landing doesn't join", async () => {
    batching();
    const r = await land("prd/alpha", ["--force", ...reviewless]);
    expect(r.status, r.out).toBe(0);
    expect(r.stdout).toContain("through PR #11");
    expect(existsSync(queueFile())).toBe(false);
  });

  it("a hotfix/ landing doesn't join", async () => {
    batching();
    member("hotfix/fix-x", { "web/fix.ts": "f" });
    const r = await land("hotfix/fix-x", ["--pr", ...reviewless]);
    expect(r.status, r.out).toBe(0);
    expect(r.stdout).toContain("through PR #13");
    expect(existsSync(queueFile())).toBe(false);
    expect(gates()).toEqual(["hotfix/fix-x"]);
  });

  it("an unsynced landing doesn't join: it lands alone with its own gate and typecheck", async () => {
    batching();
    member("prd/gamma", { "web/gamma.ts": "g" });
    mkdirSync(join(repo, ".loops"), { recursive: true });
    git("worktree", "add", "-q", join(repo, ".loops", "gamma"), "prd/gamma");
    commit({ "web/dev.ts": "d" }, "dev work");
    git("push", "-q", "origin", "dev");
    const r = await land("prd/gamma", reviewless);
    expect(r.status, r.out).toBe(0);
    expect(r.stdout).toContain("landed on an unsynced tip");
    expect(r.stdout).toContain("through PR #14");
    expect(existsSync(queueFile())).toBe(false);
    expect(gates()).toEqual(["prd/gamma"]);
  });
});
