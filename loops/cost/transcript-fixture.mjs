// A transcript's text as the cost report's rows, for the cost tests.
import { adapterFor } from "../providers/door.ts";
import { rowsOf } from "./cost.ts";

/** TEXT's rows, with what its log says beside them. @param {string} text @param {Parameters<typeof rowsOf>[1]} [opts] */
export const parseTranscript = (text, opts) => {
  const used = adapterFor("claude").wrote.usage(opts?.file ?? "", text);
  return { ...used, rows: rowsOf(used, opts) };
};
