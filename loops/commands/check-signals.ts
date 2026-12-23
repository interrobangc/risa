// A check's signals reported (check-run.sh runs it once the check's line is in the check log): what
// the run gives is testing's to say, how a report is filed is attention's.
//
//   node loops/commands/check-signals.ts --log <file> [--start <start> --checkout <name>]
//     the signals of the run with that identity (else the log's last), each reported (source
//     `check`), judging that run even when another check's line follows it. Without --log,
//     RISA_CHECK_LOG. Exits 0 whatever happens, a failure said in one line: a signal never fails the check.
import { existsSync, readFileSync } from "node:fs";
import { isMain } from "../shared/is-main.mjs";
import { checkSignals, parseLog, signalRun } from "../testing/door.ts";

/** The signals ARGS name, each handed to REPORT; none for a log or a run that isn't there. */
export async function reportSignals(
  args: string[],
  env: Record<string, string | undefined>,
  report?: (signal: { source: string } & ReturnType<typeof checkSignals>[number]) => { outcome: string },
): Promise<void> {
  const opt = (name: string) => {
    const i = args.indexOf(name);
    return i >= 0 ? args[i + 1] : undefined;
  };
  const file = opt("--log") ?? env.RISA_CHECK_LOG;
  if (!file || !existsSync(file)) return;
  const run = signalRun(parseLog(readFileSync(file, "utf8")).runs, {
    start: opt("--start"),
    checkout: opt("--checkout"),
  });
  if (!run) return;
  const signals = checkSignals(run);
  if (!signals.length) return;
  // Loaded only for a signal: most checks give none.
  const tell = report ?? (await import("./report-facts.ts")).signalReport;
  for (const s of signals) {
    const { outcome } = tell({ source: "check", ...s });
    if (outcome === "refused" || outcome === "error")
      console.error(`check-signals: ${s.key} wasn't reported: ${outcome}, logged`);
  }
}

if (isMain(import.meta.url)) {
  try {
    await reportSignals(process.argv.slice(2), process.env);
  } catch (e) {
    console.error(`check-signals: the check's signals weren't reported: ${(e as Error).message}`);
  }
  process.exit(0);
}
