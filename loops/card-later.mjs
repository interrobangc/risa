// A card's later parts (RISA-2333): the "Later, if you want it" field of an answered card
// (`risa doc planner "The card"`), filed as items in its held follow-on row when `risa card`
// attaches the card, so none is left to someone's memory.
//
//   - laterOf(text): the field read from a card's text: { row, parts }, ROW the follow-on row
//     the field names in its parentheses (`Later, if you want it (skeptic-placement-3, held
//     for your pick): …`) or null, PARTS its parts (bullets, else split on ";"), each
//     { text, ids }: IDS the items it names whole, in parentheses holding only ids
//     (`(RISA-2324)`); an id named any other way (`the model half of RISA-2325`) makes
//     none. "none" or no field: no parts.
//   - followOnRow(topic): the row a field naming none files into: a numbered topic's next
//     number (`skeptic-placement-2` → `skeptic-placement-3`), else `<topic>-later`.
//   - fileLater({ topic, askId, later, rows, run, queued }): files them through RUN (the backlog
//     command: args → { status, stdout, stderr }); ROWS, the registry's rows; QUEUED, the argv
//     of each unfiled entry in the backlog's filing queue (RISA-2347). A missing row is
//     added held after TOPIC with the follow-on marker; a row that is done or not held
//     refuses all. A part naming items moves each into the row (`set <id> prd=<row>`), one
//     already there, finished, or in progress in another topic (RISA-2346) left; any other
//     part is added (`add feature <text> --prd <row> --status triaged`), one whose title the
//     row already has left. A part whose add or move the queue already holds is left (a rerun
//     before the queue drains would queue it twice, and a replayed add skips the look-alike
//     check); an add or move the backlog queued (`queued f<n>: …`, exit 0) is said to be
//     queued, never filed. Returns { row, lines, failed }: what it did, one line each, and
//     what it couldn't, which the caller reports loudly (exit 1).
import { CHECKPOINT_MARKER } from "../backlog/registry.mjs";
import { FINISHED } from "../backlog/format.mjs";

const FIELD =
  /^\s*(?:[-*]\s+)?(?:\*\*|_)?Later, if you want it(?:\*\*|_)?\s*(?:\(([^)]*)\))?\s*:\s*(?:\*\*|_)?\s*(.*)$/i;
/** The next field's label: a line opening with one ends the field. */
const NEXT =
  /^\s*(?:[-*]\s+)?(?:\*\*|_)?(Won't do|Risky part|Problem|How we'll know|Smallest thing|Parts added)/i;
const ID = /\b(?:RISA|B)-\d+\b/g;
const ONLY_IDS = /\(\s*((?:(?:RISA|B)-\d+)(?:\s*,\s*(?:RISA|B)-\d+)*)\s*\)/g;
const TOPIC = /^[a-z0-9][a-z0-9-]*$/;
/** The backlog's word for a command it queued instead of running (backlog.mjs queueCommand). */
const QUEUED = /^queued (f\d+):/;

/**
 * @typedef {{ text: string, ids: string[] }} Part
 * @typedef {{ row: string | null, parts: Part[] }} Later
 * @typedef {(args: string[]) => { status: number | null, stdout: string, stderr: string }} Run
 */

/** One part read: its words and the items it names whole. @param {string} raw @returns {Part | null} */
function partOf(raw) {
  const text = raw
    .replace(/^\s*(?:[-*]|\d+\.)\s+/, "")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[.;]$/, "")
    .trim();
  if (!text || /^none\b/i.test(text)) return null;
  const ids = [...text.matchAll(ONLY_IDS)].flatMap((m) => m[1].match(ID) ?? []);
  return { text, ids: [...new Set(ids)] };
}

/** The "Later, if you want it" field of a card's TEXT. @param {string} text @returns {Later} */
export function laterOf(text) {
  const lines = text.split("\n");
  const at = lines.findIndex((l) => FIELD.test(l));
  if (at < 0) return { row: null, parts: [] };
  const m = /** @type {RegExpExecArray} */ (FIELD.exec(lines[at]));
  const named = (m[1] ?? "").split(/[,\s]+/).find((w) => TOPIC.test(w) && /-/.test(w)) ?? null;
  const body = [m[2]];
  for (const l of lines.slice(at + 1)) {
    if (!l.trim() || NEXT.test(l)) break;
    body.push(l);
  }
  const bullets = body.slice(1).filter((l) => /^\s*(?:[-*]|\d+\.)\s+/.test(l));
  const raws = bullets.length ? [body[0], ...bullets] : body.join(" ").split(";");
  const parts = /** @type {Part[]} */ (raws.map(partOf).filter(Boolean));
  return { row: named, parts };
}

/** The row a field naming none files into. @param {string} topic */
export function followOnRow(topic) {
  const n = /^(.*)-(\d+)$/.exec(topic);
  return n ? `${n[1]}-${Number(n[2]) + 1}` : `${topic}-later`;
}

