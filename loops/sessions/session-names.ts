// A session's name for the outside (RISA-799, RISA-914): the Remote Control
// name, claude's --name and the main backlog's tab title, which session.sh, the
// one place that qualifies names, asks this module for; and the label a pushed
// question leads with (commands/ask-front.ts).
//
// The display name is `<name> (<project>)`, led by `<Abbr> <Name> · ` when the
// session has a persona (RISA-1039: `Adm Morrow · backlog (caretook)`, the rank's
// short form from the flavor pack): the main backlog shows `backlog (<project>)`
// and its given admiral; a `backlog - <name>` request session gets no persona.
// Only the sessions the user talks to wear one (RISA-1688): the main backlog,
// inbox, a hotfix the user started (its record's by: user, or none) and a
// researcher (a backlog-kind session with role researcher, wearing the researcher
// role's persona; a task's role wears none); theirs comes from the flavor module on
// its record name. Orchestrator, plan, slice,
// recover and an agent-started hotfix get none. A name
// already qualified is kept, in either order: the old one,
// `<name> (<project>) · <Rank> <Name>`, still reads back (readDisplayName). The
// record keeps the bare name the caller gave.
//
// CLI (the machine's flavor, from the machine config; one that doesn't load reads
// as the default):
//   node session-names.ts display <name> <kind> <remote> <project>
//   node session-names.ts start <name> <kind> <remote> <project> [<role>]
//     the display name, then the persona the session's first record keeps (a
//     blank line for none; startName): session.sh's, at a session's start, with a
//     backlog session's role (researcher or task); a hotfix's starter is read from
//     its record
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { CAPTAIN_SESSION, keptPersona, machineFlavor, machinePersona } from "./captain.ts";
import type { Worn } from "./captain.ts";
import { defaultDir, readRecord } from "./record.ts";
import {
  DEFAULT_FLAVOR,
  describe,
  isRole,
  kindOfName,
  label,
  personaOfLabel,
  roleOfSession,
  sessionPersona,
  shortLabel,
} from "../roles/door.ts";
import type { Persona } from "../roles/door.ts";

/**
 * The two-letter machine tag v0.1.3 and v0.1.4 put before a backlog or inbox Remote Control name
 * (`NA-inbox`). Nothing adds it now; request-decision.ts's matchers still accept it so a session
 * named then is found until it rotates. Drop it once no machine runs those releases.
 */
export const MACHINE_TAG = "[A-Z]{2}-";

/**
 * The persona a display name leads with (`Adm Ross · `, session-names.ts, RISA-1039):
 * request-decision.ts's matchers skip it to the session's own name.
 */
export const PERSONA_TAG = "[A-Z][A-Za-z]*(?: [A-Z][A-Za-z]*)+ · ";

/** Whether NAME, KIND is the main backlog session (its record name and kind). */
const isMainBacklog = (name: string, kind: string) => name === CAPTAIN_SESSION && kind === "backlog";

/**
 * A display name read back, in either order (`Adm Morrow · backlog (caretook)`, or
 * the old `backlog (caretook) · Admiral Morrow`): the bare name, the project, and
 * the persona (null without one, or a label FLAVOR doesn't know); null for a name
 * that isn't qualified.
 */
export function readDisplayName(
  display: string,
  flavor: string = DEFAULT_FLAVOR,
): { name: string; project: string; persona: Persona | null } | null {
  const old = /^(.+) \(([^()]+)\) · (.+)$/.exec(display);
  if (old) return { name: old[1], project: old[2], persona: personaOfLabel(old[3], flavor) };
  const m = /^(?:(.+?) · )?(.+) \(([^()]+)\)$/.exec(display);
  if (!m) return null;
  return { name: m[2], project: m[3], persona: m[1] ? personaOfLabel(m[1], flavor) : null };
}

/**
 * Whether the session of KIND with ROLE (a backlog session's own), started by BY (a hotfix's
 * record's by), is one the user talks to, and so wears a persona (RISA-1688): agent roles' word.
 */
export const userFacing = (
  kind: string,
  by: string | null | undefined,
  role: string | null | undefined = null,
): boolean => {
  const name = roleOfSession(kind, role);
  return isRole(name) && describe(name, { when: "open", by }).attended;
};

/** The flavor role whose persona the session of KIND with ROLE wears: a researcher's is its role's. */
const personaRole = (kind: string, role: string | null | undefined) =>
  kind === "backlog" && role === "researcher" ? "researcher" : kind;

/**
 * The persona of the session NAME of KIND, whose Remote Control name is REMOTE:
 * the main backlog's given admiral (one word of letters, worn with the backlog
 * pool's rank, or the persona a qualified REMOTE carries), none for any other
 * backlog session or a session the user doesn't talk to (userFacing, on BY and
 * ROLE), else the role's hashed one (captain.ts's machinePersona): a researcher's
 * (a backlog session with role researcher) the researcher role's. WORN: the names worn on the
 * machine (wornNow), for a caller that labels many; read here by default.
 */
