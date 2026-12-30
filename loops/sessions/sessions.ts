// Session records: .loops/.sessions/<name>.json, one per session started
// through session.sh: an orchestrator, planner, backlog, hotfix, recovery or inbox
// session (pid, kind, topic, started, command, model, remote, dir, auto, managed (the dispatcher started it), rotating,
// persona (one stepped off its hash, captain.ts's machinePersona), session (a hotfix's Claude conversation id), by (who started a hotfix: `risa hotfix --by`), ended and exit once it has exited, and bye when it signed off with `risa bye`). A record
// stays after its session exits and goes with its worktree (commands/rm.sh), so "no
// live session" is a pid check.
//
// The pure part decides; the CLI gathers the facts (ps) and acts.
//
//   - isLive(record, proc, now): a record is live while it has no `ended`, its
//     pid exists and that process started when the record says (within
//     START_SLACK_MS), so a reused pid isn't taken for the session.
//   - Which processes are an agent program's, and the calling shell's own, are the providers'
//     door's to say (oursAbove, isOurs): here a session's name is read off session.sh's line.
//   - endTarget(name, record, facts): the claude process `end <name>`
//     may end (B-810): the record's pid only while it is a claude process of
//     that session (under `session.sh <name>`, or running in the record's dir),
//     else the one live claude under `session.sh <name>` in that dir (a reopen
//     the record doesn't name), else a refusal: never another process. A plain
//     record's (session.sh --plain, any command) is its pid alone, tied the same way.
//   - adoptRecord(pid, records, { cwd, live }): the record a claude with no live
//     record adopts (`caller`, B-1319: a session reopened by hand after its
//     record ended): the one ended or dead record whose dir is its cwd, the
//     latest started of one kind; a live record of another claude there, or
//     candidates of two kinds, are refused.
//   - resumedRecord(pid, id, records, live): a
//     claude the daemon resumed under a new pid (RISA-4166) finds the record of
//     its session id (its `--resume <id>`, else CLAUDE_CODE_SESSION_ID), which
//     `caller` takes before adoptRecord; recordOfClaude gives `bye` and the
//     session requests the same, by pid first, and retakeRecord (the hooks')
//     puts the new pid in the record (RISA-4608).
//   - liveState(record, opts) / recordLive(record, opts): whether a record's
//     session runs now, by its pid or, for a headless record whose pid is
//     gone, its program's word (RISA-3329): the reader status, `message --to`
//     and `messages --wait` share.
//
// CLI (RISA_SESSIONS_DIR: the records' folder, default .loops/.sessions of
// the main checkout):
//   node sessions.ts set <name> key=value…   merge fields into the record (made
//                                             if missing); pid and exit are
//                                             numbers, auto, managed, builder,
//                                             plain and rotating booleans; key= removes
//                                             the key; --if-pid <pid> (before
//                                             the fields) writes only while the
//                                             record's pid is PID, else exit 3
//                                             and leaves it (a wrapper ending a
//                                             session a newer one replaced);
//                                             --release <pid> (after it) then drops
//                                             the start claim PID holds (session.sh's
//                                             record and release in one step);
//                                             after the fields, --in <dir>: exit 4, the
//                                             fields written, where DIR's worktree is being
//                                             removed, in words on stderr
//   node sessions.ts get <name> [<key>]      the record as JSON, or with KEY that
//                                             field's value (an empty line when
//                                             unset; a hotfix's `by`) (exit 1: none;
//                                             3: one that can't be read)
//   node sessions.ts drop <name>            removes the record (rm.sh, with its worktree)
//   node sessions.ts list [--json]           every record, live or ended
//   node sessions.ts idle-down [<loops>]     each topic down since its session was ended idle
//                                             (idle-end.ts): topic, when, what brings it back
//   node sessions.ts live <name>             its pid when live (exit 1 if not)
//   node sessions.ts not-ended <name> <id>   takes back what the end ID (endMark) marked on a
//                                             session it didn't end (record.ts takeBackEnd)
//   node sessions.ts ancestor [<pid>]        the ancestor claude's pid (from the
//                                             CLI's parent by default; exit 1: none)
//   node sessions.ts self [<name>]           the calling session: "<pid> record"
//                                             when NAME's record is live, else
//                                             "<pid> ancestor" (exit 1: neither);
//                                             with --named, an ancestor that is another
//                                             live record's claude is refused (exit 3,
//                                             saying why: namedTarget)
//   node sessions.ts target <name> [--twins] the process `end <name>` ends
//                                             (endTarget): "<pid> record" (then
//                                             with --twins "<pid> twin" per twin), or
//                                             "<pid> reopened <stale pid>" (the
//                                             record is set to that pid first);
//                                             exit 4: it has ended; exit 1: refused,
//                                             saying why
//   node sessions.ts caller                  the live record of the calling shell's
//                                             ancestor claude: "<name>\t<kind>\t<pid>\t<topic>"
//                                             (exit 1, saying why: no ancestor, or
//                                             it has no live record); with none,
//                                             it takes the record of its session
//                                             id (resumedRecord), else adopts the
//                                             ended record of its
//                                             claude's cwd (adoptRecord), set to
//                                             its pid as target's reopen does,
//                                             saying so on stderr
//   node sessions.ts claim <name> <pid> [--alone start|rotation] [--ending <pid>]
//                                             the start claim (RISA-1961): wrapper PID
//                                             (session.sh's own) takes <name>.pending,
//                                             before its slow steps; exit 3, naming
//                                             the other pid, when another live wrapper
//                                             holds it or a live record started since
//                                             PID did (a second start lost the race);
//                                             with --alone also for any live session or
//                                             rotation under way, saying which (startHolder;
//                                             `rotation`: the rotation's own start);
//                                             --ending: a close's, of the session at
//                                             that pid, which never holds it (rotate.sh)
//   node sessions.ts release <name> <pid>    drops the claim while PID holds it
//   node sessions.ts pending <name>          the pid of a live wrapper still starting
//                                             NAME (exit 1: none)
// The claude name is basename($RISA_CLAUDE_BIN), default claude (host.ts).
//
// Under Vitest (VITEST set, and inherited by every script a test runs), a write
// to a `.loops/.sessions` outside the OS temp dir is refused (B-871): a test
// that forgets to name its own records' folder, and inherits the session's (the
// real one, which session.sh exports), fails instead of overwriting live records.
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { oursAbove } from "../providers/door.ts";
import { isMain } from "../shared/is-main.mjs";
import { cwdOf, processOf, processProbe, processTable } from "../shared/processes.ts";
import { idleBack, idleDownTopics } from "./idle-end.ts";
import { isLive, liveRecord, recordLive } from "./liveness.ts";
import {
  defaultDir,
  dropRecord,
  parseFields,
  readRecord,
  takeBackEnd,
  readRecords,
  takenBy,
  writeRecord,
} from "./record.ts";
import { callerRecord, endTarget, namedTarget } from "./record-target.ts";
import { launchRecorded, removalOf } from "./removal-hold.ts";
import { claimPending, pendingPid, releasePending } from "./start-claim.ts";

