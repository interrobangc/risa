// The last stages before a merge, for tip-acts.ts: the tip's checks (tip-checks.ts, or the CI gate with
// its watcher), the unsynced landing's (tip-gate.ts), then the landing check, the migrations and the
// landing queue's go. One process for what one round of the landing's loop asks.
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

import { MAP_PATH, sharedNames } from "../config/config.ts";
import { runLogIn } from "../shared/run-log-path.ts";
import { askFence, said } from "./fence-word.ts";
import { DEFAULT_MIGRATIONS, checkBranch } from "./land-migrations.ts";
import { localCheck, localFacts } from "./local-check.ts";
import type { Cause, PhaseResult } from "./phase-result.ts";
import { exitOf, gitIn, runLive, startLive } from "./phase-run.ts";
import { appendEvent } from "./run-log.ts";
import { lib, libQuiet } from "./shell-lib.ts";
import { type Options, QUEUE, type Readings, say, warn } from "./tip-readings.ts";
import { contextChecks, toolingChecks } from "./tip-checks.ts";
import { type CheckFacts, gateRead, gateSays, landUnsynced, typecheckMerge } from "./tip-gate.ts";
import { type TipState, driftRefusal, judgeDrift, movedUnderGate } from "./tip-judge.ts";
import { commitSays, placeSays } from "./tip-queue.ts";
import { commitsBrought, docsOnly } from "./trunk-drift.ts";

const LOOPS = join(import.meta.dirname, "..");
const CI = join(LOOPS, "../ci/ci.mjs");
/** The longest a stopped landing waits for its typecheck's worktree to be put back; the next landing clears what is left. */
const RESTORE_S = 60;

const refuse = (cause: Cause, why: string): PhaseResult => ({ outcome: "refuse", cause, why, exit: 1 });
const moved = (branch: string, when: string) =>
  refuse("tip-moved", `${branch}'s tip moved ${when}: nothing landed`);
/** On from here: a go names what it learned, `values`. */
type Step = PhaseResult | null;