export function personaOf(
  {
    name,
    kind,
    remote,
    by,
    role,
  }: { name: string; kind: string; remote?: string | null; by?: string | null; role?: string | null },
  flavor: string = DEFAULT_FLAVOR,
  worn?: Worn,
): Persona | null {
  if (!userFacing(kind, by, role)) return null;
  if (role === "researcher" && kind === "backlog")
    return machinePersona("researcher", name, flavor, { worn });
  if (kind === "backlog") {
    if (!isMainBacklog(name, kind) || !remote || remote === CAPTAIN_SESSION) return null;
    const read = readDisplayName(remote, flavor);
    if (read) return read.persona;
    return sessionPersona("backlog", remote, flavor);
  }
  // The role's hashed one, stepped past names other live sessions on the machine wear (RISA-1063).
  return machinePersona(kind, name, flavor, { worn });
}

/** The session's label (`Captain Sisko`), or "". */
export const sessionLabel = (
  session: Parameters<typeof personaOf>[0],
  flavor: string = DEFAULT_FLAVOR,
  worn?: Worn,
) => label(personaOf(session, flavor, worn));

/**
 * The display name for the session NAME of KIND given the Remote Control name
 * REMOTE, in PROJECT: REMOTE itself when it is already qualified.
 */
export const displayName = (
  session: { name: string; kind: string; remote: string; project: string },
  flavor: string = DEFAULT_FLAVOR,
): string => startName(session, flavor).display;

/**
 * A starting session's names from one persona draw: its display name
 * (displayName) and the persona its first record keeps (captain.ts's
 * keptPersona: one stepped off its hash, else ""), so the record carries the
 * persona the outside sees from the start (RISA-1064).
 */
export function startName(
  {
    name,
    kind,
    remote,
    project,
    by,
    role,
  }: {
    name: string;
    kind: string;
    remote: string;
    project: string;
    by?: string | null;
    role?: string | null;
  },
  flavor: string = DEFAULT_FLAVOR,
): { display: string; persona: string } {
  const tag = ` (${project})`;
  const worn = personaRole(kind, role);
  const keep = (p: Persona | null | undefined) => keptPersona(worn, name, p, flavor) ?? "";
  // The new order ends with the project; the old one carries it before ` · `.
  if (remote.endsWith(tag) || remote.includes(`${tag} · `))
    return { display: remote, persona: keep(readDisplayName(remote, flavor)?.persona) };
  const base = isMainBacklog(name, kind) ? CAPTAIN_SESSION : remote;
  const p = personaOf({ name, kind, remote, by, role }, flavor);
  const lab = shortLabel(p, flavor);
  return { display: `${lab ? `${lab} · ` : ""}${base}${tag}`, persona: keep(p) };
}

/**
 * session.sh's start answer (the CLI's start; sessions/session-start.ts): the display name and
 * the persona its first record keeps, a hotfix's starter read from its record (prd.sh hotfix
 * writes it before the session starts), in the machine's flavor.
 */
export function startNamed({
  name,
  kind,
  remote,
  project,
  role,
}: {
  name: string;
  kind: string;
  remote: string;
  project: string;
  role?: string | null;
}): { display: string; persona: string } {
  let by: string | null = null;
  if (kind === "hotfix") {
    try {
      by = readRecord(defaultDir(), name)?.by ?? null;
    } catch (e) {
      // No records folder: read as the user's.
      if ((e as NodeJS.ErrnoException).code !== "ENOENT")
        console.error(
          `session-names: reading ${name}'s record: ${e instanceof Error ? e.message : String(e)}`,
        );
    }
  }
  return startName({ name, kind, remote, project, by, role: role || null }, machineFlavor());
}

/** Whether the session named is an orchestrator, by its name: the only one whose report is a landing's. */
export const fromOrchestrator = (session: string | null): boolean => kindOfName(session ?? "") === "prd";

const isMain = () => {
  try {
    return realpathSync(process.argv[1] ?? "") === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    // fallback: no script path to resolve: not run as the script
    return false;
  }
};

if (isMain()) {
  const [verb, name, kind, remote, project, role = ""] = process.argv.slice(2);
  if ((verb !== "display" && verb !== "start") || !name || !kind || !remote || !project) {
    console.error("usage: session-names.ts display|start <name> <kind> <remote> <project> [<role>]");
    process.exit(2);
  }
  const named = startNamed({ name, kind, remote, project, role });
  console.log(verb === "start" ? `${named.display}\n${named.persona}` : named.display);
}
