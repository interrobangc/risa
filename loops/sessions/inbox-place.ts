// inbox-place.ts: the inbox session's folder, and whether it can be opened there with nobody at the terminal.
import { realpathSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { toolCmd } from "../config/config.ts";
import { mainOf } from "../config/host.ts";
import { accountChoice, accountEnv, adapterFor, programOf } from "../providers/door.ts";
import { countsAs } from "../roles/door.ts";

/**
 * The environment a session of KIND in MAIN's repo runs with (its account's folder). Only read, so it never
 * refuses: under a fleet lock on an account this machine doesn't list, a launch does (RISA-5369: the tick stopped here).
 */
export const envOf = (kind: string, main: string | null) =>
  accountEnv(process.env, accountChoice({ main, pin: countsAs(kind).project })?.dir);

export const ownMain = () => {
  try {
    return mainOf(dirname(fileURLToPath(import.meta.url)));
  } catch {
    // fallback: an opener outside a git repo has no main checkout
    return null;
  }
};

/** The inbox session's directory: its record's, else RISA_INBOX_DIR, else ~/.risa/inbox (prd.sh's). */
export function inboxDirOf(record: { dir?: string } | null | undefined, env = process.env) {
  return record?.dir || env.RISA_INBOX_DIR || join(homedir(), ".risa", "inbox");
}

/**
 * Why the inbox session can't be opened unattended in DIR on the program CLI (the default one's when none is
 * named), or null when it can: Claude Code asks once whether to trust a new folder, and its default answer
 * exits. Trusted is a saved conversation there (a session got past the question), or the program's own
 * word: Claude Code's config marking DIR or a folder above it accepted. Both are only read.
 */
export function inboxUntrusted(
  dir: string,
  {
    cli = programOf(null),
    projects = adapterFor(cli).wrote.root(envOf("inbox", ownMain())),
    trusts = (real: string) => adapterFor(cli).account.trusts(real, envOf("inbox", ownMain())),
  } = {},
) {
  const ask = `run \`${toolCmd.prd} inbox\` once by hand and accept the folder`;
  let real;
  try {
    real = realpathSync(dir);
  } catch {
    return `its directory ${dir} doesn't exist yet: ${ask}`;
  }
  if (adapterFor(cli).wrote.has(projects, real) || trusts(real)) return null;
  return `its directory ${real} isn't trusted yet: ${ask}`;
}
