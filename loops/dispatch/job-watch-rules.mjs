// The pure rules of a wait (RISA-1708), apart from job-watch.ts so the job modules
// (job.mjs, job-tick.mjs) can import them and still run alone: this module imports only
// those two (job-agent.test.mjs, dispatch-fixture.mjs). job-watch.ts re-exports it.
// It reads `declare`'s arguments, the role table, the live, twin and untold rules, the
// message text and the result line; see job-watch.ts for the record's fields.
import { fileURLToPath } from "node:url";
import { JobRefusal, exitOf, jobState, runnerAlive, settledOf } from "./job.mjs";
import { parseAt } from "./job-tick.mjs";
import { headOf } from "../shared/is-main.mjs";

/** The watch module: a wait's command (its poll) and follow-up (its tell) run it. */
const SELF = fileURLToPath(new URL("./job-watch.ts", import.meta.url));
/** The line a met poll prints; the tell reads the result after it. */
export const RESULT_PREFIX = "wait met: ";
/** The longest result and note a message carries. */
const MAX_RESULT = 300;
const MAX_NOTE = 1000;
/** The condition forms, by kind (a refusal names them). */
const FORMS = {
  commit: "commit:<text>",
  ci: "ci:<sha>",
  review: "review:<topic>",
  time: "time:<when>",
  cmd: "cmd -- <command>",
};
const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const USAGE =
  'usage: risa job watch --for <condition> --tell backlog|orchestrator:<topic>|planner:<topic> [--label L] [--note "<text>"] [-- <command…>]';

