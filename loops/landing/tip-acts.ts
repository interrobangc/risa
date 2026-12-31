#!/usr/bin/env node
// The program of a branch's tip on its way to the merge: judged against the trunk (tip-judge.ts), synced
// (tip-sync.ts), through its gate (tip-gate.ts) and its turn in the landing queue (tip-queue.ts).
// land.sh starts it by run_phase, a stage at a time, and runs the loop between them:
//
//   enter   before the landing waits for anything: the drift, or with the queue live only what would
//           refuse at its head (a merge that conflicts, or that the code review won't carry to)
//   join    into the landing queue, waited in until its head; names `queue_id`, or `queue_skipped`
//   head    at the queue's head: the local trunk up to origin's, then the drift
//   sync    the trunk synced into the branch, and on the PR path pushed; names `synced_report`, `syncs`
//   gate    the tip's checks, the unsynced landing's, the landing check, the migrations and the queue's go
//           for the merge. A go may name `next`: `rerun` (`rerun`: a flake's one fresh run is due) or
//           `lost` (`lost`: the queue's head was lost, and why)
//   commit  the landing check, the queue's go and the tip again, after a journal step waited for the hub
//   turn    the queue's go alone, for a resume's own commit; `next` may be `lost`, as `gate`'s
//   pickup  whether the trunk at --sha, just picked up by the push, takes the branch as an unsynced
//           landing would: names `pickup`, yes or no
//
//   node landing/tip-acts.ts <stage> --out <file> --state <the last answer's tip_state> [--fresh]
//       --branch <b> --what <as land was given it> --path pr|local --main <checkout> --loops <its .loops>
//       --worktree <the branch's> --trunk <t> --base <the trunk as the landing sees it> --docs <docs files' regex>
//       [--ref <what git reads of it: a landing's own branch>] [--home <the builder's worktree, where --worktree is the landing's>]
//       --skeptic-dir <d> [--row <row>] [--fixes <ids>] [--force] [--by-user] [--queue] [--queue-id <n>]
//       [--keep-file <f>] [--tier <t>] [--local-check <p-id>]
//       enter: [--fresh]   join: [--fresh] [--again] [--hot user|coordinator]   sync: --reason <why> [--tooling]
//       gate: [--reruns <n>] [--rerun <run>] [--changed <files> --changed-at <refs>] [--skipped <the fence's skip>]
//       commit: --gated <tip> [--skipped …]   pickup: --sha <sha>
//   node landing/tip-acts.ts safe --main <checkout> --branch <b> --base <trunk>
//       exit 0 when the branch could land unsynced over the trunk's drift, so sync, pr and ready skip the
//       merge; anything else is no (unsynced.sh unsynced_safe)
//
// Every answer but a refusal names `tip_state`, what the next stage goes on with; `--fresh` starts one.
// What a fixture stubs by its file is started, never imported: land-queue-cli.ts, land-skeptic.ts, ci.mjs.
import { parseArgs } from "node:util";

import { isMain } from "../shared/is-main.mjs";
import type { PhaseResult } from "./phase-result.ts";
import { writePhase } from "./phase-result.ts";
import { startLive, trimmed } from "./phase-run.ts";
import { type Where, libLive } from "./shell-lib.ts";
import { testsTooling } from "./tip-checks.ts";
import { runGate } from "./tip-gate-acts.ts";
import { FRESH, type TipState, judgeDrift, judgeEntry, stateOf } from "./tip-judge.ts";
import { joinSays } from "./tip-queue.ts";
import { type Options, QUEUE, readings, say } from "./tip-readings.ts";
import { syncTip } from "./tip-sync.ts";

const SYNCS = 3;

/** The answer of STAGE; a state it leaves is on the go or the `sync` it answers. */
async function answer(stage: string, o: Options, state: TipState): Promise<PhaseResult> {
  if (stage === "join") return joinQueue(o, state);
  const read = readings(o, state);
  const { l, facts } = read;
  const judged = () => {
    const refs = facts.refs();
    const r = judgeDrift(l, facts, refs);
    return r.outcome === "refuse" ? r : { ...r, values: { ...r.values, refs } };
  };
  if (stage === "enter") return o.queue ? judgeEntry(l, facts) : judged();
  if (stage === "head") {
    const why = await trunkUp(o, read.where);
    return why ? { outcome: "refuse", cause: "queue", why, exit: 1 } : judged();
  }
  if (stage === "sync") {
    const before = read.sha();
    const set = Number(process.env.RISA_LAND_SYNC_MAX || SYNCS);
    const most = Number.isFinite(set) ? set : SYNCS;
    // At tier none the gate that comes next, the queue's alone, tests a tooling change, and nothing else in the
    // diff asks for a tier (RISA-6255).
    const forTooling = o.tooling || (o.queue && o.tier === "none" && testsTooling(o));
    const r = await syncTip(l, { reason: o.reason, tier: o.tier, forTooling, most }, facts);
    if (r.outcome === "go" && forTooling) {
      // The tooling tests run on this tip. Where the gate asked for the sync its context check was the one
      // before's; a trunk that moved since may have changed the map, so that one is checked again.
      state.toolingSynced = read.sha();
      if (o.tooling && state.context === before) state.context = state.toolingSynced;
    }
    return r;
  }
  if (["gate", "commit", "turn", "pickup"].includes(stage)) return runGate(stage, o, state, read);
  throw new Error(`no stage ${stage}`);
}

