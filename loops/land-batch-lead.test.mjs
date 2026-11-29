// The batch's leader (land-batch.sh lead) over the land fixture's repo: its bare origin,
// a stubbed `gh` (PRs read merged unless $GH_OPEN names them) and a stubbed CI command
// (RISA_CI_BIN: `gate` exits $GATE_CODE, after running $GATE_RUN; every call logged
// with the main checkout's trunk at that moment). Origin's ref updates are logged by a
// post-receive hook.
import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";

import { join as joinQueue, readOutcome, writeQueue, emptyQueue } from "./land-batch.mjs";
import { commit, git, repo, root, useLandRepo } from "./land-fixture.mjs";

useLandRepo();

const STAMP = "20261129T120000Z";
const GH = `#!/usr/bin/env bash
case "$1 $2" in
  "repo view") echo o/r ;;
  "pr view") if [[ " $GH_OPEN " == *" $3 "* ]]; then echo OPEN; else echo MERGED; fi ;;
  *) echo "unexpected gh $*" >&2; exit 1 ;;
esac
`;
const CI = `import { execSync } from "node:child_process";
import { appendFileSync, writeFileSync } from "node:fs";
const [cmd, ...args] = process.argv.slice(2);
const dev = execSync("git rev-parse dev", { encoding: "utf8" }).trim();
appendFileSync(process.env.CI_LOG, JSON.stringify({ cmd, args, dev }) + "\\n");
if (cmd === "gate") {
  if (process.env.GATE_RUN) execSync(process.env.GATE_RUN, { stdio: "ignore" });
  const code = Number(process.env.GATE_CODE || 0);
  const out = args[args.indexOf("--out") + 1];
  writeFileSync(out, ["land=" + (code ? 0 : 1), "kind=" + (code ? "file" : "green"), "ranTier=unit",
    "commit=" + execSync("git rev-parse " + args[0], { encoding: "utf8" }).trim(), "run=42",
    "flakes=" + (process.env.GATE_FLAKES || 0)].join("\\n") + "\\n");
  process.exit(code);
}
`;

const dir = () => join(root, "batch");
const ciLog = () =>
  existsSync(join(root, "ci.log"))
    ? readFileSync(join(root, "ci.log"), "utf8")
        .trim()
        .split("\n")
        .map((l) => JSON.parse(l))
    : [];
const trunkPushes = () =>
  existsSync(join(root, "push.log"))
    ? readFileSync(join(root, "push.log"), "utf8")
        .split("\n")
        .filter((l) => l.endsWith(" refs/heads/dev"))
    : [];
const origin = (ref) =>
  spawnSync("git", ["-C", join(root, "origin.git"), "rev-parse", "--verify", "--quiet", ref], {
    encoding: "utf8",
  }).stdout.trim();

/** A prd/ branch off dev with one commit, pushed to origin; back on dev after. */
const member = (name, files, pr) => {
  git("checkout", "-qb", `prd/${name}`, "dev");
  const tip = commit(files, `feat(${name}): work`);
  git("push", "-q", "origin", `prd/${name}`);
  git("checkout", "-q", "dev");
  return {
    branch: `prd/${name}`,
    tip,
    msg: `feat(${name}): land prd/${name}`,
    tier: "unit",
    pr,
    pid: process.pid,
  };
};
/** The members queued in one window that has closed. */
const queue = (...members) => {
  let q = emptyQueue();
  const t = Date.now() - 60_000;
  members.forEach((m, i) => {
    q = joinQueue(q, m, t + i, 1000).queue;
  });
  expect(q.windows).toHaveLength(1);
  q.windows[0].stamp = STAMP;
  writeQueue(dir(), q);
};
/** A commit on dev's tip, off any branch: FILES changed. */
const sideCommit = (files) => {
  git("checkout", "-q", "--detach", "dev");
  const sha = commit(files, "chore(backlog): a side commit");
  git("checkout", "-q", "dev");
  return sha;
};
const lead = (extra = {}) =>
  spawnSync("bash", ["loops/land-batch.sh", "lead", STAMP], {
    cwd: repo,
    encoding: "utf8",
    env: {
      ...process.env,
      PATH: `${join(root, "bin")}:${process.env.PATH}`,
      RISA_BATCH_DIR: dir(),
      RISA_CI_BIN: join(root, "ci-stub.mjs"),
      CI_LOG: join(root, "ci.log"),
      RISA_BATCH_MERGED_WAIT: "0.3",
      RISA_BATCH_MERGED_POLL: "0.1",
      RISA_NOTICES_DIR: join(root, "notices"),
      ...extra,
    },
  });