export async function runGate(
  stage: string,
  o: Options,
  state: TipState,
  read: Readings,
): Promise<PhaseResult> {
  const { l, facts, git, where, skipped, broughtBy, sha } = read;
  const values: Record<string, string> = {};
  const queued = Boolean(o["queue-id"]);
  /** Learned on the way, for the report: on whatever this round answers. */
  const learned = (r: PhaseResult): PhaseResult =>
    r.outcome === "refuse" ? r : { ...r, values: { ...values, ...r.values } };
  const lost = (why: string) => learned({ outcome: "go", values: { next: "lost", lost: why } });
  const place = () => {
    if (!queued) return "";
    const r = spawnSync("node", [QUEUE, "place", "--id", o["queue-id"]], { stdio: "ignore" });
    return placeSays(o.branch, exitOf(r));
  };

  const checks: CheckFacts = {
    ...facts,
    brought: () => broughtBy(o.base),
    brake: (at) => facts.brake(at, "all"),
    typecheck(at, lint) {
      const what = `unsynced typecheck${lint ? " and lint" : ""} of ${o.branch}`;
      const merge = [join(LOOPS, "landing/unsynced.sh"), "typecheck", o.worktree, sha(), at];
      // From the main checkout, so the worktree's own leases are told apart; ahead of a slice's checks.
      return startLive(
        join(LOOPS, "lease.sh"),
        ["run", "check", "--label", what, "--", ...merge, ...(lint ? ["lint"] : [])],
        { cwd: o.main, env: { ...process.env, RISA_LEASE_PRIORITY: "1" } },
        { stopped: restored },
      ).done;
    },
    trunkAgain() {
      if (!o.base.startsWith("origin/")) return facts.trunkTip();
      return lib(where, "fetch_trunk").code === 0 ? facts.trunkTip() : null;
    },
    tip: sha,
    commits: (base, dev) => commitsBrought(git, base, dev, skipped),
  };

  if (stage === "pickup") return picksUp();
  if (stage === "turn") {
    const go = await commit();
    return "lost" in go ? lost(go.lost) : go;
  }
  if (stage === "commit") {
    const go = await toCommit(o.gated);
    return "lost" in go
      ? refuse(
          "queue",
          `${o.branch} lost the landing queue's head while the hub didn't answer: nothing landed; land again`,
        )
      : go;
  }

  if (o.rerun) await rerunFlake();
  const refs = facts.refs();
  const tip = refs.split(" ")[1] ?? sha();
  const context = contextGate();
  if (context) return context;
  const gated = o.tier && o.tier !== "none" ? await ciGate() : o.tier === "none" ? await toolingGate() : null;
  if (gated) return learned(gated);
  if (!state.unsynced) {
    // With no gate run, the trunk and the tip are as they were read above.
    const drift = judgeDrift(l, facts, o.tier || state.context === tip ? facts.refs() : refs);
    if (drift.outcome !== "go") return learned(drift);
  }
  if (state.unsynced) {
    const landing = await landUnsynced(l, checks);
    if (landing.outcome !== "go") return learned(landing);
    Object.assign(values, landing.values);
  }

  const passed = sha();
  const fence = landingCheck();
  if (fence.outcome !== "go") return fence;
  Object.assign(values, fence.values);
  const clash = migrations();
  if (clash) return clash;
  const go = await commit();
  if ("lost" in go) return lost(go.lost);
  if (go.outcome !== "go") return go;
  if (sha() !== passed) return moved(o.branch, "after its gate");
  return learned({ outcome: "go", values: { gated: passed } });

  /**
   * Once a typecheck was stopped, the worktree put back: lease.sh ends before the restore of
   * unsynced.sh does, and run_phase kills what is left of a phase 5 seconds after it. The marker goes last.
   */
  async function restored() {
    const dir = gitIn(o.worktree, "ignore")("rev-parse", "--absolute-git-dir");
    const marker = dir && join(dir, sharedNames(read.config).unsyncedMerge);
    for (let n = 0; marker && existsSync(marker) && n < RESTORE_S * 10; n++) await sleep(100);
  }

  function landingCheck(): PhaseResult {
    const force = o.force && o["by-user"];
    return askFence({
      ...{ branch: o.branch, main: o.main, prd: l.kind === "prd", force: o.force, byUser: o["by-user"] },
      ...{ wait: !force, skipped: o.skipped, say },
    });
  }

  async function commit() {
    if (!queued) return { outcome: "go" } as const;
    return commitSays(o.branch, await runLive("node", [QUEUE, "commit", "--id", o["queue-id"]]), state);
  }

  /** After a wait for the hub: another machine may have claimed the topic, or taken the head. */
  async function toCommit(passed: string): Promise<PhaseResult | { lost: string }> {
    const fence = landingCheck();
    if (fence.outcome !== "go") return fence;
    const go = await commit();
    if ("lost" in go || go.outcome !== "go") return go;
    return sha() === passed ? fence : moved(o.branch, "after its gate");
  }

  /** A migration the branch adds numbers above every one of the trunk's; --force never skips it. A branch that adds none can't clash. */
  function migrations(): Step {
    const dir = (read.config.paths?.migrations || DEFAULT_MIGRATIONS).replace(/\/+$/, "");
    const added = git("diff", "--diff-filter=A", "--name-only", `${o.base}...${o.ref}`, "--", `${dir}/`);
    if (added === "") return null;
    const r = said(() => {
      const { lines, code } = checkBranch({ repo: o.main, base: o.base, branch: o.ref, dir });
      return { code, out: lines.join("\n") };
    });
    if (r.code === 0) return null;
    return refuse(
      "precondition",
      r.out || `the migration check (landing/land-migrations.ts) failed (exit ${r.code})`,
    );
  }

  function contextGate(): Step {
    if (tip === state.context) return null;
    const files =
      refs && refs === o["changed-at"] ? o.changed : git("diff", "--name-only", `${o.base}...${o.ref}`);
    if (files === null)
      return refuse("ci", `couldn't read ${o.branch}'s changed files for the context check: nothing landed`);
    if (!files.split("\n").includes(MAP_PATH)) return null;
    const r = contextChecks({ ...o, tip, synced: false });
    if (r.outcome !== "go") return r;
    Object.assign(values, r.values);
    state.context = tip;
    return null;
  }

  /** At tier none, at the queue's head: once a tip, so a re-entry doesn't run the tests again. */
  async function toolingGate(): Promise<Step> {
    if (!o.queue) return null;
    const at = sha();
    if (at === state.tooling) return null;
    const r = await toolingChecks({ ...o, tip: at, synced: at === state.toolingSynced });
    if (r.outcome === "sync") return { ...r, values: { tooling: "1" } };
    if (r.outcome !== "go") return r;
    Object.assign(values, r.values);
    state.tooling = at;
    return null;
  }

  /** The CI gate on the tip, watched: null once it passed. */
  async function ciGate(): Promise<Step> {
    const at = sha();
    const base = facts.trunkTip();
    values.gate_base = base;
    const dir = mkdtempSync(join(tmpdir(), "risa-land-gate-"));
    const out = join(dir, "out");
    const words = ["gate", o.branch, "--sha", at, "--tier", o.tier, "--base", base, "--out", out];
    const gate = startLive("node", [CI, ...words, ...(o.fixes ? ["--fixes", o.fixes] : [])], { cwd: o.main });
    const stopGate = async () => {
      gate.stop();
      await gate.done;
    };
    const cancelRun = async () => {
      if ((await runLive("node", [CI, "cancel", at], { cwd: o.main })) !== 0)
        warn(`warning: couldn't cancel every run of ${at.slice(0, 7)}`);
    };
    let running = true;
    try {
      const stop = await watch(gate.done, base);
      if (stop) {
        await stopGate();
        say(
          stop.lost
            ? `${stop.lost}: stopping its run`
            : `${o.base} moved under the gate (${stop.reason}): stopping its run`,
        );
        await cancelRun();
        running = false;
        if (stop.lost) return lost(stop.lost);
        if (stop.conflicts)
          return driftRefusal(l, facts, `the merge with ${o.base} conflicts`, { kept: facts.keepPlace() });
        return { outcome: "sync", reason: stop.reason };
      }
      const code = await gate.done;
      running = false;
      const g = gateRead(code, readText(out));
      Object.assign(values, { gate_run: g.run, gate_flakes: g.flakes });
      const says = gateSays(l, g, {
        ...{ tier: o.tier, reruns: Number(o.reruns || 0), syncs: state.syncs, drifted: facts.drifted },
        ...{ say, warn, standIn: (run) => localCheck(...standing(at, run)) },
      });
      if ("rerun" in says) return { outcome: "go", values: { next: "rerun", rerun: says.rerun } };
      if (says.outcome !== "go") return says;
      if (sha() !== at) return moved(o.branch, "during the gate");
      // Kept for the trunk's run that is owed once GitHub runs jobs again (land-after-acts.ts).
      if (g.refused) {
        const stood = { branch: o.branch, tip: at, tier: o.tier, run: g.refused, order: o["local-check"] };
        if (!appendEvent(runLogIn(process.env, o.loops), "land-local", stood))
          return refuse(
            "ci",
            `the run log can't be written, so nothing would ask for ${o.trunk}'s CI run once GitHub runs jobs again: nothing landed`,
          );
      }
      state.gate = g.kind;
      Object.assign(values, says.values);
      say(`check: ${values.checkline}`);
      return null;
    } catch (e) {
      // The look at the trunk failed: no run is left behind the stage's end.
      if (running) {
        warn(`the look at ${o.base} under the gate failed: stopping its run`);
        await stopGate();
        await cancelRun();
      }
      throw e;
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  /** What judges a recorded check in the place of RUN, which GitHub refused. */
  function standing(tip: string, run: string): Parameters<typeof localCheck> {
    const { config } = read;
    const { base } = o;
    return [
      { order: o["local-check"], tip, tier: o.tier, run, base, risa: config.tool.prd },
      localFacts({ main: o.main, home: o.home, dir: o.worktree, base, tip, config, env: process.env, warn }),
    ];
  }

  /**
   * While the gate waits on CI, a look every RISA_LAND_WATCH seconds (30; off for none) at the queue's
   * place, then at a trunk that moved: what stops the gate, or null once it has ended by itself.
   */
  async function watch(done: Promise<number>, from: string) {
    const every = process.env.RISA_LAND_WATCH || "30";
    if (every === "off") return null;
    const wait = 1000 * Math.max(1, Number.isFinite(Number(every)) ? Number(every) : 30);
    let ended = false;
    void done.then(() => (ended = true));
    let seen = from;
    for (;;) {
      let timer: NodeJS.Timeout | undefined;
      await Promise.race([done, new Promise((resolve) => (timer = setTimeout(resolve, wait)))]);
      clearTimeout(timer);
      if (ended) return null;
      const gone = place();
      if (gone) return { lost: gone, reason: "", conflicts: false };
      if (o.base.startsWith("origin/") && libQuiet(where, "fetch_trunk").code !== 0) continue;
      // A trunk that can't be read is no news; the judge after the gate reads it again.
      const now = git("rev-parse", o.base);
      if (now === null || now === seen) continue;
      seen = now;
      const news = movedUnderGate(l, facts);
      if (news) return { lost: "", ...news };
    }
  }

  /** The one rerun of a flake in the branch's own files: a fresh run, whose verdict the gate then reads. */
  async function rerunFlake() {
    const tip = sha();
    const at = tip.slice(0, 7);
    say(
      `the ${o.tier} gate refused ${o.branch} on a flake in its own files (run ${o.rerun}): requesting one fresh run, then the gate once more`,
    );
    const code = await runLive("node", [CI, "run", o.tier, "--ref", o.branch, "--sha", tip, "--wait"], {
      cwd: o.main,
    });
    say(`the fresh run of ${at} ended (exit ${code}): reading the gate again`);
    values.rerun_report = `CI reran ${at} once at ${o.tier}: run ${o.rerun} flaked in the branch's own files`;
  }

  /** The trunk the push just picked up, judged as an unsynced landing's: a refusal of the typecheck's own still ends the landing. */
  async function picksUp(): Promise<PhaseResult> {
    const says = (pickup: "yes" | "no"): PhaseResult => ({ outcome: "go", values: { pickup } });
    if (l.onlySynced || l.fixes || state.gate === "brake" || (l.force && !l.byUser)) return says("no");
    // Never by landing.skipRetest: the merge's message is written by now, and would not say so.
    const brought = broughtBy(o.sha, false);
    if (brought.goes === false || read.conflictsWith(o.sha)) return says("no");
    if (!l.force && facts.brake(o.sha, "all").why) return says("no");
    if (docsOnly(git, o.sha, o.ref, o.docs)) return says("yes");
    if (!facts.hasWorktree() || !facts.atTip() || !facts.isClean()) return says("no");
    const r = await typecheckMerge(l, checks, o.sha, brought.lint);
    return r?.outcome === "refuse" ? r : says(r ? "no" : "yes");
  }
}

function readText(file: string): string {
  try {
    return readFileSync(file, "utf8");
  } catch {
    // fallback: a gate that wrote nothing gave no verdict, which gateSays refuses
    return "";
  }
}
