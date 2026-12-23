// What sessions/rotate-into.sh reads before it ends a session, in one node start (RISA-3719:
// a `node -e` per record field, and their own starts for the live pid, run-through, the
// brief's check and the planner's model, cost a rotation 2.4-3.7 s). Light on imports on
// purpose.
//
// CLI:
//   node rotate-facts.ts facts <main checkout> <.loops folder> <rotate-into.sh's arguments…>
//       prints shell assignments for rotate-into.sh's eval: kind, topic and slice_n (what the
//       session's name says), hands_off (how that kind hands off, roles/door.ts; empty: it doesn't,
//       or no kind has such a name, and nothing else is read); rec_found (1 when NAME has a
//       record) and rec_<field> for auto kind role managed headless pid ended dir model
//       remote cli (a field absent: empty); agent_cli and agent_label (the program an
//       orchestrator or a planner goes on with, when not the default one: its id and its name); live_pid (the live session's pid, sessions.ts
//       live's: read only when the script asks for it, else empty); plan_auto (1 when an
//       orchestrator's plan's _Status_ says run-through); brief_why (why --brief can't lead a prompt);
//       start_words (an array: its program's words for the model an orchestrator, a planner or a
//       backlog session goes on with, roles/door.ts, none for that CLI's own default, and for its
//       Remote Control name, `@remote@` in the name's place, none for a program that takes none).
//   node rotate-facts.ts start <cwd> <rotate-into.sh's arguments…>
//       lib.sh read_ahead's start (RISA-4615): machine.ts repo's answer for CWD, config.ts dump's and
//       `facts`'s, in one process, as assignments (ahead_*) that name the folder and files each is for.
//   node rotate-facts.ts ended-wait <name> <secs>
//       waits up to SECS for NAME's record to say ended (its wrapper's end); exit 0 either way.
//   node rotate-facts.ts after-end <name> <old pid> <secs>
//       once the old pid is gone: ended-wait's wait when SECS > 0, then the old pid's mail waits and
//       `asks --watch` stopped by that exact pid (messaging's stopOwned, RISA-4347), in this
//       one process (RISA-3719's budget, RISA-4573); exit 0 either way.
//   node rotate-facts.ts rotation <topic> <plan file> <name> <project> <dir|-> [<n>...]
//       sessions/rotate.sh's reads for one rotation of a topic (RISA-3710: each was its own
//       start, ~2 s a rotation): rotationFacts' tab-separated `key\tvalue` lines, then shownFact's.
//       Nothing loaded at the top loads the namer (session-names.ts; context-size.ts, which rotate.ts
//       imports, does), so a namer that fails as it loads costs only the name (RISA-1131).
//   node rotate-facts.ts handoff-wait <name> <pid> <secs>
//       rotate --self's wait for its hand-off (waitHandoff): exit 0 started, 1 refused (its reason
//       printed), 2 not seen in SECS. Here, not in rotate.ts, whose imports load the namer: a namer
//       that fails as it loads never fails a hand-off (RISA-1131).
import { spawnSync } from "node:child_process";
import { readFileSync, rmSync, writeSync } from "node:fs";
import { join } from "node:path";
import { isMain } from "../shared/is-main.mjs";
import { defaultDir, isHeadless, readRecord } from "./record.ts";
import { liveState, recordLive } from "./liveness.ts";
import type { SessionRecord } from "./record.ts";
import { DEFAULT_PROGRAM } from "../config/names.ts";
import { adapterFor } from "../providers/door.ts";
import { countsAs, describe, readName } from "../roles/door.ts";

/** The most a brief may be: it travels as one argument, and a failed start would come after the old session ended. */
export const BRIEF_MAX_BYTES = 64 * 1024;

/** Why this brief file can't lead a prompt, or null when it can. */
export function briefProblem(file: string) {
  let text;
  try {
    text = readFileSync(file);
  } catch {
    return `can't read the brief ${file}`;
  }
  if (text.length > BRIEF_MAX_BYTES) return `the brief ${file} is over ${BRIEF_MAX_BYTES / 1024} KB`;
  if (!text.toString("utf8").trim()) return `the brief ${file} is empty`;
  return null;
}

