// The tag proposal's tests' project: a throwaway repo with a bare origin, its items and its dispatcher's
// state, all fictional.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gitInit } from "./git-init.mjs";
import { runGroup, testTempDir } from "./test-temp.mjs";

export const HOUR = 3_600_000;
export const T0 = 1_900_000_000_000; // a fictional "now", in ms

const readState = (file: string): Record<string, any> => {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    // fallback: no state yet
    return {};
  }
};

/** A throwaway repo on `main` tagged v0.1.0, pushed to a bare origin, its commits dated at will. */
export function repo() {
  const dir = testTempDir("tag-proposal-");
  const main = join(dir, "repo");
  gitInit(["-q", "-b", "main", main]);
  const git = (at: number, args: string[]) => {
    const date = `@${Math.floor(at / 1000)} +0000`;
    const who = { NAME: "Test", EMAIL: "test@example.com", DATE: date };
    const env = Object.fromEntries(
      Object.entries(who).flatMap(([k, v]) => [
        [`GIT_AUTHOR_${k}`, v],
        [`GIT_COMMITTER_${k}`, v],
      ]),
    );
    const r = runGroup("git", args, { cwd: main, encoding: "utf8", env: { ...process.env, ...env } });
    if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
    return r.stdout;
  };
  let made = 0;
  /** A commit of a file of its own: a merge of empty ones brings nothing. */
  const commit = (at: number, msg: string) => {
    writeFileSync(join(main, `file-${++made}`), msg);
    git(at, ["add", "-A"]);
    git(at, ["commit", "-q", "--no-verify", "-m", msg]);
  };
  commit(T0 - 10 * 24 * HOUR, "chore: start");
  git(T0, ["tag", "v0.1.0"]);
  const origin = join(dir, "origin.git");
  gitInit(["-q", "--bare", origin]);
  git(T0, ["remote", "add", "origin", origin]);
  git(T0, ["push", "-q", "--no-verify", "origin", "main", "v0.1.0"]);
  const p = {
    main,
    asks: join(dir, "asks"),
    state: join(dir, "state.json"),
    requests: join(dir, "requests"),
  };
  const g = (now = T0) => {
    const state = readState(p.state);
    return { state, records: [], facts: { now } };
  };
  return { p, g, git, commit, origin };
}

export const items = () => [
  { id: "ACME-1", type: "bug", title: "Doses list empty", status: "landed" },
  { id: "ACME-2", type: "feature", title: "Calendar export", notify: "acme-web", status: "landed" },
  { id: "ACME-3", type: "feature", title: "A new report", status: "landed" },
];
export const config = { backlog: { idPrefix: "ACME" } };

/** Two fixes and a feat, landed hours ago. */
export function landed() {
  const r = repo();
  r.commit(T0 - 5 * HOUR, "fix(doses): the list fills (ACME-1)");
  r.commit(T0 - 4 * HOUR, "fix(calendar): the export runs (ACME-2)");
  r.commit(T0 - 3 * HOUR, "feat(reports): a new report (ACME-3)");
  return r;
}

/** A pid no process holds: a child that ran and exited. */
export const deadPid = () =>
  Number(
    runGroup(process.execPath, ["-e", "process.stdout.write(String(process.pid))"], { encoding: "utf8" })
      .stdout,
  );

/** What the dispatcher hands a step, over the state FILE; a report no test asked for throws. */
export const handed = (file: string) => ({
  asker: "dispatch",
  startGraceMs: 2 * 60_000,
  done: () => [] as string[],
  update: (fn: (s: Record<string, any>) => void) => {
    const s = readState(file);
    fn(s);
    writeFileSync(file, JSON.stringify(s));
  },
  signal: (): never => {
    throw new Error("a report this test didn't expect");
  },
});
