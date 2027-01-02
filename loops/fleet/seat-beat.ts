// The beat that keeps this machine's seats (lead-handover, RISA-6352): a thread of the state tender with a hub
// connection of its own, so neither a slow scan nor the dispatcher's long round holds one up. Every BEAT_MS it beats
// (seat-hub.ts seats.beat) for the launches the last scan found at work, while that scan is under SCAN_TRUST_MS old: a
// tender that stands still stops beating, and its seats go to a machine that works.
//
// startBeats(...).give(scan) hands it each scan's answer; end() stops it. It opens no connection while nobody works
// here. A hub error closes the connection, and the next beat makes another. Once it runs it is marked
// (seat-beat-mark.ts): only then does this machine take a seat. One that died is started again at the next scan.
import { Worker, isMainThread, parentPort, workerData } from "node:worker_threads";
import { HUB_VAR } from "../config/machine.ts";
import { connect } from "../store/hub-db.ts";
import type { Db } from "../store/hub-db.ts";
import { hookArgs } from "../store/hub.ts";
import { hubEnv } from "../store/live-backend.ts";
import { markBeats } from "./seat-beat-mark.ts";
import { seatOps } from "./seat-hub.ts";
import type { SeatRole } from "./seat-rules.ts";
import { message } from "./tender-text.ts";

type Env = Record<string, string | undefined>;
/** Who works here now: the launch that runs ROLE of PROJECT. */
export type Working = { project: string; role: SeatRole; launch: string };
/** A scan's answer, and when the scan began. */
export type SeatScan = { at: number; working: Working[] };

/** Between two beats: a seat lapses after many of them missed (seat-rules.ts). */
export const BEAT_MS = 30_000;
/** How long a scan's answer is beaten for. */
export const SCAN_TRUST_MS = 5 * 60_000;

/** Whom to beat for at NOW by the last SCAN. Pure. */
export const beatable = (scan: SeatScan | null, now: number): Working[] =>
  scan && Math.abs(now - scan.at) < SCAN_TRUST_MS ? scan.working : [];

type Given = { seatBeat: true; env: Env; machine: string; every: number };
export type Beats = { give: (scan: SeatScan) => void; end: () => Promise<void> };

/** The thread for MACHINE, started now. LOG: told as it starts or stops reaching the hub. */
export function startBeats({
  env,
  machine,
  log,
  every = BEAT_MS,
}: {
  env: Env;
  machine: string;
  log: (line: string) => void;
  every?: number;
}): Beats {
  let worker: Worker | null = null;
  let ended = false;
  let fault = "";
  const start = () => {
    const data: Given = { seatBeat: true, env: { ...env }, machine, every };
    const w = new Worker(new URL(import.meta.url), {
      workerData: data,
      execArgv: hookArgs({ env: env as NodeJS.ProcessEnv }),
    });
    worker = w;
    w.on("message", (m: { runs?: true; line?: string }) => {
      if (ended) return;
      if (m.line) log(m.line);
      if (!m.runs) return;
      try {
        markBeats(env, process.pid);
      } catch (e) {
        log(`the seats' beat isn't marked, so no seat is taken on this machine: ${message(e)}`);
      }
    });
    w.on("error", (e: unknown) => {
      if (message(e) !== fault) log(`the seats' beat died, started again at the next scan: ${message(e)}`);
      fault = message(e);
    });
    w.on("exit", () => {
      if (worker === w) worker = null;
    });
    // Not in the node types this repo checks with.
    (w as unknown as { unref(): void }).unref();
    return w;
  };
  start();
  return {
    give(scan) {
      if (!ended) (worker ?? start()).postMessage(scan);
    },
    async end() {
      ended = true;
      await worker?.terminate();
    },
  };
}

/** The thread's own life: a beat every EVERY ms, one after the other. */
async function beatOn({ env, machine, every }: Given, port: NonNullable<typeof parentPort>) {
  const beatSeats = seatOps(async () => {})["seats.beat"];
  let scan: SeatScan | null = null;
  let db: Db | null = null;
  let said = "";
  const tell = (state: string, line: string) => {
    if (said !== state) port.postMessage({ line });
    said = state;
  };
  port.on("message", (given: SeatScan) => (scan = given));
  port.postMessage({ runs: true });
  for (;;) {
    const began = Date.now();
    const seats = beatable(scan, began);
    try {
      if (seats.length) {
        // Read afresh at each connect: a rotation changes `hub.url`.
        db ??= await connect(String(hubEnv(env as NodeJS.ProcessEnv)[HUB_VAR] ?? ""), { env });
        const { ready } = await beatSeats(db, { machine, seats });
        if (ready) tell("up", "the seats' beat reaches the hub");
        else tell("old", "the hub has no seats table yet: no seat is beaten until risa db migrate");
      }
    } catch (e) {
      tell(
        "down",
        `the seats' beat doesn't reach the hub, trying again every ${every / 1000} s: ${message(e)}`,
      );
      const broken = db;
      db = null;
      await broken?.end().catch(() => {});
    }
    await new Promise((r) => setTimeout(r, Math.max(0, began + every - Date.now())));
  }
}

if (!isMainThread && workerData?.seatBeat && parentPort) void beatOn(workerData as Given, parentPort);
