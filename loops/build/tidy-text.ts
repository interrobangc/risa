// Tidy's lists as text: for the terminal, and what it asks about as one report.
import { toolCmd } from "../config/config.ts";
import type { Finding, Lists } from "./tidy-facts.ts";

/** The lists as text, for the terminal. */
export function formatTidy({ safe, ask, kept }: Lists) {
  const row = (f: Finding) => `  ${f.kind.padEnd(9)} ${f.target} (${f.why})`;
  const out = [];
  out.push(safe.length ? `Safe to remove (${toolCmd.prd} tidy --yes):` : "Safe to remove: nothing.");
  out.push(...safe.map(row));
  out.push("");
  out.push(ask.length ? "To ask about (reported, never removed by tidy):" : "To ask about: nothing.");
  out.push(...ask.map((f) => (f.how ? `${row(f)}: ${f.how}` : row(f))));
  if (kept.length) out.push("", "Kept:", ...kept.map(row));
  return out.join("\n");
}

/** The ask list as one report's text. */
export function reportText(ask: Finding[]) {
  return [
    `${toolCmd.prd} tidy: ${ask.length} thing${ask.length === 1 ? "" : "s"} to decide (nothing here was removed):`,
    ...ask.map((f) => `- ${f.kind} ${f.target}: ${f.why}${f.how ? ` (${f.how})` : ""}`),
  ].join("\n");
}
