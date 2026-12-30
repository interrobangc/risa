// What every lander test file and fixture shares (RISA-3992): the hub's records.put and
// records.list in memory, the hub handle on it, and git with a fictional baker's identity.
// All fictional: a bakery project.
import { join } from "node:path";
import { runGroup, runShort } from "../test-support/test-temp.mjs";

export type MemoryHub = ((op: string, a: any) => unknown) & { calls: number };

export const GIT_ENV = {
  GIT_AUTHOR_NAME: "Baker",
  GIT_AUTHOR_EMAIL: "baker@example.test",
  GIT_COMMITTER_NAME: "Baker",
  GIT_COMMITTER_EMAIL: "baker@example.test",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
};

/** A git command under GIT_ENV in CWD: status, stdout, stderr. */
export const git = (cwd: string, args: string[]) => {
  const r = runGroup("git", args, { cwd, encoding: "utf8", env: { ...process.env, ...GIT_ENV } });
  return { status: r.status, stdout: String(r.stdout ?? ""), stderr: String(r.stderr ?? "") };
};
export const gitOut = (cwd: string, args: string[]) => git(cwd, args).stdout.trim();
/** git, run without runGroup's shells: a quarter of its time. */
export const shortGit = (cwd: string, args: string[]) => {
  const r = runShort("git", args, { cwd, encoding: "utf8", env: { ...process.env, ...GIT_ENV }, limit: 120 });
  return { status: r.status, stdout: String(r.stdout ?? ""), stderr: String(r.stderr ?? "") };
};
/** What a git command that must work prints: one that fails is no empty answer. */
export const shortGitOut = (cwd: string, args: string[]) => {
  const r = shortGit(cwd, args);
  if (r.status !== 0) throw new Error(`git ${args.join(" ")} in ${cwd} (exit ${r.status}): ${r.stderr}`);
  return r.stdout.trim();
};

/**
 * The hub's records.put and records.list in memory, each record copied as JSON and listed by
 * key (as the hub orders them), each call counted (`calls`). BEFORE runs ahead of each put.
 */
export function memoryHub(o: { before?: (a: any) => void } = {}): MemoryHub {
  const rows = new Map<string, { kind: string; key: string; record: string }>();
  const fn = (op: string, a: any) => {
    fn.calls++;
    if (op === "records.put") {
      o.before?.(a);
      rows.set(`${a.kind}\0${a.key}`, { kind: a.kind, key: a.key, record: JSON.stringify(a.record) });
      return { written: true };
    }
    if (op === "records.list")
      return [...rows.values()]
        .filter((r) => r.kind === a.kind)
        .sort((x, y) => (x.key < y.key ? -1 : 1))
        .map((r) => ({ key: r.key, record: JSON.parse(r.record) }));
    throw new Error(`no hub op ${op}`);
  };
  fn.calls = 0;
  return fn;
}

/** The hub handle the lander's stores take: ENV, a cache under ROOT, CALL (default a memoryHub). */
export function hubAt(
  env: NodeJS.ProcessEnv,
  root: string,
  call: (op: string, a: any) => unknown = memoryHub(),
) {
  return { env, dir: join(root, "hub-cache"), log: () => {}, hub: call };
}
