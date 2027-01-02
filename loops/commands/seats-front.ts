// `risa seats`: who sits in each project's seats (fleet's seats.ts, lead-handover), and the way to free one by hand.
//
//   node seats-front.ts [--json]       a line a seat, of every project: project, role, number, machine, since, its
//                                      last beat, and why it gives way, or that no beat came
//   node seats-front.ts retire <role> [--project <name>]
//                                      empties ROLE's seat (default: this checkout's project): what sat there is
//                                      refused from then on and closed, and any machine that can takes the seat
//
// Whose launch the caller is doesn't matter, so the user's own terminal can free any.
import { loadConfig, toolCmd } from "../config/config.ts";
import { machineName } from "../config/machine-name.ts";
import { SEAT_ROLES, retireSeat, seatsNow, targetOf } from "../fleet/door.ts";
import type { SeatRole, SeatRow } from "../fleet/door.ts";
import { isMain } from "../shared/is-main.mjs";

type Env = Record<string, string | undefined>;
type Given = { env?: Env; hub?: (op: string, args?: any) => any; out?: (line: string) => void };

/** What this command refuses, for the user. */
export class SeatsError extends Error {}

const usage = () => `usage: ${toolCmd.prd} seats [--json] | seats retire <role> [--project <name>]`;

/** What is to say of a seat beside who sits there. */
function noteOf(s: SeatRow, me: string): string {
  const notes = [
    s.machine === me ? "this machine" : "",
    s.machine && s.yieldWhy ? `yields: ${s.yieldWhy}` : "",
    s.machine && s.lapsed ? "no beat" : "",
  ].filter(Boolean);
  return notes.length ? `(${notes.join("; ")})` : "";
}

/** SEATS as lines, tabs between, for the machine ME. Pure. */
export const seatLines = (seats: readonly SeatRow[], me: string): string[] =>
  seats.map((s) =>
    [
      ...[s.project, s.role, String(s.number)],
      ...(s.machine ? [s.machine, `since ${s.takenAt}`, `beat ${s.beatAt}`] : ["nobody"]),
      noteOf(s, me),
    ]
      .join("\t")
      .trimEnd(),
  );

/** This checkout's project, as the hub names it; null: none here. */
function projectHere(env: Env): string | null {
  try {
    return targetOf(loadConfig({ env }).config, env)?.project ?? null;
  } catch {
    // fallback: outside a project there is no default name; the command asks for one
    return null;
  }
}

function list(json: boolean, { env = process.env, hub, out = console.log }: Given) {
  const r = seatsNow(null, { env, ...(hub ? { hub } : {}) });
  if ("unknown" in r) throw new SeatsError(`the seats can't be read: ${r.unknown}`);
  if (json) return out(JSON.stringify({ seats: r.seats }, null, 2));
  if (!r.seats.length)
    return out("no seat yet: each is taken by the first machine whose dispatcher can work");
  for (const line of seatLines(r.seats, machineName(env))) out(line);
}

function retire(role: string, named: string | null, { env = process.env, hub, out = console.log }: Given) {
  if (!(SEAT_ROLES as readonly string[]).includes(role))
    throw new SeatsError(`${role} is no seat: ${SEAT_ROLES.join(", ")}`);
  const asking = { env, ...(hub ? { hub } : {}) };
  const project = named ?? projectHere(env);
  if (!project) throw new SeatsError(`no project here: name one with --project; ${usage()}`);
  const all = seatsNow(project, asking);
  if ("unknown" in all) throw new SeatsError(`${role}'s seat can't be freed: ${all.unknown}`);
  const sat = all.seats.find((s) => s.role === role)?.machine ?? null;
  if (sat === null) return out(`nobody sits as ${role} of ${project}: any able machine takes it`);
  const r = retireSeat({ project, role: role as SeatRole }, asking);
  if ("unknown" in r) throw new SeatsError(`${role}'s seat can't be freed: ${r.unknown}`);
  out(
    `${role} of ${project} is free (it was on ${sat}): what sat there is closed, and any able machine takes it, ${sat} too`,
  );
}

/** The command line. Throws a SeatsError for what it refuses. */
export function main(args: readonly string[], given: Given = {}): void {
  const [verb, ...rest] = args;
  if (verb === undefined || (verb === "--json" && !rest.length)) return list(verb !== undefined, given);
  const [role, flag, name] = rest;
  const named = flag === "--project" && Boolean(name) && rest.length === 3;
  if (verb !== "retire" || !role || !(rest.length === 1 || named)) throw new SeatsError(usage());
  retire(role, named ? name : null, given);
}

if (isMain(import.meta.url)) {
  try {
    main(process.argv.slice(2));
  } catch (e) {
    if (!(e instanceof SeatsError)) throw e;
    console.error(`seats: ${e.message}`);
    process.exit(1);
  }
}
