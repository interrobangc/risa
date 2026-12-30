// The flags `risa hotfix` takes, in one place: the front door refuses any other before the command starts
// (cli.ts), and the command reads its options by them (hotfix-options.ts). It imports nothing: the front door loads it.

/** Each flag with what stands for its value in the usage; null: it takes none. */
const HOTFIX_FLAGS = {
  "--open": null,
  "--interactive": null,
  "--now": null,
  "--model": "<m>",
  "--by": "<who>",
  "--item": "<id>",
  "--follows": "<topic>",
} as const;

export type HotfixFlag = keyof typeof HOTFIX_FLAGS;

/** ARG as one of the flags: which, whether it takes a value, and the one given in it after a `=`; null: it is none. */
export function hotfixFlag(arg: string): { flag: HotfixFlag; valued: boolean; given?: string } | null {
  const at = arg.indexOf("=");
  const flag = at < 0 ? arg : arg.slice(0, at);
  if (!Object.hasOwn(HOTFIX_FLAGS, flag)) return null;
  const known = flag as HotfixFlag;
  const valued = HOTFIX_FLAGS[known] !== null;
  if (at < 0) return { flag: known, valued };
  return valued ? { flag: known, valued, given: arg.slice(at + 1) } : null;
}

/** The flags as a refusal lists them. */
export const hotfixFlagList = (): string =>
  Object.entries(HOTFIX_FLAGS)
    .map(([flag, value]) => (value ? `${flag} ${value}` : flag))
    .join(", ");
