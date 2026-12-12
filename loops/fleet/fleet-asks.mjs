// Asks through the store (RISA-1159): an answer to a project's ask, given from any
// configured repo on any machine (`risa fleet answer`), reaches the asks queue on the
// machine that holds the project's home. One store file a project,
// `<project>.answers.json` (`<project>` the peers module's storeNameOf):
//
//   { v: 1, seq, answers: [{ n, id, askedAt, kind, reply, by: { machine, project, session },
//     at, applied }] }
//
// `kind` is `answer` or `done` (dismiss); `applied` is null until the home dispatcher has
// tried the entry, then `{ at, ok, line }`. Entries are added from anywhere (addAnswer,
// pure, the command's edit on the tip's copy) and marked only by the home dispatcher
// (answersStep, in its tick). Applied entries older than 7 days are dropped at the next
// add.
//
// The step reads the file's last fetched copy (the message watcher keeps it fresh), finds
// each unapplied entry's local ask by id and askedAt, and answers or dismisses it through
// the asks module's own answerAsk and dismissAsk, so nothing about the queue changes. A
// missing ask, another ask under the same id, or the queue's refusal is `ok: false` with
// the line; an ask already answered with the same reply (or already dismissed, for a
// `done`) is `ok: true`, so a retry after a failed mark write is harmless. One store write
// then marks what it tried.
//
// Once the store's marker lists `answers` (fleet-state-2-2), the entries are the hub's
// `answers` rows (loops/store/hub-ops.mjs answers.add, answers.list, answers.applied), the file
// left in the store unread: the step lists its project's, applies them as above and sends
// the marks with answers.applied. Each call goes through live-backend.mjs viaHub (its log
// line, its quiet period); a hub that can't serve is the step's failed-read line, nothing
// applied, and nothing stands in for it. onHubAnswers is that call, for the command too.
import { AskError, answerAsk, dismissAsk, getAsk, span } from "../asks/asks.mjs";
import { machineName } from "./home.mjs";
import { roleOfKind } from "../config/host.mjs";
import { HubDown } from "../store/hub-db.mjs";
import { cacheDir, defaultHub, defaultLog, liveBackend, viaHub } from "../store/live-backend.mjs";
import { readDisplayName } from "../sessions/session-names.mjs";
import { defaultDir, isSessionName, readRecord } from "../sessions/sessions.mjs";

/** The answers file's format version. */
export const ANSWERS_V = 1;
/** An applied entry older than this is dropped at the next add. */
export const KEEP_MS = 7 * 24 * 3600_000;

/** A refused answer, or an answers file that can't be read: one line. */
export class FleetError extends Error {
  /** @param {string} message */
  constructor(message) {
    super(message);
    this.name = "FleetError";
  }
}

/**
 * @typedef {{ machine: string | null, project: string | null, session: string | null,
 *   role?: string | null }} By
 * @typedef {{ at: string, ok: boolean, line: string }} Applied
 * @typedef {{ n: number, id: string, askedAt: string | null, kind: "answer" | "done",
 *   reply: string | null, by: By, at: string, applied: Applied | null }} Entry
 * @typedef {{ v: 1, seq: number, answers: Entry[] }} Answers
 * @typedef {{ n: number } & Applied} Mark
 */

/** The store file of PROJECT's answers. @param {string} project */
export const answersFileFor = (project) => `${project}.answers.json`;

const iso = (/** @type {number | undefined} */ now) => new Date(now ?? Date.now()).toISOString();

/**
 * The answers file's value; an absent file (null) is the empty one. Throws a FleetError
 * naming FILE when the text isn't one JSON object or carries another `v`.
 * @param {string | null} text @param {string} [file]
 * @returns {Answers}
 */
