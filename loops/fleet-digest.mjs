// The digest (RISA-794): what a project's home dispatcher writes to the inbox store so
// any machine can see the project's state. One file a project, `<project>.status.json`
// (`<project>` the peers module's storeNameOf), written only by the machine that holds
// the project's home (home.mjs). The store module (backlog/inbox-store.mjs) does every
// git step.
//
// digestOf (pure) builds the digest from the facts the tick already gathered:
//
//   { v: 1, project, machine, account, release, at, dispatcher: { paused, drain, cap },
//     usage, lanes: { running, cap }, next, rows, asks, items, charter, cut }
//
// with the caps (an ask's text 300 characters, an item's title 100, the charter 4,000)
// and then the 64 KB cut: item titles go first (the counts stay), then ask texts; rows,
// lanes and the charter are never cut. `cut` names each part the cut shortened.
//
// digestStep writes it when one is due (digestDue, pure): the urgent parts (asks, each
// row's state and flags, lanes, the drain state, paused) differ from the last written
// digest and a minute has passed ("urgent"); anything but `at` differs and 5 minutes have
// passed ("changed"); or 30 minutes have passed ("heartbeat"). The last write's hashes
// and time are the dispatcher's own state (`fleet` in .dispatch.json). A dry run prints
// what it would write; a store failure is one line and a retry at the next due tick.
//
// parseDigest is the readers' parser: a file that isn't JSON, or carries another `v`,
// is an error naming the file, never a guess.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { storeFor } from "../backlog/inbox-store.mjs";
import { inboxStore } from "./config.mjs";
import { storeNameOf } from "./peers.mjs";

/** The digest's format version. */
export const DIGEST_V = 1;
/** An ask's text is cut to this many characters. */
export const ASK_TEXT_CAP = 300;
/** An item's title is cut to this many characters. */
export const ITEM_TITLE_CAP = 100;
/** The charter is cut to this many characters. */
export const CHARTER_CAP = 4000;
/** A digest is cut to fit this many bytes. */
export const DIGEST_MAX_BYTES = 64 * 1024;
/** An ask's text when the 64 KB cut shortens it further. */
const ASK_TEXT_CUT = 80;
/** An urgent change waits this long after the last write. */
export const URGENT_MS = 60_000;
/** Any other change waits this long. */
export const CHANGED_MS = 5 * 60_000;
/** With nothing changed, the digest is written again this often. */
export const HEARTBEAT_MS = 30 * 60_000;
/** The charter's file, beside the backlog file. */
export const CHARTER_FILE = "charter.md";

/** A digest that can't be read: not JSON, not an object, or another version. */
export class DigestError extends Error {
  /** @param {string} message */
  constructor(message) {
    super(message);
    this.name = "DigestError";
  }
}

/** The store file of PROJECT's digest. @param {string} project */
export const statusFileFor = (project) => `${project}.status.json`;

const cap = (/** @type {unknown} */ s, /** @type {number} */ n) => {
  const t = typeof s === "string" ? s : s == null ? "" : String(s);
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
};

const iso = (/** @type {number | string | null | undefined} */ t) => {
  if (t === null || t === undefined || t === "") return null;
  const ms = typeof t === "number" ? t : Date.parse(t);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
};

/** Item statuses that aren't open. */
const CLOSED = new Set(["done", "live", "dropped"]);

/**
 * @typedef {{ v: 1, project: string, machine: string, account: string, release: string | null,
 *   at: string, dispatcher: { paused: boolean, drain: string | null, cap: number | null },
 *   usage: { fiveHour: number | null, sevenDay: number | null, resetsAt: string | null } | null,
 *   lanes: { running: string[], cap: number | null },
 *   next: { action: string, topic: string | null, why: string | null } | null,
 *   rows: Record<string, any>[], asks: Record<string, any>[],
 *   items: { counts: Record<string, number>, list: Record<string, any>[] },
 *   charter: { text: string, cut: boolean } | null, cut: string[] }} Digest
 */