/** Where start_words has the Remote Control name: the script knows it only once the old session ended. */
const REMOTE = "@remote@";

/** The record fields rotate-into.sh reads. */
export const FACT_FIELDS = [
  "auto",
  "kind",
  "role",
  "managed",
  "headless",
  "pid",
  "ended",
  "dir",
  "model",
  "remote",
  "cli",
] as const;

/** A record field as the script's old field() printed it: absent is empty, anything else String(). */
const fieldText = (r: Record<string, unknown> | null, k: string) =>
  r === null || r[k] === undefined ? "" : String(r[k]);

/**
 * Whether the script asks for the live pid: a kind that must be live at OLD (anything but an
 * orchestrator, when the record is that kind), or a headless record whose pid isn't OLD (the
 * daemon may have moved it). The live read can ask the daemon, so it is skipped otherwise.
 */
export function needsLive(record: Record<string, unknown> | null, old: string, kind: string) {
  if (!record) return false;
  if (kind !== "prd" && fieldText(record, "kind") === kind) return true;
  return (
    kind !== "backlog" &&
    kind !== "inbox" &&
    fieldText(record, "headless") === "true" &&
    fieldText(record, "pid") !== old
  );
}

/** Where rotate-into.sh leaves why it refused NAME's hand-off, for `rotate --self` to read. */
export const refusalFile = (dir: string, name: string) => join(dir, `${name}.refused`);

/**
 * Whether the hand-off of the session at PID has started, been refused, or not shown yet.
 * @param facts
 *   `refusal`: refusalFile's text, when there is one
 */
export function handoffOutcome({
  record,
  pid,
  refusal = null,
}: {
  record: SessionRecord | null;
  pid: number;
  refusal?: string | null;
}): { state: "started" | "refused" | "waiting"; why?: string } {
  if (record?.rotating === true) return { state: "started", why: "marked rotating" };
  if (record?.pid && record.pid !== pid) return { state: "started", why: `replaced by pid ${record.pid}` };
  const m = /^(\d+)\t(.*)$/s.exec(refusal ?? "");
  if (m && Number(m[1]) === pid) return { state: "refused", why: m[2].trim() };
  return { state: "waiting" };
}

/** Polls the record and the refusal file every STEP ms for up to SECS: handoffOutcome's last answer. */
export async function waitHandoff(dir: string, name: string, pid: number, secs: number, step = 200) {
  const file = refusalFile(dir, name);
  const end = Date.now() + secs * 1000;
  for (;;) {
    let refusal = null;
    try {
      refusal = readFileSync(file, "utf8");
    } catch {
      // fallback: no refusal file is the usual case: none was left
    }
    const out = handoffOutcome({ record: readRecord(dir, name), pid, refusal });
    if (out.state === "refused") rmSync(file, { force: true });
    if (out.state !== "waiting" || Date.now() >= end) return out;
    await new Promise((r) => setTimeout(r, step));
  }
}

/** A value single-quoted for a shell's eval. */
const quoted = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

/** Shell assignments for an eval, one a line. */
const assignments = (vars: [string, string][]) => vars.map(([k, v]) => `${k}=${quoted(v)}`).join("\n");

