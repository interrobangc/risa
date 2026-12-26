// The tool's tests, in three projects (the names projects' risa.json files use):
//   core:unit        the check plan, the check times and the CI modules
//   tooling:unit     the rest of loops/ and backlog/, and release/ (Risa's ship hooks), against throwaway git repos in
//                    the OS temp dir; each runs dozens of git commands, so 20 s each
//   tooling:browser  loops/commands/browser.test.mjs alone: the browser gate, which waits on
//                    checks that hang on purpose
//   scratch          only under RISA_SCRATCH=1: a slice's throwaway *.scratch.test.mjs files, git-ignored and
//                    skipped by the three above (loops/scratch-tests.test.mjs guards it):
//                    RISA_SCRATCH=1 pnpm exec vitest run --project scratch <file>
// Each reads the fixture project's config (loops/test-support/test-setup.mjs), never a checkout's.
// The test (20 s) and hook (60 s) limits grow with the machine's load above 15 (the higher of its 1- and 5-minute loads),
// twice as steeply as the check budget, and with what a throttled Mac's CPU has lost (RISA-3885), up to five times;
// above that load the workers drop by the check budget's scale, from Vitest's own count (the cores less one), so a busy machine's run adds less to its own load
// (loops/test-support/test-limits.mjs; RISA_TEST_LOAD sets the load, RISA_TEST_SPEED the speed; RISA-1096);
// each file reads them again as it starts, so a load rising during the run lengthens later files' limits (RISA-4294),
// and each case's limit follows the load as the case starts (loops/test-support/test-runner.ts, RISA-4623).
import { fileURLToPath } from "node:url";
import { configDefaults, defineConfig } from "vitest/config";
import { TimedSequencer } from "./ci/test-shards.mjs";
import { claimWorkers } from "./loops/testing/worker-share.ts";
import { listByRunning } from "./loops/test-support/list-collect.ts";
import { checkoutEntries, namedRunFiles } from "./loops/test-support/quarantine-run.ts";
import {
  START_LIMITS,
  poolCores,
  testCores,
  testLimits,
  testLoad,
  testSpeed,
  testWorkers,
} from "./loops/test-support/test-limits.mjs";

// Once, before any file: a git under the floor stops the run (loops/test-support/test-global-setup.mjs).
const globalSetup = [fileURLToPath(new URL("./loops/test-support/test-global-setup.mjs", import.meta.url))];
// Then Risa's own quarantine (risa.json's paths.quarantine): a listed test is skipped (loops/test-support/test-quarantine.mjs).
const setupFiles = [
  fileURLToPath(new URL("./loops/test-support/test-setup.mjs", import.meta.url)),
  fileURLToPath(new URL("./loops/test-support/test-quarantine.mjs", import.meta.url)),
];
const runner = fileURLToPath(new URL("./loops/test-support/test-runner.ts", import.meta.url));
// A local run that names files (outside CI, a check or a nested run, with RISA_QUARANTINE_RUN
// unset) runs the quarantined cases of the files it names, and says so once: a fix slice's
// repeat runs reach the case it fixes (loops/test-support/quarantine-run.ts, RISA-3609).
const root = fileURLToPath(new URL(".", import.meta.url));
const quarantineRun = namedRunFiles({
  argv: process.argv,
  env: process.env,
  files: () => checkoutEntries(root).map((e) => e.file),
  root,
  cwd: process.cwd(),
});
if (quarantineRun.length) {
  process.env.RISA_QUARANTINE_RUN = quarantineRun.join(" ");
  console.log(
    `Quarantined cases run, as this run names their files: ${quarantineRun.join(", ")} (RISA_QUARANTINE_RUN= keeps them skipped).`,
  );
}
// Off for every spawned script (they pass process.env on): commands/new.sh and check-run.sh
// would otherwise poll the real machine's load, and a stopped or flaky fixture check would
// report a signal to the real backlog. The gate's and the signal's own tests set them back.
// RISA_UNIT_RAN is the check's unit step's record (test-progress.mjs): a test's own Vitest never writes to it.
const env = { RISA_LOAD_GATE: "off", RISA_SIGNAL: "off", RISA_UNIT_RAN: "" };
// In CI (.github/workflows/ci.yml), a JSON report as well: ci/write-verdict.mjs names its failed tests.
const report = process.env.RISA_CI_REPORT;
// Beside Vitest's own reporters (`minimal` under an agent, which prints only failed files), a line of
// progress at most once a minute as files and cases end, so a long passing run isn't stopped as silence (RISA-1278).
const progress = fileURLToPath(new URL("./loops/test-support/test-progress.mjs", import.meta.url));
const reporting = report
  ? { reporters: ["default", "json", progress], outputFile: { json: report } }
  : { reporters: [...configDefaults.reporters, progress] };
