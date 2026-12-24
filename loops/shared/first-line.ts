/** An error's first line, for a log line or a stop mark: "Error: boom". */
export const firstLine = (e: unknown) =>
  (e instanceof Error ? `${e.name}: ${e.message}` : String(e)).split("\n")[0];
