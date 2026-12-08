// The wave minimum (RISA-1658): a non-urgent fixes topic starts, and cuts its next wave at a
// hand-over, only with this many items waiting; else it waits, or closes and frees its lane.
// The dispatcher's pick (dispatch-pick.mjs rule 5) and the hand-over (sessions/rotate.ts standingClose)
// read it as caps.fixesMin.
//
//   - waveMinOf(file, env): the minimum and what set it: the stored `dispatch --wave-min`
//     (.loops/.wave-min, read every tick, so a change needs no restart), else RISA_FIXES_MIN,
//     else DEFAULT_WAVE_MIN.
//   - A go (`dispatch --wave-go <topic> --by user|coordinator --why <text>`): one wave below
//     the minimum for TOPIC, recorded with who and why in .loops/.wave-go/<topic>.json. The
//     start or hand-over it lets through spends it (spendGo); one never needed stays.

import { mkdirSync, readFileSync, readdirSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** The wave minimum when neither --wave-min nor RISA_FIXES_MIN sets one. */
export const DEFAULT_WAVE_MIN = 3;
/** The highest --wave-min. */
export const MAX_WAVE_MIN = 99;
/** Who may give a go. */
export const GO_BY = ["user", "coordinator"];

/** The stored --wave-min, or null when none or not 1-MAX_WAVE_MIN. @param {string} file */
export function storedWaveMin(file) {
  let text;
  try {
    text = readFileSync(file, "utf8").trim();
  } catch {
    return null;
  }
  return /^[1-9][0-9]?$/.test(text) ? Number(text) : null;
}

/**
 * The wave minimum and what set it.
 * @param {string} file the stored --wave-min @param {Record<string, string | undefined>} [env]
 * @returns {{ min: number, from: string }}
 */
export function waveMinOf(file, env = process.env) {
  const stored = storedWaveMin(file);
  if (stored !== null) return { min: stored, from: "dispatch --wave-min" };
  const v = env.RISA_FIXES_MIN;
  if (v && /^[1-9][0-9]*$/.test(v)) return { min: Number(v), from: "RISA_FIXES_MIN" };
  return { min: DEFAULT_WAVE_MIN, from: "default" };
}

/** Store N as the wave minimum, or "default" to drop the stored one. @param {string} file @param {string} n */
export function storeWaveMin(file, n) {
  if (n === "default") {
    try {
      unlinkSync(file);
    } catch {
      /* none stored */
    }
    return;
  }
  const tmp = `${file}.${process.pid}`;
  writeFileSync(tmp, `${n}\n`);
  renameSync(tmp, file);
}

/** @typedef {{ by: string, why: string, at: string }} WaveGo */

/** Each topic's go, by topic: unreadable ones left out. @param {string} dir @returns {Record<string, WaveGo>} */
export function readGoes(dir) {
  /** @type {Record<string, WaveGo>} */
  const goes = {};
  /** @type {string[]} */
  let names;
  try {
    names = readdirSync(dir);
  } catch {
    return goes;
  }
  for (const name of names) {
    if (!name.endsWith(".json")) continue;
    try {
      const g = JSON.parse(readFileSync(join(dir, name), "utf8"));
      if (g && typeof g.by === "string" && typeof g.why === "string")
        goes[name.slice(0, -5)] = { by: g.by, why: g.why, at: String(g.at ?? "") };
    } catch {
      /* half written or bad: no go */
    }
  }
  return goes;
}

/** Record TOPIC's go. @param {string} dir @param {string} topic @param {WaveGo} go */
export function writeGo(dir, topic, go) {
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `${topic}.json`);
  const tmp = `${file}.${process.pid}`;
  writeFileSync(tmp, JSON.stringify(go) + "\n");
  renameSync(tmp, file);
}

/** Spend TOPIC's go: true when there was one. @param {string} dir @param {string} topic */
export function spendGo(dir, topic) {
  try {
    unlinkSync(join(dir, `${topic}.json`));
    return true;
  } catch {
    return false;
  }
}

/** How a log line names a go. @param {WaveGo} go */
export const goText = (go) => `the ${go.by}'s go (${go.why})`;
