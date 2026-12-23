#!/usr/bin/env node
// A landing's start and its two signals (landing's land-start.ts and land-retry.ts), as land.sh
// starts them, with the report they send handed in: landing may not know it.
//
//   node commands/land-start-front.ts start --main <main checkout> --branch <b> --path <p> [--log <run log>] [--resume]
//   node commands/land-start-front.ts retries <branch> [--loops <folder>]
//   node commands/land-start-front.ts rescue <command> [--evidence "<text>"] [--loops <folder>]
//       the last two always exit 0: a signal never fails its caller.
import { parseArgs } from "node:util";
import { landStart, recordRescue, signalRetries } from "../landing/door.ts";
import { isMain } from "../shared/is-main.mjs";
import { signalReport } from "./report-facts.ts";

const USAGE = 'usage: land-start-front start … | retries <branch> | rescue <command> [--evidence "<text>"]';

function start(argv: string[]): number {
  const text = { type: "string" } as const;
  const { values } = parseArgs({
    args: argv,
    options: { main: text, branch: text, path: text, log: text, resume: { type: "boolean" } },
  });
  if (!values.main || !values.branch) return 2;
  const lines = landStart(
    {
      main: values.main,
      branch: values.branch,
      path: values.path ?? "",
      log: values.log ?? null,
      resume: values.resume ?? false,
    },
    signalReport,
  );
  if (!lines) return 2;
  process.stdout.write(lines.map((l) => `${l}\n`).join(""));
  return 0;
}

function signal(argv: string[]): void {
  const args = [...argv];
  const at = args.indexOf("--loops");
  const loops = at >= 0 ? (args.splice(at, 2)[1] ?? ".loops") : undefined;
  const [sub, name, ...rest] = args;
  const evidence = rest[0] === "--evidence" && rest.length === 2 ? (rest[1] ?? null) : null;
  const ok = name?.trim() && (rest.length === 0 || evidence !== null);
  let sent: ReturnType<typeof recordRescue> = null;
  if (name && ok && sub === "retries" && !evidence) sent = signalRetries(name, signalReport, { loops });
  else if (name && ok && sub === "rescue") sent = recordRescue(name, signalReport, { evidence, loops });
  else console.error(USAGE);
  for (const line of sent?.lines ?? []) console.log(line);
}

if (isMain(import.meta.url)) {
  const [sub, ...rest] = process.argv.slice(2);
  if (sub === "start") process.exitCode = start(rest);
  else
    try {
      signal(process.argv.slice(2));
    } catch {
      // fallback: a signal never fails its caller
    }
}