/**
 * The digest from the tick's facts. Pure.
 * @param {{ project: string, machine: string, account?: string | null, release?: string | null,
 *   now: number, facts: Record<string, any>, choice?: Record<string, any> | null,
 *   usage?: Record<string, any> | null, items?: Record<string, any>[] | null,
 *   charter?: string | null }} input
 *   facts: the pick's facts (rows, asks, paused, drain, caps); choice: the pick; usage: the
 *   merged reading (usage.mjs mergeReadings); items: `backlog list --json`'s rows; charter:
 *   charter.md's text
 * @returns {Digest}
 */
export function digestOf({ project, machine, account, release, now, facts, choice, usage, items, charter }) {
  const rows = (facts.rows ?? [])
    .filter((/** @type {any} */ r) => r.state !== "done")
    .map((/** @type {any} */ r) => ({
      topic: r.topic,
      state: r.state,
      flags: r.flags ?? [],
      after: r.after ?? [],
      waiting: r.waiting ?? 0,
      ...(r.held ? { held: { date: r.held.date ?? null, why: r.held.why ?? null } } : {}),
    }));
  const asks = (facts.asks ?? []).map((/** @type {any} */ a) => ({
    id: a.id,
    kind: a.kind,
    topic: a.topic ?? null,
    session: a.session ?? null,
    text: cap(a.text, ASK_TEXT_CAP),
    options: a.options ?? [],
    recommended: a.recommended ?? null,
    askedAt: a.askedAt ?? null,
    defaultAt: a.defaultAt ?? null,
    answer: a.answeredAt
      ? { text: a.answer ?? null, at: a.answeredAt, defaulted: a.defaulted === true }
      : null,
  }));
  const open = (items ?? []).filter((i) => !CLOSED.has(i.status));
  /** @type {Record<string, number>} */
  const counts = {};
  for (const i of open) counts[i.status] = (counts[i.status] ?? 0) + 1;
  const prds = facts.caps?.prds ?? null;
  const why =
    choice?.why ??
    choice?.reasons?.find((/** @type {any} */ r) => r.topic && r.topic === choice.topic)?.why ??
    null;
  /** @type {Digest} */
  const d = {
    v: DIGEST_V,
    project,
    machine,
    account: account || "default",
    release: release ?? null,
    at: /** @type {string} */ (iso(now)),
    dispatcher: { paused: Boolean(facts.paused), drain: facts.drain?.state ?? null, cap: prds },
    usage: usage?.known
      ? {
          fiveHour: usage.fiveHour?.percent ?? null,
          sevenDay: usage.sevenDay?.percent ?? null,
          resetsAt: iso(usage.resetsAt),
        }
      : null,
    lanes: {
      running: (facts.rows ?? [])
        .filter((/** @type {any} */ r) => r.state === "running")
        .map((/** @type {any} */ r) => r.topic),
      cap: prds,
    },
    next: choice ? { action: choice.action, topic: choice.topic ?? null, why } : null,
    rows,
    asks,
    items: {
      counts,
      list: open.map((i) => ({
        id: i.id,
        type: i.type ?? null,
        status: i.status,
        topic: i.prd || null,
        title: cap(i.title, ITEM_TITLE_CAP),
      })),
    },
    charter:
      typeof charter === "string"
        ? { text: charter.slice(0, CHARTER_CAP), cut: charter.length > CHARTER_CAP }
        : null,
    cut: [],
  };
  return fit(d);
}

/** The digest's file text. @param {Digest} d */
export const digestText = (d) => `${JSON.stringify(d, null, 2)}\n`;

const size = (/** @type {Digest} */ d) => Buffer.byteLength(digestText(d));

/** The 64 KB cut, in the PRD's order: item titles (the counts stay), then ask texts. */
function fit(/** @type {Digest} */ d) {
  if (size(d) <= DIGEST_MAX_BYTES) return d;
  d.cut.push("items");
  d.items.list = d.items.list.map(({ title: _t, ...rest }) => rest);
  if (size(d) > DIGEST_MAX_BYTES) d.items.list = [];
  if (size(d) <= DIGEST_MAX_BYTES) return d;
  d.cut.push("asks");
  for (const a of d.asks) a.text = cap(a.text, ASK_TEXT_CUT);
  if (size(d) > DIGEST_MAX_BYTES) for (const a of d.asks) a.text = "";
  return d;
}

/**
 * A digest file's object. Throws a DigestError naming FILE when it isn't JSON, isn't one
 * object, or carries a `v` this release doesn't read.
 * @param {string} text @param {string} file
 * @returns {Digest}
 */
