// `risa machine` (RISA-3937, RISA-6341): what this machine's config says, and whether the machine is ready for work.
//
//   risa machine show            the machine config with every URL's password masked (fleet/machine-show.ts)
//   risa machine check [--try]   what a machine needs for work, what is missing and its fix (machine-check.ts);
//                                --try opens one small session too; exit 0 ready, 1 not
//   risa machine --help          these lines
//
// It runs in any folder, with no project and no machine config: a new machine has neither.
import { isMain } from "../shared/is-main.mjs";
import { machineCommand } from "../fleet/door.ts";

const USAGE = `usage: risa machine show            the machine config with every URL's password masked
       risa machine check [--try]   is this machine ready for work: what is missing, each with its fix;
                                    --try also opens one small session and closes it
`;

/** The command ARGV names, and its exit. */
export async function machine(argv: string[], env: NodeJS.ProcessEnv = process.env): Promise<number> {
  const [word, ...more] = argv;
  if (argv.some((a) => a === "--help" || a === "-h")) {
    process.stdout.write(USAGE);
    return 0;
  }
  if (word === "check" && more.every((a) => a === "--try")) {
    const { machineCheck } = await import("./machine-check.ts");
    return machineCheck({ env, trial: more.length > 0 });
  }
  if (word !== "show" || more.length) {
    process.stderr.write(USAGE);
    return 2;
  }
  const { out, err, code } = machineCommand(argv, env);
  if (out) process.stdout.write(out);
  if (err) process.stderr.write(err);
  return code;
}

if (isMain(import.meta.url))
  machine(process.argv.slice(2)).then(
    // exitCode, not exit: what was printed reaches a pipe before the process ends.
    (code) => (process.exitCode = code),
    (e) => {
      console.error(`machine: ${e instanceof Error ? e.message : e}`);
      process.exitCode = 1;
    },
  );
