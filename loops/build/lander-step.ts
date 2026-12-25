// One step of a topic's wave, under its lock, and a job step's parts (lander.ts): the facts are read, the
// plan asked, each step's handler run and the record written after every step.
import { applyResult, nextSteps, openMerge } from "./lander-plan.ts";
import { FRONT, RowUnread } from "./lander-deps.ts";
import type { Deps } from "./lander-deps.ts";
import { gatherFacts } from "./lander-facts.ts";
import { handlerOf, jobKindsOf, withLine } from "./lander-handlers.ts";
import { LockBusy, ownWave, readBack, readWave, withLock, writeWave } from "./lander-store.ts";

/** A job part's wait for the lock. */
export const PART_LOCK_MS = 60_000;
/** Rounds of nextSteps in one stepWave (each re-reads the facts); a round with no change ends it. */
const ROUNDS = 12;

// ---- one step -----------------------------------------------------------------------------

/**
 * One step of TOPIC's wave, under its lock with no wait: read, own, gather, apply a hand-back
 * request naming this wave, then each step in turn (handler, applyResult, writeWave), round by
 * round until a round changes nothing. Returns the lines to print. Throws HubDown, LockBusy,
 * OtherMachine, RowUnread.
 */
export function stepWave(topic: string, deps: Deps): Promise<string[]> {
  return withLock(topic, () => stepLocked(topic, deps), {
    waitMs: deps.lockWaitMs ?? 0,
    env: deps.env,
    cwd: deps.mainDir,
  });
}

/** Whether the hand-back REQ asks for is this wave's and not taken yet. */
function backDue(wave: any, req: any) {
  return (
    req &&
    !wave.backAsked &&
    !["landed", "back"].includes(wave.state) &&
    req.wave === wave.wave &&
    req.startedAt === wave.startedAt &&
    !wave.lines.some(
      (l: any) => l.step === "hand-back" && l.at >= req.at && /^hand-back asked/.test(l.result),
    )
  );
}

/** A step no seam handles: one step line saying so, not repeated. */
function noHandler(wave: any, step: any, deps: Deps, save: (w: any) => void) {
  const line = {
    step: step.kind,
    slice: step.slice ?? null,
    result: `no handler: unrecognised${step.exception ? ` (${step.exception})` : ""}`,
  };
  const last = wave.lines[wave.lines.length - 1];
  if (!(last && last.step === line.step && last.result === line.result && last.slice === line.slice))
    save(withLine(wave, line, deps.now()));
}

async function stepLocked(topic: string, deps: Deps) {
  const said: string[] = [];
  let wave = readWave(deps.project, topic, deps.hub);
  if (!wave) return [`lander ${topic}: no wave on the hub`];
  ownWave(wave, deps.machine);
  const save = (w: any) => {
    writeWave(w, { ...deps.hub, now: deps.now() });
    wave = w;
  };
  const jobKinds = jobKindsOf(deps);
  const back = readBack(wave.project, topic, deps.hub);
  for (let round = 0; round < ROUNDS; round++) {
    const facts = await gatherFacts(wave, deps, { back });
    if (facts.row == null) {
      if (round === 0) throw new RowUnread(topic, "the backlog's prd show failed");
      break;
    }
    const req = facts.back;
    if (backDue(wave, req)) {
      if (deps.dryRun) {
        said.push(`lander ${topic}: would take the hand-back asked by ${req.by ?? "?"}: ${req.why}`);
        break;
      }
      save(
        applyResult(
          wave,
          { kind: "hand-back", record: true, ask: req.why, by: req.by ?? null },
          {},
          deps.now(),
        ),
      );
      said.push(`lander ${topic}: hand-back asked by ${req.by ?? "?"}: ${req.why}`);
      continue;
    }
    const steps = nextSteps(wave, facts);
    if (deps.dryRun) {
      for (const s of steps) said.push(`lander ${topic}: would ${describe(s)}`);
      break;
    }
    let changed = false;
    for (const step of steps) {
      // A half-done merge with no begun line is never the lander's: no merge runs over it.
      if (step.kind === "merge" && !step.abort && facts.mergeHalfDone && !openMerge(wave)) continue;
      const before = JSON.stringify(wave);
      if (step.record) save(applyResult(wave, step, {}, deps.now()));
      else if (jobKinds[step.kind]) {
        const job = deps.job.start({
          label: `lander-${topic}-${step.kind}`,
          cmd: [...FRONT, "lander", "do", topic, step.kind],
          cwd: deps.topicDir(topic),
        });
        save(applyResult(wave, step, { job }, deps.now()));
      } else {
        const handler = handlerOf(deps, step.kind);
        if (!handler) noHandler(wave, step, deps, save);
        else {
          const ctx = {
            wave,
            topic,
            deps,
            record: (r: any) => save(applyResult(wave, step, r, deps.now())),
            line: (l: any) => save(withLine(wave, l, deps.now())),
          };
          const result = await handler(step, ctx);
          save(applyResult(wave, step, result ?? {}, deps.now()));
        }
      }
      if (JSON.stringify(wave) !== before) {
        changed = true;
        said.push(`lander ${topic}: ${describe(step)}: ${wave.lines[wave.lines.length - 1]?.result ?? ""}`);
      }
    }
    if (!changed) break;
  }
  return said;
}

