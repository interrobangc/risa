// How a session's hook says a failure: one line on stderr, which context-link.sh shows the session.

/** Say on stderr, in one line, that WHAT failed with E. */
export const say = (what: string, e: unknown) =>
  void process.stderr.write(
    `context: ${what}: ${(e instanceof Error ? e.message : String(e)).replace(/\s+/g, " ")}\n`,
  );
