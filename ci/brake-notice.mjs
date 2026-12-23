// brake-notice.mjs: part of `ci` (ci.mjs has the map). The notice that stops landings while
// the trunk is broken: its text, how it is read back (landing/unsynced.sh does, by path), which
// trunk verdict clears it, and the posting and sweeping of the live ones. It is landing's, and
// leaves with the gates; blame knows nothing of it and tells its caller what it compared.
import { backlogIds, branchKinds } from "../loops/config/config.ts";
import { label, passedIn } from "./blame.mjs";
import { findingKey, keyMark } from "./finding-key.mjs";

/**
 * @typedef {import("./backlog-calls.mjs").FilingIo} FilingIo
 * @typedef {import("./blame.mjs").Placed} Placed
 */

/** The config's trunk, read when called. */
const configTrunk = () => branchKinds().trunk;

const MAX_NOTICE = 200;

/**
 * A trunk-brake notice: its item and key. It reads the trunk's name or dev: notices
 * posted before the wording named the trunk say dev.
 * @param {string} trunk
 */
const brakeNoticePattern = (trunk) => {
  const names = [...new Set([trunk, "dev"])].map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  return new RegExp(`^(?:${names.join("|")}) brake (${backlogIds().lookupPattern}) \\[ci-key ([^\\]]+)\\]`);
};

/**
 * The board's line for a trunk brake.
 * @param {string} id
 * @param {Placed} f
 * @param {string} [trunk] the config's when not given
 */
export function brakeNotice(id, f, trunk = configTrunk()) {
  const text = `${trunk} brake ${id} ${keyMark(f.key)}: ${label(f)}`.replace(/\s+/g, " ");
  return text.length > MAX_NOTICE ? `${text.slice(0, MAX_NOTICE - 1)}…` : text;
}

/**
 * The key a trunk-brake notice carries (worded with the trunk's name or dev), or
 * null for any other notice.
 * @param {string} text
 * @param {string} [trunk] the config's when not given
 */
export const noticeKey = (text, trunk = configTrunk()) => parseBrakeNotice(text, trunk)?.key ?? null;

/**
 * A trunk-brake notice's item (normalized), key and label (worded with the trunk's
 * name or dev), or null for any other notice.
 * @param {string} text
 * @param {string} [trunk] the config's when not given
 */
export function parseBrakeNotice(text, trunk = configTrunk()) {
  const m = brakeNoticePattern(trunk).exec(text);
  if (!m) return null;
  const label = text.slice(m[0].length).replace(/^: /, "");
  return {
    id: backlogIds().normalize(/** @type {string} */ (m[1])),
    key: /** @type {string} */ (m[2]),
    label,
  };
}

/**
 * The job or test file a notice names: a job from its key, a file from its label
 * (the text before a test's name). Null when the label can't name it: cut short,
 * or a whole file whose key isn't the label's.
 * @param {{ key: string, label: string }} notice
 * @returns {{ job: string } | { file: string } | null}
 */
function noticeTarget({ key, label }) {
  if (key.startsWith("job-")) return { job: key.slice("job-".length) };
  const at = label.indexOf(": ");
  if (at > 0) return { file: label.slice(0, at) };
  return label && findingKey({ file: label, name: null }) === key ? { file: label } : null;
}

/**
 * Whether a trunk verdict clears a live brake notice (RISA-1113): the notice's
 * item has a commit, the verdict ran the notice's job or file and passed it, and
 * the commit is on the tip the verdict ran (its target: a narrowed run's is the
 * trunk's tip). A verdict that can't prove a pass (infra, partial, a proof run)
 * clears nothing. `onTip` is asked last, and only then.
 * @param {{ text: string }} notice
 * @param {{ commit?: string | null, verdict: any, onTip: (commit: string, tip: string) => boolean, trunk?: string }} at
 */
export function clearsBrakeNotice(notice, { commit, verdict, onTip, trunk = configTrunk() }) {
  const parsed = parseBrakeNotice(notice.text, trunk);
  if (!parsed || !commit || !verdict) return false;
  const target = noticeTarget(parsed);
  if (!target || !passedIn(verdict, target, parsed.key)) return false;
  const tip = verdict.target ?? verdict.commit;
  return typeof tip === "string" && !!tip && onTip(commit, tip);
}

