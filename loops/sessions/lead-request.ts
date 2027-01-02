// A lead asked for (`session request lead <area> --brief <file>`, RISA-1427): what is refused before anything is filed,
// its brief put in the area's record at once, so no crash loses it, and `session leads`, the list of the open ones.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { oneLine } from "../attention/door.ts";
import { inboxStore, loadConfig, toolCmd } from "../config/config.ts";
import { closeLead, leadNotes, leadOf, leadsProject, openLeads } from "./area-leads.ts";
import { hasHub } from "./hand-over.ts";
import { charterStands } from "./lead-charter.ts";
import { leadSession } from "./lead-name.ts";
import { recordLive } from "./liveness.ts";
import { readRecord, sessionsDirOf } from "./record.ts";
import { RequestError } from "./request-error.ts";
import { TOPIC, dayOf, research } from "./research.ts";

type Env = NodeJS.ProcessEnv;

/** Adds TEXT to the research note NOTE, a dated section of its own. Throws when it isn't in the private store. */
export const addToNote = (note: string, text: string, env: Env): void =>
  research(["append", note, text], { env, out: () => {} });

/** Why no lead of AREA can be asked for in MAIN's project, before its brief is kept; null: one can. */
function refusal(area: string, { main, env, topics }: { main: string; env: Env; topics: () => string[] }) {
  const session = leadSession(area);
  if (!hasHub(env))
    return "a lead needs the hub, which keeps it open through a crash, and none is set on this machine (RISA_HUB_URL)";
  if (!inboxStore(loadConfig({ env }).config))
    return "a lead needs the project's own private store, which keeps its charter and record, and its config names none (inbox.repo)";
  const project = leadsProject(env);
  const longest = Math.max(...Object.values(leadNotes(project, area)).map((n) => n.length));
  if (Object.values(leadNotes(project, area)).some((note) => !TOPIC.test(note)))
    return `no note can be named for ${area} of ${project} (${longest} characters; lowercase letters, digits and dashes, 64 at most): give the area a shorter name`;
  const open = leadOf(project, area, { env });
  if (open)
    return `${area} has an open lead since ${open.openedAt}: write to it (${toolCmd.prd} message ${project} --to ${session})`;
  const record = readRecord(env.RISA_SESSIONS_DIR || sessionsDirOf(main), session);
  if (record && recordLive(record))
    return `${session} is still up, closed or not opened as a lead: ask again once it has ended`;
  if (existsSync(join(main, ".loops", session)) || topics().includes(session))
    return `a topic is called ${session}, the name its session would have: name the area otherwise`;
  return null;
}

/**
 * Checks the request for a lead of AREA and puts its BRIEF in the area's record, asked for by FROM; throws, with nothing
 * filed, when it is refused or the record can't be written. TOPICS: the names of the project's topics.
 */
export function prepareLead(
  { area, brief, from }: { area: string; brief: string | null; from: string | null },
  where: { main: string; env: Env; topics: () => string[] },
): void {
  if (!brief)
    throw new RequestError(
      "a lead's request needs its brief: --brief <file>, with the user's words and the research topic it starts from, if any",
    );
  const why = refusal(area, where);
  if (why) throw new RequestError(why);
  const { record } = leadNotes(leadsProject(where.env), area);
  const text = `Brief for the lead of ${area}, asked for by ${from ?? "the user's own terminal"}:\n\n${readFileSync(brief, "utf8")}`;
  try {
    addToNote(record, text, where.env);
  } catch (e) {
    throw new RequestError(
      `a lead needs the private store, which keeps its charter and record, and ${record} couldn't be written: ${oneLine(e instanceof Error ? e.message : String(e))}; nothing was filed`,
    );
  }
}

/** Takes back the row of the lead REQUEST opened, which came to nothing; whether it had one. */
export const unopened = ({ id, name }: { id: string; name: string }, env: Env): boolean =>
  hasHub(env) && closeLead(leadsProject(env), name, { request: id, env });

/** `session leads`: the open leads of MAIN's project, a line each. */
export function listLeads({ main, env }: { main: string; env: Env }): string {
  if (!hasHub(env)) return "No open leads: there is no hub here, and a lead needs one.";
  const dir = env.RISA_SESSIONS_DIR || sessionsDirOf(main);
  const leads = openLeads(leadsProject(env), { env });
  if (!leads.length) return "No open leads.";
  return leads
    .map((lead) => {
      const { area, session, charteredAt, here } = lead;
      const record = readRecord(dir, session);
      const up = record && recordLive(record) ? "up here" : "not up here";
      const chartered = charteredAt
        ? `chartered ${dayOf(new Date(charteredAt))}${charterStands(lead, env)}`
        : "not chartered yet";
      return `${area}  ${session}, ${up}${here ? `, stays on ${here}` : ""}, ${chartered}`;
    })
    .join("\n");
}
