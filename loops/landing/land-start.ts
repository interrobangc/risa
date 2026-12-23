#!/usr/bin/env node
// A landing's start in one process (RISA-3465): land.sh asked four Node processes for it,
// one each: the skeptic records' folder (skepticDir), the run log's
// land-start line (run-log.ts), the branch's retry signal (land-retry.ts signalRetries)
// and whether the landing queue is live (land-line.ts queueLive).
//
//   node landing/land-start.ts --main <main checkout> --branch <b> --path <p> [--log <run log>] [--resume]
//       (--log, which an older land.sh passes, is the run log; else it is the main checkout's)
//       the skeptic folder on its first line, then 1 when the queue is live (empty when
//       it isn't, or with --resume, which reads no queue), then the retry signal's lines.
//       Exit 2, nothing logged, when the skeptic folder can't be read; past that it never
//       fails: the log line and the signal are signals, and a queue it can't read isn't live.
import { join } from "node:path";
import { parseArgs } from "node:util";

import { skepticDir } from "../review/door.ts";
import { isMain } from "../shared/is-main.mjs";
import { runLogIn } from "../shared/run-log-path.ts";
import { signalRetries } from "./land-retry.ts";
import { queueLive } from "./land-line.ts";
import { appendEvent } from "./run-log.ts";

/** The start's lines, or null when the skeptic folder can't be read. */
export function landStart(
  {
    main,
    branch,
    path,
    log,
    resume,
  }: { main: string; branch: string; path: string; log: string; resume: boolean },
  env: NodeJS.ProcessEnv = process.env,
): string[] | null {
  let dir: string;
  try {
    dir = skepticDir(main, env);
  } catch {
    // fallback: land.sh names the unread folder and exits 2
    return null;
  }
  appendEvent(log, "land-start", { branch, path });
  const signal = signalRetries(branch, { env: { ...env, RISA_RUN_LOG: log } });
  let live = false;
  if (!resume) {
    try {
      live = queueLive({ env });
    } catch {
      // fallback: a queue that can't be read isn't live
    }
  }
  return [dir, live ? "1" : "", ...(signal?.lines ?? [])];
}

if (isMain(import.meta.url)) {
  const { values } = parseArgs({
    options: {
      main: { type: "string" },
      branch: { type: "string" },
      path: { type: "string" },
      log: { type: "string" },
      resume: { type: "boolean" },
    },
  });
  const lines =
    values.main && values.branch
      ? landStart({
          main: values.main,
          branch: values.branch,
          path: values.path ?? "",
          log: values.log ?? runLogIn(process.env, join(values.main, ".loops")),
          resume: values.resume ?? false,
        })
      : null;
  if (lines) process.stdout.write(lines.map((l) => `${l}\n`).join(""));
  else process.exitCode = 2;
}
