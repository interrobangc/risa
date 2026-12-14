// risa machine show: the machine config (~/.risa/machine.json, or RISA_MACHINE_CONFIG's
// file; machine.ts machineConfigPath) as JSON, every URL's password masked, so a session
// can see the settings without the hub database's password reaching its transcript
// (RISA-3937; sessions/machine-file-guard.ts refuses a print of the file itself and names
// this). A URL's password is `scheme://user:***@…`, a `password=` query value `***`; a URL
// with no password is unchanged.
//
//   risa machine show       the file, masked, two-space indent
//   risa machine --help     this usage
//
// Exit 1: no machine config (none at the path, or RISA_MACHINE_CONFIG set empty); exit 2:
// a usage error, or a file that isn't JSON (its text is never printed).

import { existsSync, readFileSync } from "node:fs";
import { isMain } from "../shared/is-main.mjs";
import { machineConfigPath } from "./machine.ts";

const USAGE = `usage: risa machine show   the machine config with every URL's password masked
`;

/** TEXT with each URL's password and each `password=` value replaced by `***`. */
export function maskSecrets(text: string): string {
  return (
    text
      // greedy to the string's last `@`: a password may hold any punctuation or a space, and
      // masking too much is safe (each JSON string is masked alone, maskedMachine)
      .replace(/([a-z][a-z0-9+.-]*:\/\/[^\s:/@]*):.*@/gi, "$1:***@")
      .replace(/([?&]password=)[^&#]*/gi, "$1***")
  );
}

/** VALUE with every string in it masked (maskSecrets), keys and shape kept. */
export function maskedMachine(value: unknown): unknown {
  if (typeof value === "string") return maskSecrets(value);
  if (Array.isArray(value)) return value.map(maskedMachine);
  if (value && typeof value === "object")
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, maskedMachine(v)]));
  return value;
}

/** `risa machine ARGS`: the output, the error line and the exit code. */
export function machineCommand(
  args: string[],
  env: Record<string, string | undefined> = process.env,
): { out: string; err: string; code: number } {
  const [verb, ...rest] = args;
  if (args.some((a) => a === "--help" || a === "-h")) return { out: USAGE, err: "", code: 0 };
  if (verb !== "show" || rest.length) return { out: "", err: USAGE, code: 2 };
  const path = machineConfigPath(env);
  if (!path || !existsSync(path))
    return { out: "", err: `machine show: no machine config${path ? ` at ${path}` : ""}\n`, code: 1 };
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, "utf8"));
  } catch {
    // fallback: its text may hold the password, so only the path is named
    return { out: "", err: `machine show: ${path} isn't JSON\n`, code: 2 };
  }
  return { out: `${JSON.stringify(maskedMachine(raw), null, 2)}\n`, err: "", code: 0 };
}

if (isMain(import.meta.url)) {
  const { out, err, code } = machineCommand(process.argv.slice(2));
  if (out) process.stdout.write(out);
  if (err) process.stderr.write(err);
  process.exitCode = code;
}
