#!/usr/bin/env node
// dispatch: the dispatcher's door. Its code lives in loops/dispatch/: the entry module
// (loops/dispatch/index.ts) exports its names, and loops/dispatch/main.ts holds the
// command line, the main function and the usage text `--help` prints. This file re-exports the
// entry and, run as a command, runs the main function, both handed what only the commands can
// gather (loops/commands/dispatch-front.ts). Older releases start and import it at this path.
import { runMain } from "./commands/dispatch-front.ts";
import { isMain } from "./shared/is-main.mjs";

export * from "./dispatch/index.ts";
export { gather, tick } from "./commands/dispatch-front.ts";

if (isMain(import.meta.url)) runMain();
