// A transcript's text as the cost report's rows, for the cost tests.
import { accountsProgram } from "../providers/door.ts";
import { rowsOf } from "./cost.ts";

/** TEXT's rows, with what its log says beside them. */
export const parseTranscript = (text: string, opts?: Parameters<typeof rowsOf>[1]) => {
  const used = accountsProgram().wrote.usage(opts?.file ?? "", text);
  return { ...used, rows: rowsOf(used, opts) };
};
