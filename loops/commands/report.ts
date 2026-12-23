#!/usr/bin/env node
// `risa report` and `risa report file`: attention's reports with their ports (report-facts.ts).
//
//   risa report "<what>" [--kind fault|inefficiency] [--evidence "<text>"]
//     [--workaround "<text>"] [--risa] [--upstream] [--session <s>] [--main <m>]
//   risa report file <message id> | "<what>" …   files one in the backlog
//
// A refusal is one line and exit 1; `file` exits 3 on look-alikes.
import { AskError, ReportError, reportUsage, runReport, runReportFile } from "../attention/door.ts";
import { ConfigError } from "../config/config.ts";
import { MachineConfigError } from "../config/machine.ts";
import { MessageError, hubFailed } from "../messaging/door.ts";
import { isMain } from "../shared/is-main.mjs";
import { reportPorts as ports } from "./report-facts.ts";

async function cli(argv: string[]): Promise<number> {
  const [verb, ...rest] = argv;
  if (verb === "--help" || verb === "-h") {
    console.log(reportUsage());
    return 0;
  }
  try {
    // The bare word `file` is the filing command: a report of one word names no fault.
    const { lines, code } =
      verb === "file" ? await runReportFile(rest, { ports }) : { lines: runReport(argv, { ports }), code: 0 };
    for (const line of lines) console.log(line);
    return code;
  } catch (e) {
    const refused = [ReportError, ConfigError, MachineConfigError, AskError, MessageError];
    if (!refused.some((c) => e instanceof c) && !hubFailed(e)) throw e;
    console.error(`report: ${(e as Error).message.replace(/\n/g, "; ")}`);
    return 1;
  }
}

if (isMain(import.meta.url)) process.exitCode = await cli(process.argv.slice(2));
