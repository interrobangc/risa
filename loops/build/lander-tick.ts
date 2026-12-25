// The lander's tick (PRD _The switch_): every marked wave on the machine stepped, and each topic's session
// mark kept.
import { HubDown } from "../store/hub-db.ts";
import { namedJobIds, RowUnread } from "./lander-deps.ts";
import type { Deps } from "./lander-deps.ts";
import { stepWave } from "./lander-step.ts";
import {
  LockBusy,
  OtherMachine,
  clearMarker,
  listMarkers,
  readMarker,
  landerWork,
  runningMark,
  readWave,
  withLock,
} from "./lander-store.ts";
import { readRecord, readRecords, sessionsDirFor, writeRecord } from "../sessions/door.ts";
import { nameOf, topicOfName } from "../roles/door.ts";

// ---- the tick ------------------------------------------------------------------------------

/** The machine's session records' folder: RISA_SESSIONS_DIR, else the main checkout's. */
const sessionsDirIn = (deps: Deps) => sessionsDirFor(deps.mainDir, deps.env);

/**
 * The session mark of the marker M (PRD _The switch_), under the topic's lock: a wave of the
 * marker's number that isn't final keeps prd-<topic> marked `running` (set again when a session
 * start cleared it); a `landed` or `back` one, or none of that number on the hub (a start that
 * crashed), sets the mark `open` (a `back` one with `landerBack` its number) and clears the
 * marker. Whether the wave is still to step. A dry run writes nothing and says what it would.
 */
function markOf(m: { topic: string; wave: number }, deps: Deps): boolean {
  const at = { env: deps.env, cwd: deps.mainDir, log: deps.log };
  return withLock(
    m.topic,
    () => {
      const wave = readWave(deps.project, m.topic, deps.hub);
      const dir = sessionsDirIn(deps);
      const name = nameOf("prd", m.topic);
      const live = wave && wave.wave === m.wave;
      if (live && wave.state !== "landed" && wave.state !== "back") {
        if (!deps.dryRun && readRecord(dir, name)?.lander !== "running")
          writeRecord(dir, name, { lander: "running" });
        return true;
      }
      const what = !live
        ? `no wave ${m.wave} on the hub`
        : wave.state === "back"
          ? `wave ${m.wave} was handed back`
          : `wave ${m.wave} landed`;
      // What the wave started and never stopped (a wake still live when it turned final, a
      // review agent, a check job): stopped before the marker goes, an ended one harmlessly.
      const left = live ? namedJobIds(wave).filter((id) => !(wave.stopped ?? []).includes(id)) : [];
      if (deps.dryRun) {
        if (left.length) deps.log(`lander ${m.topic}: ${what}; would stop ${left.join(", ")} (dry run)`);
        deps.log(`lander ${m.topic}: ${what}; would mark ${name} open and clear the marker (dry run)`);
        return false;
      }
      if (left.length) {
        for (const id of left)
          try {
            deps.job.stop(id);
          } catch {
            // fallback: already ended
          }
        deps.log(`lander ${m.topic}: ${what}; stopped ${left.join(", ")}`);
      }
      writeRecord(dir, name, {
        lander: "open",
        ...(live && wave.state === "back" ? { landerBack: m.wave } : {}),
      });
      clearMarker(m.topic, at);
      deps.log(`lander ${m.topic}: ${what}; ${name} is marked open for its closer and the marker is cleared`);
      return false;
    },
    at,
  );
}

/**
 * Each prd-* session record here marked `running` with no marker (the marker was lost) is set
 * `open`, one line each, under its topic's lock: no hub call, so no topic stays closed with
 * nothing stepping it.
 */
function lostMarks(deps: Deps) {
  const dir = sessionsDirIn(deps);
  const at = { env: deps.env, cwd: deps.mainDir, log: deps.log };
  for (const { name, record } of readRecords(dir)) {
    if (!runningMark(name, record)) continue;
    const topic = topicOfName(name, "prd");
    if (!topic || readMarker(topic, at)) continue;
    try {
      withLock(
        topic,
        () => {
          if (readMarker(topic, at) || readRecord(dir, name)?.lander !== "running") return;
          if (deps.dryRun)
            return deps.log(
              `lander ${topic}: ${name} is marked running with no marker; would mark it open (dry run)`,
            );
          writeRecord(dir, name, { lander: "open" });
          deps.log(
            `lander ${topic}: ${name} was marked running with no marker (the marker was lost); marked open`,
          );
        },
        at,
      );
    } catch (e) {
      deps.log(tickLine(topic, e));
    }
  }
}

/**
 * Step every marked topic on the machine, keeping each one's session mark (markOf), then set
 * `open` the marks no marker stands behind (lostMarks). No marker and no record marked
 * `running`: nothing, no hub call, no line. A down hub, a busy lock, another machine's wave and
 * an unread row are one line each, and change neither marker nor mark. Returns the exit:
 * always 0.
 */
export async function tickAll(deps: Deps): Promise<number> {
  const at = { env: deps.env, cwd: deps.mainDir, log: deps.log };
  if (!landerWork(readRecords(sessionsDirIn(deps)), at)) return 0;
  const markers = listMarkers(at);
  for (const m of markers) {
    try {
      if (!markOf(m, deps)) continue;
      for (const line of await stepWave(m.topic, deps)) deps.log(line);
    } catch (e) {
      deps.log(tickLine(m.topic, e));
    }
  }
  lostMarks(deps);
  return 0;
}

/** The one line for a tick's failure on TOPIC. */
export function tickLine(topic: string, e: unknown) {
  if (e instanceof HubDown) return `lander ${topic}: the hub is down; nothing stepped`;
  if (e instanceof LockBusy) return `lander ${topic}: the lock is held by pid ${e.pid}; nothing stepped`;
  if (e instanceof OtherMachine || e instanceof RowUnread) return `lander ${topic}: ${e.message}`;
  return `lander ${topic}: ${e instanceof Error ? e.message : String(e)}`;
}
