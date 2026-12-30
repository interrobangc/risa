#!/usr/bin/env node
// What rotate.sh and rotate-into.sh ask of the areas sessions knows nothing of, each in one node start:
// a topic's plan and its CI runs, the repo a rotation runs in, a slice's slot.
//
//   node rotate-front.ts plan <topic> <main> <worktree> <plan file> [--mid-wave]
//       a topic's rotation (rotate.sh), as `key\tvalue` lines, each read best effort:
//         unsaved           a line of what `backlog plans status` says of unsaved edits (one per line of
//                           it, and nothing after them: the rotation is refused)
//         outstanding       not mid-wave: ci/outstanding.mjs's exit code for the topic's runs (0 none,
//                           10 some, 5 GitHub can't be read); outstanding-runs: those runs
//         rows              the plan's _Status_ rows, JSON, for sessions to judge
//   node rotate-front.ts facts <main> <.loops> <rotate-into.sh's arguments…>
//       sessions' facts for one hand-over (rotateInto), handed the plan's landing mode and what the row says of its model
//   node rotate-front.ts start <cwd> <rotate-into.sh's arguments…>
//       lib.sh read_ahead's start (RISA-4615): machine.ts repo's answer for CWD, config.ts dump's and
//       `facts`'s, in one process, as assignments (ahead_*) that name the folder and files each is for
//   node rotate-front.ts slot --main <main> --claim <worktree> | --release <worktree>
//       a slice's slot carried to its successor, or given back (scheduling's slot command, in
//       the slots' folder of MAIN's project)
import { spawnSync } from "node:child_process";
import { readFileSync, writeSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import type { IntoGiven } from "../sessions/door.ts";
import { isMain } from "../shared/is-main.mjs";

const require = createRequire(import.meta.url);
const said = (key: string, value: string) => writeSync(1, `${key}\t${value.replace(/[\t\n]/g, " ")}\n`);

/** What `backlog plans status` says of TOPIC's unsaved edits in DIR, a line each; none when it can't be read. */
async function unsaved(topic: string, main: string, dir: string): Promise<string[]> {
  try {
    const { backlogConfig } = await import("./backlog-config.ts");
    const { loadConfig } = await import("../config/config.ts");
    const { copyStatus } = await import("../planning/door.ts");
    const path = backlogConfig(process.env, main);
    const { lines } = copyStatus(loadConfig(path ? { path } : {}).config, topic, dir);
    return lines[0]?.startsWith("unsaved:") ? lines : [];
  } catch {
    // fallback: no config or no store holds nothing
    return [];
  }
}

/** TOPIC's requested CI runs with no verdict, from DIR: outstanding.mjs's exit code, and the runs. */
async function outstanding(topic: string, dir: string): Promise<{ code: number; runs: string }> {
  try {
    const { ciOutstanding } = await import("../testing/door.ts");
    const { describeRun, isTopicRun, outstandingRuns } = await ciOutstanding();
    const { gh } = await import("../config/host.ts");
    const opts = { cwd: dir, timeout: 15_000 };
    const all = outstandingRuns({
      git: (a: string[]) => {
        const r = spawnSync("git", a, { ...opts, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
        return { ok: r.status === 0, out: (r.stdout ?? "").trim() };
      },
      gh: (a: string[]) => gh(a, opts),
    });
    if (!all) return { code: 5, runs: "" };
    const ours = all.filter((r) => isTopicRun(r.name, topic));
    return {
      code: ours.length ? 10 : 0,
      runs: ours.map((r) => describeRun(r).replace(/\n/g, ", ")).join(", "),
    };
  } catch {
    // fallback: unreadable reads as GitHub unreadable: rotate.sh refuses
    return { code: 5, runs: "" };
  }
}

async function plan(topic: string, main: string, dir: string, file: string, midWave: boolean) {
  const edits = await unsaved(topic, main, dir);
  for (const line of edits) said("unsaved", line);
  if (edits.length) return;
  if (!midWave) {
    const { code, runs } = await outstanding(topic, dir);
    said("outstanding", String(code));
    said("outstanding-runs", runs);
  }
  let rows: unknown[] = [];
  try {
    const { statusRows } = await import("../planning/door.ts");
    rows = (statusRows(readFileSync(file, "utf8")) ?? []).map(({ n, state }) => ({ n, state }));
  } catch {
    // fallback: a plan that can't be read holds nothing, and every slice counts as at work
  }
  said("rows", JSON.stringify(rows));
}

/** What other areas know of a session's topic, each loaded only when it is asked for. */
export const intoGiven: IntoGiven = {
  runsThrough: async (loops, topic) => {
    const { planFileIn, runsThrough } = await import("../planning/door.ts");
    const file = planFileIn(join(loops, topic), topic, "plan");
    try {
      return runsThrough(readFileSync(file, "utf8"));
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT")
        console.error(`rotate: ${file} didn't read: ${e instanceof Error ? e.message : String(e)}`);
      return false;
    }
  },
  rowFacts: async (ask) => (await import("./start-facts.ts")).rowFacts(ask),
  machine: () =>
    (require("./start-facts.ts") as typeof import("./start-facts.ts")).machineOrNull(process.env),
};

/** Sessions' facts of the hand-over ARGS name, its door loaded only for them: rotate.sh's `plan` stays light. */
const facts = async (main: string, loops: string, args: string[]) =>
  (await import("../sessions/door.ts")).rotateInto(main, loops, args, intoGiven);

/** `start`: best effort, so a read that fails is left out and its own start, in lib.sh or the script, names the fault. */
async function ahead(cwd: string, args: string[]) {
  const { loadMachineConfig, repoLines } = await import("../config/machine.ts");
  const { configPath, dumpText, loadConfig } = await import("../config/config.ts");
  const { shWord } = await import("../config/host.ts");
  const { findRepo } = await import("./here.ts");
  const out: Record<string, string> = {};
  try {
    const lines = repoLines(loadMachineConfig(), cwd);
    const rc = lines === null ? "1" : "0";
    Object.assign(out, { ahead_repo_cwd: cwd, ahead_repo_rc: rc, ahead_repo: lines ?? "" });
    // The environment lib.sh exports once it has found the repo: the config and the sessions are read by it.
    const repo = findRepo(process.cwd(), process.env);
    Object.assign(process.env, repo.env);
    const file = configPath();
    const text = readFileSync(file, "utf8");
    const dump = dumpText(loadConfig());
    if (readFileSync(file, "utf8") === text)
      Object.assign(out, { ahead_config_at: file, ahead_config_text: text, ahead_config: dump });
    const { sessions, text: read } = await facts(repo.main, repo.loops, args);
    Object.assign(out, { ahead_facts_at: `${repo.main}\n${sessions}`, ahead_facts: read });
  } catch {
    // fallback: what was read stands
  }
  for (const [k, v] of Object.entries(out)) console.log(`${k}=${shWord(v)}`);
}

if (isMain(import.meta.url)) {
  const [cmd, a = "", b = "", ...rest] = process.argv.slice(2);
  if (cmd === "plan" && rest.length >= 2) void plan(a, b, rest[0]!, rest[1]!, rest[2] === "--mid-wave");
  else if (cmd === "facts" && rest.length >= 2) void facts(a, b, rest).then(({ text }) => console.log(text));
  else if (cmd === "start" && a) void ahead(a, process.argv.slice(4));
  else if (cmd === "slot" && a === "--main" && rest.length === 2)
    void import("../scheduling/door.ts").then((m) =>
      m.budgetCommand([a, b, ...rest, "--state", m.sliceQueue(process.env, join(b, ".loops"))]),
    );
  else {
    console.error("usage: rotate-front.ts plan|facts|start|slot … (its head says what each takes)");
    process.exit(2);
  }
}
