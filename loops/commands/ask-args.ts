// What the ask, asks and answer commands share (ask-front.ts, ask-filing.ts, asks-front.ts): the refusal,
// their clock, the asks folder and their options.
import { readFileSync } from "node:fs";
import { markMoved } from "../attention/door.ts";
import { toolCmd } from "../config/config.ts";

export const fail: (msg: string, code?: number) => never = ((msg: string, code = 1) => {
  console.error(`${toolCmd.prd}: ${msg}`);
  process.exit(code);
}) as (msg: string, code?: number) => never;

/** Now, ms: RISA_CLOCK_FILE's epoch seconds when set (as dispatch.mjs reads it), else the real clock. */
export const nowOf = () => {
  const file = process.env.RISA_CLOCK_FILE;
  if (file) {
    const s = Number(readFileSync(file, "utf8").trim());
    if (Number.isFinite(s)) return s * 1000;
  }
  return Date.now();
};

/** The asks folder, on the hub from here on when it holds none and its project's are there (markMoved). */
export const dirOf = () => {
  const dir = process.env.RISA_ASKS_DIR || fail(`RISA_ASKS_DIR isn't set (run this through ${toolCmd.prd})`);
  markMoved(dir);
  return dir;
};

/** The parsed options: a valued one its text, a flag `true`; --option and --own-words every value. */
export type Options = { option: string[]; "own-words"?: string[]; [name: string]: any };

// Each option takes one value; --option and --own-words repeat.
export function parse(argv: string[], valued: string[], flags: string[] = []) {
  const opts: Options = { option: [] };
  const rest: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const name = a.startsWith("--") ? a.slice(2) : null;
    if (name && valued.includes(name)) {
      // One that is a flag too (`asks --done`, then `--shown`) takes no value when none follows.
      if (flags.includes(name) && (argv[i + 1] == null || argv[i + 1].startsWith("--"))) {
        opts[name] = true;
        continue;
      }
      const v = argv[++i];
      if (v == null) fail(`--${name} needs a value`);
      if (name === "option") opts.option.push(v);
      // Absent unless given: a command counts the options it was handed.
      else if (name === "own-words") (opts[name] ??= []).push(v);
      else opts[name] = v;
    } else if (name && flags.includes(name)) opts[name] = true;
    else if (name) fail(`unknown option ${a}`);
    else rest.push(a);
  }
  return { opts, rest };
}

/** A days knob from the environment (fractions allowed), else FALLBACK; anything but a number at least 0 is refused. */
export const daysOf = (key: string, fallback: number) => {
  const v = process.env[key];
  if (v == null || v === "") return fallback;
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? n : fail(`${key} must be a number of days at least 0, not "${v}"`);
};
