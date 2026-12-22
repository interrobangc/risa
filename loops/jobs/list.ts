// `risa job list` and `risa job show` (RISA-4773). `list --json` is read by other projects: an
// array of rows, each with its `format`. A caller's `data` prints as fields of the record under
// their own names.
import { readFileSync, realpathSync } from "node:fs";
import { basename } from "node:path";
import { callerOwner, checkoutOf, mainCheckout } from "../shared/checkout.ts";
import {
  JobRefusal,
  JobUsageError,
  ageOf,
  inCheckout,
  jobsDir,
  listed,
  logPath,
  readRecord,
  readRecords,
  tailLines,
  withState,
} from "./record.ts";
import type { JobRecord } from "./record.ts";

/** The words of `risa job list` and `risa job show`; dispatch/job.ts builds the whole usage from them. */
export const LIST_USAGE = "list [--mine] [--all] [--json [--tail <n>]] [--id <id>…]";
export const SHOW_USAGE = "show <id>";
/** The version of a `list --json` row's shape, on each row: raised when a field a reader has changes. */
const LIST_FORMAT = 1;

/** The fields jobs itself writes or prints: a caller's `data` never gives one of these. */
const OWN_FIELDS = new Set([
  ...["id", "kind", "label", "cmd", "cwd", "checkout", "owner", "head", "started", "ended", "state", "at"],
  ...["runnerPid", "runnerCmd", "pid", "exit", "signal", "commandExit", "then", "watch", "about", "shown"],
  ...["rearm", "rearmed", "rearmedAt", "reported", "data", "format", "tail", "log"],
]);

/** The fields of `watch` jobs itself writes: a caller's `data.watch` never gives one of these. */
const OWN_WATCH = new Set(["condition", "stopAsked", "reapAt"]);

const isFields = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/**
 * A record as printed: its caller's `data` as fields beside jobs' own, one level into a wait's
 * `watch` too, never over a field of jobs' own.
 */
export function withData(record: JobRecord): JobRecord {
  const { data, ...own } = record;
  if (!isFields(data)) return record;
  const theirs = Object.entries(data).filter(([k]) => !OWN_FIELDS.has(k) && !Object.hasOwn(own, k));
  const watched = isFields(data.watch) ? Object.entries(data.watch).filter(([k]) => !OWN_WATCH.has(k)) : [];
  const watch = isFields(own.watch) ? { ...Object.fromEntries(watched), ...own.watch } : own.watch;
  return { ...(own as JobRecord), ...(watch ? { watch } : {}), ...Object.fromEntries(theirs) };
}

/**
 * `list`: one line a job (id, state, age, checkout, label), or the records as JSON, a row
 * each with `format`;
 * `--mine` keeps the caller's owner's jobs started in the caller's checkout. The
 * checkout reads as its folder's name, `main` for the main checkout.
 */
export function list(
  args: string[],
  env: Record<string, string | undefined>,
  cwd: string,
  out: (s: string) => void,
) {
  const flags = new Set();
  const ids: string[] = [];
  let tail: number | null = null;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "--id" && i + 1 < args.length) ids.push(args[++i]);
    else if (a === "--tail") {
      const n = args[++i] ?? "";
      if (!/^[1-9][0-9]*$/.test(n))
        throw new JobUsageError(`--tail ${n}: give a positive integer; usage: risa job ${LIST_USAGE}`);
      tail = Number(n);
    } else if (["--mine", "--all", "--json"].includes(a)) flags.add(a);
    else throw new JobRefusal(`unknown option ${a}; usage: risa job ${LIST_USAGE}`);
  }
  if (tail !== null && !flags.has("--json"))
    throw new JobUsageError(`--tail needs --json; usage: risa job ${LIST_USAGE}`);
  const dir = jobsDir(env, cwd);
  const mine = flags.has("--mine");
  const owner = mine ? callerOwner(env, cwd) : null;
  const checkout = mine ? checkoutOf(cwd) : null;
  const now = Date.now();
  // --id reads only the named records, never the whole folder (RISA-2159); a missing one is left out.
  const records = ids.length
    ? [...new Set(ids)]
        .filter((id) => /^[A-Za-z0-9._-]+$/.test(id) && !id.startsWith("."))
        .map((id) => readRecord(dir, id))
        .filter(Boolean)
    : readRecords(dir);
  const theirs = records
    .map(withState)
    .filter((j: JobRecord) => !mine || (j.owner === owner && inCheckout(j, checkout)));
  const jobs = theirs.filter((j: JobRecord) => listed(j, ids.length > 0 || flags.has("--all")));
  if (flags.has("--json")) {
    const n = tail;
    const rows = jobs.map((j: JobRecord) => ({
      format: LIST_FORMAT,
      ...withData(j),
      ...(n === null ? {} : { tail: tailLines(logPath(dir, j.id), n) }),
    }));
    return out(`${JSON.stringify(rows, null, 2)}\n`);
  }
  const main = mainCheckout(cwd);
  const mainReal = main ? realpathSync(main) : null;
  for (const j of jobs) {
    const state = j.state === "waiting" ? `waiting until ${j.at}` : j.state;
    const where = j.checkout ?? j.cwd ?? "";
    const name = where && where === mainReal ? "main" : basename(where) || "?";
    const about = j.about ? `  (${j.about})` : "";
    out(`${j.id}  ${state}  ${ageOf(now - Date.parse(j.started))}  ${name}  ${j.label}${about}\n`);
  }
  const hidden = theirs.length - jobs.length;
  if (hidden) out(`${hidden} ended: risa job list${mine ? " --mine" : ""} --all lists them\n`);
}

/** `show`: the record's fields and the log's last 30 lines. */
export function show(
  args: string[],
  env: Record<string, string | undefined>,
  cwd: string,
  out: (s: string) => void,
) {
  const id = args[0];
  if (!id || args.length > 1) throw new JobRefusal(`usage: risa job ${SHOW_USAGE}`);
  const dir = jobsDir(env, cwd);
  const record = readRecord(dir, id);
  if (!record) throw new JobRefusal(`no job ${id} in ${dir}`);
  for (const [k, v] of Object.entries(withData(withState(record)))) {
    if (k === "then") {
      out(`then: ${v.cmd}\n`);
      out(
        `then.exit: ${typeof v.exit === "number" ? v.exit : record.state === "stopped" ? "none (stopped)" : "pending"}\n`,
      );
    } else if (k === "watch" && v && typeof v === "object")
      for (const [wk, wv] of Object.entries(v)) out(`watch.${wk}: ${String(wv)}\n`);
    else out(`${k}: ${Array.isArray(v) ? JSON.stringify(v) : String(v)}\n`);
  }
  const log = logPath(dir, id);
  out(`log: ${log}\n`);
  let text = "";
  try {
    text = readFileSync(log, "utf8");
  } catch {
    // fallback: no output yet
  }
  const lines = text.split("\n");
  if (lines.at(-1) === "") lines.pop();
  if (lines.length) out(`----- last ${Math.min(30, lines.length)} lines\n${lines.slice(-30).join("\n")}\n`);
}