/** At the queue's head, the trunk brought up: origin's fetched, or the local one by dev-sync, the landing ahead being on origin. */
async function trunkUp(o: Options, where: Where): Promise<string> {
  if (o.base.startsWith("origin/"))
    return (await libLive(where, "fetch_trunk || exit 1", [])) === 0
      ? ""
      : `couldn't fetch origin/${o.trunk} at the landing queue's head: nothing landed`;
  return (await libLive(where, `(dev_sync "$branch at the landing queue's head") || exit 1`, [])) === 0
    ? ""
    : "dev-sync stopped at the landing queue's head: fix what it says, then land again; nothing landed";
}

/** Into the queue, until it is the head: the entry's id on the command's stdout, its progress live on stderr. */
async function joinQueue(o: Options, state: TipState): Promise<PhaseResult> {
  const skips = o.force && o["by-user"];
  const words = [
    ...["enter", "--branch", o.branch],
    ...(o.hot && !o.again ? ["--hot", "--by", o.hot] : []),
    // A re-entry waits for a hub that doesn't answer, unless the queue would be skipped.
    ...(o.again && !skips ? ["--wait"] : []),
    ...["--keep-file", o["keep-file"]],
  ];
  let id = "";
  let said = "";
  const code = await startLive(
    "node",
    [QUEUE, ...words],
    { stdio: ["ignore", "pipe", "pipe"] },
    {
      out: (text) => void (id += text),
      err(text) {
        said += text;
        process.stderr.write(text);
      },
    },
  ).done;
  state.unsynced = "";
  const line = trimmed(said).split("\n").at(-1) ?? "";
  const r = joinSays(o.branch, { code, id: id.split("\n")[0] ?? "", line }, { skips });
  if (r.outcome === "go" && r.values?.queue_skipped) say(r.values.queue_skipped);
  return r;
}

const text = { type: "string", default: "" } as const;
const flag = { type: "boolean", default: false } as const;
export function optionsOf(argv: string[]) {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      ...{
        out: text,
        state: text,
        branch: text,
        ref: text,
        home: text,
        what: text,
        path: text,
        main: text,
        loops: text,
        docs: text,
      },
      ...{ worktree: text, trunk: text, base: text, "skeptic-dir": text, row: text, fixes: text, tier: text },
      "local-check": text,
      ...{
        "queue-id": text,
        "keep-file": text,
        hot: text,
        reason: text,
        reruns: text,
        rerun: text,
        sha: text,
      },
      ...{ changed: text, "changed-at": text, skipped: text, gated: text },
      ...{ fresh: flag, force: flag, "by-user": flag, queue: flag, again: flag, tooling: flag },
    },
  });
  // The branch itself, in its own worktree, unless a landing has one.
  const [ref, home] = [values.ref || values.branch, values.home || values.worktree];
  return { o: { ...values, ref, home } as Options & { out: string }, stage: positionals[0] ?? "" };
}

if (isMain(import.meta.url)) {
  try {
    const { o, stage } = optionsOf(process.argv.slice(2));
    if (stage === "safe") {
      // Never by landing.skipRetest: a sync before the checks costs no second run, and gives them the trunk.
      const { l, broughtBy, conflictsWith } = readings(o, structuredClone(FRESH));
      process.exit(!l.onlySynced && broughtBy(o.base, false).goes && !conflictsWith(o.base) ? 0 : 1);
    }
    if (o.fresh === Boolean(o.state)) throw new Error("a stage goes on from --state, or starts --fresh");
    if (o.fresh && stage !== "enter" && stage !== "join") throw new Error(`${stage} never starts --fresh`);
    const state = o.fresh ? structuredClone(FRESH) : stateOf(o.state);
    const r = await answer(stage, o, state);
    writePhase(
      o.out,
      r.outcome === "refuse" ? r : { ...r, values: { ...r.values, tip_state: JSON.stringify(state) } },
    );
  } catch (e) {
    // No answer, which run_phase reads as a refusal with no cause.
    console.error(`tip-acts: ${(e as Error).message}`);
    process.exit(1);
  }
}
