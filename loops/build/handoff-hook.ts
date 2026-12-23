#!/usr/bin/env node
// A headless slice's Stop hook, which its settings start by this path (stdin: the event): writes its hand-off
// (handoff-write.ts). A session keeps the release it started with. Any error exits 0, said on stderr.
import { readFileSync } from "node:fs";
import { runHandoffHook } from "./handoff-write.ts";
import { isMain } from "../shared/is-main.mjs";

if (isMain(import.meta.url)) {
  try {
    runHandoffHook(readFileSync(0, "utf8"));
  } catch (e) {
    console.error(`slice-handoff: the hook failed: ${e instanceof Error ? e.message : String(e)}`);
  }
  process.exit(0);
}
