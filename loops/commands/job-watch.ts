// `risa job watch` (RISA-1708): a wait that tells a role when its condition is met, so nobody polls.
// jobs keeps the wait (jobs/waits.ts) and knows only its check; here a condition's words become that
// check, and telling the role (./wait-tell.ts) its follow-up.
//
//   --for <condition> --tell <role> [--label L] [--note "<text>"]
//   [--blocked "<step>" --meanwhile "<work>"] [-- <command…>]
//       a live twin (same condition, role, note, names and worktree) starts nothing. Prints the id, then
//       the line naming the wait to run in the background. The two names, given together, say the wait
//       is by order: the step that waits and the other work under way. Only such a wait quiets the
//       dispatcher's stuck alarm and holds a dead session's reopen (RISA-5239); a bare one for an
//       orchestrator is told so
//   --stop-for <session>     stops each live wait that tells SESSION (`prd-<topic>`,
//                            `plan-<topic>`, `backlog`); prints a line per wait
//   --stop-from <worktree>   stops each live wait declared in WORKTREE (its record's `checkout`,
//                            exactly); commands/rm.sh runs both
//
// Conditions: `time:<when>` (HH:MM, an ISO time or +<n>m, fixed to an ISO time when declared),
// `cmd -- <command>`, run in the declaring worktree (RISA-2418), `commit:<text>` and
// `review:<topic>` (landing/wait-check.ts), `ci:<sha>` (ci/wait-check.ts) and `job:<id>`, another
// job's end, follow-up included (./job-over.ts, RISA-4333). Roles: messaging's.
import { randomBytes } from "node:crypto";
import { spawnSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { join, resolve } from "node:path";
import { JobRefusal, jobState, liveWait, readRecord, readRecords, startWait, stopJob } from "../jobs/door.ts";
import type { JobRecord, NewWait } from "../jobs/door.ts";
import { TOPIC_NAME, sessionOf, told, toldOf } from "../messaging/door.ts";
import type { Told } from "../messaging/door.ts";
import { nameOf } from "../roles/door.ts";
import { contextLink, keepsOneWait } from "../sessions/door.ts";
import { checkoutOf, headCommit } from "../shared/checkout.ts";
import { parseAt } from "../shared/parse-at.ts";
import { TS_HOOK_ARGS } from "../shared/ts-hook-args.ts";

type Env = Record<string, string | undefined>;

/** The command line that runs Risa's module FILE (a path from the repo's top). */
const module = (file: string) => [
  process.execPath,
  ...TS_HOOK_ARGS,
  join(import.meta.dirname, "../..", file),
];
/** The condition forms, by kind (a refusal names them). */
const FORMS = {
  commit: "commit:<text>",
  ci: "ci:<sha>",
  review: "review:<topic>",
  job: "job:<id>",
  time: "time:<when>",
  cmd: "cmd -- <command>",
};
const USAGE =
  'usage: risa job watch --for <condition> --tell backlog|coordinator|orchestrator:<topic>|planner:<topic> [--label L] [--note "<text>"] [--blocked "<step>" --meanwhile "<work>"] [-- <command…>]';
/** What a wait of a topic (an orchestrator's, a slice's) that lacks the two names is told (RISA-5126, RISA-5295). */
export const BARE =
  'this wait names no blocked step and no other work, so it quiets no stuck alarm: a wait by order adds --blocked "<the step that waits>" --meanwhile "<the other work under way>"';

/** A command's words as one readable line (a word with a space or quote JSON-quoted). */
const shownCmd = (words: string[]) =>
  words.map((w) => (w && !/[\s"'\\]/.test(w) ? w : JSON.stringify(w))).join(" ");

/**
 * A condition: `{ kind, value, cmd, text }`, TEXT its fixed form (a `time:` fixed to an
 * ISO time, so a second parse leaves it unchanged; `cmd` with its command shown). CMD is
 * the command after `--`, which only `cmd` takes. Throws a one-line JobRefusal.
 */
export function parseCondition(
  text: string,
  cmd: string[] = [],
  now = new Date(),
): { kind: string; value: string; cmd: string[]; text: string } {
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
    if (!TOPIC_NAME.test(value)) throw new JobRefusal(`--for ${t}: give review:<topic>`);
    return { kind, value, cmd: [], text: `review:${value}` };
  }
  if (kind === "job") {
    if (!/^[\w.-]+$/.test(value)) throw new JobRefusal(`--for ${t}: give job:<id>, a job's id`);
    return { kind, value, cmd: [], text: `job:${value}` };
  }
  const at = parseAt(value, now);
  if (!at) throw new JobRefusal(`--for ${t}: give time:HH:MM, time:<ISO time> or time:+<n>m`);
  return { kind, value: at, cmd: [], text: `time:${at}` };
}

/** The check of condition COND, declared in CHECKOUT at commit HEAD. */
function checkOf(
  { kind, value, cmd }: ReturnType<typeof parseCondition>,
  { checkout, head }: { checkout: string | null; head: string | null },
): NewWait["check"] {
  if (kind === "time") return { at: value };
  if (kind === "cmd") return { cmd, cwd: checkout };
  if (kind === "ci") return { cmd: [...module("ci/wait-check.ts"), value] };
  if (kind === "job") return { cmd: [...module("loops/commands/job-over.ts"), value] };
  const landing = [...module("loops/landing/wait-check.ts"), kind, value];
  if (kind === "commit") return { cmd: [...landing, ...(head ? [head] : [])] };
  return { cmd: (folder) => [...landing, join(folder, "review.json")] };
}

/** A string quoted for bash. */
const shellQuote = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

/**
 * The shell line that tells the wait's role: by the release LINK resolves to once the wait ends, as a session's hooks
 * run (context-link.sh), since the one it was declared on may refuse a config written meanwhile (RISA-6244). This
 * release's own with no LINK, or where the one it names has no such module.
 */
export function tellLine(link: string): string {
  const file = "loops/commands/wait-tell.ts";
  const own = `${module(file).map(shellQuote).join(" ")} tell "$RISA_JOB_ID"`;
  if (!link) return own;
  const linked = `t=$(readlink -f ${shellQuote(link)}) && f="\${t%/bin/risa}/${file}" && [ -f "$f" ]`;
  return `if ${linked}; then ${shellQuote(process.execPath)} "$f" tell "$RISA_JOB_ID"; else ${own}; fi`;
}

/** A wait's caller's data: the telling's facts, the topic it is for, and a wait by order's two names. */
type Data = { watch: Told; topic?: string; named?: { blocked: string; meanwhile: string } };

/**
 * The words of `risa job watch` read into the wait to start, declared in CHECKOUT (its top) on BRANCH at
 * commit HEAD. Its topic is `orchestrator:<topic>`'s, else that of a slice branch
 * (`slice/<topic>/<n>`). Throws a one-line JobRefusal.
 */
export function declare(
  args: string[],
  {
    checkout = null,
    branch = null,
    head = null,
    now = new Date(),
    link = "",
  }: {
    checkout?: string | null;
    branch?: string | null;
    head?: string | null;
    now?: Date;
    /** The linked `risa` on PATH (contextLink), "" for none. */
    link?: string;
  } = {},
): NewWait & { data: Data } {
  const opts: Record<string, string> = {};
  let i = 0;
  for (; i < args.length && args[i] !== "--"; i++) {
    const name = args[i].replace(/^--/, "");
    if (!["for", "tell", "label", "note", "blocked", "meanwhile"].includes(name) || !args[i].startsWith("--"))
      throw new JobRefusal(`unknown option ${args[i]}; ${USAGE}`);
    if (i + 1 >= args.length) throw new JobRefusal(`${args[i]} needs a value; ${USAGE}`);
    opts[name] = args[++i];
  }
  if (!opts.for || !opts.tell) throw new JobRefusal(`give --for and --tell; ${USAGE}`);
  const condition = parseCondition(opts.for, args.slice(i + 1), now);
  const role = opts.tell.trim();
  sessionOf(role, nameOf);
  const [blocked, meanwhile] = [opts.blocked?.trim() ?? "", opts.meanwhile?.trim() ?? ""];
  if (!blocked !== !meanwhile)
    throw new JobRefusal(`a wait by order names both: give --blocked and --meanwhile together; ${USAGE}`);
  const topic = /^orchestrator:(.+)$/.exec(role)?.[1] ?? /^slice\/(.+)\/\d+$/.exec(branch ?? "")?.[1];
  return {
    check: checkOf(condition, { checkout, head }),
    condition: condition.text,
    then: tellLine(link),
    label: opts.label?.trim() || condition.kind,
    about: `for ${condition.text}, tell ${role}`,
    data: {
      watch: {
        tell: role,
        note: opts.note?.trim() ?? "",
        since: head,
        ...(checkout ? { checkout } : {}),
        tellKey: randomBytes(8).toString("hex"),
      },
      ...(topic ? { topic } : {}),
      ...(blocked ? { named: { blocked, meanwhile } } : {}),
    },
  };
}

/** Whether RECORD, reading STATE, is a live wait for the same condition, role, note and names, declared in the same checkout. */
export function sameWatch(record: JobRecord, state: string, { condition, data }: ReturnType<typeof declare>) {
  const [ours, theirs] = [data.watch, toldOf(record)];
  return (
    liveWait(record, state) &&
    record.watch?.condition === condition &&
    theirs.tell === ours.tell &&
    theirs.note === ours.note &&
    JSON.stringify(record.data?.named ?? null) === JSON.stringify(data.named ?? null) &&
    theirs.checkout === ours.checkout
  );
}

/** The branch CWD's checkout has checked out, or null (detached, outside a repo). */
function branchOf(cwd: string) {
  const r = spawnSync("git", ["symbolic-ref", "--quiet", "--short", "HEAD"], { cwd, encoding: "utf8" });
  return r.status === 0 ? r.stdout.trim() : null;
}

/**
 * `watch --stop-for <session>` / `--stop-from <worktree>`: stops each live wait that
 * tells SESSION (messaging's `told`), or whose record's `checkout` is WORKTREE exactly (a
 * realpath when it exists); `stop` prints a line for each.
 */
export function stopWatches(
  args: string[],
  env: Record<string, string | undefined>,
  cwd: string,
  out: (s: string) => void,
) {
  const [flag, value] = args;
  if (!value || args.length > 2) throw new JobRefusal(USAGE);
  const records = readRecords({ env, cwd });
  let picked: JobRecord[];
  if (flag === "--stop-for") picked = told(records, value, nameOf);
  else {
    let where = resolve(cwd, value);
    try {
      where = realpathSync(where);
    } catch {
      // fallback: gone already, so its path as given
    }
    picked = records.filter((r: JobRecord) => r.watch && r.checkout === where && liveWait(r, jobState(r)));
  }
  for (const r of picked) stopJob(r.id, { env, cwd, out });
}

/** `risa job watch`: returns the exit code. */
export function jobWatch(args: string[], env: Env, cwd: string, out: (s: string) => void): number {
  if (args[0] === "--stop-for" || args[0] === "--stop-from") {
    stopWatches(args, env, cwd, out);
    return 0;
  }
  const link = contextLink(join(import.meta.dirname, ".."), env.PATH);
  const wait = declare(args, {
    ...{ checkout: checkoutOf(cwd), branch: branchOf(cwd), head: headCommit(cwd) },
    link,
  });
  // A mistyped id would read as a job long gone, so over.
  const job = /^job:(.+)$/.exec(wait.condition)?.[1];
  if (job && !readRecord({ env, cwd }, job))
    throw new JobRefusal(`--for job:${job}: no such job (\`risa job list --all\`)`);
  const twin = readRecords({ env, cwd }).find((r: JobRecord) => sameWatch(r, jobState(r), wait));
  if (twin) console.error(`job ${twin.id} (already running: attached)`);
  const id = twin?.id ?? startWait(wait, { env, cwd });
  if (wait.data.topic && !wait.data.named) console.error(BARE);
  out(`${id}\nrun \`risa ${keepsOneWait(env, cwd) ? "wait any" : `job wait ${id}`}\` in the background\n`);
  return 0;
}
