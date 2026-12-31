// What a code review's answer says the change touches, and so how many rounds the review may have, where the
// project's reviews are short (`landing.shortReviews`, RISA-6229): two, but three for a change to one of AREAS.

/** The changes that keep three rounds, in the user's words. */
const AREAS = ["sign-in", "saved data", "privacy", "deletes"];

/** The line's form, as the brief asks for it. */
export const AREA_LINE = `area: none|${AREAS.join("|")}`;

const OPENS = /^\W*area\W*:/i;
const NAMED = AREAS.join("|").replaceAll(" ", "[ -]");
const LINE = new RegExp(
  `^[\\s*\`-]*area[*\`]*\\s*:[\\s*\`]*(none|(?:${NAMED})(?:\\s*,\\s*(?:${NAMED}))*)[\\s*\`.]*$`,
  "i",
);

/** Whether LINE is an area line and nothing more: a go may hold one, as it can't take the go back. */
export const isAreaLine = (line: string): boolean => LINE.test(line);

/** The rounds the whole ANSWER leaves the review: 2 only where every area line it has says none; with none, 3, the safe side. */
export function roundsOf(answer: string): 2 | 3 {
  const said = answer.split("\n").filter((l) => OPENS.test(l));
  return said.length > 0 && said.every((l) => LINE.exec(l)?.[1]?.toLowerCase() === "none") ? 2 : 3;
}
