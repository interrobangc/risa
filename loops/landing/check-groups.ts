// What an attempt of `risa check-and-land` (check-and-land.ts) starts its commands with: the process
// groups it has running, a command's log read back, and the attempt itself, as its prepare steps
// (check-prepare.ts) and its side-by-side checks (check-side.ts) take it.
import { spawn } from "node:child_process";
import { closeSync, openSync, readFileSync, writeFileSync } from "node:fs";
import { constants } from "node:os";
import type { loadConfig } from "../config/config.ts";
import { type HookResult, startHook } from "../config/hooks.ts";
import { endGroups, groupAlive, signalGroup } from "../shared/run-group.ts";
import { type CheckAnswer, failed } from "./check-answer.ts";
import type { CheckRun } from "./landing-report.ts";

type Env = NodeJS.ProcessEnv;

/** The lines of a failed step's log its report shows. */
const LOG_LINES = 30;

/** One attempt: where it runs, what it lands, and how it notes a check. */
export type Attempt = {
  /** the landing's own worktree (landing-tree.ts), where every step and check runs; and the main checkout */
  dir: string;
  main: string;
  /** the builder's worktree, which goes on meanwhile: the plan's, and where a failure is fixed */
  home: string;
  env: Env;
  /** ENV for this release's `pr`, `review` and `land`, which it tells of the landing's worktree */
  landEnv: Env;
  /** this release's own command */
  risa: string;
  /** the worktree's own, read again once a prepare step has moved its commit */
  config: ReturnType<typeof loadConfig>["config"];
  /** off the landing's branch for a project's own command, and back on it (landing-tree.ts Tree) */
  apart(): void;
  rejoin(): void;
  reset(tip: string): void;
  adopt(): void;
  /** the branch that lands, by name: git reads the landing's own, `ref` */
  branch: string;
  ref: string;
  topic: string;
  /** what `risa pr`, `review` and `land` call the branch */
  name: string;
  hotfix: boolean;
  /** the trunk's ref in the worktree */
  trunk: string;
  subject: string;
  waitMin: number;
  /** the attempt's number, and the commit it checks: the prepare steps move it */
  n: number;
  tip: string;
  runLog: string;
  groups: Groups;
  out(line: string): void;
  /** the folder of the attempt's logs, and the file NAME in it */
  logs: string;
  file(name: string): string;
  /** git in the worktree, trimmed: it throws where git fails */
  git(...args: string[]): string;
  /** the static check is left to the GitHub run (static-by.ts) */
  staticOnGithub: boolean;
  /** RUN in the run log and in the attempt's times */
  record(run: CheckRun): CheckRun;
};

/** When a check that began at AT started, and the seconds since. */
export const since = (at: number) => ({
  start: new Date(at).toISOString(),
  seconds: Math.round((Date.now() - at) / 1000),
});

/** What hears of the groups: one that started or ended, `land`'s told apart, and that an interrupt ended them all. */
export type GroupWatcher = {
  started(pid: number, land: boolean): void;
  ended(pid: number, land: boolean): void;
  stopped(): Promise<void>;
};

/** The process groups the command has running. */
export class Groups {
  readonly #graceMs: number;
  readonly #live = new Set<number>();
  #land: number | null = null;
  #stopped = false;
  #watcher: GroupWatcher | null = null;

  constructor(graceMs: number) {
    this.#graceMs = graceMs;
  }

  /** WATCHER hears of each group from now on, in the place of any before it; null: nobody. */
  watch(watcher: GroupWatcher | null): void {
    this.#watcher = watcher;
  }

