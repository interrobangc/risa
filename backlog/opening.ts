// A run opened for a command, or for a caller in its own process: its hub calls run on this
// process's hub thread (hub-worker.ts, RISA-4475, RISA-4562), each with the hub's limit, on one
// connection that `close` ends (a tick's own, held already, it leaves open: tick-hub.ts). And an error of a run as the command ends on it.
import { backlogIds, planningStore } from "../loops/config/config.ts";
import { heldHub } from "../loops/store/hub-worker.ts";
import { StoreError } from "../loops/store/private-store-read.ts";
import { heldOrOwn } from "../loops/store/tick-hub.ts";
import { LookAlikeStop, lookAlikeLine } from "./inbox/inbox-edit.ts";
import { BacklogError } from "./items.ts";
import { UsageError, newRun } from "./run.ts";
import { HUB_EXIT, hubErrorLine, hubOf } from "./storage/hub-home.ts";
import type { BacklogRun, LoadedConfig, RunOpts } from "./run.ts";

export interface Opening {
  /** A new run on the one connection. */
  run: () => BacklogRun;
  close: () => void;
}

/** CONFIG's runs. The hub's URL is looked up at the first call: a project not on the hub needs none. */
export function opening(config: LoadedConfig, opts: Omit<RunOpts, "hub">): Opening {
  const held = planningStore(config.config) === null ? null : heldOrOwn(heldHub);
  return {
    run: () => {
      if (!held) return newRun(config, opts);
      let call: BacklogRun["hub"];
      const by = (env: RunOpts["env"]) => hubOf(config.config, env, undefined, held.call);
      return newRun(config, {
        ...opts,
        hub: (op, args, launch) =>
          (launch ? by({ ...opts.env, RISA_SEAT_LAUNCH: launch }) : (call ??= by(opts.env)))(op, args),
      });
    },
    close: () => held?.drop(),
  };
}

/** The error E of a run on CONFIG as the command ends on it: its lines on stderr and its exit code; null for a fault. */
export function failureOf(
  e: unknown,
  { config }: Pick<LoadedConfig, "config">,
): { lines: string[]; code: number } | null {
  const hubLine = hubErrorLine(e, config);
  if (hubLine) return { lines: [hubLine], code: HUB_EXIT };
  if (e instanceof LookAlikeStop)
    return {
      lines: [
        "backlog: this looks like what's already filed or in the inbox; nothing was added:",
        ...e.matches.map((m) => `  ${lookAlikeLine(m)}`),
        `Note the existing item (${config.tool.backlog} note ${backlogIds(config).prefix}<n> …), or rerun with --anyway.`,
      ],
      code: 3,
    };
  if (e instanceof UsageError) return { lines: [`backlog: ${e.message}`], code: 2 };
  if (e instanceof BacklogError || e instanceof StoreError)
    return { lines: [`backlog: ${e.message}`], code: 1 };
  return null;
}
