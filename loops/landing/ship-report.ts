// What a ship says: its report, the message to a project that waits on an item, and the release before it. Pure.
//
//   reportText(record, project)  pure: the report's text, finished or stopped; a
//                                finished one ends with the hooks' step= facts (stepsOf),
//                                as the command's output does
//   previousTag(tags, version)   pure: the highest v<x> tag below v<version>, or null
//   noticeText(name, version, items)   pure: the message a waiting project gets
//   lastShip(tags, finished, version)   pure: the version of the highest v<x> tag or finished
//                                record below VERSION (previousTag over both), or null
import { compareVersions } from "../shared/versions.ts";
import { PHASES, type PhaseResult, type ShipRecord } from "./ship-record.ts";

/** A step a hook leaves the user (RISA-1316): its `step=` facts end the report and the output. */
const STEP = "step=";

/** The steps in RECORD's phases, in order. */
export const stepsOf = (record: ShipRecord) =>
  record.phases.flatMap((p) => p.facts.filter((f) => f.startsWith(STEP)).map((f) => f.slice(STEP.length)));

/** The report's text; PROJECT: the project's name and the tool's command. */
export function reportText(record: ShipRecord, { name, cmd }: { name: string; cmd: string }) {
  const hookOf = (n: string) => PHASES.find((p) => p.name === n)?.hook;
  const line = (p: PhaseResult) => {
    if (p.skipped) return `- ${p.name}: skipped (no hooks.${hookOf(p.name)})`;
    const kept = p.facts.filter((f) => !f.startsWith(STEP));
    const facts = kept.length ? `: ${kept.join(", ")}` : "";
    return `- ${p.name}: ${p.ok ? "ok" : "failed"}${facts}`;
  };
  const coordinator = record.by === "coordinator";
  const starter = coordinator
    ? [`Started by the coordinator for ${record.for ?? "?"}, an urgent fix: a patch.`]
    : [];
  if (record.doneAt) {
    const skipped = record.phases.filter((p) => p.skipped).map((p) => p.name);
    return [
      `${name} ${record.version} shipped.`,
      ...starter,
      ...record.phases.map(line),
      ...(skipped.length ? [`Skipped: ${skipped.join(", ")}.`] : []),
      ...stepsOf(record),
    ].join("\n");
  }
  const failed = record.phases.find((p) => !p.ok);
  const passed = record.phases.filter((p) => p.ok);
  return [
    `${name} ${record.version}: the ship stopped at ${failed?.name ?? "?"}.`,
    ...starter,
    ...passed.map(line),
    ...(failed ? [line(failed)] : []),
    ...(failed?.tail.length ? [`${failed.name}'s last lines:`, ...failed.tail.map((l) => `  ${l}`)] : []),
    `Resume: ${cmd} ship ${record.version}${coordinator ? ` --by coordinator --for ${record.for ?? "<id>"}` : ""}`,
  ].join("\n");
}

/** The highest v<x> tag below v<VERSION> (by compareVersions), or null when there is none. */
export function previousTag(tags: string[], version: string) {
  let found: string | null = null;
  for (const tag of tags) {
    const v = /^v(\d+\.\d+\.\d+)$/.exec(tag.trim())?.[1];
    if (!v || compareVersions(v, version) >= 0) continue;
    if (!found || compareVersions(found.slice(1), v) < 0) found = `v${v}`;
  }
  return found;
}

/** The version of the highest v<x> tag or finished record below VERSION, or null; FINISHED: the finished records' versions. */
export const lastShip = (tags: string[], finished: string[], version: string) =>
  previousTag([...tags, ...finished.map((v) => `v${v}`)], version)?.slice(1) ?? null;

/**
 * The message a project waiting on ITEMS gets: "<name> v<version> carries RISA-n (<title>), …,
 * which you wait on or reported".
 */
export const noticeText = (name: string, version: string, items: { id: string; title?: string }[]) =>
  `${name} v${version} carries ${items.map((i) => (i.title ? `${i.id} (${i.title})` : i.id)).join(", ")}, which you wait on or reported`;