/** What `facts` prints for rotate-into.sh's ARGS in MAIN, whose .loops folder is LOOPS: the assignments the header lists. */
async function factsText(main: string, loops: string, args: readonly string[]) {
  const [name = "", old = "", ...opts] = args;
  const { kind = "", topic, n } = readName(name) ?? {};
  const handsOff = kind ? describe(kind, { when: "rotate" }).handsOff : null;
  const named: [string, string][] = [
    ["kind", kind],
    ["topic", topic ?? ""],
    ["slice_n", String(n ?? "")],
    ["hands_off", handsOff ?? ""],
  ];
  if (!handsOff) return assignments(named);
  let brief: string | undefined;
  // Every option but --no-brief takes a value.
  for (let i = 0; i < opts.length; i += opts[i] === "--no-brief" ? 1 : 2)
    if (opts[i] === "--brief") brief = opts[i + 1];
  // Loaded here, never at the top: the other subcommands start without it.
  const planning = handsOff === "status" && topic ? await import("../planning/door.ts") : undefined;
  const plan = planning?.planFileIn(join(loops, topic ?? ""), topic ?? "", "plan");
  const planner: [string, string] | undefined = handsOff === "plan" ? [topic ?? "", main] : undefined;
  const dir = defaultDir();
  const record = readRecord(dir, name) as Record<string, unknown> | null;
  const out: [string, string][] = [...named, ["rec_found", record ? "1" : ""]];
  for (const k of FACT_FIELDS) out.push([`rec_${k}`, fieldText(record, k)]);
  const cli = programKept(record, kind);
  const program = cli === DEFAULT_PROGRAM ? null : adapterFor(cli);
  out.push(["agent_cli", program?.id ?? ""], ["agent_label", program?.label ?? ""]);
  let live = "";
  if (needsLive(record, old, kind)) {
    const s = liveState(record);
    if (s.state === "live") live = String(s.pid);
  }
  out.push(["live_pid", live]);
  let planText = "";
  if (plan)
    try {
      planText = readFileSync(plan, "utf8");
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT")
        console.error(`rotate: ${plan} didn't read: ${e instanceof Error ? e.message : String(e)}`);
    }
  out.push(["plan_auto", planning?.runsThrough(planText) ? "1" : ""]);
  out.push(["brief_why", (brief && briefProblem(brief)) || ""]);
  const model = await modelText(record, kind, planner);
  const words = adapterFor(cli).startWords({ model, remote: REMOTE });
  return `${assignments(out)}\nstart_words=(${words.map(quoted).join(" ")})`;
}

/** The program RECORD's session of KIND goes on with: an orchestrator or a planner keeps its own. */
const programKept = (record: Record<string, unknown> | null, kind: string): string =>
  ((kind === "prd" || kind === "plan") && fieldText(record, "cli")) || DEFAULT_PROGRAM;

/** The model RECORD's session of KIND goes on with, or "": its CLI's own default, or a kind whose start picks its own. */
async function modelText(
  record: Record<string, unknown> | null,
  kind: string,
  planner: [topic: string, main: string] | undefined,
): Promise<string> {
  if (kind !== "prd" && kind !== "plan" && kind !== "backlog") return "";
  const recorded = fieldText(record, "model");
  const provider = programKept(record, kind);
  const named = provider !== DEFAULT_PROGRAM;
  let flags: string[] = [];
  let machine;
  // Each loaded only where the answer turns on it: a rotation's start stays light.
  if (planner && !recorded && !named)
    try {
      await import("../config/config-or-exit.ts");
      const { plannerFlags } = await import("../planning/door.ts");
      flags = plannerFlags(...planner);
    } catch (e) {
      console.error(`rotate: the planner's model didn't read: ${e instanceof Error ? e.message : String(e)}`);
    }
  if (named)
    try {
      const { agentFor } = await import("./agent-cli.ts");
      const { loadMachineConfig } = await import("../config/machine.ts");
      machine = agentFor(countsAs(kind).machine, loadMachineConfig());
    } catch (e) {
      console.error(
        `rotate: the ${provider} model didn't read: ${e instanceof Error ? e.message : String(e)}`,
      );
    }
  const facts = { when: "rotate" as const, flags, recorded: { provider, model: recorded } as const, machine };
  return describe(kind, facts).model[provider] ?? "";
}

/**
 * What `start` prints: lib.sh read_ahead's assignments for CWD, then the facts of rotate-into.sh's
 * ARGS. Best effort: a read that fails is left out and lib.sh's, or the script's, own start of it
 * names the fault. The configs' modules load here alone, so a `facts` start stays light.
 */
