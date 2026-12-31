#!/usr/bin/env node
// The program of a landing's pull request (pr-ready.ts) and of its code review (code-gate.ts).
// land.sh starts it by run_phase:
//
//   ready   the open PR (opened when there is none), its head, Codex's verdict and the code review,
//           on the branch's local tip; again after each sync by land, with --before
//   code    the code review alone, where the branch is a topic wave or it stood in for Codex: a local
//           landing's, and the last look before any merge
//   merge   gh's merge, its words after `--`, tried again on a transient error
//
//   node landing/pr-ready-acts.ts ready|code|merge --out <file> --branch <b> [--ref <what git reads of it> --tree <the landing's worktree>] --main <checkout> [--by-user]
//       ready, code: --base <the trunk as the landing sees it> --docs <docs files' regex>
//             --skeptic-dir <d> [--row standing|builder|topic|unread] [--row-why <why>]
//             [--verdicts <the report's verdict lines so far>]
//       ready: --what <as land was given it> --trunk <t> --subject <the merge's> [--tier <t>] [--why <reason>]
//             [--number <pr>] [--repo <owner/name>] [--codex-off <what turned it off>] [--no-review]
//             [--skeptic <id>]… [--synced] [--before <Codex's state at the last reading>]
//       code: [--codex-clean <the head Codex's clean verdict is on>] [--local: only a diff of docs is owed no review]
//             [--tip <the merge's>] [--stand-in <why the code review stood in for Codex>] [--no-review] [--skeptic <id>]…
//       merge: --number <pr> --repo <owner/name> --url <its> -- pr merge <arg>…
//
// A go names, beside pr-ready.ts's values, `number`, `repo` and `verdicts` (the lines to add to the
// report's). What a fixture stubs or counts by its file is started, never imported: land-skeptic.ts,
// codex-review.ts, pr.sh and review.sh.
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { parseArgs } from "node:util";

import { loadConfig } from "../config/config.ts";
import { ghRun } from "../config/host.ts";
import { isMain } from "../shared/is-main.mjs";
import { type Review, codeGate, creditsGate, isTopicWave } from "./code-gate.ts";
import { PR_QUERY } from "./codex-query.ts";
import { sleepSync } from "./hub-retry.ts";
import { hotfixOf } from "./land-target.ts";
import { LANDING_TREE } from "./landing-ref.ts";
import { type PhaseResult, writePhase } from "./phase-result.ts";
import { LAND_ORDER, onOrder, orderRefusedIn } from "./on-order.ts";
import { exitOf, gitIn, trimmed } from "./phase-run.ts";
import { type Row, type Seen, mergePr, openPr, prReady } from "./pr-ready.ts";
import { needOf, nothingToReview } from "./review-need.ts";
import { askReview, wordFor } from "./skeptic-word.ts";
import { docsOnly } from "./trunk-drift.ts";

const HERE = import.meta.dirname;

type Options = {
  branch: string;
  /** what git reads of it and pushes: a landing's own branch (landing-tree.ts), else the name */
  ref: string;
  /** the landing's own worktree, for the pr.sh and review.sh it starts; "" with none */
  tree: string;
  main: string;
  byUser: boolean;
  base: string;
  docs: string;
  skepticDir: string;
  row: Row;
  rowWhy: string;
  verdicts: string;
  what: string;
  trunk: string;
  subject: string;
  tier: string;
  why: string;
  number: string;
  repo: string;
  codexOff: string;
  noReview: boolean;
  skeptics: string[];
  synced: boolean;
  before: string;
  codexClean: string;
  /** the tip the merge is pinned to; "" with none yet */
  tip: string;
  /** why the code review stood in for Codex at `ready`; "" where it didn't */
  standIn: string;
  local: boolean;
  url: string;
};

const say = (line: string) => console.log(line);
const warn = (text: string) => console.error(text);

