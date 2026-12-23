// Who writes a record from here, by the session's record and name (its type and its words: shared/written-by.ts).
import { machineName } from "../config/machine-name.ts";
import { countsAs } from "../roles/door.ts";
import { isSessionName } from "../shared/session-name.ts";
import type { By } from "../shared/written-by.ts";
import { readDisplayName } from "./session-names.ts";
import { defaultDir, readRecord } from "./sessions.ts";

/**
 * Who writes a fleet record from here (RISA-1840): ENV's machine, PROJECT, the session
 * and its role. The session is the one Risa started (RISA_SESSION_NAME, as session.sh
 * and headless.ts set it), its role its record's kind (roles/door.ts countsAs; the records folder
 * RISA_SESSIONS_DIR, else the checkout's); else RISA_SESSION, its role read from a
 * qualified name in either order (readDisplayName). The role is null with no session, or
 * one with no record whose name doesn't parse.
 */
export function byHere(env: NodeJS.ProcessEnv, project: string | null): By {
  const named = env.RISA_SESSION_NAME?.trim() || null;
  const session = named || env.RISA_SESSION?.trim() || null;
  let kind = null;
  if (named && isSessionName(named))
    try {
      kind = readRecord(env.RISA_SESSIONS_DIR || defaultDir(), named)?.kind || null;
    } catch {
      // fallback: a record that can't be read tells no role
      kind = null;
    }
  const role = kind ? countsAs(kind).project : (session && readDisplayName(session)?.name) || null;
  return { machine: machineName(env), project, session, role };
}
