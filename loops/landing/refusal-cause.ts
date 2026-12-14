// causeOfWhy(why) → a land.sh refusal's cause, read from its why line: for land-end
// events logged as cause other before every refusal named its own (RISA-1663), which
// risa metrics reads again by these phrases. The phrases are land.sh's die messages;
// the first match wins, so a narrower phrase sits above a broader one (the tip moving
// during the tooling tests above the tooling tests; Codex's verdict above a skeptic's
// go). No match is other.

const PHRASES: [string, RegExp[]][] = [
  ["tip-moved", [/'s tip moved (during|after) /]],
  ["stale-head", [/PR #\d+'s head is /, /couldn't push it/]],
  ["codex", [/Codex's verdict on PR #\d+ isn't clean/]],
  ["drift", [/ has moved since \S+ last synced/]],
  ["time-gate", [/gate refused \S+ \(time\)/]],
  [
    "ci",
    [
      /gate refused \S+/,
      /cross-repo gate/,
      /tooling tests/,
      /neither commands\.toolingTests nor commands\.check/,
      /check-plan\.mjs couldn't read/,
    ],
  ],
  ["docs-budget", [/a doc that is over its budget/, /the doc budget \(the config's docBudget hook\)/]],
  [
    "precondition",
    [
      /^no branch /,
      /the main checkout isn't on /,
      /the main checkout is in the middle of a merge/,
      /pulled plan in .* has unsaved edits/,
      /^nothing to land: /,
      /^uncommitted changes in /,
    ],
  ],
  ["resume", [/was cut off midway/, /^no step \S+ to finish from/, /^the merge of \S+ stopped/]],
  ["skeptic", [/^--[\w-]+ needs a skeptic's go/, /^--[\w-]+ refused: /]],
  ["tier", [/^unknown tier /, /^--tier none skips the gate/, /^--tier \S+ is below the proposal/]],
  ["fence", [/the landing queue got no answer from the hub/, /the landing queue couldn't ask the hub/]],
  ["queue", [/landing queue/, /is merged on GitHub, but dev-sync stopped/]],
  ["gh", [/^gh couldn't /, /^no open PR from /]],
];

/** The cause a refusal's why names, by land.sh's phrases; else other. */
export function causeOfWhy(why: unknown): string {
  if (typeof why !== "string" || !why) return "other";
  for (const [cause, res] of PHRASES) if (res.some((re) => re.test(why))) return cause;
  return "other";
}