export function parseAnswers(text, file = "the answers file") {
  if (text === null || text === undefined) return { v: ANSWERS_V, seq: 0, answers: [] };
  let raw;
  try {
    raw = JSON.parse(text);
  } catch (e) {
    throw new FleetError(`${file}: not JSON (${e instanceof Error ? e.message : e})`);
  }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw))
    throw new FleetError(`${file}: must hold one JSON object`);
  if (raw.v !== ANSWERS_V)
    throw new FleetError(`${file}: version ${JSON.stringify(raw.v)}, and this release reads v: ${ANSWERS_V}`);
  if (!Array.isArray(raw.answers)) throw new FleetError(`${file}: its answers must be a list`);
  return { v: ANSWERS_V, seq: Number(raw.seq) || 0, answers: raw.answers };
}

/** The answers file's text. @param {Answers} answers */
export const renderAnswers = (answers) => `${JSON.stringify(answers, null, 2)}\n`;

/** An option given by its 1-based number, as answerAsk reads it; else the text. */
export const resolveReply = (/** @type {string[] | undefined} */ options, /** @type {string} */ reply) =>
  /^\d+$/.test(reply) && options?.[Number(reply) - 1] != null ? options[Number(reply) - 1] : reply;

/**
 * Who writes a fleet record from here (RISA-1840): ENV's machine, PROJECT, the session
 * and its role. The session is the one Risa started (RISA_SESSION_NAME, as session.sh
 * and headless.mjs set it), its role its record's kind (roleOfKind; the records folder
 * RISA_SESSIONS_DIR, else the checkout's); else RISA_SESSION, its role read from a
 * qualified name in either order (readDisplayName). The role is null with no session, or
 * one with no record whose name doesn't parse.
 * @param {NodeJS.ProcessEnv} env
 * @param {string | null} project
 * @returns {By}
 */
export function byHere(env, project) {
  const named = env.RISA_SESSION_NAME?.trim() || null;
  const session = named || env.RISA_SESSION?.trim() || null;
  let kind = null;
  if (named && isSessionName(named))
    try {
      kind = readRecord(env.RISA_SESSIONS_DIR || defaultDir(), named)?.kind || null;
    } catch {
      kind = null;
    }
  const role = kind ? roleOfKind(kind) : (session && readDisplayName(session)?.name) || null;
  return { machine: machineName(env), project, session, role };
}

/**
 * Who wrote an entry: "mac-b (bakery, coordinator)", the role in place of the session
 * when there is one; a record without one (written before RISA-1840) names the session.
 * @param {By | undefined} by
 */
export const byText = (by) => {
  const where = [by?.project, by?.role || by?.session].filter(Boolean).join(", ");
  return `${by?.machine || "?"}${where ? ` (${where})` : ""}`;
};

/**
 * ANSWERS with one entry added: the answer (or, kind `done`, the dismiss) of ask ID as
 * the project's DIGEST lists it. Pure. Throws a FleetError with one line for each
 * refusal: no digest; no such ask in it; a reply for a report; a reply for an ask the
 * digest shows answered, defaulted or settled by a triager; an entry for the ask already waiting to be applied.
 * The entry copies the ask's askedAt; applied entries older than 7 days are dropped.
 * @param {Answers} answers @param {Record<string, any> | null} digest
 * @param {{ id: string, kind: "answer" | "done", reply?: string | null, by: By, now?: number,
 *   project?: string }} entry project: the name a refusal names (else the digest's)
 * @returns {Answers}
 */
