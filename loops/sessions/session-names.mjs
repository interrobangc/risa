// A session's name for the outside (RISA-799, RISA-914): the Remote Control
// name, claude's --name and the main backlog's tab title, which session.sh, the
// one place that qualifies names, asks this module for; and the label a pushed
// question leads with (asks/ask.ts).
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
//   node session-names.mjs display <name> <kind> <remote> <project>
//   node session-names.mjs start <name> <kind> <remote> <project> [<role>]
//     the display name, then the persona the session's first record keeps (a
//     blank line for none; startName): session.sh's, at a session's start, with a
//     backlog session's role (researcher or task); a hotfix's starter is read from
//     its record
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { CAPTAIN_SESSION, keptPersona, machineFlavor, machinePersona } from "./captain.mjs";
import {
  DEFAULT_FLAVOR,
  ROLES,
  label,
  personaOfLabel,
  sessionPersona,
  shortLabel,
} from "../prompts/flavor.mjs";
import { defaultDir, readRecord } from "./sessions.mjs";

/** Whether NAME, KIND is the main backlog session (its record name and kind). */
const isMainBacklog = (/** @type {string} */ name, /** @type {string} */ kind) =>
  name === CAPTAIN_SESSION && kind === "backlog";

/**
 * A display name read back, in either order (`Adm Morrow · backlog (caretook)`, or
 * the old `backlog (caretook) · Admiral Morrow`): the bare name, the project, and
 * the persona (null without one, or a label FLAVOR doesn't know); null for a name
 * that isn't qualified.
 * @param {string} display
 * @returns {{ name: string, project: string, persona: import("../prompts/flavor.mjs").Persona | null } | null}
 */
export function readDisplayName(display, flavor = DEFAULT_FLAVOR) {
  const old = /^(.+) \(([^()]+)\) · (.+)$/.exec(display);
  if (old) return { name: old[1], project: old[2], persona: personaOfLabel(old[3], flavor) };
  const m = /^(?:(.+?) · )?(.+) \(([^()]+)\)$/.exec(display);
  if (!m) return null;
  return { name: m[2], project: m[3], persona: m[1] ? personaOfLabel(m[1], flavor) : null };
}

/**
 * Whether the session of KIND, started by BY (a hotfix's record's by), with ROLE (a
 * backlog session's record's role), is one the user talks to, and so wears a
 * persona (RISA-1688): backlog but a task, inbox, and a hotfix the user started
 * (by user, or none recorded).
 */
export const userFacing = (
  /** @type {string} */ kind,
  /** @type {string | null | undefined} */ by,
  /** @type {string | null | undefined} */ role = null,
) =>
  (kind === "backlog" && role !== "task") ||
  kind === "inbox" ||
  (kind === "hotfix" && (!by || by === "user"));

/** The flavor role whose persona the session of KIND with ROLE wears: a researcher's is its role's. */
const personaRole = (/** @type {string} */ kind, /** @type {string | null | undefined} */ role) =>
  kind === "backlog" && role === "researcher" ? "researcher" : kind;

/**
 * The persona of the session NAME of KIND, whose Remote Control name is REMOTE:
 * the main backlog's given admiral (one word of letters, worn with the backlog
 * pool's rank, or the persona a qualified REMOTE carries), none for any other
 * backlog session or a session the user doesn't talk to (userFacing, on BY and
 * ROLE), else the role's hashed one (captain.mjs's machinePersona): a researcher's
 * (a backlog session with role researcher) the researcher role's.
 * @param {{ name: string, kind: string, remote?: string | null, by?: string | null, role?: string | null }} session
 * @returns {import("../prompts/flavor.mjs").Persona | null}
 */
export function personaOf({ name, kind, remote, by, role }, flavor = DEFAULT_FLAVOR) {
  if (!userFacing(kind, by, role)) return null;
  if (role === "researcher" && kind === "backlog") return machinePersona("researcher", name, flavor);
  if (kind === "backlog") {
    if (!isMainBacklog(name, kind) || !remote || remote === CAPTAIN_SESSION) return null;
    const read = readDisplayName(remote, flavor);
    if (read) return read.persona;
    return sessionPersona("backlog", remote, flavor);
  }
  // The role's hashed one, stepped past names other live sessions on the machine wear (RISA-1063).
  return ROLES.includes(kind) ? machinePersona(kind, name, flavor) : null;
}

/** The session's label (`Captain Sisko`), or "". @param {Parameters<typeof personaOf>[0]} session */
export const sessionLabel = (session, flavor = DEFAULT_FLAVOR) => label(personaOf(session, flavor));

/**
 * The display name for the session NAME of KIND given the Remote Control name
 * REMOTE, in PROJECT: REMOTE itself when it is already qualified.
 * @param {{ name: string, kind: string, remote: string, project: string }} session
 */
export const displayName = (
  /** @type {{ name: string, kind: string, remote: string, project: string }} */ session,
  flavor = DEFAULT_FLAVOR,
) => startName(session, flavor).display;

/**
 * A starting session's names from one persona draw: its display name
 * (displayName) and the persona its first record keeps (captain.mjs's
 * keptPersona: one stepped off its hash, else ""), so the record carries the
 * persona the outside sees from the start (RISA-1064).
 * @param {{ name: string, kind: string, remote: string, project: string, by?: string | null, role?: string | null }} session
 * @returns {{ display: string, persona: string }}
 */
export function startName({ name, kind, remote, project, by, role }, flavor = DEFAULT_FLAVOR) {
  const tag = ` (${project})`;
  const worn = personaRole(kind, role);
  const keep = (/** @type {import("../prompts/flavor.mjs").Persona | null | undefined} */ p) =>
    ROLES.includes(worn) ? (keptPersona(worn, name, p, flavor) ?? "") : "";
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
 * @param {{ name: string, kind: string, remote: string, project: string, role?: string | null }} session
 */
export function startNamed({ name, kind, remote, project, role }) {
  let by = null;
  if (kind === "hotfix") {
    try {
      by = readRecord(defaultDir(), name)?.by ?? null;
    } catch (e) {
      // No records folder: read as the user's.
      if (/** @type {NodeJS.ErrnoException} */ (e).code !== "ENOENT")
        console.error(
          `session-names: reading ${name}'s record: ${e instanceof Error ? e.message : String(e)}`,
        );
    }
  }
  return startName({ name, kind, remote, project, by, role: role || null }, machineFlavor());
}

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
    console.error("usage: session-names.mjs display|start <name> <kind> <remote> <project> [<role>]");
    process.exit(2);
  }
  const named = startNamed({ name, kind, remote, project, role });
  console.log(verb === "start" ? `${named.display}\n${named.persona}` : named.display);
}
