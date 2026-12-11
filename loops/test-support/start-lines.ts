// start-lines.ts: what a pass entry's stub prints when the front door starts it, built from
// the route table (loops/commands/routes.ts), for the tests that start every pass entry
// (cli.test.mjs, prd-front.test.mjs). Their stubs print `file <path>`, an `arg` line per
// argument and an `env` line per RISA_* variable, sorted; the temp root is written <root>
// and the fixture's repo is <root>/repo.
import type { Route } from "../commands/routes.ts";

/** The fixture repo's main checkout, as the stubs' output writes it. */
const MAIN = "<root>/repo";

/**
 * Route R started as WORD with ARGS: its file, the command word (passWord), its fixed words,
 * --main around the arguments, and the variables (the tests' own, RISA_MAIN, the defaults).
 */
export function startLines(r: Route, word: string, args: string[]): string {
  const argv = [
    ...(r.passWord ? [word] : []),
    ...r.words,
    ...(r.main === "before" ? ["--main", MAIN] : []),
    ...args,
    ...(r.main === "after" ? ["--main", MAIN] : []),
  ];
  const env = [
    "RISA_MACHINE_CONFIG=",
    `RISA_MAIN=${MAIN}`,
    "RISA_NO_PIN=1",
    ...r.defaults.map((d) => `${d.name}=${MAIN}/.loops/${d.dir}`),
  ].sort();
  const lines = [`file ${r.file}`, ...argv.map((a) => `arg ${a}`), ...env.map((e) => `env ${e}`)];
  return `${lines.join("\n")}\n`;
}