/** gh ARGS: its answer, or null with its own words on stderr (none when QUIET). */
function gh(args: string[], { cwd, quiet = false }: { cwd?: string; quiet?: boolean } = {}): string | null {
  const r = ghRun(args, { cwd });
  if (r.err && !quiet) warn(r.err);
  return r.code === 0 ? r.out : null;
}

const seconds = (name: string, otherwise: number) => {
  const set = Number(process.env[name] || otherwise);
  return 1000 * (Number.isFinite(set) ? set : otherwise);
};

/** What both the PR's checks and the last look ask of the checkout and the records. */
function readings(o: Options, topic: string) {
  const git = gitIn(o.main);
  const tip = () => {
    const at = git("rev-parse", o.ref);
    if (at === null) throw new Error(`git couldn't read ${o.ref}'s tip`);
    return at;
  };
  const review = (command: "code" | "credits", own: string, noted: string, at = tip()): Review => {
    const where = ["--dir", o.skepticDir, "--topic", own, "--tip", at];
    const words = [...where, "--trunk", o.base, "--repo", o.main];
    if (o.local) words.push("--docs", o.docs);
    if (command === "credits") words.push(...o.skeptics.flatMap((id) => ["--id", id]));
    return { tip: at, byUser: o.byUser, noted, ask: () => askReview(command, words), say };
  };
  /** The order of the user's the landing of TIP stands on, asked afresh; {} with none. OWN: the topic of its reviews. */
  const onTheirs = (own: string, at: string) => {
    const order = process.env[LAND_ORDER];
    if (!order) return {};
    const landing = { order, topic: own, tip: at, trunk: o.base, repo: o.main, records: o.skepticDir };
    const holds = (id: string) => orderRefusedIn(id, { cwd: o.main, env: process.env });
    return { order: () => onOrder(landing, holds) };
  };
  return {
    git,
    tip,
    // What a change is decides the reviews of a landing by PR; a local one asks as it always has (RISA-5872).
    noneOwed: (at: string) =>
      o.local ? docsOnly(git, o.base, at, o.docs) : nothingToReview(o.main, o.base, at),
    codeGate(noted: string, cleanOn: string, at: string) {
      const asked = review("code", topic, noted, at);
      const unread = o.row === "unread" ? `the PRD row couldn't be read (${o.rowWhy})` : "";
      return codeGate({
        ...{ ...asked, unread, codexClean: cleanOn === asked.tip },
        ...onTheirs(topic, asked.tip),
      });
    },
    creditsGate(noted: string, because: string, own: string, at: string) {
      const asked = review("credits", own, noted, at);
      const landing = { because, branch: o.branch, noReview: o.noReview };
      return creditsGate({ ...asked, ...landing, ...onTheirs(own, asked.tip) });
    },
  };
}

