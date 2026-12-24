// What commands/new.sh reads before it starts a slice, in one node start (build/start-probe.ts has the lines).
//
//   node slice-probe-front.ts <main> <topic> <n> [--allow <file>] [--fields]
//     --allow: the topics a drain lets on; --fields: the plan's text on stdin, its fields read for slice N.
import { readFileSync } from "node:fs";
import { startProbe } from "../build/door.ts";
import { drainCheck } from "../dispatch/drain-core.ts";
import { isMain } from "../shared/is-main.mjs";

if (isMain(import.meta.url)) {
  const args = process.argv.slice(2);
  const fields = args.indexOf("--fields");
  if (fields >= 0) args.splice(fields, 1);
  const at = args.indexOf("--allow");
  const allow = at >= 0 ? (args.splice(at, 2)[1] ?? null) : null;
  const [main, topic, n] = args;
  if (!main || !topic || !n || !/^\d+$/.test(n)) {
    console.error("usage: slice-probe-front.ts <main> <topic> <n> [--allow <file>] [--fields]");
    process.exit(2);
  }
  const plan = fields >= 0 ? readFileSync(0, "utf8") : null;
  // A drain reading that can't be had never refuses (drain-core.ts check's exit 0).
  const drain = (held: string, program: string) => drainCheck(held, allow, program);
  process.stdout.write(`${(await startProbe({ main, topic, n, plan, drain })).join("\n")}\n`);
}
