// Whether a model's own weekly limit is spent on the account a session opens on (RISA-5612, RISA-5613), as its
// launch chooses that account: for the starts the pick holds, and the kept sessions reopened all the same.
import { loadMachineConfig } from "../config/machine.ts";
import { accountChoice, accountKey, modelFamily } from "../providers/door.ts";
import { countsAs } from "../roles/door.ts";
import {
  modelLimit,
  readAccounts,
  readReadings,
  staleMsOf,
  stallHolds,
  usageFolders,
} from "../usage/door.ts";
import type { ModelLimit } from "../usage/door.ts";

type Where = {
  /** This project's main checkout and its readings. */
  p: { main: string; usage: string };
  env: NodeJS.ProcessEnv;
  now: number;
};
type Opens = Where & {
  /** The session's kind, whose account the repo may pin. */
  kind: string;
  model: string | null | undefined;
  /** The account the session's record names; unset: a new one. */
  recorded?: string | null;
  /** The account a session opens on where nothing chooses one. */
  current: string | null;
};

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

/** MODEL's limit there, as a session of this machine met it; null: none that holds, or MODEL is of no family known here. */
export function modelLimitWhere(opens: Opens): ModelLimit | null {
  const { p, kind, model, recorded, current, env, now } = opens;
  const choice = accountChoice({ main: p.main, pin: countsAs(kind).login, account: recorded, env });
  const account = choice ? accountKey(choice.dir, env) : current;
  const read = readAccounts({ folders: foldersOf(opens), accounts: [account], now, staleMs: staleMsOf(env) });
  return modelLimit(read.get(account)?.usage, model);
}
