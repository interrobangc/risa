// The refusal to act on a live checkout from a test (cut from base.ts).
import { realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve, sep } from "node:path";

/**
 * Why acting on MAIN is refused, or null: under a test run (ENV.VITEST, or the test home
 * RISA_TEST_HOME a child env built from scratch carries), a main checkout outside the run's
 * temp folder (RISA_TEST_TEMP, else the OS one) is a real checkout, the live fleet's. A
 * fixture's repo is always in it, so a test that strays onto the live fleet fails loudly
 * instead of stopping its dispatcher or sessions (RISA-4205; lib.sh refuse_live_under_test).
 */
export function liveMainRefusal(
  what: string,
  main: string,
  env: NodeJS.ProcessEnv = process.env,
  tmp: string = env.RISA_TEST_TEMP || tmpdir(),
): string | null {
  if (!env.VITEST && !env.RISA_TEST_HOME) return null;
  const real = (p: string) => {
    try {
      return realpathSync(p);
    } catch {
      // fallback: a path that doesn't exist yet is compared as written.
      return resolve(p);
    }
  };
  const m = real(main);
  const t = real(tmp).replace(/\/+$/, "");
  if (m.startsWith(t + sep)) return null;
  return `${what}: refusing to act on ${m} under a test: it is a real checkout, outside the test run's temp folder ${t}; a test runs it in a fixture repo there (RISA-4205)`;
}
