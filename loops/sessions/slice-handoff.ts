#!/usr/bin/env node
// The program that writes a slice's hand-off (build/handoff-write.ts), at the path a session's hooks name it by.
//
//   node slice-handoff.ts            a headless slice's Stop hook (stdin: the event): any error exits 0, said on stderr
//   node slice-handoff.ts subagent   an orchestrator's subagent's stop (stdin: the event its context hook got, which
//                                    starts this, context.ts): an error exits 1, its reason on stderr
import { readFileSync } from "node:fs";
import { runHandoffHook, runSubagentHandoff } from "../build/handoff-write.ts";
import { isMain } from "../shared/is-main.mjs";

if (isMain(import.meta.url)) {
  const subagent = process.argv[2] === "subagent";
  try {
    (subagent ? runSubagentHandoff : runHandoffHook)(readFileSync(0, "utf8"));
  } catch (e) {
    const why = e instanceof Error ? e.message : String(e);
    console.error(subagent ? why : `slice-handoff: the hook failed: ${why}`);
    process.exit(subagent ? 1 : 0);
  }
  process.exit(0);
}
