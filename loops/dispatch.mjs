#!/usr/bin/env node
// dispatch: the dispatcher's front. Its code lives in loops/dispatch/: the entry module
// (loops/dispatch/index.ts) exports its names, and loops/dispatch/main.ts holds the
// command line, the main function and the usage text `--help` prints. This door re-exports the
// entry and, run as a command, runs the main function, each handed what only the commands can
// gather (loops/dispatch/handed.ts). An older release starts it at this path.
import { sendNotices } from "./commands/backlog-notices.ts";
import { send } from "./commands/message-send.ts";
import { signalReport } from "./commands/report-facts.ts";
import { commandLineArgs } from "./commands/route.ts";
import * as entry from "./dispatch/index.ts";
import { runMain } from "./dispatch/main.ts";
import { isMain } from "./shared/is-main.mjs";

/** @type {import("./dispatch/handed.ts").Handed} */
const handed = { send, sendNotices, signalReport, commandLineArgs: (line) => commandLineArgs(line) };

export * from "./dispatch/index.ts";

/**
 * The entry's tick, handed them.
 * @param {Parameters<typeof entry.tick>[0]} p
 * @param {Omit<Parameters<typeof entry.tick>[1], "handed">} [options]
 */
export const tick = (p, options) => entry.tick(p, { ...options, handed });

/**
 * The entry's gather, handed them.
 * @param {Parameters<typeof entry.gather>[0]} p
 * @param {NodeJS.ProcessEnv} [env]
 * @param {Omit<Parameters<typeof entry.gather>[2], "sendNotices">} [how]
 */
export const gather = (p, env = process.env, how) => entry.gather(p, env, { ...how, sendNotices });

if (isMain(import.meta.url)) runMain(handed);
