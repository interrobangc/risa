// The report of a fault the machinery sees itself, as the dispatcher's tick hands it to a landing's step.
import type { signalReport } from "../attention/door.ts";

export type ReportSignal = (
  signal: Parameters<typeof signalReport>[0],
  opts: { env: NodeJS.ProcessEnv; cwd: string; now: number },
) => { outcome: string };
