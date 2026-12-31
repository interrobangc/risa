// Mail a pickup leaves on the hub because whether its session is up here can't be told (deliver-here.ts heldUnsure):
// said once a message in the pickup's lines, and told to the user once it has lasted (RISA-6148). What was said is a
// file of this machine's, one a project, written by whoever holds the project's watch lock.
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** How long mail is held so before the user is told, and how long until news that could not be told is tried again. */
const UNSURE_TELL_MS = 30 * 60_000;

/** A session's held mail: since when (AT), the messages said (IDS), and when it is next to be told (null: it was). */
type Held = { at: number; ids: string[]; next: number | null };
type HeldBy = Record<string, Held>;
type Out = (line: string) => void;
/** A message held, and WHY its session can't be told live. */
type HeldRow = { row: { id: string; session?: string | null }; why: string };

/** News due to the user: its words, the key it is told once under, and the session whose mail it tells of. */
export type HeldMail = { session: string; text: string; key: string };

const fileOf = (dir: string, project: string) => join(dir, `pickup-unsure-${project}.json`);

function read(file: string, out: Out): HeldBy {
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8"));
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed;
    out(`pickup: ${file} is no record of held mail, begun again`);
  } catch (e) {
    if (e instanceof SyntaxError) out(`pickup: ${file} is not JSON, begun again: ${e.message}`);
    else if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
  }
  return {};
}

function write(file: string, held: HeldBy): void {
  if (!Object.keys(held).length) return rmSync(file, { force: true });
  const tmp = `${file}.${process.pid}.new`;
  writeFileSync(tmp, `${JSON.stringify(held)}\n`);
  renameSync(tmp, file);
}

/**
 * Keeps ROWS, PROJECT's mail held now, in DIR: each message new to it is said on OUT, and a session with none left is
 * forgotten. Returns the news due at NOW; each is due again only UNSURE_TELL_MS on, until `unsureTold`.
 */
export function keepUnsure(
  rows: HeldRow[],
  {
    dir,
    project,
    machine,
    now,
    out,
  }: { dir: string; project: string; machine: string; now: number; out: Out },
): HeldMail[] {
  const file = fileOf(dir, project);
  const was = read(file, out);
  const held: HeldBy = {};
  const due: HeldMail[] = [];
  const reasons = new Map<string, string>();
  for (const { row, why } of rows) {
    const { id, session } = row;
    if (!session) continue;
    reasons.set(session, why);
    const h = (held[session] ??= was[session]
      ? { ...was[session], ids: [] }
      : { at: now, ids: [], next: now + UNSURE_TELL_MS });
    h.ids.push(id);
    if (!was[session]?.ids.includes(id))
      out(
        `pickup: ${id} for ${session} is left on the hub: whether ${session} is up here can't be told now (${why})`,
      );
  }
  for (const [session, h] of Object.entries(held)) {
    if (h.next === null || h.next > now) continue;
    h.next = now + UNSURE_TELL_MS;
    const many = h.ids.length > 1 ? `${h.ids.length} messages wait` : "A message waits";
    due.push({
      session,
      key: `unsure mail ${session} ${h.ids[0]}`,
      text: `${many} on the hub for ${project}'s session ${session}, unread for ${Math.round((now - h.at) / 60_000)} minutes: ${machine} can't tell whether that session runs there (${reasons.get(session)}), so it neither takes the mail nor gives it up. Nothing is lost: once it can tell, the mail moves by itself. If the session has ended for good, ask the coordinator to end it there too.`,
    });
  }
  if (JSON.stringify(held) !== JSON.stringify(was)) {
    mkdirSync(dir, { recursive: true });
    write(file, held);
  }
  return due;
}

/** SESSION's held mail in PROJECT was told: it isn't again while it lasts. */
export function unsureTold(
  session: string,
  { dir, project, out }: { dir: string; project: string; out: Out },
): void {
  const file = fileOf(dir, project);
  const held = read(file, out);
  if (!held[session]) return;
  held[session].next = null;
  write(file, held);
}
