// What the job tick is given here (RISA-4773): the command that hears of a lost job, and the jobs a
// lander still names. The dispatcher's own tick (step-children.ts jobStep) and `risa job tick` both pass them.
import { join } from "node:path";
import { TS_HOOK_ARGS } from "../shared/ts-hook-args.ts";
import { shellWord } from "../shared/rerun-words.ts";
import { namedJobs } from "./lander-store.ts";
import type { DirOpts } from "./lander-store.ts";

/** The shell line jobs runs for a job someone must hear of. */
const ON_LOST = [
  process.execPath,
  ...TS_HOOK_ARGS,
  join(import.meta.dirname, "..", "commands", "job-lost.ts"),
]
  .map(shellWord)
  .join(" ");

/** The words of `job tick` for the lander folder of AT. */
export const tickWords = (at: DirOpts): string[] => [
  "--on-lost",
  ON_LOST,
  ...namedJobs(at).flatMap((id) => ["--keep", id]),
];