async function startText(cwd: string, args: string[]) {
  const { loadMachineConfig, repoLines } = await import("../config/machine.ts");
  const { configPath, dumpText, loadConfig } = await import("../config/config.ts");
  const { findRepo } = await import("../commands/here.ts");
  const out: [string, string][] = [];
  try {
    const lines = repoLines(loadMachineConfig(), cwd);
    out.push(["ahead_repo_cwd", cwd], ["ahead_repo_rc", lines === null ? "1" : "0"]);
    out.push(["ahead_repo", lines ?? ""]);
    // The environment lib.sh exports once it has found the repo: the config and the sessions are read by it.
    const repo = findRepo(process.cwd(), process.env);
    Object.assign(process.env, repo.env);
    const file = configPath();
    const text = readFileSync(file, "utf8");
    const dump = dumpText(loadConfig());
    if (readFileSync(file, "utf8") === text)
      out.push(["ahead_config_at", file], ["ahead_config_text", text], ["ahead_config", dump]);
    const facts = await factsText(repo.main, repo.loops, args);
    out.push(["ahead_facts_at", `${repo.main}\n${defaultDir()}`], ["ahead_facts", facts]);
  } catch {
    // fallback: what was read stands; lib.sh's or the script's own start of the rest names the fault
  }
  return assignments(out);
}

/**
 * What rotate.sh reads for one rotation of TOPIC, gathered in one node start (RISA-3710: each
 * was its own start, ~0.1-0.25 s apiece). Tab-separated `key\tvalue` lines, each read best effort:
 *   - `outstanding` (only given DIR, not "-": a mid-wave rotation skips it): ci/outstanding.mjs's
 *     exit code for TOPIC's runs from DIR (0 none, 10 some, 5 GitHub can't be read), and
 *     `outstanding-runs`: those runs, ", "-joined;
 *   - `held`: the plan's held slices (rotate.ts heldSlices); `headless`: of the slice numbers given, those
 *     whose slice-<topic>-<n> record is live and headless (slice-session.ts live's rule);
 *   - `pid`: NAME's live pid (sessions.ts live), empty when none;
 * shownFact gives the last line, `shown`.
 */
export async function rotationFacts({
  topic,
  plan,
  name,
  dir,
  slices,
}: {
  topic: string;
  plan: string;
  name: string;
  dir: string | null;
  slices: string[];
}) {
  const lines: [string, string][] = [];
  const guard = <T>(f: () => T, fallback: T) => {
    try {
      return f();
    } catch {
      // fallback: a fact that can't be read reads as rotate.sh's old call's failure did
      return fallback;
    }
  };
  if (dir) {
    let code = 5;
    let runs = "";
    try {
      const { describeRun, isTopicRun, outstandingRuns } = await (
        await import("../testing/door.ts")
      ).ciOutstanding();
      const { gh } = await import("../config/host.ts");
      const all = outstandingRuns({
        git: (a: string[]) => {
          const r = spawnSync("git", a, {
            encoding: "utf8",
            stdio: ["ignore", "pipe", "pipe"],
            timeout: 15_000,
            cwd: dir,
          });
          return { ok: r.status === 0, out: (r.stdout ?? "").trim() };
        },
        gh: (a: string[]) => gh(a, { cwd: dir, timeout: 15_000 }),
      });
      if (all) {
        const ours = all.filter((r) => isTopicRun(r.name, topic));
        code = ours.length ? 10 : 0;
        runs = ours.map((r) => describeRun(r).replace(/\n/g, ", ")).join(", ");
      }
    } catch {
      // fallback: unreadable reads as GitHub unreadable: rotate.sh refuses, as before
    }
    lines.push(["outstanding", String(code)], ["outstanding-runs", runs]);
  }
  const planText = guard(() => readFileSync(plan, "utf8"), "");
  let held = "";
  try {
    // Loaded here, never at the top: rotate-into.sh's start stays light.
    const { statusRows } = await import("../planning/door.ts");
    held = (statusRows(planText) ?? [])
      .filter((r) => /^held\b/i.test(r.state))
      .map((r) => r.n)
      .join(" ");
  } catch {
    // fallback: a plan that can't be read holds nothing
  }
  lines.push(["held", held]);
  const sessions = guard(() => defaultDir(), "");
  lines.push([
    "headless",
    slices
      .filter((n) =>
        guard(() => {
          const r = readRecord(sessions, `slice-${topic}-${n}`);
          return !!r && isHeadless(r) && recordLive(r);
        }, false),
      )
      .join(" "),
  ]);
  const record = guard(() => readRecord(sessions, name), null);
  const live = guard(() => (record ? liveState(record) : null), null);
  lines.push(["pid", live?.state === "live" ? String(live.pid) : ""]);
  return lines.map(([k, v]) => `${k}\t${v.replace(/[\t\n]/g, " ")}`).join("\n");
}

