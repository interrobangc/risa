import { scaledWait } from "./test-limits.mjs";

/** S seconds for a started command, scaled for the load as the tests' own limits are (RISA-3887). */
export const secs = (s: number) => Math.ceil(scaledWait(s * 1000) / 1000);
