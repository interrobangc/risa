#!/usr/bin/env node
// A signal from a command line (attention's signalReport, its ports from report-facts.ts):
//
//   node signal.ts <source> <key> "<what>" [--kind fault|inefficiency] [--evidence "<text>"]
//
// Always exits 0: a signal never fails its caller.
import { parseSignal, signalUsage } from "../attention/door.ts";
import { isMain } from "../shared/is-main.mjs";
import { signalReport } from "./report-facts.ts";

if (isMain(import.meta.url)) {
  try {
    const args = parseSignal(process.argv.slice(2));
    if (!args) console.error(signalUsage());
    else {
      const { outcome, lines } = signalReport(args);
      for (const line of lines) console.log(line);
      if (outcome === "refused" || outcome === "error") console.error(`signal: ${outcome}, logged`);
    }
  } catch {
    // fallback: a signal never fails its caller
  }
  process.exit(0);
}