/** An item's status and topic from `show`'s text, or null. @param {string} out */
function shown(out) {
  const status = /^\s*status: (\S+)/m.exec(out)?.[1];
  return status ? { status, prd: /^\s*prd: (\S*)/m.exec(out)?.[1] ?? "" } : null;
}

/**
 * File LATER's parts into its follow-on row (see the header).
 * @param {{ topic: string, askId: string, later: Later, rows: { topic: string, flags?: string[] }[], run: Run, queued?: string[][] }} o
 * @returns {{ row: string | null, lines: string[], failed: string[] }}
 */
export function fileLater({ topic, askId, later, rows, run, queued = [] }) {
  if (!later.parts.length) return { row: null, lines: [], failed: [] };
  const row = later.row ?? followOnRow(topic);
  const lines = [];
  const failed = [];
  const err = (/** @type {{ stdout: string, stderr: string }} */ r) =>
    `${r.stderr || r.stdout}`.trim().split("\n")[0];
  const existing = rows.find((r) => r.topic === row);
  if (!existing) {
    const why = `follows ${topic} (card ${askId}'s later parts); ${CHECKPOINT_MARKER}`;
    const r = run(["prd", "add", row, `after=${topic}`, "flags=hold", `why=${why}`]);
    if (r.status !== 0) return { row, lines, failed: [`couldn't add the held row ${row}: ${err(r)}`] };
    lines.push(`added ${row}, held for the user's pick at its checkpoint`);
  } else if (existing.flags?.includes("done"))
    return { row, lines, failed: [`${row} is done: the later parts need a held follow-on row`] };
  else if (!existing.flags?.includes("hold"))
    return {
      row,
      lines,
      failed: [`${row} isn't held: the later parts wait for the user's pick, so file them into a held row`],
    };
  const listed = run(["list", "--prd", row, "--json", "--all"]);
  /** @type {{ id: string, title: string }[]} */
  let there;
  try {
    if (listed.status !== 0) throw new Error(err(listed));
    there = JSON.parse(listed.stdout);
  } catch (e) {
    // Without the row's items a rerun would file its parts twice.
    return { row, lines, failed: [`couldn't list ${row}'s items: ${e instanceof Error ? e.message : e}`] };
  }
  const note = ["--note", `A later part of ${topic}'s card ${askId}`];
  const flag = (/** @type {string[]} */ a, /** @type {string} */ f) =>
    a.includes(f) ? a[a.indexOf(f) + 1] : null;
  const addQueued = (/** @type {string} */ text) =>
    queued.some((a) => a[0] === "add" && a.includes(text) && flag(a, "--prd") === row);
  const setQueued = (/** @type {string} */ id) =>
    queued.some((a) => a[0] === "set" && a[1] === id && a.includes(`prd=${row}`));
  const queuedAs = (/** @type {{ stdout: string }} */ r) => QUEUED.exec(r.stdout.trimStart())?.[1] ?? null;
  for (const part of later.parts) {
    if (part.ids.length) {
      for (const id of part.ids) {
        if (there.some((i) => i.id === id)) {
          lines.push(`${id} already in ${row}`);
          continue;
        }
        if (setQueued(id)) {
          lines.push(`${id} already queued to move to ${row}`);
          continue;
        }
        const s = run(["show", id]);
        const item = s.status === 0 ? shown(s.stdout) : null;
        if (!item) failed.push(`${id} (${part.text}): couldn't read it: ${err(s)}`);
        else if (FINISHED.includes(item.status)) lines.push(`${id} is ${item.status}: left where it is`);
        else if (item.status === "in-progress" && item.prd && item.prd !== row)
          // Moving it would pull the work out from under a running topic (RISA-2346).
          lines.push(`${id} is in progress in ${item.prd}: left where it is`);
        else {
          const r = run(["set", id, `prd=${row}`, ...note]);
          const f = r.status === 0 ? queuedAs(r) : null;
          if (f) lines.push(`${id} queued (${f}) to move to ${row}`);
          else if (r.status === 0) lines.push(`${id} moved to ${row} (from ${item.prd || "no topic"})`);
          else failed.push(`${id} (${part.text}): couldn't move it: ${err(r)}`);
        }
      }
      continue;
    }
    if (there.some((i) => i.title === part.text)) {
      lines.push(`"${part.text}" already in ${row}`);
      continue;
    }
    if (addQueued(part.text)) {
      lines.push(`"${part.text}" already queued for ${row}`);
      continue;
    }
    const r = run(["add", "feature", part.text, "--prd", row, "--status", "triaged", ...note]);
    const f = r.status === 0 ? queuedAs(r) : null;
    const id = /\b(?:RISA|B)-\d+\b/.exec(r.stdout)?.[0];
    if (f) lines.push(`"${part.text}" queued (${f}) for ${row}: filed when the backlog files its queue`);
    else if (r.status === 0) lines.push(`${id ?? "an item"} filed in ${row}: ${part.text}`);
    else
      failed.push(
        `"${part.text}": not filed (${r.status === 3 ? "a look-alike exists: move it in with `set <id> prd=" + row + "` or add it with --anyway" : err(r)})`,
      );
  }
  return { row, lines, failed };
}
