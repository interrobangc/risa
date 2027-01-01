// What a marked row waits for, in the lines under it (RISA-6299): who offers each of its needs, and the machine it is
// kept for. Which machines offer what is the caller's to tell (run.ts Offering), asked once a run and only when a row
// shown is marked.
import { needWords, needsIn, onFlag, onlyOn } from "../loops/config/machine-needs.ts";
import type { BacklogRun } from "./run.ts";

/** The lines under ROW, in STATE: one a need, one for the machine it is kept for; none unmarked, or done. */
export function needLines(run: BacklogRun, row: { topic: string; flags: string[] }, state: string): string[] {
  const needs = needsIn(row.flags);
  const only = onlyOn(row.flags);
  if (state === "done" || (!needs.length && !only)) return [];
  const told = run.once("offering", () => run.offering?.({ config: run.config, env: run.env }) ?? null);
  const unread = (why: string) => `which machines offer it can't be told (${why})`;
  const offers = needs.map((id) => told?.offers(id) ?? { machines: [], unread: "no fleet was asked" });
  const lines = needs.map((id, i) => {
    const { machines, unread: why } = offers[i]!;
    const who = machines.length
      ? `offered by ${machines.join(", ")}`
      : why !== null
        ? unread(why)
        : "waits: no machine working on the project offers it";
    return `needs ${needWords(id)}: ${who}`;
  });
  // Each has a machine, and none has them all: nothing above says that it waits.
  const all = offers.map((o) => o.machines);
  if (
    all.length > 1 &&
    all.every((m) => m.length) &&
    offers.every((o) => o.unread === null) &&
    !all[0]!.some((m) => all.every((list) => list.includes(m)))
  )
    lines.push("waits: no one machine offers them all");
  if (only) {
    const works = told?.works(only) ?? { unread: "no fleet was asked" };
    const off = `${run.form.tool.backlog} prd set ${row.topic} flags-=${onFlag(only)} lets any machine take it`;
    const now =
      works === true
        ? ""
        : works === false
          ? `, which isn't working on the project now: ${off}`
          : `; whether it works on the project can't be told (${works.unread}): ${off}`;
    lines.push(`kept for ${only}${now}`);
  }
  return lines;
}
