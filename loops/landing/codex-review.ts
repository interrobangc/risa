#!/usr/bin/env node
// Codex's verdict on a pull request's head (codex-verdict.ts), carried from an older one where it still holds
// (carry-refusals.ts), as review.sh, land.sh and lib.sh read it.
//
//   node codex-review.ts [file] [--line|--text|--fields] [--repo=<dir> --trunk=<ref>] [--docs=<regex>]
//     the PR's JSON on stdin when no file; prints the verdict as JSON (--line:
//     one line; --text: the line and the findings, for people; --fields: the
//     head, the state, the URL and then --line's, for land.sh). With --repo
//     and --trunk (a checkout holding the PR's commits, and dev's ref there) a
//     clean verdict may carry over dev merges.
import { readFileSync } from "node:fs";
import { isMain } from "../shared/is-main.mjs";
import { renamesTook, short } from "./carry.ts";
import { carried } from "./carry-refusals.ts";
import { CONTEXT_MAP, CONTEXT_PAIRS } from "./ci-paths.ts";
import type { Verdict } from "./codex-verdict.ts";

/** One line, for reports: "codex: clean on abc1234". */
export function verdictLine(v: Verdict): string {
  switch (v.state) {
    case "clean":
      if (!v.carriedFrom) return `codex: clean on ${short(v.headSha)}`;
      if (v.carriedOver === "tests")
        return `codex: clean on ${short(v.headSha)} (approved on ${short(v.carriedFrom)}: only the reviewed diff's tests changed since: ${(v.carriedTests ?? []).join(", ")})`;
      if (v.carriedLists?.length || v.carriedMap || v.carriedPairs || v.carriedRenames?.length) {
        const took = [
          v.carriedMap && CONTEXT_MAP,
          v.carriedPairs && `${CONTEXT_PAIRS} counts`,
          v.carriedLists?.length && `the trunk's CI lists (${v.carriedLists.join(", ")})`,
          v.carriedRenames?.length && renamesTook(v.carriedRenames),
        ].filter(Boolean);
        return `codex: clean on ${short(v.headSha)} (carried from ${short(v.carriedFrom)}: only plain dev merges, docs and ${took.join(" and ")} since, the PR's code diff unchanged)`;
      }
      if (v.carriedOver === "mixed")
        return `codex: clean on ${short(v.headSha)} (carried from ${short(v.carriedFrom)}: only plain dev merges and docs commits since, the PR's code diff unchanged)`;
      return v.carriedOver === "docs"
        ? `codex: clean on ${short(v.headSha)} (approved on ${short(v.carriedFrom)}: only docs changed since)`
        : `codex: clean on ${short(v.headSha)} (carried from ${short(v.carriedFrom)}: only plain dev merges since, the PR's diff unchanged)`;
    case "findings":
      return `codex: ${v.findings.length} open finding${v.findings.length === 1 ? "" : "s"} on ${short(v.headSha)}`;
    case "too-long":
      return `codex: not clean on ${short(v.headSha)}: the review is too long to read whole (${v.unread}); read the PR on GitHub, then land with --no-review`;
    case "out-of-credits":
      return `codex: out of credits, no review of ${short(v.headSha)} is coming (last reviewed ${short(v.reviewedSha)}); have a skeptic's run review the tip (its brief: prompt skeptic code; its run: skeptic run --kind code, which passes over Codex while it is out), record its go (skeptic record --kind code), then land with --no-review (no land skeptic is needed), or add credits and ask again with --again`;
    case "no-environment":
      return `codex: no environment for this repo at Codex, no review of ${short(v.headSha)} is coming; set one up at Codex's settings, then ask again with --again, or have a skeptic's run review the tip (its brief: prompt skeptic code; its run: skeptic run --kind code, which passes over Codex while it is out), record its go (skeptic record --kind code), then land with --no-review (no land skeptic is needed)`;
    case "stale":
      return `codex: stale (last reviewed ${short(v.reviewedSha)}, head ${short(v.headSha)}${v.notCarried ? `; not carried: ${v.notCarried}` : ""}): review --wait asks again itself (or --again)`;
    default:
      return v.reviewingSha
        ? `codex: reviewing ${short(v.reviewingSha)}${v.reviewingSha === v.headSha ? "" : ` (head ${short(v.headSha)})`}`
        : `codex: waiting for a review of ${short(v.headSha)}`;
  }
}

/** The line, then one line per finding (priority, file:line, title, thread). */
export function verdictText(v: Verdict): string {
  const lines = [verdictLine(v)];
  for (const f of v.findings) {
    lines.push(
      `  ${f.priority ?? "P?"} ${f.path}${f.line ? `:${f.line}` : ""}${f.outdated ? " (outdated)" : ""}  ${f.body}`,
    );
    lines.push(`     ${f.url}  thread ${f.threadId}`);
  }
  return lines.join("\n");
}

/** The head, the state and the URL, a line each (empty when unknown), then verdictLine's. */
export function verdictFields(v: Verdict): string {
  return [v.headSha ?? "", v.state, v.url ?? "", verdictLine(v)].join("\n");
}

if (isMain(import.meta.url)) {
  const args = process.argv.slice(2);
  const file = args.find((a: string) => !a.startsWith("--"));
  const option = (name: string) =>
    args.find((a: string) => a.startsWith(`--${name}=`))?.slice(name.length + 3);
  const v = carried(JSON.parse(readFileSync(file ?? 0, "utf8")), {
    repo: option("repo"),
    trunk: option("trunk"),
    docs: option("docs"),
  });
  if (args.includes("--line")) console.log(verdictLine(v));
  else if (args.includes("--text")) console.log(verdictText(v));
  else if (args.includes("--fields")) console.log(verdictFields(v));
  else console.log(JSON.stringify(v, null, 2));
}