export function parseDigest(text, file) {
  let raw;
  try {
    raw = JSON.parse(text);
  } catch (e) {
    throw new DigestError(`${file}: not JSON (${e instanceof Error ? e.message : e})`);
  }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw))
    throw new DigestError(`${file}: must hold one JSON object`);
  if (raw.v !== DIGEST_V)
    throw new DigestError(`${file}: version ${JSON.stringify(raw.v)}, and this release reads v: ${DIGEST_V}`);
  return raw;
}

const hash = (/** @type {unknown} */ x) => createHash("sha256").update(JSON.stringify(x)).digest("hex");

/** The urgent parts' hash and the whole digest's but `at`. Pure. @param {Digest} d */
export function digestHashes(d) {
  const { at: _at, ...rest } = d;
  return {
    urgent: hash({
      asks: d.asks,
      rows: d.rows.map((r) => ({ topic: r.topic, state: r.state, flags: r.flags })),
      lanes: d.lanes,
      drain: d.dispatcher.drain,
      paused: d.dispatcher.paused,
    }),
    all: hash(rest),
  };
}

/** @typedef {{ at?: number, urgent?: string, all?: string }} DigestState the dispatcher's state's `fleet` */

/**
 * Whether a write is due, and why. Pure.
 * @param {DigestState | undefined} state the last write's time and hashes
 * @param {Digest} digest @param {number} now
 * @returns {"urgent" | "changed" | "heartbeat" | null}
 */
export function digestDue(state, digest, now) {
  const since = typeof state?.at === "number" ? now - state.at : Infinity;
  const h = digestHashes(digest);
  if (h.urgent !== state?.urgent && since >= URGENT_MS) return "urgent";
  if (h.all !== state?.all && since >= CHANGED_MS) return "changed";
  if (since >= HEARTBEAT_MS) return "heartbeat";
  return null;
}

/**
 * One tick's digest step: builds the digest only when a write may be due by time, and
 * writes it through the store when one is. Returns the lines and the next state (a dry
 * run, a store failure and no write: the state as it was).
 * @param {{ store: { write: (file: string, edit: (t: string | null) => string | null, message: string,
 *   opts?: { log?: (l: string) => void }) => string | null }, project: string,
 *   state?: DigestState, build: () => Digest, now: number, dryRun?: boolean }} opts
 * @returns {{ lines: string[], state: DigestState }}
 */
export function digestStep({ store, project, state = {}, build, now, dryRun = false }) {
  const since = typeof state.at === "number" ? now - state.at : Infinity;
  if (since < URGENT_MS) return { lines: [], state };
  const digest = build();
  const why = digestDue(state, digest, now);
  if (!why) return { lines: [], state };
  const file = statusFileFor(project);
  const text = digestText(digest);
  const what = `${file} (${why}, ${Buffer.byteLength(text)} bytes${digest.cut.length ? `, cut: ${digest.cut.join(", ")}` : ""})`;
  if (dryRun) return { lines: [`fleet: would write ${what}`], state };
  try {
    store.write(file, () => text, `fleet: ${project}'s digest (${why})`, { log: () => {} });
  } catch (e) {
    return {
      lines: [
        `fleet: couldn't write ${file} (${e instanceof Error ? e.message : e}); tried again next due tick`,
      ],
      state,
    };
  }
  return { lines: [`fleet: wrote ${what}`], state: { at: now, ...digestHashes(digest) } };
}

/**
 * The charter's text: `charter.md` in the folder of the backlog file, in the main
 * checkout; null when there is none.
 * @param {string} main @param {Record<string, any>} config
 */
export function charterOf(main, config) {
  const backlog = config?.paths?.backlog;
  if (typeof backlog !== "string") return null;
  try {
    return readFileSync(join(main, dirname(backlog), CHARTER_FILE), "utf8");
  } catch {
    return null;
  }
}

/**
 * The digest's store and project name for CONFIG; null for a project with no `inbox`.
 * @param {Record<string, any>} config @param {Record<string, string | undefined>} [env]
 */
export function targetOf(config, env = process.env) {
  const s = inboxStore(config);
  if (!s) return null;
  return { store: storeFor(s.repo, { env }), project: storeNameOf(config) };
}