const outcome = () => readOutcome(dir(), STAMP);
const of = (branch) => outcome().members.find((m) => m.branch === branch);
const ok = (r) => expect(r.status, r.stdout + r.stderr).toBe(0);

let base;
beforeEach(() => {
  writeFileSync(join(root, "bin", "gh"), GH);
  writeFileSync(join(root, "ci-stub.mjs"), CI);
  const hook = join(root, "origin.git", "hooks", "post-receive");
  writeFileSync(hook, `#!/usr/bin/env bash\ncat >> ${JSON.stringify(join(root, "push.log"))}\n`);
  chmodSync(hook, 0o755);
  writeFileSync(join(repo, ".git", "info", "exclude"), ".loops/\nto-test/\nbacklog/lock.mjs\n");
  // The queue's lock (land-batch.mjs's one import outside loops/).
  copyFileSync(new URL("../backlog/lock.mjs", import.meta.url), join(repo, "backlog", "lock.mjs"));
  base = git("rev-parse", "dev");
});

describe("land-batch.sh lead", () => {
  it("lands two queued members as one candidate on origin's trunk, deleting their branches", () => {
    const a = member("alpha", { "alpha.txt": "a" }, "11");
    const b = member("beta", { "beta.txt": "b" }, "12");
    queue(a, b);

    ok(lead());

    const o = outcome();
    expect(o).toMatchObject({ stamp: STAMP, run: "42", tier: "unit", merged: ["prd/alpha", "prd/beta"] });
    expect(o.pending).toBeUndefined();
    expect(of("prd/alpha")).toMatchObject({ outcome: "land" });
    expect(of("prd/beta")).toMatchObject({ outcome: "land" });
    expect(origin("refs/heads/dev")).toBe(o.sha);
    expect(git("rev-list", "--first-parent", "--parents", `${base}..${o.sha}`)).toContain(b.tip);
    expect(git("log", "-1", "--format=%b", o.sha)).toContain(`Batch ${STAMP}`);
    expect(origin("refs/heads/prd/alpha")).toBe("");
    expect(origin("refs/heads/prd/beta")).toBe("");
    expect(git("for-each-ref", "refs/heads/batch/")).toBe("");
    expect(git("rev-parse", "dev")).toBe(o.sha);
    expect(ciLog().filter((c) => c.cmd === "gate")[0].args).toEqual(
      expect.arrayContaining([`batch/${STAMP}`, "--tier", "unit", "--base", base]),
    );
  });

  it("falls back for both, naming the kind, when the gate refuses; origin's trunk stays", () => {
    queue(member("alpha", { "alpha.txt": "a" }, "11"), member("beta", { "beta.txt": "b" }, "12"));
    ok(lead({ GATE_CODE: "2" }));
    expect(origin("refs/heads/dev")).toBe(base);
    for (const b of ["prd/alpha", "prd/beta"])
      expect(of(b)).toMatchObject({ outcome: "fallback", why: "the candidate's CI read branch" });
    expect(origin("refs/heads/prd/alpha")).not.toBe("");
    expect(git("for-each-ref", "refs/heads/batch/")).toBe("");
  });

  it("falls back on a lone member without calling the gate", () => {
    queue(member("alpha", { "alpha.txt": "a" }, "11"));
    ok(lead());
    expect(of("prd/alpha")).toMatchObject({ outcome: "fallback", why: "a batch of one" });
    expect(ciLog()).toEqual([]);
  });

  it("sets aside a conflicting member, naming the one it conflicts with; the other two land", () => {
    const a = member("alpha", { "web/a.ts": "alpha" }, "11");
    const g = member("gamma", { "web/a.ts": "gamma" }, "13");
    const b = member("beta", { "beta.txt": "b" }, "12");
    queue(a, g, b);
    ok(lead());
    expect(of("prd/gamma")).toMatchObject({ outcome: "fallback", why: "conflicts with prd/alpha" });
    expect(of("prd/alpha").outcome).toBe("land");
    expect(of("prd/beta").outcome).toBe("land");
    expect(origin("refs/heads/dev")).toBe(outcome().sha);
    expect(origin("refs/heads/prd/gamma")).toBe(g.tip);
  });

  it("drops a member whose tip moved after joining; it isn't in the candidate", () => {
    const a = member("alpha", { "alpha.txt": "a" }, "11");
    const b = member("beta", { "beta.txt": "b" }, "12");
    const g = member("gamma", { "gamma.txt": "g" }, "13");
    queue(a, b, g);
    git("checkout", "-q", "prd/gamma");
    const moved = commit({ "gamma.txt": "g2" }, "feat(gamma): more");
    git("checkout", "-q", "dev");

    ok(lead());

    expect(of("prd/gamma")).toMatchObject({ outcome: "fallback" });
    expect(of("prd/gamma").why).toMatch(/its tip moved/);
    const reach = git("rev-list", outcome().sha);
    expect(reach).not.toContain(g.tip);
    expect(reach).not.toContain(moved);
    expect(of("prd/alpha").outcome).toBe("land");
  });

  it("replays the candidate onto a backlog-only commit pushed during the gate", () => {
    queue(member("alpha", { "alpha.txt": "a" }, "11"), member("beta", { "beta.txt": "b" }, "12"));
    const side = sideCommit({ "plans/backlog.md": "an item\n" });
    ok(lead({ GATE_RUN: `git push -q origin ${side}:refs/heads/dev` }));
    const o = outcome();
    expect(of("prd/alpha").outcome).toBe("land");
    expect(of("prd/beta").outcome).toBe("land");
    expect(origin("refs/heads/dev")).toBe(o.sha);
    expect(git("merge-base", "--is-ancestor", side, o.sha) === "").toBe(true);
    expect(git("show", `${o.sha}:beta.txt`)).toBe("b");
  });

  it("falls back for both when a commit changing another file is pushed during the gate", () => {
    queue(member("alpha", { "alpha.txt": "a" }, "11"), member("beta", { "beta.txt": "b" }, "12"));
    const side = sideCommit({ "web/a.ts": "other" });
    ok(lead({ GATE_RUN: `git push -q origin ${side}:refs/heads/dev` }));
    expect(of("prd/alpha")).toMatchObject({ outcome: "fallback" });
    expect(of("prd/beta").why).toMatch(/web\/a\.ts/);
    expect(origin("refs/heads/dev")).toBe(side);
  });

  it("a takeover after a leader killed past its push lands both without a second gate or push", () => {
    queue(member("alpha", { "alpha.txt": "a" }, "11"), member("beta", { "beta.txt": "b" }, "12"));
    const killed = lead({ RISA_BATCH_KILL_AT: "after-push" });
    expect(killed.signal).toBe("SIGKILL");
    const batchFile = JSON.parse(readFileSync(join(dir(), `${STAMP}.lead.json`), "utf8"));
    expect(batchFile.state).toBe("pushing");
    expect(outcome().pending).toBe(true);

    ok(lead());

    expect(of("prd/alpha").outcome).toBe("land");
    expect(of("prd/beta").outcome).toBe("land");
    expect(outcome().sha).toBe(batchFile.sha);
    expect(ciLog().filter((c) => c.cmd === "gate")).toHaveLength(1);
    expect(trunkPushes()).toHaveLength(1);
    expect(git("for-each-ref", "refs/heads/batch/")).toBe("");
  });

  it("files the flakes after dev-sync, and keeps the branch of a PR still open", () => {
    queue(member("alpha", { "alpha.txt": "a" }, "11"), member("beta", { "beta.txt": "b" }, "12"));
    ok(lead({ GATE_FLAKES: "1", GH_OPEN: "12" }));
    const o = outcome();
    const calls = ciLog();
    expect(calls.map((c) => c.cmd)).toEqual(["gate", "file"]);
    expect(calls[1].args).toEqual([`batch/${STAMP}`, "--base", base, "--run", "42"]);
    expect(calls[1].dev).toBe(o.sha);
    expect(origin("refs/heads/prd/alpha")).toBe("");
    expect(origin("refs/heads/prd/beta")).not.toBe("");
    expect(of("prd/beta").note).toMatch(/PR #12 didn't read merged in time/);
  });
});