const load = testLoad();
const { testTimeout, hookTimeout } = testLimits({ load, speed: testSpeed(), cores: testCores() });
// Each file reads the load again as it starts, and its limits rise with it from these, never below
// (loops/test-support/test-setup.mjs, test-load.ts fileLimits; RISA-4294).
const provide = { [START_LIMITS]: { testTimeout, hookTimeout } };
// CI's test job sets RISA_TEST_WORKERS (the runner's cores less one), read only here: the lease's
// slot count (RISA_CHECK_SLOTS) stays unset, as tests spawning loops/lease.sh inherit it.
const ciWorkers = Number.parseInt(process.env.RISA_TEST_WORKERS ?? "", 10);
// Locally the run takes its share of the machine's workers against the other live runs
// (claimWorkers in loops/testing/worker-share.ts, RISA-2837), so concurrent checks together stay
// near the core count; `vitest list` (a count, no workers) and a run nested in a test's
// (VITEST_WORKER_ID set: Vitest sets VITEST itself before it reads this) claim nothing.
const claims = !process.env.VITEST_WORKER_ID && !process.argv.includes("list");
const workers =
  ciWorkers > 0
    ? ciWorkers
    : claims
      ? claimWorkers({ own: testWorkers({ load }), cores: poolCores() }).workers
      : testWorkers({ load });
// Only under --shard (CI), shards balanced by the durations table, each run longest first
// (ci/test-shards.mjs); Vitest reads a sharding sequencer only from the root config. Local
// runs keep Vitest's own order.
const sharded = process.argv.some((a) => a === "--shard" || a.startsWith("--shard="));
// Under --shard too, core:unit runs alone first, then the tooling projects: its files' seconds
// are the tier check's (ci/write-verdict.mjs), and beside a shard's tooling files its git-heavy
// ci/ tests ran up to 1.6 times slower with nothing changed (run 47731659713; RISA-2463).
const group = (/** @type {number} */ n) => (sharded ? { sequence: { groupOrder: n } } : {});
// A scratch test never runs in a normal project, and lands nowhere (.gitignore).
const SCRATCH = "**/*.scratch.test.mjs";
const unit = { testTimeout, hookTimeout, setupFiles, runner, provide, env };
const scratch =
  process.env.RISA_SCRATCH === "1"
    ? [
        {
          test: {
            name: "scratch",
            include: [SCRATCH],
            exclude: [...configDefaults.exclude, ".loops/**"],
            ...unit,
          },
        },
      ]
    : [];

export default defineConfig({
  // `vitest list` runs each file's suites to collect them (loops/test-support/list-collect.ts).
  plugins: [listByRunning()],
  test: {
    globalSetup,
    ...reporting,
    ...(workers ? { maxWorkers: workers } : {}),
    ...(sharded ? { sequence: { sequencer: TimedSequencer } } : {}),
    projects: [
      {
        test: {
          name: "core:unit",
          include: ["loops/testing/check-times.test.mjs", "loops/check-plan.test.mjs", "ci/**/*.test.mjs"],
          exclude: [...configDefaults.exclude, SCRATCH],
          testTimeout,
          hookTimeout,
          setupFiles,
          runner,
          provide,
          ...group(0),
        },
      },
      {
        test: {
          name: "tooling:unit",
          include: ["loops/**/*.test.mjs", "backlog/**/*.test.mjs", "release/**/*.test.mjs"],
          exclude: [
            "loops/testing/check-times.test.mjs",
            "loops/check-plan.test.mjs",
            "loops/commands/browser.test.mjs",
            SCRATCH,
          ],
          ...unit,
          ...group(1),
        },
      },
      {
        test: {
          name: "tooling:browser",
          include: ["loops/commands/browser.test.mjs"],
          exclude: [...configDefaults.exclude, SCRATCH],
          testTimeout,
          hookTimeout,
          setupFiles,
          runner,
          provide,
          env,
          ...group(1),
        },
      },
      ...scratch,
    ],
  },
});