/** A step in a few words, for a line. */
function describe(s: any) {
  return `${s.kind}${s.slice != null ? ` slice ${s.slice}` : ""}${s.case ? ` ${s.case}` : ""}`;
}

// ---- a job step's parts --------------------------------------------------------------------

/** The parts of KIND's job done since its last end, by their step lines. */
function partsDone(wave: any, kind: string) {
  const lines = wave.lines;
  let from = 0;
  for (let i = lines.length - 1; i >= 0; i--)
    if (lines[i].key === kind && lines[i].ended != null) {
      from = i + 1;
      break;
    }
  return new Set(
    lines
      .slice(from)
      .filter((l: any) => l.key === kind && l.part)
      .map((l: any) => l.part),
  );
}

/**
 * Run KIND's parts (a seam's jobSteps) for TOPIC: each under the lock with a minute's wait,
 * skipped when its step line is there since the job's last end, and followed by its line.
 * Returns the exit: 0, 1 on a part that throws, 75 on a lock it couldn't get.
 */
export async function doJob(topic: string, kind: string, deps: Deps): Promise<number> {
  const parts = jobKindsOf(deps)[kind];
  if (!parts) {
    deps.log(`lander do: no job step ${kind}`);
    return 1;
  }
  const lockOpts = { waitMs: deps.partLockMs ?? PART_LOCK_MS, env: deps.env, cwd: deps.mainDir };
  const end = (code: number) =>
    withLock(
      topic,
      () => {
        const wave = ownWave(readWave(deps.project, topic, deps.hub), deps.machine);
        writeWave(
          withLine(
            wave,
            { step: kind, key: kind, ended: code, result: `job parts ended ${code}` },
            deps.now(),
          ),
          { ...deps.hub, now: deps.now() },
        );
      },
      lockOpts,
    );
  try {
    for (const part of parts) {
      const ran = await withLock(
        topic,
        async () => {
          const wave = readWave(deps.project, topic, deps.hub);
          if (!wave) throw new Error(`no ${topic} wave on the hub`);
          ownWave(wave, deps.machine);
          if (partsDone(wave, kind).has(part.name)) return false;
          const r = await part.run({ wave, topic, deps });
          const now = readWave(deps.project, topic, deps.hub) ?? wave;
          writeWave(
            withLine(
              now,
              { step: kind, key: kind, part: part.name, result: r?.said ?? `${part.name} done` },
              deps.now(),
            ),
            { ...deps.hub, now: deps.now() },
          );
          return true;
        },
        lockOpts,
      );
      if (ran) deps.log(`lander ${topic} ${kind}: ${part.name}`);
    }
  } catch (e) {
    if (e instanceof LockBusy) {
      deps.log(e.message);
      return 75;
    }
    deps.log(`lander ${topic} ${kind}: ${e instanceof Error ? e.message : e}`);
    try {
      await end(1);
    } catch (e) {
      // the lock or the hub: the job's exit says it
      deps.log(`lander ${topic} ${kind}: ending failed: ${e instanceof Error ? e.message : e}`);
    }
    return 1;
  }
  try {
    await end(0);
  } catch (e) {
    if (e instanceof LockBusy) return 75;
    throw e;
  }
  return 0;
}