function runReady(o: Options): PhaseResult {
  const { config } = loadConfig();
  const { prefixes } = config.branches;
  const topic = o.branch.slice(o.branch.indexOf("/") + 1);
  const landing = { branch: o.branch, what: o.what, trunk: o.trunk, risa: config.tool.prd, say };

  // Origin's repository, asked once a landing (RISA-3652): a first failure is asked again, aloud.
  let { repo } = o;
  const repoIs = () => {
    const ask = (quiet: boolean) =>
      gh(["repo", "view", "--json", "nameWithOwner", "-q", ".nameWithOwner"], { cwd: o.main, quiet });
    repo ||= ask(true) || ask(false) || "";
    return repo;
  };
  const script = (name: string, ...words: string[]) =>
    exitOf(
      spawnSync("bash", [join(HERE, name), o.branch, ...words], {
        stdio: "inherit",
        env: { ...process.env, ...(o.tree && { [LANDING_TREE]: o.tree }), _gh_repo: repo },
      }),
    );

  let { number } = o;
  if (!number) {
    const opened = openPr(landing, {
      find() {
        if (!repoIs()) return null;
        const open = ["--head", o.branch, "--base", o.trunk, "--state", "open"];
        return gh(["pr", "list", "-R", repo, ...open, "--json", "number", "-q", ".[0].number // empty"]);
      },
      open: () =>
        script(
          "pr.sh",
          ...["-m", o.subject],
          ...(o.tier ? ["--tier", o.tier] : []),
          ...(o.why ? ["--why", o.why] : []),
        ) === 0,
      warn,
    });
    if (opened.outcome !== "go") return opened;
    number = opened.values?.number ?? "";
  }

  const facts = readings(o, topic);
  let verdicts = "";
  const noted = (r: PhaseResult) => {
    verdicts += r.values?.verdicts ?? "";
    return r;
  };
  const read = (): Seen | null | "no verdict" => {
    if (!repoIs()) return null;
    const [owner = "", name = ""] = repo.split("/");
    const pr = ["-F", `owner=${owner}`, "-F", `name=${name}`, "-F", `number=${number}`];
    const raw = gh(["api", "graphql", ...pr, "-f", `query=${PR_QUERY}`]);
    if (raw === null) return null;
    const where = [`--repo=${o.main}`, `--trunk=${o.base}`, `--docs=${o.docs}`, "--fields"];
    const r = spawnSync("node", [join(HERE, "codex-review.ts"), ...where], {
      encoding: "utf8",
      input: `${raw}\n`,
      stdio: ["pipe", "pipe", "inherit"],
    });
    if (r.status !== 0) throw new Error(`codex-review.ts failed on PR #${number} (exit ${exitOf(r)})`);
    const said = trimmed(r.stdout).split("\n");
    const [head = "", state = "", url = "", ...line] = said.map((l: string) => l.trim());
    // The rest is the line: a git error in it can span lines.
    return line.length ? { head, state, url, line: said.slice(3).join("\n") } : "no verdict";
  };
  const wait = process.env.RISA_LAND_REVIEW_WAIT || "20";
  const ready = prReady(
    {
      ...landing,
      ...{ number, base: o.base, prd: o.branch.startsWith(prefixes.prd), row: o.row, codexOff: o.codexOff },
      ...{ noReview: o.noReview, byUser: o.byUser, order: process.env[LAND_ORDER] ?? "" },
      ...{ synced: o.synced, before: o.before, wait },
    },
    {
      tip: facts.tip,
      need: (tip) => needOf(o.main, o.base, tip),
      read,
      pause: () => sleepSync(seconds("RISA_LAND_HEAD_SLEEP", 2)),
      push() {
        const heads = `refs/heads/${o.ref}:refs/heads/${o.branch}`;
        return facts.git("push", "--quiet", "origin", heads) !== null;
      },
      review: (again) => script("review.sh", ...(again ? ["--again"] : []), "--wait", wait),
      fileLate() {
        const own = hotfixOf(o.branch, config)?.topic ?? topic;
        const r = spawnSync(
          process.execPath,
          [join(HERE, "codex-late-acts.ts"), "--branch", o.branch, "--topic", own, "--main", o.main],
          {
            stdio: "inherit",
            env: { ...process.env, ...(o.tree && { [LANDING_TREE]: o.tree }), _gh_repo: repo },
          },
        );
        const why = r.error?.message ?? (r.signal && `ended by ${r.signal}`);
        if (why) warn(`Codex's small findings weren't all filed: ${why}`);
      },
      codeGate: (seen, tip) =>
        noted(facts.codeGate(o.verdicts + verdicts, seen.state === "clean" ? seen.head : "", tip)),
      // A hotfix's review is recorded under its worktree's name (RISA-2329).
      creditsGate: (because, tip) =>
        noted(
          facts.creditsGate(o.verdicts + verdicts, because, hotfixOf(o.branch, config)?.topic ?? topic, tip),
        ),
      authorize: (because, tip) =>
        noted(
          wordFor(
            {
              ...{ action: "no-review", tip, because, risa: config.tool.prd, say },
              ...{ byUser: o.byUser, skeptics: o.skeptics },
            },
            { dir: o.skepticDir, topic, base: o.base, main: o.main },
          ),
        ),
    },
  );
  return ready.outcome === "go" ? { ...ready, values: { ...ready.values, number, repo, verdicts } } : ready;
}