  /**
   * CMD ARGS in a group of its own, its output in the file LOG (its stdout in OUT when given; no
   * LOG: passed on). ONSTART gets its pid. Its exit code, 127 when it didn't start. Once an
   * interrupt has come nothing starts, and nothing running answers.
   */
  run(
    cmd: string,
    args: string[],
    o: {
      cwd: string;
      env: Env;
      log?: string;
      out?: string;
      land?: boolean;
      /** what the command leaves running is ended before the command counts as over */
      alone?: boolean;
      onStart?: (pid: number) => void;
    },
  ): Promise<number> {
    return new Promise((resolve) => {
      if (this.#stopped) return;
      const log = o.log === undefined ? "inherit" : openSync(o.log, "a");
      const out = o.out === undefined ? log : openSync(o.out, "w");
      // Held until it is known to what watches: were this process killed before that, the child would read
      // no line and end unrun, never go on where the next landing can't see it.
      const held = 'IFS= read -r _ || exit 125; exec 0</dev/null; exec "$@"';
      const child = spawn("bash", ["-c", held, cmd, cmd, ...args], {
        cwd: o.cwd,
        env: o.env,
        detached: true,
        stdio: ["pipe", out, log],
      });
      for (const fd of new Set([log, out])) if (typeof fd === "number") closeSync(fd);
      const pid = child.pid;
      if (pid) {
        if (o.land) this.#land = pid;
        else this.#live.add(pid);
        try {
          this.#watcher?.started(pid, o.land === true);
          o.onStart?.(pid);
        } catch (e) {
          child.stdin?.destroy();
          throw e;
        }
      }
      child.stdin?.on("error", () => {}); // it ended before its line came: its exit says so
      child.stdin?.end("\n");
      const ended = (code: number) => {
        if (pid && o.land) this.#land = null;
        else if (pid) this.#live.delete(pid);
        if (pid) this.#watcher?.ended(pid, o.land === true);
        if (!this.#stopped || o.land) resolve(code);
      };
      child.on("error", () => ended(127));
      child.on("exit", (code: number | null, signal: NodeJS.Signals | null) => {
        const own = code ?? 128 + (signal ? constants.signals[signal] : 0);
        if (o.alone && pid && groupAlive(pid)) void this.end([pid]).then(() => ended(own));
        else ended(own);
      });
    });
  }

  /** What START gives, the group it names through its callback ended with the others. */
  follow<T>(start: (onStart: (pid: number) => void) => Promise<T>): Promise<T> {
    return new Promise((resolve, reject) => {
      if (this.#stopped) return;
      let own = 0;
      const onStart = (pid: number) => {
        own = pid;
        this.#live.add(pid);
        this.#watcher?.started(pid, false);
      };
      start(onStart).then((value) => {
        this.#live.delete(own);
        if (own) this.#watcher?.ended(own, false);
        if (!this.#stopped) resolve(value);
      }, reject);
    });
  }

  /** Ends the groups PIDS, after the grace for good. */
  end(pids: number[]): Promise<void> {
    return endGroups(pids, this.#graceMs);
  }

  /** On SIGNAL: passed to a running `land`, which ends as it does; else every group ended, what watches them told, then EXIT. */
  async interrupt(signal: NodeJS.Signals, exit: (code: number) => void): Promise<void> {
    if (this.#land !== null) return signalGroup(this.#land, signal);
    if (this.#stopped) return;
    this.#stopped = true;
    await this.end([...this.#live]);
    await this.#watcher?.stopped();
    exit(128 + constants.signals[signal]);
  }
}

/** FILE's last LOG_LINES lines, "" when it isn't there. */
export function tail(file: string): string {
  try {
    return readFileSync(file, "utf8").trimEnd().split("\n").slice(-LOG_LINES).join("\n");
  } catch {
    // fallback: a child that never started wrote no log
    return "";
  }
}

/** FILE's error line, else its last one: a crashed Node ends on its version. */
export function lastWord(file: string): string {
  const lines = tail(file).split("\n");
  return lines.findLast((l) => /^\w*Error\b.*: /.test(l)) ?? lines.at(-1) ?? "";
}

/** How long a landing's checks may take by default: with the steps before them, they end within the hour a prompt cache lives (RISA-4720). */
export const WAIT_MIN = 45;

/**
 * The project's hook NAME on the worktree DIR, one of GROUPS while it runs, its words in the file LOG:
 * "" when it passed, else why it didn't. What it left running is ended first: it could write or commit after it.
 */
export async function hookFault(
  groups: Groups,
  name: string,
  o: {
    dir: string;
    trunk: string;
    env: Env;
    waitMin: number;
    log: string;
    onStart?: (pid: number) => void;
  },
): Promise<string> {
  let group = 0;
  const r: HookResult = await groups.follow((started) =>
    startHook(name, [o.dir, o.trunk], {
      env: o.env,
      limitMs: o.waitMin * 60_000,
      from: o.dir,
      onStart: (pid) => {
        group = pid;
        started(pid);
        o.onStart?.(pid);
      },
    }),
  );
  if (group && groupAlive(group)) await groups.end([group]);
  writeFileSync(o.log, `${[r.out, r.err].filter(Boolean).join("\n")}\n`);
  if (r.ok) return "";
  return r.timedOut ? `still running after ${o.waitMin} min, so it was ended` : `exit ${r.status}`;
}

/** The project's hook NAME on A's worktree: null when it passed, else its result, its words in the log. */
export async function runHook(
  a: Attempt,
  name: string,
  onStart?: (pid: number) => void,
): Promise<CheckAnswer | null> {
  const log = a.file(`${name}.log`);
  const { dir, env, waitMin } = a;
  const why = await hookFault(a.groups, name, {
    ...{ dir, env, waitMin, log, onStart },
    trunk: a.config.branches.trunk,
  });
  return why ? failed(`hooks.${name}: ${why}: the end of ${log}\n${tail(log)}`) : null;
}
