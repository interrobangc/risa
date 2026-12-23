// verdict-shape.mjs: part of `ci` (ci.mjs has the map). What every part knows of a verdict
// (verdict.json): its format's version, its kind as read, whether it fails with nothing named,
// and the length a failure's message is cut at. It imports nothing.

/** The verdict file's version this reader knows. The project's CI writes the file. */
export const VERDICT_VERSION = 1;

/**
 * A stored verdict's kind as every reader takes it, the one place a kind reads as green:
 * a `time` verdict (a green run with a tier over its seconds ceiling, from before
 * RISA-2888) is green; its breaches only warn (RISA-2926).
 * @param {any} v
 */
export const kindOf = (v) => (v?.kind === "time" ? "green" : v?.kind);

/**
 * Whether a verdict failed and names no test or file: its jobs say why, or nothing does.
 * @param {any} v
 */
export const failsUnnamed = (v) =>
  (v?.kind === "file" || v?.kind === "brake") &&
  !v.failed?.truncated &&
  ![v.failed?.tests, v.failed?.files, v.failed?.hung, v.brake?.tests, v.brake?.files, v.flaky].some(
    (list) => list?.length,
  );

/** A failure message's cap: enough for an assertion's numbers and a locator's error, small for a verdict. */
export const MAX_MESSAGE = 500;
