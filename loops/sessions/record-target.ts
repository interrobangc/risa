// record-target.ts: which process or record a call means: the process `end <name>` and `rotate <topic>`
// may end, the record a claude adopts or takes back, the calling shell's own. Never a guess.
import { conversationOf, isOurs, oursAbove } from "../providers/door.ts";
import { cwdOf, isGone, processOf, processTable } from "../shared/processes.ts";
import type { ProcTable } from "../shared/processes.ts";
import { isHosted, isLive, pidLive, recordLive, wrappedAs } from "./liveness.ts";
import { readRecords, takenBy, writeRecord } from "./record.ts";
import type { SessionRecord } from "./record.ts";

/**
 * Which process `end <name>` ends (B-810: a reopened session's record
 * once named an older pid, and end killed that instead of the live session).
 *
 * The record's pid only while the record is live and the pid is a claude
 * process of this session: under `session.sh <name>`, running in the
 * record's dir (a session whose wrapper is gone), or the caller's own ancestor
 * claude (a session ending itself, `bye`). Otherwise the one live claude
 * right under `session.sh <name>` in the record's dir: a reopen whose record
 * still names the old pid. Two such sessions, or a pid that isn't the
 * session's, are refused: it never ends a process it can't tie to the session.
 *
 * With `twins` (RISA-1965: a duplicate started before RISA-1961's start claim), a live
 * record of the session's own claude beside other claudes under `session.sh <name>` in
 * its dir is the target, those others its twins (`end <name> --twins` ends them, the
 * record's kept); a record that isn't the session's is still refused: nothing says which is.
 *
 * A plain session's record (session.sh --plain) names any command, not a claude: its
 * live pid is the session's under `session.sh <name>` or in the record's dir, and a
 * claude the command itself runs is never taken for the session.
 */
export function endTarget(
  name: string,
  record: SessionRecord | null,
  {
    live,
    table,
    env,
    cwdOf,
    caller = null,
    twins = false,
  }: {
    live: boolean;
    table: ProcTable;
    /** Where the program's command is looked up. */
    env?: NodeJS.ProcessEnv;
    cwdOf: (pid: number) => string | null;
    caller?: number | null;
    twins?: boolean;
  },
): { pid: number; how: "record" | "reopened"; twins?: number[] } | { ended: true } | { refuse: string } {
  const dir = record?.dir;
  const isClaude = (pid: number) => isOurs(table.get(pid)?.args ?? "", { env });
  const inDir = (pid: number) => !!dir && cwdOf(pid) === dir;
  const ofSession = (pid: number) =>
    isClaude(pid) && (pid === caller || wrappedAs(pid, table, env) === name || inDir(pid));
  const pid = record?.pid ?? 0;
  if (record?.plain) {
    if (!live) return { ended: true };
    if (wrappedAs(pid, table, env) === name || inDir(pid)) return { pid, how: "record" };
    return {
      refuse: `pid ${pid} in ${name}'s record is neither under session.sh ${name} nor in ${dir ?? "its record's dir"}: refusing to end it`,
    };
  }
  const recordOk = live && pid > 0 && ofSession(pid);
  const wrapped = [...table.keys()].filter(
    (p) => isClaude(p) && wrappedAs(p, table, env) === name && (!dir || inDir(p)),
  );
  const others = wrapped.filter((p) => p !== pid);
  if (recordOk && !others.length) return { pid, how: "record" };
  if (recordOk && twins) return { pid, how: "record", twins: others };
  if (others.length > 1 || (recordOk && others.length))
    return {
      refuse: `${name} has more than one live claude (pids ${[...new Set([...(recordOk ? [pid] : []), ...others])].join(", ")}): refusing to guess which to end; \`risa end ${name} --twins\` ends all but the recorded one`,
    };
  if (others.length === 1) return { pid: others[0] as number, how: "reopened" };
  if (!live) return { ended: true };
  const row = table.get(pid);
  const what = !row
    ? "no such process"
    : isClaude(pid)
      ? `a claude neither under session.sh ${name}, nor in ${dir ?? "its record's dir"}, nor this shell's own`
      : `it runs ${row.args.slice(0, 80)}`;
  return { refuse: `pid ${pid} in ${name}'s record isn't its claude (${what}): refusing to end it` };
}

/**
 * The session `rotate <topic>` ends (RISA-4268: from a coordinator's shell in the PRD worktree it
 * ended the coordinator): NAME's live record's pid (RECORDPID) whenever there is one; else the
 * calling shell's ancestor claude, unless that claude has a live record of its own under another
 * name: then a refusal naming both, never that other session's claude.
 */
export function namedTarget(
  name: string,
  {
    recordPid,
    ancestor,
    records,
    live,
  }: {
    recordPid: number | null;
    ancestor: number | null;
    records: { name: string; record: SessionRecord | null }[];
    live: (record: SessionRecord) => boolean;
  },
): { pid: number; how: "record" | "ancestor" } | { refuse: string } | { none: true } {
  if (recordPid) return { pid: recordPid, how: "record" };
  if (!ancestor) return { none: true };
  const other = records.find(({ name: n, record }) => n !== name && record?.pid === ancestor && live(record));
  if (other)
    return {
      refuse: `no live record ${name}, and this shell's claude (pid ${ancestor}) is ${other.name}'s session, not ${name}'s: refusing to end it`,
    };
  return { pid: ancestor, how: "ancestor" };
}

/**
 * The record a claude with no live record adopts (RISA-1319: a session reopened
 * by hand after its record ended, so `rotate --self` finds itself). Of the
 * records whose dir is the claude's cwd: none live of another pid, and the
 * ended or dead ones all of one kind; the latest started of those. Never a guess. PID is the
 * calling claude.
 */
