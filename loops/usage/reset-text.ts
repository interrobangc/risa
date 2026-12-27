// The reset a limit's message names in its own text (RISA-5622), as Claude Code 2.1.358 words it: "4am",
// "3:45pm", "Mon 12:00am", "Dec 30, 4am" (a date's "at" too), each with the zone after it in brackets, or none for
// this machine's. Anything else, a date with no time included, is no answer: the caller has its readings.

const DAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const DAY_MS = 86_400_000;
/** How long after its moment a time is still that one, not its next: a message is read a little after it is written. */
const JUST_PAST_MS = 10 * 60_000;
/** The furthest a reset is taken for one: a model's own limit is weekly. */
const FURTHEST_MS = 8 * DAY_MS;

const RESET = new RegExp(
  `^(?:(${DAYS.join("|")})[a-z]*,?\\s+|(${MONTHS.join("|")})[a-z]*\\s+(\\d{1,2}),?\\s+)?(?:at\\s+)?` +
    "(\\d{1,2})(?::(\\d\\d))?\\s*([ap])m(?:\\s*\\(([\\w+/-]+)\\))?$",
  "i",
);

/** AT as ZONE's clock shows it, the figures read as if they were UTC's. */
function shownAt(at: number, zone: string | undefined): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: zone,
    hourCycle: "h23",
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "numeric",
    minute: "numeric",
  }).formatToParts(at);
  const of = (type: string) => Number(parts.find((p) => p.type === type)?.value);
  return Date.UTC(of("year"), of("month") - 1, of("day"), of("hour"), of("minute"));
}

/**
 * When ZONE's clock shows SHOWN (as shownAt gives it), earliest first: twice in the hour a change of the clocks
 * repeats. In the hour one leaves out it is never shown: then the moment by the clock before the change.
 */
function momentsOf(shown: number, zone: string | undefined): number[] {
  const [before, after] = [shown - DAY_MS, shown + DAY_MS].map((at) => shown - (shownAt(at, zone) - at));
  const real = [...new Set([before!, after!])].filter((at) => shownAt(at, zone) === shown);
  return real.length ? real.sort((x, y) => x - y) : [before!];
}

/**
 * The first time from NOW on that TEXT, what a message says after "resets", names, or one just past (JUST_PAST_MS: the
 * limit is over); null when it can't be read or lies further on than a limit lasts (FURTHEST_MS). Pure.
 */
export function resetInText(text: string | null | undefined, now: number): number | null {
  const m = RESET.exec((text ?? "").trim());
  if (!m) return null;
  const [, weekday, month, date, hour, minute = "0", half, zone] = m;
  const h = Number(hour);
  if (h < 1 || h > 12 || Number(minute) > 59) return null;
  const inDay = (((h % 12) + (half?.toLowerCase() === "p" ? 12 : 0)) * 60 + Number(minute)) * 60_000;
  let today: number;
  try {
    today = Math.floor(shownAt(now, zone) / DAY_MS) * DAY_MS;
  } catch {
    // fallback: a zone this machine doesn't know
    return null;
  }
  // From yesterday, whose last minutes may be just past, to the furthest reset's day.
  for (let i = -1; i <= FURTHEST_MS / DAY_MS; i++) {
    const day = new Date(today + i * DAY_MS);
    if (weekday && DAYS[day.getUTCDay()] !== weekday.toLowerCase()) continue;
    if (month && (MONTHS[day.getUTCMonth()] !== month.toLowerCase() || day.getUTCDate() !== Number(date)))
      continue;
    const at = momentsOf(day.getTime() + inDay, zone).find((t) => t >= now - JUST_PAST_MS);
    if (at !== undefined) return at - now > FURTHEST_MS ? null : at;
  }
  return null;
}
