// A small JSON file holding a version `v` and one list, as an area keeps its records: read or refused.

/**
 * TEXT's JSON object, its `v` V and its LIST a list; null for no text (an absent file). Anything
 * else throws what REFUSE makes of the reason, one line naming FILE.
 */
export function parseListFile(
  text: string | null | undefined,
  { file, v, list, refuse }: { file: string; v: number; list: string; refuse: (why: string) => Error },
): Record<string, any> | null {
  if (text === null || text === undefined) return null;
  let raw;
  try {
    raw = JSON.parse(text);
  } catch (e) {
    throw refuse(`${file}: not JSON (${e instanceof Error ? e.message : e})`);
  }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw))
    throw refuse(`${file}: must hold one JSON object`);
  if (raw.v !== v) throw refuse(`${file}: version ${JSON.stringify(raw.v)}, and this release reads v: ${v}`);
  if (!Array.isArray(raw[list])) throw refuse(`${file}: its ${list} must be a list`);
  return raw;
}
