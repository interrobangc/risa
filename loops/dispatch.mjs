#!/usr/bin/env node
// dispatch: the dispatcher. Its code lives in loops/dispatch/: the entry module
// (loops/dispatch/index.ts) exports its names, and loops/dispatch/main.ts holds the
// command line, the main function and the usage text `--help` prints. This door
// declares nothing: it re-exports the entry and, run as a command, runs the main function.
import { isMain } from "./shared/is-main.mjs";
import { runMain } from "./dispatch/main.ts";

export * from "./dispatch/index.ts";

if (isMain(import.meta.url)) runMain();