export function addAnswer(answers, digest, { id, kind, reply = null, by, now, project }) {
  const name = project ?? digest?.project ?? "the project";
  if (!digest)
    throw new FleetError(`no digest for ${name} in the inbox store: its home dispatcher writes one`);
  const asks = /** @type {Record<string, any>[]} */ (digest.asks ?? []);
  const ask = asks.find((a) => a.id === id);
  if (!ask)
    throw new FleetError(
      `${name}'s digest lists no ask ${id}${asks.length ? ` (it lists ${asks.map((a) => a.id).join(", ")})` : " (it lists none)"}`,
    );
  if (kind !== "answer" && kind !== "done") throw new FleetError(`unknown kind ${kind}`);
  const text = String(reply ?? "").trim();
  if (kind === "answer") {
    if (ask.kind === "report") throw new FleetError(`${name} ${id} is a report: it takes --done only`);
    if (ask.answer?.defaulted)
      throw new FleetError(
        `${name} ${id} already took its default "${ask.answer.text}" at ${ask.answer.at}: too late to answer (dismiss it with --done)`,
      );
    if (ask.answer?.settled)
      throw new FleetError(
        `${name} ${id} was already settled by a triager with "${ask.answer.text}" at ${ask.answer.at}: too late to answer (dismiss it with --done)`,
      );
    if (ask.answer) throw new FleetError(`${name} ${id} is already answered: ${ask.answer.text}`);
    if (!text) throw new FleetError("an answer needs an option number or some text");
  }
  const at = now ?? Date.now();
  const waiting = answers.answers.find((e) => e.id === id && e.askedAt === ask.askedAt && !e.applied);
  if (waiting)
    throw new FleetError(
      `${waiting.kind === "done" ? "a dismiss" : `an answer ("${waiting.reply}")`} for ${name} ${id} already waits to be applied: written by ${byText(waiting.by)} ${span(at - Date.parse(waiting.at))} ago`,
    );
  const seq = answers.seq + 1;
  const kept = answers.answers.filter((e) => !e.applied || at - Date.parse(e.applied.at) <= KEEP_MS);
  return {
    v: ANSWERS_V,
    seq,
    answers: [
      ...kept,
      {
        n: seq,
        id,
        askedAt: ask.askedAt ?? null,
        kind,
        reply: kind === "answer" ? text : null,
        by,
        at: iso(at),
        applied: null,
      },
    ],
  };
}

/**
 * Applies each entry of ANSWERS not yet applied to the asks in ASKSDIR, through answerAsk
 * and dismissAsk. Returns a mark per entry tried and a line per mark. An ask busy under
 * another's lock is left unmarked, for the next tick.
 * @param {Answers} answers @param {{ asksDir: string, now?: number }} opts
 * @returns {{ marks: Mark[], lines: string[] }}
 */
export function applyAnswers(answers, { asksDir, now }) {
  const at = iso(now);
  /** @type {Mark[]} */
  const marks = [];
  /** @type {string[]} */
  const lines = [];
  for (const e of answers.answers) {
    if (e.applied) continue;
    const from = `from ${byText(e.by)}`;
    const mark = (/** @type {boolean} */ ok, /** @type {string} */ line) => {
      marks.push({ n: e.n, at, ok, line });
      lines.push(
        `fleet: ${ok ? "" : "refused "}${e.kind === "done" ? "dismiss" : "answer"} of ${e.id} ${from}: ${line}`,
      );
    };
    const ask = getAsk(asksDir, e.id);
    if (!ask) {
      mark(false, `no ask ${e.id}`);
      continue;
    }
    if (ask.askedAt !== e.askedAt) {
      mark(
        false,
        `${e.id} here was asked at ${ask.askedAt}, not ${e.askedAt}: another ask, so nothing was applied`,
      );
      continue;
    }
    try {
      if (e.kind === "done") {
        if (ask.doneAt) mark(true, `${e.id} dismissed`);
        else mark(true, `${dismissAsk(asksDir, e.id, { now, lockWaitMs: 500 }).id} dismissed`);
        continue;
      }
      const reply = resolveReply(ask.options, String(e.reply ?? "").trim());
      if (ask.answeredAt && !ask.defaulted && ask.answer === reply) {
        mark(true, `${e.id} answered: ${ask.answer}`);
        continue;
      }
      mark(
        true,
        `${e.id} answered: ${answerAsk(asksDir, e.id, e.reply ?? "", { now, lockWaitMs: 500 }).answer}`,
      );
    } catch (err) {
      if (!(err instanceof AskError)) throw err;
      if (/ is busy/.test(err.message)) {
        lines.push(
          `fleet: ${e.id} is busy; its ${e.kind === "done" ? "dismiss" : "answer"} ${from} is tried next tick`,
        );
        continue;
      }
      mark(false, err.message);
    }
  }
  return { marks, lines };
}

