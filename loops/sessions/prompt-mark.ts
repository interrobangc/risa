// Which prompts of a session no person typed, told from their text alone, which is all a program's hook gives:
// how a mail note opens (inbox-note.ts writes them, heartbeat-event.ts reads them), and the mark of the prompt a
// session was opened with (RISA-6286), which its start keeps in the record (`openedWith`).
import { createHash } from "node:crypto";

/** How each part of a mail note opens that isn't the user's own word. */
export const NOTE_OPENINGS = {
  waits: "A wait you or an earlier session declared has ended:",
  claims: "Messages that claim to come from the console but don't verify:",
  projects: "Messages from other projects' backlog sessions.",
  sessions: "Messages from other sessions:",
};

/** How much of a prompt's end is marked: a program may put words of its own before it (Codex's preface). */
const MARKED = 400;

/** PROMPT's mark: of its end, whatever its spacing; "" for none. */
export function promptMark(prompt: string | undefined): string {
  const end = (prompt ?? "").replace(/\s+/g, " ").trim().slice(-MARKED);
  return end && createHash("sha256").update(end).digest("hex").slice(0, 16);
}
