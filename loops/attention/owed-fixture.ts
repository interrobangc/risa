// Held by the type check alone (`pnpm typecheck` reads no test file): a listing that doesn't say what is
// owed a look doesn't type-check, as it would drop a late card in silence. Nothing runs this.
import { isListed, listAsks } from "./ask-list.ts";
import type { Ask } from "./ask-record.ts";

export const forgetful = (dir: string, ask: Ask) => [
  // @ts-expect-error a listing says what is owed, or that it takes all
  listAsks(dir, {}),
  // @ts-expect-error the same
  isListed(ask),
];
