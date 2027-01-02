// Whether a model's own weekly limit is spent on the account a session opens on (RISA-5612, RISA-5613), as its
// launch chooses that account: for the starts the pick holds, and the kept sessions reopened all the same.
import { loadMachineConfig } from "../config/machine.ts";
import { accountChoice, accountKey, modelFamily } from "../providers/door.ts";
import { countsAs } from "../roles/door.ts";
import { drainSettings } from "../scheduling/door.ts";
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

/** The folder, as readings name it, of the account chosen for a session; undefined: nothing chooses one. */
export function chosenAt({ main, kind, recorded, env }: Omit<Opens, "current">): string | null | undefined {
  const choice = accountChoice({ main, pin: countsAs(kind).login, account: recorded, env });
  return choice ? accountKey(choice.dir, env) : undefined;
}

/** The same of the account a session opens on. */
export function opensAt({ current, ...opens }: Opens): string | null {
  const chosen = chosenAt(opens);
  return chosen === undefined ? current : chosen;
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
 * MODEL's limit on ACCOUNT, as a session of this machine met it; null: none that holds, MODEL is of no family known
 * here, or the usage watch is off (RISA_USAGE_WATCH=off).
 */
export function modelLimitOn(
  at: Where & { account: string | null; model: string | null | undefined },
): ModelLimit | null {
  const { account, model, env, now } = at;
  if (drainSettings(env).off) return null;
  const read = readAccounts({ folders: foldersOf(at), accounts: [account], now, staleMs: staleMsOf(env) });
  return modelLimit(read.get(account)?.usage, model);
}

/** The same on the account the session opens on, with that account. */
export function modelLimitWhere(
  opens: Where & Omit<Opens, "main"> & { model: string | null | undefined },
): (ModelLimit & { account: string | null }) | null {
  const account = opensAt({ ...opens, main: opens.p.main });
  const limit = modelLimitOn({ ...opens, account });
  return limit && { ...limit, account };
}
