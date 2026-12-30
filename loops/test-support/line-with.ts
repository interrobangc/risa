// A message is checked by the values it carries, never by its sentence: rewording it fails no test.

/** Matches a text (a list of them, an error) with one line that holds every PART, in any order. */
export function lineWith(...parts: (string | RegExp)[]) {
  const lines = (value: unknown): string[] =>
    Array.isArray(value)
      ? value.flatMap(lines)
      : String(value instanceof Error ? value.message : (value ?? "")).split("\n");
  const holds = (line: string, part: string | RegExp) =>
    typeof part === "string" ? line.includes(part) : part.test(line);
  return {
    $$typeof: Symbol.for("jest.asymmetricMatcher"),
    asymmetricMatch: (value: unknown) =>
      lines(value).some((line) => parts.every((part) => holds(line, part))),
    toString: () => "lineWith",
    getExpectedType: () => "string",
    toAsymmetricMatcher: () => `lineWith(${parts.map(String).join(", ")})`,
  };
}