/** WORDS: gh's own, as the landing would print them. */
function runMerge(o: Options, words: string[]): PhaseResult {
  const { config } = loadConfig();
  return mergePr(
    { number: o.number, url: o.url, resume: `${config.tool.prd} land --resume ${o.branch}` },
    {
      merge() {
        const r = ghRun(words);
        if (r.out) say(r.out);
        return { ok: r.code === 0, err: r.err };
      },
      // pr.sh tries again on the same errors: the list is lib.sh's.
      transient: (err) =>
        spawnSync(
          "bash",
          ["-c", 'source "$1/landing/landing-lib.sh" && gh_transient "$2"', "merge", join(HERE, ".."), err],
          { stdio: ["ignore", "ignore", "inherit"] },
        ).status === 0,
      merged: () =>
        gh(["pr", "view", o.number, "-R", o.repo, "--json", "state", "-q", ".state"], { quiet: true }) ===
        "MERGED",
      pause: (n) => sleepSync(seconds("RISA_LAND_MERGE_SLEEP", 2 * n)),
      say,
      warn,
    },
  );
}

function main() {
  const text = { type: "string", default: "" } as const;
  const flag = { type: "boolean", default: false } as const;
  const { values: v, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      ...{
        out: text,
        branch: text,
        ref: text,
        tree: text,
        main: text,
        base: text,
        docs: text,
        "skeptic-dir": text,
        row: text,
      },
      ...{ "row-why": text, verdicts: text, what: text, trunk: text, subject: text, tier: text, why: text },
      ...{ number: text, repo: text, "codex-off": text, before: text, "codex-clean": text, url: text },
      ...{ tip: text, "stand-in": text },
      ...{ "by-user": flag, "no-review": flag, synced: flag, local: flag },
      skeptic: { type: "string", multiple: true, default: [] },
    },
  });
  const o: Options = {
    ...v,
    ref: v.ref || v.branch,
    ...{ skepticDir: v["skeptic-dir"], row: v.row as Row, rowWhy: v["row-why"], codexOff: v["codex-off"] },
    standIn: v["stand-in"],
    ...{ codexClean: v["codex-clean"], byUser: v["by-user"], noReview: v["no-review"], skeptics: v.skeptic },
  };
  const [stage = "", ...words] = positionals;
  const answer = () => {
    if (stage === "ready") return runReady(o);
    if (stage === "merge") return runMerge(o, words);
    if (stage !== "code") throw new Error(`no stage ${stage}`);
    const { config } = loadConfig();
    // A hotfix's records are under its worktree's name.
    const topic = hotfixOf(o.branch, config)?.topic ?? o.branch.slice(o.branch.indexOf("/") + 1);
    const facts = readings(o, topic);
    const prd = o.branch.startsWith(config.branches.prefixes.prd);
    // The tip the merge is pinned to, where a PR is (RISA-6012); a local landing merges the branch as it is.
    const at = o.tip || facts.tip();
    // The review that stood in for Codex: blockers can be recorded for the tip while it waited (RISA-6011).
    if (o.standIn) return facts.creditsGate(o.verdicts, o.standIn, topic, at);
    // A landing on an order asks for it whatever its diff: ordinary docs have no code review, but still its no.
    return process.env[LAND_ORDER] || isTopicWave(prd, o.row, () => facts.noneOwed(at))
      ? facts.codeGate(o.verdicts, o.codexClean, at)
      : ({ outcome: "go", values: { verdicts: "" } } as const);
  };
  writePhase(v.out, answer());
}

if (isMain(import.meta.url)) {
  try {
    main();
  } catch (e) {
    // No answer, which run_phase reads as a refusal with no cause.
    console.error(`pr-ready: ${(e as Error).message}`);
    process.exit(1);
  }
}