/**
 * rotationFacts' last line, `shown`: the display name NAME (a prd session, as its own Remote
 * Control name) wears in PROJECT (session-names.ts display), empty without a project or on a
 * failure. Loaded only here and last: a namer that fails as it loads (even
 * exiting) costs the name alone, never the facts already written (RISA-1131).
 */
async function shownFact(name: string, project: string) {
  let shown = "";
  if (project)
    try {
      const { startNamed } = await import("./session-names.ts");
      shown = String(startNamed({ name, kind: "prd", remote: name, project, role: "" }).display);
    } catch {
      // fallback: no name; the lines keep their old wording
    }
  return `shown\t${shown.includes("\n") ? "" : shown.replace(/\t/g, " ")}`;
}

/** The program's command. A function, not a top-level await: the door loads this module with require(). */
async function program() {
  const [cmd, name, ...rest] = process.argv.slice(2);
  if (cmd === "handoff-wait" && name) {
    const out = await waitHandoff(defaultDir(), name, Number(rest[0]), Number(rest[1]) || 0);
    if (out.why) console.log(out.why);
    process.exit(out.state === "started" ? 0 : out.state === "refused" ? 1 : 2);
  } else if (cmd === "facts" && name && rest.length >= 3) {
    const [loops = "", ...args] = rest;
    console.log(await factsText(name, loops, args));
  } else if (cmd === "start" && name) {
    console.log(await startText(name, rest));
  } else if (cmd === "rotation") {
    const [plan = "", rname = "", project = "", dir = "-", ...slices] = rest;
    // Written as each is known, synchronously: the namer's load may end the process.
    writeSync(
      1,
      `${await rotationFacts({ topic: name ?? "", plan, name: rname, dir: dir === "-" ? null : dir, slices })}\n`,
    );
    writeSync(1, `${await shownFact(rname, project)}\n`);
  } else if ((cmd === "ended-wait" || cmd === "after-end") && name) {
    const [old, secs] = cmd === "after-end" ? [Number(rest[0]), rest[1]] : [0, rest[0]];
    const dir = defaultDir();
    const end = Date.now() + Number(secs ?? 10) * 1000;
    while (!fieldText(readRecord(dir, name) as Record<string, unknown> | null, "ended") && Date.now() < end)
      await new Promise((r) => setTimeout(r, 200));
    if (Number.isInteger(old) && old > 0) {
      let why = "";
      try {
        // Loaded only here, so a module that fails as it loads costs the stop, never the facts.
        const { stopOwned } = await import("../messaging/door.ts");
        const code = stopOwned(old);
        if (code !== 0) why = `exit ${code}`;
      } catch (e) {
        why = e instanceof Error ? e.message : String(e);
      }
      if (why) console.error(`rotate-into: stopping pid ${old}'s waits failed (${why})`);
    }
  } else {
    console.error(
      "usage: rotate-facts.ts facts <main> <loops> <args…> | start <cwd> <args…> | ended-wait <name> <secs> | after-end <name> <old pid> <secs> | rotation <topic> <plan> <name> <project> <dir|-> [<n>...]",
    );
    process.exit(2);
  }
}

if (isMain(import.meta.url)) void program();
