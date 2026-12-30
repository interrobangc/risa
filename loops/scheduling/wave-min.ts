// The wave minimum (RISA-1658): a non-urgent fixes topic starts, and cuts its next wave at a
// hand-over, only with this many items waiting; else it waits, or closes and frees its lane.
// The dispatcher's pick (pick.ts rule 5) and the hand-over (close-rules.ts standingClose)
// read it as caps.fixesMin.
//
//   - waveMinOf(file, env): the minimum and what set it: the stored `dispatch --wave-min`
//     (.loops/.wave-min, read every tick, so a change needs no restart), else RISA_FIXES_MIN,
//     else DEFAULT_WAVE_MIN (caps.ts).
//   - A go (`dispatch --wave-go <topic> --by user|coordinator --why <text>`): one wave below
//     the minimum for TOPIC, recorded with who and why in .loops/.wave-go/<topic>.json. The
//     start or hand-over it lets through spends it (spendGo); one never needed stays.

import { mkdirSync, readFileSync, readdirSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DEFAULT_WAVE_MIN } from "./caps.ts";

/** The highest --wave-min. */
export const MAX_WAVE_MIN = 99;
/** Where the stored --wave-min and the goes are kept, under a project's .loops (LOOPS). */
export const waveFiles = (loops: string) => ({
  waveMin: join(loops, ".wave-min"),
  waveGo: join(loops, ".wave-go"),
});
/** Who may give a go. */
export const GO_BY: string[] = ["user", "coordinator"];

/** The files whose failed read was said: once per process. */
const said = new Set<string>();

/** The stored --wave-min, or null when none or not 1-MAX_WAVE_MIN. */
function storedWaveMin(file: string): number | null {
  let text;
  try {
    text = readFileSync(file, "utf8").trim();
  } catch (e) {
    const { code, message } = e as NodeJS.ErrnoException;
    if (code !== "ENOENT" && code !== "ENOTDIR" && !said.has(file)) {
      said.add(file);
      console.error(`wave-min: reading ${file} failed: ${message}`);
    }
    return null;
  }
  return /^[1-9][0-9]?$/.test(text) ? Number(text) : null;
}

/** The wave minimum and what set it; FILE is the stored --wave-min. */
export function waveMinOf(
  file: string,
  env: Record<string, string | undefined> = process.env,
): { min: number; from: string } {
  const stored = storedWaveMin(file);
  if (stored !== null) return { min: stored, from: "dispatch --wave-min" };
  const v = env.RISA_FIXES_MIN;
  if (v && /^[1-9][0-9]*$/.test(v)) return { min: Number(v), from: "RISA_FIXES_MIN" };
  return { min: DEFAULT_WAVE_MIN, from: "default" };
}

/** Store N as the wave minimum, or "default" to drop the stored one. */
export function storeWaveMin(file: string, n: string): void {
  if (n === "default") {
    try {
      unlinkSync(file);
    } catch (e) {
      const { code, message } = e as NodeJS.ErrnoException;
      if (code !== "ENOENT" && code !== "ENOTDIR")
        console.error(`wave-min: dropping ${file} failed: ${message}`);
    }
    return;
  }
  const tmp = `${file}.${process.pid}`;
  writeFileSync(tmp, `${n}\n`);
  renameSync(tmp, file);
}

export type WaveGo = { by: string; why: string; at: string };

/** Each topic's go, by topic: unreadable ones left out, UNREAD told of each by its topic, or null: the folder. */
export function readGoes(
  dir: string,
  unread: (topic: string | null) => void = () => {},
): Record<string, WaveGo> {
  const goes: Record<string, WaveGo> = {};
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") unread(null);
    return goes;
  }
  for (const name of names) {
    if (!name.endsWith(".json")) continue;
    try {
      const g = JSON.parse(readFileSync(join(dir, name), "utf8"));
      if (g && typeof g.by === "string" && typeof g.why === "string")
        goes[name.slice(0, -5)] = { by: g.by, why: g.why, at: String(g.at ?? "") };
      else unread(name.slice(0, -5));
    } catch {
      // fallback: half written or bad is no go, as the caller is told
      unread(name.slice(0, -5));
    }
  }
  return goes;
}

/** Record TOPIC's go. */
export function writeGo(dir: string, topic: string, go: WaveGo): void {
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `${topic}.json`);
  const tmp = `${file}.${process.pid}`;
  writeFileSync(tmp, JSON.stringify(go) + "\n");
  renameSync(tmp, file);
}

/** Spend TOPIC's go: true when there was one. */
export function spendGo(dir: string, topic: string): boolean {
  try {
    unlinkSync(join(dir, `${topic}.json`));
    return true;
  } catch (e) {
    const { code, message } = e as NodeJS.ErrnoException;
    if (code !== "ENOENT" && code !== "ENOTDIR")
      console.error(`wave-min: ${topic}'s go couldn't be deleted, so it stands: ${message}`);
    return false;
  }
}

/** How a log line names a go. */
export const goText = (go: WaveGo): string => `the ${go.by}'s go (${go.why})`;
