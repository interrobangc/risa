// The words of the skeptics' briefs (words.md), a fragment at a time, and the one part another reviewer
// shares: the user's standing orders (ordersText), which the lander's review of a slice has too.
import { toolCmd } from "../config/config.ts";
import { fragmentText, wordsAt } from "../shared/prompt-text.ts";

/** The most path hints (evidence lines starting `hint:`) a code brief prints. */
export const MAX_HINTS = 10;

/**
 * A part of the skeptics' briefs (loops/review/words.md), read when called: VALUES
 * filled in (every part may use `prd`, `backlog` and `max_hints`), the sections named in ON printed.
 */
export const brief = (name: string, values: Record<string, string | number> = {}, on: string[] = []) =>
  fragmentText(name, wordsAt(new URL("./words.md", import.meta.url)), {
    values: new Map(
      Object.entries({ prd: toolCmd.prd, backlog: toolCmd.backlog, max_hints: MAX_HINTS, ...values }).map(
        ([k, v]) => [k, String(v)],
      ),
    ),
    on: new Set(on),
  });

/** Other projects' standing orders for a review, and the projects whose orders couldn't be read, each with why. */
export type OtherOrders = {
  projects: { project: string; orders: string[] }[];
  unread: { project: string; why: string }[];
};

/**
 * The user's standing orders a reviewer judges by: OWN, the project's preferences whole (null: none), then
 * OTHERS' orders by project, and those that couldn't be read. For a PLAN's review a clash of two is the
 * user's call; else a follow-up. The briefs' part and the lander's review (build/lander-review.ts) share it.
 */
export function ordersText(own: string | null, others: OtherOrders, { plan = false } = {}): string {
  const { projects, unread } = others;
  return brief(
    "orders",
    {
      ...(own === null ? {} : { own }),
      others: projects.map((p) => `#### ${p.project}\n\n${p.orders.join("\n")}`).join("\n\n"),
      unread: unread.map((u) => `- ${u.project}: ${u.why}`).join("\n"),
    },
    [
      ...(plan ? ["plan"] : []),
      ...(own === null ? [] : ["own"]),
      ...(projects.length ? ["others"] : []),
      ...(unread.length ? ["unread"] : []),
    ],
  );
}
