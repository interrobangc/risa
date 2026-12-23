/** The last line of OUT that says something, trimmed; "" when none does. */
export const lastLine = (out: string): string =>
  out
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean)
    .at(-1) ?? "";
