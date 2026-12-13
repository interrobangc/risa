// `vitest list` collects by running each file's suites, not by reading its source
// (RISA-3509, RISA-3578). Vitest 5's list parses files statically by default, and its
// parser takes any call named it, test, test… or …Test for a test case: each
// testTempDir("cost-standing-old-hub-") inside a case was listed as a case named after
// its prefix, and describe.each's cases once each, named "%s", so a count from the list
// was wrong both ways (cost-standing: 26 listed, 20 cases). Run-based collection lists
// what a run would run, each expanded; it reads every file's module and describe bodies,
// so the whole repo's list takes about five times as long (81 s against 15 s, 2026-12-13).
// --static-parse on the command line keeps Vitest's fast parse.

type Collect = (filters?: string[], options?: Record<string, unknown>) => Promise<unknown>;

/** Whether ARGV asks for Vitest's static parse itself. */
export const asksStatic = (argv: string[]): boolean =>
  argv.some((a) => /^--static-?[pP]arse(=true)?$/.test(a));

/** A Vitest plugin: `vitest list` collects by running the files, unless ARGV asks for the static parse. */
export function listByRunning(argv: string[] = process.argv) {
  return {
    name: "risa:list-by-running",
    configureVitest({ vitest }: { vitest: { collect: Collect } & { risaListByRunning?: true } }) {
      if (asksStatic(argv) || vitest.risaListByRunning) return;
      vitest.risaListByRunning = true;
      const collect = vitest.collect.bind(vitest);
      vitest.collect = (filters, options) => collect(filters, { ...options, staticParse: false });
    },
  };
}