/**
 * @typedef {{ hub?: (op: string, args?: any) => any, env?: NodeJS.ProcessEnv,
 *   log?: (line: string) => void, dir?: string, now?: number }} HubOpts
 */

/**
 * Hub operation OP with ARGS, through viaHub (kind `answers`): its result, or HubDown
 * when the hub can't serve (down, or too old). Any other error (a refusal) is thrown.
 * @param {string} op @param {any} args @param {HubOpts} [opts]
 */
export function onHubAnswers(op, args, opts = {}) {
  const hub = opts.hub ?? defaultHub(opts.env);
  const r = viaHub(() => hub(op, args), {
    log: opts.log ?? defaultLog,
    dir: opts.dir ?? cacheDir(opts.env),
    now: opts.now ?? Date.now(),
    kind: "answers",
  });
  if (r.down) throw new HubDown("the hub can't serve the answers");
  return r.result;
}

/**
 * One tick's answers step for PROJECT: reads its answers file's last fetched copy, applies
 * what waits, and marks what it tried in one store write (the edit sets `applied` by `n`
 * on the tip's copy). Nothing waiting writes nothing; a dry run prints what it would
 * apply; an unreadable file or a store failure is one line. `applied`: the entries it
 * applied (the caller re-reads its asks when any).
 * @param {{ store: { read: (file: string, opts?: { fetch?: boolean }) => string | null,
 *   write: (file: string, edit: (t: string | null) => string | null, message: string,
 *   opts?: { log?: (l: string) => void }) => string | null }, project: string, asksDir: string,
 *   now?: number, dryRun?: boolean } & HubOpts} opts with `answers` on the hub: the hub
 *   call, env, logger and hub state folder (callers pass none)
 * @returns {{ lines: string[], applied: number, marks: Mark[] }}
 */
export function answersStep({ store, project, asksDir, now, dryRun = false, hub, env, log, dir }) {
  const file = answersFileFor(project);
  const onHub = liveBackend(store, "answers") === "hub";
  const hubOpts = { hub, env, log, dir, now };
  let answers;
  try {
    answers = onHub
      ? (onHubAnswers("answers.list", { project }, hubOpts)[project] ?? parseAnswers(null))
      : parseAnswers(store.read(file, { fetch: false }), file);
  } catch (e) {
    return {
      lines: [`fleet: ${e instanceof Error ? e.message : e}; no answer applied`],
      applied: 0,
      marks: [],
    };
  }
  const waiting = answers.answers.filter((e) => !e.applied);
  if (!waiting.length) return { lines: [], applied: 0, marks: [] };
  if (dryRun)
    return {
      lines: waiting.map(
        (e) =>
          `fleet: would apply ${e.kind === "done" ? "a dismiss of" : `"${e.reply}" to`} ${e.id} from ${byText(e.by)}`,
      ),
      applied: 0,
      marks: [],
    };
  const { marks, lines } = applyAnswers(answers, { asksDir, now });
  const applied = marks.filter((m) => m.ok).length;
  if (!marks.length) return { lines, applied, marks };
  if (onHub) {
    try {
      onHubAnswers("answers.applied", { project, marks }, hubOpts);
    } catch (e) {
      lines.push(
        `fleet: couldn't mark ${project}'s answers on the hub (${e instanceof Error ? e.message : e}); its entries are tried again next tick`,
      );
    }
    return { lines, applied, marks };
  }
  const byN = new Map(marks.map(({ n, ...a }) => [n, a]));
  try {
    store.write(
      file,
      (t) => {
        const cur = parseAnswers(t, file);
        return renderAnswers({
          ...cur,
          answers: cur.answers.map((e) => (!e.applied && byN.has(e.n) ? { ...e, applied: byN.get(e.n) } : e)),
        });
      },
      `fleet: ${project}'s answers applied (${marks.map((m) => m.n).join(", ")})`,
      { log: () => {} },
    );
  } catch (e) {
    lines.push(
      `fleet: couldn't mark ${file} (${e instanceof Error ? e.message : e}); its entries are tried again next tick`,
    );
  }
  return { lines, applied, marks };
}
