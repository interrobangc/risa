// The durations table's path in a checkout (RISA-2765): one place for ci/test-times.mjs
// (which writes it and re-exports this) and its readers. A leaf with no imports, so the
// load gate, polled while a check waits and copied into fixtures with loops/ alone, reads
// the path without loading ci/test-times.mjs's CI tooling (ci-io.mjs, the config, hooks).

/** The durations table (per-file test seconds), relative to the checkout. */
export const TABLE_FILE = "ci/test-times.json";