export function adoptRecord(
  pid: number,
  records: { name: string; record: SessionRecord }[],
  { cwd, live }: { cwd: string | null; live: (record: SessionRecord) => boolean },
): { name: string } | { refuse: string } | { none: true } {
  if (!cwd) return { none: true };
  const here = records.filter(({ record }) => record?.dir === cwd);
  const taken = here.filter(({ record }) => record.pid !== pid && live(record));
  if (taken.length)
    return {
      refuse: `${cwd} has a live session record of another claude (${taken.map((r) => `${r.name}, pid ${r.record.pid}`).join("; ")}): refusing to adopt one`,
    };
  const free = here.filter(({ record }) => !live(record));
  if (!free.length) return { none: true };
  const kinds = [...new Set(free.map(({ record }) => record.kind || "unknown"))];
  if (kinds.length > 1)
    return {
      refuse: `${cwd} has ended session records of more than one kind (${free.map((r) => `${r.name}: ${r.record.kind || "unknown"}`).join(", ")}): refusing to guess which to adopt`,
    };
  const at = (r: SessionRecord) => {
    const t = Date.parse(r.started ?? "");
    return Number.isNaN(t) ? -Infinity : t;
  };
  const best = free.reduce((a, b) => (at(b.record) > at(a.record) ? b : a));
  return { name: best.name };
}

/**
 * The record of a claude the daemon resumed under a new pid (RISA-4166): the one record whose
 * sessionId is ID, the claude's own, and that isn't live under another pid; else none (no id, no
 * such record) or a refusal (two such records). Never a guess. PID is the calling claude.
 */
export function resumedRecord(
  pid: number,
  id: string | null,
  records: { name: string; record: SessionRecord }[],
  live: (record: SessionRecord) => boolean,
): { name: string } | { refuse: string } | { none: true } {
  if (!id) return { none: true };
  const hits = records.filter(
    ({ record }) => record?.sessionId === id && (record.pid === pid || !live(record)),
  );
  if (hits.length > 1)
    return {
      refuse: `session ${id} is in more than one record (${hits.map((r) => r.name).join(", ")}): refusing to guess which is this claude's`,
    };
  return hits[0] ? { name: hits[0].name } : { none: true };
}

/**
 * The record of the claude PID among RECORDS: the live one naming its pid, else the one of its
 * session id (resumedRecord), whose pid is STALE: the daemon restarted the session under PID
 * (RISA-4608). Undefined: none, or two of that id. It writes nothing (takenBy gives the fields).
 */
export function recordOfClaude(
  pid: number,
  records: { name: string; record: SessionRecord }[],
  { args, env = process.env }: { args: string; env?: NodeJS.ProcessEnv },
): { name: string; record: SessionRecord; stale: boolean } | undefined {
  const own = records.find(({ record }) => record?.pid === pid && recordLive(record));
  if (own) return { ...own, stale: false };
  const r = resumedRecord(pid, conversationOf(args, env), records, pidLive);
  const hit = "name" in r ? records.find(({ name }) => name === r.name) : undefined;
  return hit && { ...hit, stale: true };
}

/**
 * Puts the calling hook's claude in NAME's RECORD when the daemon restarted the session under a
 * new pid (RISA-4608): the record's conversation is SESSIONID, its pid is gone, and it hasn't
 * ended, signed off or begun to rotate. The record's pid now, for a later write's ifPid. The
 * process table is read only for a gone pid. OWNPID stands in for the walk (tests).
 */
export function retakeRecord(
  dir: string,
  name: string,
  record: SessionRecord,
  sessionId: unknown,
  ownPid = () => oursAbove(process.pid, processTable(), { background: true }),
): number | undefined {
  const old = record.pid;
  if (!old || record.ended || record.bye || record.rotating || !isHosted(record)) return old;
  if (!sessionId || record.sessionId !== sessionId || !isGone(old)) return old;
  const pid = ownPid();
  if (!pid || pid === old) return old;
  return writeRecord(dir, name, takenBy(pid), { ifPid: old }) ? pid : old;
}

/**
 * The live record in DIR of the calling shell's ancestor claude, or why there is none. With no
 * live one it takes the record of a session the daemon resumed under a new pid, by its session
 * id (RISA-4166), else adopts one reopened by hand after its record ended (adoptRecord): that
 * record is given the claude's pid, said on stderr.
 */
export function callerRecord(
  dir: string,
): { name: string; record: SessionRecord; pid: number } | { refuse: string } {
  const p = oursAbove(process.pid, processTable(), { background: true });
  if (!p) return { refuse: "this shell isn't under a claude process" };
  const proc = processOf(p);
  const records = readRecords(dir);
  const hit = records.find(({ record }) => record?.pid === p && isLive(record, proc));
  if (hit) return { ...hit, pid: p };
  const id = conversationOf(processTable().get(p)?.args ?? "", process.env);
  const resumed = resumedRecord(p, id, records, pidLive);
  const a = "none" in resumed ? adoptRecord(p, records, { cwd: cwdOf(p), live: pidLive }) : resumed;
  const none = `its claude (pid ${p}) has no live session record`;
  if ("refuse" in a) return { refuse: `${none}; ${a.refuse}` };
  if (!("name" in a)) return { refuse: none };
  const record = writeRecord(dir, a.name, takenBy(p, proc?.startedMs)) as SessionRecord;
  console.error(`caller: adopted ${a.name}'s record for its claude (pid ${p})`);
  return { name: a.name, record, pid: p };
}