/**
 * Blame's `onCompared` (ci-blame.mjs): post one notice per trunk brake it filed, withdraw
 * the ones the branch's failures show a pass for, then sweep by the trunk verdict that ran.
 * @type {import("./ci-blame.mjs").OnCompared}
 */
export function tellBrakes(io, { split, ids, trunk, ran }) {
  const board = io.board?.();
  if (board)
    try {
      const live = board.list();
      const posted = new Set(live.map((n) => noticeKey(n.text, trunk)).filter(Boolean));
      for (const f of split.dev) {
        const id = ids.get(f.key);
        if (!f.brake || !id || posted.has(f.key)) continue;
        board.post(brakeNotice(id, f, trunk));
        posted.add(f.key);
      }
      const passed = new Set(split.branch.filter((f) => !f.absent).map((f) => f.key));
      for (const n of live) {
        const key = noticeKey(n.text, trunk);
        if (key && passed.has(key)) board.withdraw(n.id);
      }
    } catch (e) {
      io.log(`warning: the notice board: ${/** @type {Error} */ (e).message}`);
    }
  if (ran) clearFixedNotices(io, ran, trunk);
}

/**
 * Withdraw the live trunk-brake notices a trunk run's verdict cleared (RISA-1113):
 * the notice's item has a commit (the backlog's `commit`) on the tip the verdict ran,
 * and the verdict ran the notice's job or file and passed it (clearsBrakeNotice). A failing board or backlog read warns and withdraws nothing.
 * `ci blame`, `ci gate`, `ci run` and `ci status` call it on each trunk verdict they read.
 * @param {FilingIo} io
 * @param {any} verdict a run on the trunk's tip (a narrowed run's target is that tip)
 * @param {string} [trunk] the config's when not given
 * @returns {string[]} the notices withdrawn
 */
export const clearFixedNotices = (
  /** @type {FilingIo} */ io,
  /** @type {any} */ verdict,
  trunk = configTrunk(),
) => sweepFixedNotices(io, verdict, trunk).gone;

/**
 * clearFixedNotices, saying too whether the sweep read what it needed (RISA-1157):
 * `swept` is true when the board was read and, with a live trunk-brake notice, the
 * backlog too, so the sweep is done for that verdict; false leaves it to retry.
 * @param {FilingIo} io
 * @param {any} verdict
 * @param {string} [trunk]
 * @returns {{ gone: string[], swept: boolean }}
 */
export function sweepFixedNotices(io, verdict, trunk = configTrunk()) {
  /** @type {string[]} */ const gone = [];
  const board = verdict && io.backlogItems ? io.board?.() : undefined;
  if (!board || !io.backlogItems) return { gone, swept: false };
  try {
    const live = board.list().filter((n) => parseBrakeNotice(n.text, trunk));
    if (!live.length) return { gone, swept: true };
    const items = io.backlogItems();
    if (!items) {
      io.log(`warning: could not read the backlog, so no ${trunk} brake notice is cleared`);
      return { gone, swept: false };
    }
    const commits = new Map(items.map((i) => [backlogIds().normalize(i.id), i.commit]));
    const onTip = (/** @type {string} */ commit, /** @type {string} */ tip) =>
      io.git(["merge-base", "--is-ancestor", `${commit}^{commit}`, `${tip}^{commit}`]).ok;
    for (const n of live) {
      const commit = commits.get(/** @type {{ id: string }} */ (parseBrakeNotice(n.text, trunk)).id);
      if (!clearsBrakeNotice(n, { commit, verdict, onTip, trunk })) continue;
      board.withdraw(n.id);
      gone.push(n.id);
      io.log(`withdrew "${n.text}": its fix is on ${trunk} and passes there`);
    }
  } catch (e) {
    io.log(`warning: the notice board: ${/** @type {Error} */ (e).message}`);
    return { gone, swept: false };
  }
  return { gone, swept: true };
}
