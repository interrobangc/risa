// A session's name for the outside (RISA-799, RISA-914): the Remote Control
// name, claude's --name and the main backlog's tab title, which session.sh, the
// one place that qualifies names, asks this module for; and the label a pushed
// question leads with (commands/ask-front.ts).
//
// The display name is `<name> (<project>)`, led by `<Abbr> <Name> · ` when the
// session has a persona (RISA-1039: `Adm Morrow · backlog (caretook)`, the rank's
// short form from the flavor pack): the main backlog shows `backlog (<project>)`
// and its given admiral.
// Only the sessions that talk to the user wear one (captain.ts's userFacing, RISA-1688, RISA-5728): the
// main backlog, inbox, a hotfix the user started or asked for as interactive (its record's by: user),
// and a researcher or an extra backlog session marked interactive, a researcher the researcher role's;
// theirs comes from the flavor module on its record name. Every other session gets none. A name
// already qualified is kept, in either order: the old one,
// `<name> (<project>) · <Rank> <Name>`, still reads back (readDisplayName). The
// record keeps the bare name the caller gave.
//
// CLI (the machine's flavor, from the machine config; one that doesn't load reads
// as the default):
//   node session-names.ts display <name> <kind> <remote> <project>
//     the display name the session's next one will wear (rotate.sh): its role and mark are its record's
//   node session-names.ts start <name> <kind> <remote> <project> [<role>] [<interactive>]
//     the display name, then the persona the session's first record keeps (a
//     blank line for none; startName): session.sh's, at a session's start, with a
//     backlog session's role (researcher or task) and its mark (`true`); a hotfix's
//     starter is read from its record
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  CAPTAIN_SESSION,
  isMainBacklog,
  keptPersona,
  machineFlavor,
  machinePersona,
  personaRole,
  wearsPersona,
} from "./captain.ts";
import type { Talker, Worn } from "./captain.ts";
import { defaultDir, readRecord } from "./record.ts";
import type { SessionRecord } from "./record.ts";
import {
  DEFAULT_FLAVOR,
  kindOfName,
  label,
  personaOfLabel,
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
 * The persona of SESSION, whose Remote Control name is its `remote`: none for one that wears none
 * (captain.ts's wearsPersona); the main backlog's given admiral (one word of letters, worn with the
 * backlog pool's rank, or the persona a qualified `remote` carries); else its role's hashed one
 * (captain.ts's machinePersona), past the names other live sessions on the machine wear (RISA-1063).
 * WORN: those names (wornNow), for a caller that labels many; read here by default.
 */
export function personaOf(
  session: Talker & { remote?: string | null },
  flavor: string = DEFAULT_FLAVOR,
  worn?: Worn,
): Persona | null {
  if (!wearsPersona(session)) return null;
  if (!isMainBacklog(session)) return machinePersona(personaRole(session), session.name, flavor, { worn });
  const { remote } = session;
  if (!remote || remote === CAPTAIN_SESSION) return null;
  const read = readDisplayName(remote, flavor);
  return read ? read.persona : sessionPersona("backlog", remote, flavor);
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
  session: Parameters<typeof startName>[0],
  flavor: string = DEFAULT_FLAVOR,
): string => startName(session, flavor).display;

/**
 * A starting session's names from one persona draw: its display name
 * (displayName) and the persona its first record keeps (captain.ts's
 * keptPersona: one stepped off its hash, else ""), so the record carries the
 * persona the outside sees from the start (RISA-1064).
 */
export function startName(
  { project, ...session }: Talker & { remote: string; project: string },
  flavor: string = DEFAULT_FLAVOR,
): { display: string; persona: string } {
  const { name, remote } = session;
  const tag = ` (${project})`;
  const keep = (p: Persona | null | undefined) => keptPersona(personaRole(session), name, p, flavor) ?? "";
  // The new order ends with the project; the old one carries it before ` · `.
  if (remote.endsWith(tag) || remote.includes(`${tag} · `))
    return { display: remote, persona: keep(readDisplayName(remote, flavor)?.persona) };
  const base = isMainBacklog(session) ? CAPTAIN_SESSION : remote;
  const p = personaOf(session, flavor);
  const lab = shortLabel(p, flavor);
  return { display: `${lab ? `${lab} · ` : ""}${base}${tag}`, persona: keep(p) };
}

/** NAME's record, or null: none, or one that can't be read, which is said. */
function recorded(name: string): SessionRecord | null {
  try {
    return readRecord(defaultDir(), name);
  } catch (e) {
    // No records folder: no record.
    if ((e as NodeJS.ErrnoException).code !== "ENOENT")
      console.error(`session-names: reading ${name}'s record: ${e instanceof Error ? e.message : String(e)}`);
    return null;
  }
}

/** The role and the mark NAME's record has. */
const recordedAs = (name: string) => {
  const record = recorded(name);
  return { role: record?.role, interactive: record?.interactive === true };
};

/**
 * session.sh's start answer (the CLI's start; sessions/session-start.ts): the display name and
 * the persona its first record keeps, a hotfix's starter read from its record (prd.sh hotfix
 * writes it before the session starts), in the machine's flavor. INTERACTIVE: the mark this start
 * gives, since the session has no record yet.
 */
export function startNamed({
  name,
  kind,
  remote,
  project,
  role,
  interactive = false,
}: {
  name: string;
  kind: string;
  remote: string;
  project: string;
  role?: string | null;
  interactive?: boolean;
}): { display: string; persona: string } {
  const by = kind === "hotfix" ? (recorded(name)?.by ?? null) : null;
  return startName({ name, kind, remote, project, by, role: role || null, interactive }, machineFlavor());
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
  const [verb, name, kind, remote, project, role = "", mark] = process.argv.slice(2);
  if ((verb !== "display" && verb !== "start") || !name || !kind || !remote || !project) {
    console.error(
      "usage: session-names.ts display <name> <kind> <remote> <project> | start <name> <kind> <remote> <project> [<role>] [<interactive>]",
    );
    process.exit(2);
  }
  // A hand-over keeps a mark that is set, and makes one with none unmarked (rotate-into.sh).
  const kept = verb === "display" ? recordedAs(name) : { role, interactive: mark === "true" };
  const named = startNamed({ name, kind, remote, project, ...kept });
  console.log(verb === "start" ? `${named.display}\n${named.persona}` : named.display);
}
