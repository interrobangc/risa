// Whether a model's own weekly limit is spent on the account a session opens on (RISA-5612, RISA-5613), as its
// launch chooses that account: for the starts the pick holds, and the kept sessions reopened all the same.
import { accountsOf, loadMachineConfig } from "../config/machine.ts";
import { accountChoice, accountKey, modelFamily } from "../providers/door.ts";
import { countsAs } from "../roles/door.ts";
import { accountNameOf, drainSettings } from "../scheduling/door.ts";
import {
  modelLimit,
  readAccounts,
  readReadings,
  staleMsOf,
  stallHolds,
  usageFolders,
} from "../usage/door.ts";
import type { ModelLimit } from "../usage/door.ts";

type Opens = {
  /** This project's main checkout. */
  main: string;
  /** The session's kind, whose account the repo may pin. */
  kind: string;
  /** The account the session's record names; unset: a new one. */
  recorded?: string | null;
  /** The account a session opens on where nothing chooses one. */
  current: string | null;
  env: NodeJS.ProcessEnv;
};
type Where = {
  /** This project's main checkout and its readings. */
  p: { main: string; usage: string };
  env: NodeJS.ProcessEnv;
  now: number;
};

/** The folder, as readings name it, of the account a session opens on. */
function opensAt({ main, kind, recorded, current, env }: Opens): string | null {
  const choice = accountChoice({ main, pin: countsAs(kind).login, account: recorded, env });
  return choice ? accountKey(choice.dir, env) : current;
}

/** Its name, as the machine config lists it; one it doesn't list, as a claim names it. */
export function opensNamed(opens: Opens): string {
  const { env } = opens;
  const key = opensAt(opens);
  const listed = accountsOf(loadMachineConfig({ env })).find((a) => accountKey(a.dir, env) === key);
  return listed?.name ?? accountNameOf(key, env);
}

const foldersOf = ({ p, env }: Where) => usageFolders(p.usage, loadMachineConfig({ env })?.repos);

/** Whether MODEL is of a family whose own limit a session of this machine met, on any account, and that still holds. */
export function limitMet(at: Where): (model: string) => boolean {
  const met = new Set(
    foldersOf(at)
      .flatMap((dir) => readReadings(dir))
      .flatMap(({ stalled }) => (stalled?.model && stallHolds(stalled, at.now) ? [stalled.model] : [])),
  );
  return (model) => met.has(modelFamily(model) ?? "");
}

/**
 * MODEL's limit on the account the session opens on, as a session of this machine met it; null: none that holds,
 * MODEL is of no family known here, or the usage watch is off (RISA_USAGE_WATCH=off).
 */
export function modelLimitWhere(
  opens: Where & Omit<Opens, "main"> & { model: string | null | undefined },
): (ModelLimit & { account: string | null }) | null {
  const { p, model, env, now } = opens;
  if (drainSettings(env).off) return null;
  const account = opensAt({ ...opens, main: p.main });
  const read = readAccounts({ folders: foldersOf(opens), accounts: [account], now, staleMs: staleMsOf(env) });
  const limit = modelLimit(read.get(account)?.usage, model);
  return limit && { ...limit, account };
}
