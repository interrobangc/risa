#!/usr/bin/env node
// The writers of a slice's hand-off (handoff-write.ts), at the path what runs them names: a headless slice's
// Stop hook, which its settings start (stdin: the event), and an orchestrator's context hook
// (sessions/context.ts), which takes runSubagentHandoff when it first needs it. A session keeps the release it
// started with for the first. Any error of the hook exits 0, said on stderr.
import { readFileSync } from "node:fs";
import { runHandoffHook } from "./handoff-write.ts";
import { isMain } from "../shared/is-main.mjs";

export { runSubagentHandoff } from "./handoff-write.ts";

if (isMain(import.meta.url)) {
  try {
    runHandoffHook(readFileSync(0, "utf8"));
  } catch (e) {
    console.error(`slice-handoff: the hook failed: ${e instanceof Error ? e.message : String(e)}`);
  }
  process.exit(0);
}
