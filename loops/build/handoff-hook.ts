#!/usr/bin/env node
// The program that writes a slice's hand-off (handoff-write.ts), which a slice's Stop hook and an
// orchestrator's context hook start by its path. A session keeps the release it started with for the first.
//
//   node handoff-hook.ts             a headless slice's Stop hook (stdin: the event): any error exits 0, said on stderr
//   node handoff-hook.ts subagent    an orchestrator's subagent's stop (stdin: the event its context hook got, which
//                                    starts this, context.ts): an error exits 1, its reason on stderr
import { readFileSync } from "node:fs";
import { runHandoffHook, runSubagentWriter } from "./handoff-write.ts";
import { isMain } from "../shared/is-main.mjs";

if (isMain(import.meta.url)) {
  const subagent = process.argv[2] === "subagent";
  try {
    const raw = readFileSync(0, "utf8");
    if (subagent) runSubagentWriter(raw, process.env, Math.round(performance.timeOrigin));
    else runHandoffHook(raw);
  } catch (e) {
    const why = e instanceof Error ? e.message : String(e);
    console.error(subagent ? why : `slice-handoff: the hook failed: ${why}`);
    process.exit(subagent ? 1 : 0);
  }
  process.exit(0);
}