if (isMain(import.meta.url)) {
  const [cmd, ...args] = process.argv.slice(2);
  const fail: (msg: string, code?: number) => never = ((msg: string, code = 1) => {
    if (msg) console.error(msg);
    process.exit(code);
  }) as (msg: string, code?: number) => never;
  try {
    const dir = defaultDir();
    const ancestor = (from: number) => oursAbove(from, processTable());
    switch (cmd) {
      case "set": {
        const [name, ...rest] = args;
        if (!name) fail("usage: sessions.ts set <name> [--if-pid <pid>] [--release <pid>] key=value…", 2);
        let ifPid;
        if (rest[0] === "--if-pid") {
          ifPid = Number(rest[1]);
          if (!Number.isInteger(ifPid) || ifPid <= 0) fail("set: --if-pid <pid>", 2);
          rest.splice(0, 2);
        }
        let claimPid;
        if (rest[0] === "--release") {
          claimPid = Number(rest[1]);
          if (!Number.isInteger(claimPid) || claimPid <= 0) fail("set: --release <pid>", 2);
          rest.splice(0, 2);
        }
        let within;
        if (rest.at(-2) === "--in") [, within] = rest.splice(-2);
        // The write that ends a start is when its session came up (removal-hold.ts).
        const opened = claimPid === undefined ? {} : { opened: true };
        const written = writeRecord(dir, name, { ...parseFields(rest), ...opened }, { ifPid });
        if (!written) {
          const pid = readRecord(dir, name)?.pid;
          fail(`set: ${name}'s record is pid ${pid ?? "none"}, not ${ifPid}; left as it is`, 3);
        }
        // Asked once it is written: the removal looks for a rotation's mark (removal-hold.ts, RISA-5882).
        const going = within ? removalOf(dir, within) : null;
        if (going) fail(going, 4);
        // The start claim goes once the record is written, never before (session.sh, RISA-3588);
        // a claim that won't go is one line and the wrapper's EXIT trap's to retry, never the
        // record's failure.
        if (claimPid !== undefined)
          try {
            launchRecorded(dir, name, written.dir);
            releasePending(dir, name, claimPid);
          } catch (e) {
            console.error(
              `set: ${name}'s start claim stays for its wrapper's exit: ${e instanceof Error ? e.message : String(e)}`,
            );
          }
        break;
      }
      case "get": {
        const r = args[0] ? readRecord(dir, args[0]) : null;
        // A record that is there but can't be read says so by its exit code: commands/rm.sh still marks it.
        if (!r) fail("", args[0] && existsSync(join(dir, `${args[0]}.json`)) ? 3 : 1);
        if (args[1]) console.log(String((r as Record<string, unknown>)[args[1]] ?? ""));
        else console.log(JSON.stringify(r));
        break;
      }
      case "drop": {
        if (!args[0]) fail("usage: sessions.ts drop <name>", 2);
        dropRecord(dir, args[0]);
        break;
      }
      case "list": {
        const rows = readRecords(dir).map(({ name, record }) => ({
          name,
          ...record,
          live: recordLive(record),
        }));
        if (args.includes("--json")) console.log(JSON.stringify(rows));
        else
          for (const r of rows)
            console.log(`${r.name}\t${r.live ? "live" : "ended"}\t${r.pid ?? ""}\t${r.started ?? ""}`);
        break;
      }
      case "idle-down": {
        for (const { topic, end } of idleDownTopics(dir, args[0] ?? dirname(dir)))
          console.log(`${topic}\t${end.at}\t${idleBack(end)}`);
        break;
      }
      case "live": {
        const r = args[0] ? liveRecord(dir, args[0]) : null;
        if (!r) fail("");
        console.log(r.pid);
        break;
      }
      case "not-ended": {
        const [name, id] = args;
        if (!name || !id) fail("usage: sessions.ts not-ended <name> <id>", 2);
        takeBackEnd(dir, name, id);
        break;
      }
      case "ancestor": {
        const p = ancestor(args[0] ? Number(args[0]) : process.pid);
        if (!p) fail("");
        console.log(p);
        break;
      }
      case "self": {
        const r = args[0] ? liveRecord(dir, args[0]) : null;
        if (args[0] && args[1] === "--named") {
          // rotate <topic>'s target: never another recorded session's claude (namedTarget).
          const t = namedTarget(args[0], {
            recordPid: r?.pid ?? null,
            ancestor: r ? null : ancestor(process.pid),
            records: r ? [] : readRecords(dir),
            live: (x) => recordLive(x),
          });
          if ("refuse" in t) fail(t.refuse, 3);
          else if ("none" in t) fail("");
          else console.log(`${t.pid} ${t.how}`);
        } else if (r) console.log(`${r.pid} record`);
        else {
          const p = ancestor(process.pid);
          if (!p) fail("");
          console.log(`${p} ancestor`);
        }
        break;
      }
      case "target": {
        const name = args[0];
        const twins = args[1] === "--twins";
        if (!name || name.startsWith("-") || args.length > (twins ? 2 : 1))
          fail("usage: sessions.ts target <name> [--twins]", 2);
        const r = readRecord(dir, name as string);
        if (!r) fail(`end: no session record ${name}`);
        const probe = processProbe(r?.pid ?? 0);
        if (r && !r.ended && probe.state === "unknown")
          fail(`end: whether ${name} runs can't be told: ${probe.cause}`);
        const live = !!r && isLive(r, probe.state === "running" ? probe.proc : null);
        const table = processTable();
        const t = endTarget(name as string, r, {
          live,
          table,
          cwdOf,
          caller: oursAbove(process.pid, table),
          twins,
        });
        if ("ended" in t) fail("", 4);
        else if ("refuse" in t) fail(`end: ${t.refuse}`);
        else if (t.how === "record") {
          console.log(`${t.pid} record`);
          for (const twin of t.twins ?? []) console.log(`${twin} twin`);
        } else {
          // The record takes the live session's pid, so its wrapper records the end.
          writeRecord(dir, name as string, takenBy(t.pid));
          console.log(`${t.pid} reopened ${r?.pid ?? "none"}`);
        }
        break;
      }
      case "caller": {
        const hit = callerRecord(dir);
        if ("refuse" in hit) fail(hit.refuse);
        else
          console.log([hit.name, hit.record.kind || "unknown", hit.pid, hit.record.topic ?? ""].join("\t"));
        break;
      }
      case "claim":
      case "release": {
        const [name, p, ...flags] = args;
        const pid = Number(p);
        if (!name || !Number.isInteger(pid) || pid <= 0) fail(`usage: sessions.ts ${cmd} <name> <pid>`, 2);
        let alone: "start" | "rotation" | undefined;
        let begun: number | undefined;
        let ending: number | undefined;
        const claimUsage =
          "usage: sessions.ts claim <name> <pid> [--alone start|rotation] [--begun <ms>] [--ending <pid>]";
        for (let i = 0; i < flags.length; i += 2) {
          const [flag, value] = [flags[i], flags[i + 1]];
          if (flag === "--alone" && (value === "start" || value === "rotation")) alone = value;
          else if (flag === "--begun" && /^\d+$/.test(value ?? "")) begun = Number(value);
          else if (flag === "--ending" && /^\d+$/.test(value ?? "")) ending = Number(value);
          else fail(claimUsage, 2);
        }
        if (cmd === "release") releasePending(dir, name, pid);
        else {
          const c = claimPending(dir, name, pid, processOf, Date.now(), alone, begun, ending);
          if ("held" in c)
            fail(alone ? (c.why ?? `${name} is already starting (pid ${c.held})`) : String(c.held), 3);
        }
        break;
      }
      case "pending": {
        const pid = args[0] ? pendingPid(dir, args[0]) : null;
        if (!pid) fail("");
        console.log(pid);
        break;
      }
      default:
        fail(
          "usage: sessions.ts set|get|drop|list|live|ancestor|self|target|caller|claim|release|pending …",
          2,
        );
    }
  } catch (e) {
    fail(e instanceof Error ? e.message : String(e));
  }
}