/** A command's words as one readable line (a word with a space or quote JSON-quoted). @param {string[]} words */
const shownCmd = (words) => words.map((w) => (w && !/[\s"'\\]/.test(w) ? w : JSON.stringify(w))).join(" ");

/**
 * A condition: `{ kind, value, cmd, text }`, TEXT its fixed form (a `time:` fixed to an
 * ISO time, so a second parse leaves it unchanged; `cmd` with its command shown). CMD is
 * the command after `--`, which only `cmd` takes. Throws a one-line JobRefusal.
 * @param {string} text @param {string[]} [cmd] @param {Date} [now]
 * @returns {{ kind: string, value: string, cmd: string[], text: string }}
 */
export function parseCondition(text, cmd = [], now = new Date()) {
  const t = String(text ?? "").trim();
  const kind = t === "cmd" ? "cmd" : t.includes(":") ? t.slice(0, t.indexOf(":")) : t;
  const value = t.slice(kind.length + 1);
  if (!Object.hasOwn(FORMS, kind))
    throw new JobRefusal(`unknown condition ${t || "(none)"}: give ${Object.values(FORMS).join(" or ")}`);
  if (kind !== "cmd" && cmd.length)
    throw new JobRefusal(`a command after -- belongs to --for cmd, not ${kind}`);
  if (kind === "cmd") {
    if (t !== "cmd") throw new JobRefusal(`--for ${t}: give --for cmd -- <command>`);
    if (!cmd.length) throw new JobRefusal("--for cmd: give the command after --");
    return { kind, value: "", cmd: [...cmd], text: `cmd -- ${shownCmd(cmd)}` };
  }
  if (kind === "commit") {
    if (!value.trim()) throw new JobRefusal("--for commit: give commit:<text>, the text a subject holds");
    return { kind, value: value.trim(), cmd: [], text: `commit:${value.trim()}` };
  }
  if (kind === "ci") {
    if (!/^[0-9a-f]{7,40}$/i.test(value)) throw new JobRefusal(`--for ${t}: give ci:<sha>, a commit's SHA`);
    return { kind, value: value.toLowerCase(), cmd: [], text: `ci:${value.toLowerCase()}` };
  }
  if (kind === "review") {
    if (!NAME.test(value)) throw new JobRefusal(`--for ${t}: give review:<topic>`);
    return { kind, value, cmd: [], text: `review:${value}` };
  }
  const at = parseAt(value, now);
  if (!at) throw new JobRefusal(`--for ${t}: give time:HH:MM, time:<ISO time> or time:+<n>m`);
  return { kind, value: at, cmd: [], text: `time:${at}` };
}

/**
 * The session a role tells: `backlog` (its mailbox is the project's), `prd-<topic>`,
 * `plan-<topic>`. Throws a one-line JobRefusal on any other.
 * @param {string} role
 */
export function sessionOf(role) {
  const r = String(role ?? "").trim();
  if (r === "backlog") return "backlog";
  const m = /^(orchestrator|planner):(.+)$/.exec(r);
  if (m && NAME.test(m[2])) return `${m[1] === "orchestrator" ? "prd" : "plan"}-${m[2]}`;
  throw new JobRefusal(
    `unknown role ${r || "(none)"}: give backlog, orchestrator:<topic> or planner:<topic>`,
  );
}

/** A string quoted for bash. @param {string} s */
const shellQuote = (s) => `'${s.replace(/'/g, `'\\''`)}'`;

/**
 * `job watch`'s arguments read: the poll's command line (the fixed condition on it), its
 * directory (MAIN, the main checkout), the follow-up (the tell), the default label (the
 * condition's kind), re-arm on, the record's `watch`, and `topic` for
 * `orchestrator:<topic>` or a declarer on a slice branch (BRANCH `slice/<topic>/<n>`).
 * HEAD, the declarer's commit, is `since`. Throws a one-line JobRefusal.
 * @param {string[]} args
 * @param {{ main: string, branch?: string | null, head?: string | null, now?: Date, node?: string }} ctx
 */
export function declare(
  args,
  { main, branch = null, head = null, now = new Date(), node = process.execPath },
) {
  /** @type {Record<string, string>} */ const opts = {};
  let i = 0;
  for (; i < args.length && args[i] !== "--"; i++) {
    const name = args[i].replace(/^--/, "");
    if (!["for", "tell", "label", "note"].includes(name) || !args[i].startsWith("--"))
      throw new JobRefusal(`unknown option ${args[i]}; ${USAGE}`);
    if (i + 1 >= args.length) throw new JobRefusal(`${args[i]} needs a value; ${USAGE}`);
    opts[name] = args[++i];
  }
  if (!opts.for || !opts.tell) throw new JobRefusal(`give --for and --tell; ${USAGE}`);
  const condition = parseCondition(opts.for, args.slice(i + 1), now);
  sessionOf(opts.tell);
  const role = opts.tell.trim();
  const orchestrator = /^orchestrator:(.+)$/.exec(role);
  const slice = /^slice\/(.+)\/\d+$/.exec(String(branch ?? ""));
  const topic = orchestrator?.[1] ?? slice?.[1] ?? null;
  const pollFor = condition.kind === "cmd" ? ["cmd", "--", ...condition.cmd] : [condition.text];
  const since = condition.kind === "commit" && head ? ["--since", head] : [];
  return {
    cmd: [node, SELF, "poll", ...since, "--for", ...pollFor],
    cwd: main,
    then: `${shellQuote(node)} ${shellQuote(SELF)} tell "$RISA_JOB_ID"`,
    label: opts.label?.trim() || condition.kind,
    rearm: true,
    watch: { condition: condition.text, tell: role, note: opts.note?.trim() ?? "", since: head },
    ...(topic ? { topic } : {}),
  };
}

/**
 * Whether a record is a live wait: a watch record reading `running`, or `lost` (its
 * runner is gone and the tick is about to re-arm it), with no `watch.stopAsked`. STATE
 * is the record's read state (job.mjs jobState). The one rule for which waits are live.
 * @param {any} record @param {string} state
 */
export const live = (record, state) =>
  Boolean(record?.watch) && !record.watch.stopAsked && (state === "running" || state === "lost");

/**
 * Whether RECORD is a twin of DECLARED (declare's output): a live wait with the same
 * condition, role and note.
 * @param {any} record @param {string} state @param {{ watch: { condition: string, tell: string, note?: string } }} declared
 */
export const sameWatch = (record, state, declared) =>
  live(record, state) &&
  record.watch.condition === declared.watch.condition &&
  record.watch.tell === declared.watch.tell &&
  (record.watch.note ?? "") === (declared.watch.note ?? "");

/**
 * The ended waits nobody was told of: `done` or `failed` watch records with no
 * `watch.toldAt`, `stopAsked` or `tellGaveUp`, whose follow-up has settled or whose
 * runner is gone (ALIVE: the runner's liveness), so a tell still running is left alone.
 * @param {any[]} records @param {(record: any) => boolean} alive
 */
export const untold = (records, alive) =>
  records.filter(
    (r) =>
      r?.watch &&
      (r.state === "done" || r.state === "failed") &&
      !r.watch.toldAt &&
      !r.watch.stopAsked &&
      !r.watch.tellGaveUp &&
      (settledOf(r) || !alive(r)),
  );

/** A role's session, or null when it names none. @param {string} role */
const sessionOrNull = (role) => {
  try {
    return sessionOf(role);
  } catch {
    return null;
  }
};

/**
 * The live waits whose role resolves to SESSION. STATEOF reads a record's state.
 * @param {any[]} records @param {string} session @param {(record: any) => string} [stateOf]
 */
export const told = (records, session, stateOf = (r) => jobState(r, runnerAlive(r))) =>
  records.filter((r) => r?.watch && sessionOrNull(r.watch.tell) === session && live(r, stateOf(r)));

/** A text cut to MAX characters. @param {string} s @param {number} max */
const cut = (s, max) => (s.length > max ? `${headOf(s, max - 1)}…` : s);

/**
 * The message a tell writes for an ended record, or null for one that tells nothing.
 * @param {any} record @param {string} result
 */
export function tellText(record, result) {
  const note = record.watch?.note ? ` ${cut(record.watch.note, MAX_NOTE)}` : "";
  const label = record.label || "wait";
  if (record.state === "done")
    return `wait ${record.id} (${label}) ended: ${cut(result, MAX_RESULT)}.${note}`;
  if (record.state === "failed")
    return `wait ${record.id} (${label}) failed (exit ${exitOf(record)}): risa job show ${record.id}.${note}`;
  return null;
}

/** The result a poll printed in its log, or null. @param {string} log */
export function resultOf(log) {
  const lines = String(log ?? "").split("\n");
  for (let k = lines.length - 1; k >= 0; k--)
    if (lines[k].startsWith(RESULT_PREFIX)) return lines[k].slice(RESULT_PREFIX.length).trim();
  return null;
}

const STORE_ID = /^wait:([A-Za-z0-9][A-Za-z0-9._-]*):([0-9a-f]+)$/;

/**
 * Whether MESSAGE is a local wait's: marked `via: "wait"`, its storeId `wait:<id>:<key>`
 * naming a watch record READRECORD finds with that `watch.tellKey`. Another project's
 * message can't know a local key.
 * @param {any} message @param {(id: string) => any} readRecordOf
 */
export function waitMessage(message, readRecordOf) {
  if (message?.via !== "wait") return false;
  const m = STORE_ID.exec(String(message.storeId ?? ""));
  if (!m) return false;
  const record = readRecordOf(m[1]);
  return Boolean(record?.watch?.tellKey) && record.watch.tellKey === m[2];
}
