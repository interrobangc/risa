// A wait's record as `risa job watch` writes it, with no runner started: for the tests that read one
// (the dispatcher, the status, a session's note) or tell its role.
import { declare } from "../commands/job-watch.ts";
import type { JobRecord } from "../jobs/door.ts";

type Declared = NonNullable<Parameters<typeof declare>[1]>;

/** The record of the wait ARGS declare (`job watch`'s words), run from MAIN, with FIELDS over it. */
export function waitRecord(
  args: string[],
  { id = "w1", main, owner = "main", ...from }: Declared & { id?: string; main: string; owner?: string },
  fields: Record<string, unknown> = {},
): JobRecord {
  const { condition, label, then, about, data } = declare(args, from);
  return {
    id,
    kind: "command",
    label,
    cmd: ["true"],
    cwd: main,
    checkout: from.checkout ?? main,
    owner,
    started: (from.now ?? new Date()).toISOString(),
    state: "running",
    runnerPid: null,
    runnerCmd: null,
    pid: null,
    rearm: true,
    then: { cmd: then },
    watch: { condition },
    about,
    data,
    ...fields,
  };
}
