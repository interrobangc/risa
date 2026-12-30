// When the user last wrote from the console, for a message that is filed in a mailbox's folder and is no row on the
// hub (RISA-6062): noted there, for every machine's `console.lastSent`, and in this machine's folder, for one with no
// hub. A message that is a row needs no note.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { cacheDir, defaultHub, hubConfigured } from "../store/live-backend.ts";
import { CONSOLE_WROTE } from "./hub-console.ts";
import { lineOf, readConsoleKey, verifyConsole } from "./messages.ts";

/** The note's one key among the hub's records of its kind. */
const FLEET_KEY = "fleet";
/** This machine's note, in the machine folder. */
const HERE = "console-wrote.json";
/** The longest the console's send waits for it. */
const LIMIT_MS = 3_000;

type Env = NodeJS.ProcessEnv;

/** Note that the user wrote at NOW, by MESSAGE, just filed; nothing for one whose signature isn't the console's. A note not taken is said: the message is filed all the same. */
export function noteConsole(
  message: { via?: string; [field: string]: unknown },
  {
    env = process.env,
    hub,
    now = Date.now(),
  }: { env?: Env; hub?: ((op: string, args?: any) => any) | null; now?: number },
): void {
  if (!verifyConsole(message, readConsoleKey(env))) return;
  const at = new Date(now).toISOString();
  try {
    const dir = cacheDir(env);
    mkdirSync(dir, { recursive: true });
    const tmp = join(dir, `${HERE}.${process.pid}.tmp`);
    writeFileSync(tmp, JSON.stringify({ at }));
    renameSync(tmp, join(dir, HERE));
    if (!hub && !hubConfigured(env)) return;
    const call = hub ?? defaultHub(env, { timeoutMs: LIMIT_MS });
    call("records.put", { kind: CONSOLE_WROTE, key: FLEET_KEY, record: { at }, at });
  } catch (e) {
    console.error(
      `the message is filed, but other machines weren't told that the user writes from the console, so a question dialog may open there: ${lineOf(e)}`,
    );
  }
}

/** When this machine last noted one, or null: never. Throws on a note that can't be read. */
export function consoleWroteHere(env: Env = process.env): string | null {
  const file = join(cacheDir(env), HERE);
  if (!existsSync(file)) return null;
  const { at } = JSON.parse(readFileSync(file, "utf8"));
  if (typeof at !== "string" || Number.isNaN(Date.parse(at))) throw new Error(`${file} holds no time`);
  return at;
}
