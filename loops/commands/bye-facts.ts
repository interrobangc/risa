// What a session's sign-off (sessions/bye.ts) is handed of the other areas: the backlog's files and a plan
// left uncommitted or unsaved, a branch past its last landing with its row, the leases, the questions and
// notices of the session's topic.
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { asksDirOf, awaitingAsks, fromHere, listNotices, noticesDirOf } from "../attention/door.ts";
import { loadConfig } from "../config/config.ts";
import { dropStale, letGo, listLeases, whoseLease } from "../queueing/door.ts";
import type { Lease } from "../queueing/door.ts";
import { signedOff } from "../sessions/door.ts";
import type { ByeGiven } from "../sessions/door.ts";
import { thisMachine } from "../store/live-backend.ts";
import { LEASE_KINDS } from "../testing/door.ts";
import { TS_HOOK_ARGS } from "../shared/ts-hook-args.ts";

const require = createRequire(import.meta.url);
/** The backlog's door, loaded only for the roles that ask it. */
const backlog = (): typeof import("../../backlog/door.ts") => require("../../backlog/door.ts");

const git = (cwd: string, ...args: string[]) => {
  const r = spawnSync("git", ["-C", cwd, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  return r.status === 0 ? r.stdout.trimEnd() : "";
};

/**
 * The questions session NAME filed on MACHINE (fromHere: another machine's session of the same
 * name is not this one, RISA-1798) that still await an answer.
 */
export const openAsksOf = (asksDir: string, name: string, machine = thisMachine()) =>
  awaitingAsks(asksDir)
    .filter((a) => a.session === name && fromHere(a, machine))
    .map((a) => ({ id: a.id, text: a.text }));

/** Whether `backlog plans status` (R) says unsaved: exit 1 with an `unsaved:` line. */
export const saysUnsaved = (r: { status: number | null; stdout: string }) =>
  r.status === 1 && /^unsaved:/m.test(r.stdout);

export const byeGiven: ByeGiven<Lease> = {
  backlogDirty: (main) =>
    git(main, "status", "--porcelain", "--", ...backlog().backlogFiles(loadConfig().config))
      .split("\n")
      .filter(Boolean)
      .map((l: string) => l.slice(3)),
  planUnsaved: (topic, dir, main) =>
    saysUnsaved(
      spawnSync(
        process.execPath,
        [...TS_HOOK_ARGS, `${import.meta.dirname}/backlog-front.ts`, "plans", "status", topic, "--dir", dir],
        { cwd: main, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
      ),
    ),
  // The modules load on the call: only a session whose worktree is gone asks, and a throwaway repo may lack them.
  landing: async (main, topic, branch, trunk) => {
    let kind: string;
    let commits: number;
    try {
      const { tailOf } = await import("../landing/door.ts");
      ({ kind, commits } = tailOf(main, branch, trunk, topic));
    } catch {
      commits = Number(git(main, "rev-list", "--count", `${trunk}..${branch}`));
      kind = commits ? "unlanded" : "merged";
    }
    let row: "done" | "open" | "none" = "none";
    try {
      const read = backlog().readBacklog(loadConfig().config, main, { fetch: false, archived: true });
      const r = [...read.topics(), ...read.archivedTopics()].find((x) => x.topic === topic);
      if (r) row = r.flags.includes("done") || r.flags.includes("standing") ? "done" : "open";
    } catch (e) {
      console.error(`bye: reading the registry or its archive: ${(e as Error).message}`);
    }
    return { kind, commits, row };
  },
  // Another project's worktree of the same name isn't this session's; one its own process holds is, wherever.
  leases: (main, env) =>
    listLeases({ main }, { kinds: LEASE_KINDS, env }).map((l) => ({ ...l, worktree: whoseLease(l) })),
  release: (lease) => (lease.alive ? letGo(lease) : dropStale(lease.path)) ?? "gone",
  asks: (main, name, env) => openAsksOf(asksDirOf(main, env), name, thisMachine(env)),
  closeLead: signedOff,
  notices: (main, topic, name, env) =>
    listNotices(noticesDirOf(main, env))
      .filter((n) => n.topic === topic && n.session !== name)
      .map((n) => ({ id: n.id, session: n.session, text: n.text })),
};
