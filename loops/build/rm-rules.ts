// What `rm` decides of a worktree before it removes anything and once it is gone, on facts handed in: each
// refusal in the order loops/commands/rm.sh has always checked them, which checks follow, and what becomes of
// the branch. The registry's part is rm-registry.ts. A fact handed as a function is read only when the rule
// gets to it, as the script read it; loops/commands/rm-first.ts and rm-fate.ts gather them and carry out.

/** The configured branch prefixes, each with its slash. */
export type Prefixes = { prd: string; slice: string; plan: string; hotfix: string };

/** A refusal's line, or "" for none. */
type Line = string;

/** How rm ends when it removes nothing for a session of the worktree's, one that is starting, has started or was started again (RISA-5882): no failure, its caller looks again later. */
export const RM_KEPT = 3;

/** Whether git is asked to repair a worktree's folder: its .git link is lost and git still lists it (asked only then). */
export const repairAsked = (f: { gitLink: boolean; listed: () => boolean }): boolean =>
  !f.gitLink && f.listed();

/** Why a repair that left no .git link ends rm, or "". */
export const repairRefusal = (name: string, gitLinkNow: boolean): Line =>
  gitLinkNow
    ? ""
    : `rm: ${name}'s worktree has lost its .git link and git couldn't repair it; nothing was removed`;

/**
 * A name with no worktree folder: null when the topic's branch stands in for it (the "gone" removal), else the
 * refusal, and whether what a cut-off removal left (service copies, slot, dev server) is released before it.
 */
export function goneRefusal(f: {
  name: string;
  dir: string;
  /** the topic's prd branch is there */
  prdBranch: boolean;
  replan: boolean;
  registry: boolean;
  prdCmd: string;
}): { line: string; left: boolean } | null {
  if (!f.prdBranch) return { line: `no worktree at ${f.dir}`, left: true };
  if (f.replan)
    return {
      line: `rm --replan: ${f.name} has no worktree at ${f.dir} (run \`${f.prdCmd} start ${f.name}\` first)`,
      left: false,
    };
  if (!f.registry)
    return {
      line: `rm: ${f.name} has no worktree at ${f.dir}, and with --no-registry there is nothing else to do`,
      left: true,
    };
  return null;
}

const after = (text: string, prefix: string) => text.slice(prefix.length);

/** What a worktree's name and branch make it: its session record, its plan's and its cost ledger's topic. */
export function namesOf(f: { name: string; branch: string; gone: boolean; prefixes: Prefixes }): {
  record: string;
  /** a store topic's planner checkout, detached at the trunk: its topic, else "" */
  detachedPlan: string;
  planTopic: string;
  costTopic: string;
  /** the branch past the prd prefix; the branch itself when it has none */
  homeTopic: string;
} {
  const { name, branch, gone } = f;
  const { prd, slice, plan, hotfix } = f.prefixes;
  const detachedPlan = !gone && !branch && name.startsWith("plan-") ? after(name, "plan-") : "";
  let record = "";
  if (branch.startsWith(prd)) record = `prd-${after(branch, prd)}`;
  else if (branch.startsWith(plan)) record = `plan-${after(branch, plan)}`;
  else if (branch.startsWith(hotfix)) record = `hotfix-${after(branch, hotfix)}`;
  let planTopic = "";
  let costTopic = "";
  if (branch.startsWith(prd)) planTopic = costTopic = after(branch, prd);
  else if (branch.startsWith(plan)) planTopic = costTopic = after(branch, plan);
  else if (branch.startsWith(slice)) {
    const rest = after(branch, slice);
    planTopic = rest.includes("/") ? rest.slice(0, rest.lastIndexOf("/")) : rest;
  }
  if (detachedPlan) {
    record = `plan-${detachedPlan}`;
    planTopic = costTopic = detachedPlan;
  }
  if (gone) costTopic = "";
  return {
    record,
    detachedPlan,
    planTopic,
    costTopic,
    homeTopic: branch.startsWith(prd) ? after(branch, prd) : branch,
  };
}

/** Whether the worktree's changes are read for a removal cut off earlier: it is here, unforced, and has a record. */
export const cutOffAsked = (f: { gone: boolean; force: boolean; record: string }): boolean =>
  !f.gone && !f.force && !!f.record;

/**
 * How many files an earlier removal, cut off part way, had deleted, to put back first; 0 for none. Only when
 * deletions are all that differs (an edit or a new file is somebody's work) and its record is marked removing.
 * @param f.changes `git status --porcelain`'s lines
 */
export function cutOffFiles(f: { changes: string; removing: () => boolean }): number {
  if (!f.changes) return 0;
  const lines = f.changes.split("\n");
  if (lines.some((l) => !l.startsWith(" D "))) return 0;
  return f.removing() ? lines.length : 0;
}

/** What is said when they are put back. */
export const cutOffLine = (name: string, files: number): string =>
  `rm: an earlier removal of ${name} was cut off; finishing it (${files} file(s) it had deleted put back first)`;

/** Whether the pulled plan copy's state is asked: a store's, of a worktree that is here and no merged slice's. */
export const planStatusAsked = (f: {
  planning: boolean;
  gone: boolean;
  planTopic: string;
  sliceMerged: boolean;
}): boolean => f.planning && !f.gone && !!f.planTopic && !f.sliceMerged;

/** What --replan won't go with, or "". */
export function replanRefusal(f: {
  replan: boolean;
  name: string;
  branch: string;
  registry: boolean;
  keep: boolean;
  prefixes: Prefixes;
}): Line {
  if (!f.replan) return "";
  if (!f.branch.startsWith(f.prefixes.prd))
    return `rm --replan: ${f.name} is on ${f.branch || "no branch"}, not a ${f.prefixes.prd} branch`;
  if (!f.registry) return "rm --replan: not with --no-registry (it reads the registry's done check)";
  if (f.keep) return "rm --replan: not with --keep-branch (the merged branch goes)";
  return "";
}

/** Whether the worktree's changes are read for the refusal below. */
export const dirtyAsked = (f: { gone: boolean; force: boolean }): boolean => !f.gone && !f.force;

/** A worktree with uncommitted changes, or "". @param changes `git status --porcelain`'s answer, "" when git gave none */
export const dirtyRefusal = (dir: string, changes: string): Line =>
  changes ? `${dir} has uncommitted changes (commit them, or pass --force)` : "";

/** A store topic's pulled copy with edits not saved to the store, which no flag drops, or "". */
export function unsavedPlanRefusal(f: {
  name: string;
  /** `plans status`' answer: saved, unsaved: <kinds> (a second line naming the safe step), or "" unasked */
  planStatus: string;
  planTopic: string;
  backlogCmd: string;
}): Line {
  if (!f.planStatus.startsWith("unsaved:")) return "";
  const cut = f.planStatus.indexOf("\n");
  if (cut >= 0)
    return `rm: ${f.name} has unsaved plan edits (${f.planStatus.slice(0, cut)}): ${f.planStatus.slice(cut + 1)}`;
  return `rm: ${f.name} has unsaved plan edits: ${f.backlogCmd} plans save ${f.planTopic} first`;
}

/** A topic's worktree whose slices still have theirs: the first, or "". */
export function liveSliceRefusal(f: {
  force: boolean;
  branch: string;
  prefixes: Prefixes;
  /** every folder beside it and the branch it is on ("" for none), in the shell's order */
  siblings: () => { name: string; branch: string }[];
}): Line {
  if (f.force || !f.branch.startsWith(f.prefixes.prd)) return "";
  const slices = `${f.prefixes.slice}${after(f.branch, f.prefixes.prd)}/`;
  const live = f.siblings().find((s) => s.branch.startsWith(slices));
  return live ? `slice worktree ${live.name} still exists (remove it first, or pass --force)` : "";
}

/** Whether the shell that called rm stands in the worktree it would remove. */
export const calledFromInside = (here: string, realDir: string): boolean =>
  !!realDir && (here === realDir || here.startsWith(`${realDir}/`));

/**
 * Called from inside the worktree: its own session (an orchestrator's, a planner's, a hotfix's) is ended by rm once
 * it is done (its pid): its folder is gone then, and a Codex session can run nothing more (RISA-6400). Any other
 * caller is refused, with the line to run from the main checkout, and so is a session the user talks to.
 */
export function insideAnswer(f: {
  name: string;
  main: string;
  record: string;
  /** the calling shell's live session record: its name and pid, and whether it is a hotfix the user talks to; null when it has none */
  caller: { name: string; pid: string; attended?: boolean } | null;
  /** whether a claude with no record is above the shell */
  ancestor: () => boolean;
  force: boolean;
  keep: boolean;
  registry: boolean;
  prdCmd: string;
}): { endSelf: string } | { refuse: string } {
  const { record: own, caller, prdCmd } = f;
  if (own && caller?.name === own && !caller.attended) return { endSelf: caller.pid };
  let line = `cd ${f.main} && ${prdCmd} rm ${f.name}${f.force ? " --force" : ""}${f.keep ? " --keep-branch" : ""}`;
  if (!f.registry) line += " --no-registry";
  if (!caller && (own.startsWith("prd-") || own.startsWith("plan-")) && f.ancestor())
    line += ` && ${prdCmd} end`;
  return {
    refuse: `rm: this shell is inside ${f.name}, which rm would delete under it; run instead: ${line}`,
  };
}

/** The checks rm-checks.ts runs after the refusals above, and what is said in place of one. */
export function checksAsked(f: {
  branch: string;
  /** RISA_RM_HUB: what a home's rm found of the cost hub, for its side's; "" when not a side's */
  hub: string;
  registry: boolean;
  planning: boolean;
  gone: boolean;
  planStatus: string;
  costTopic: string;
  prefixes: Prefixes;
}): {
  /** the prd topic whose plan is read (its sides, its registry step), or "" */
  topic: string;
  planAt: "file" | "home" | "branch";
  registry: boolean;
  cost: boolean;
  says: string;
} {
  const asked = {
    topic: "",
    planAt: "file" as "file" | "home" | "branch",
    registry: false,
    cost: false,
    says: "",
  };
  if (f.branch.startsWith(f.prefixes.prd) && (!f.hub || f.registry)) {
    asked.topic = after(f.branch, f.prefixes.prd);
    if (f.planning && (f.gone || f.planStatus === "saved")) asked.planAt = "home";
    else if (f.gone) asked.planAt = "branch";
    asked.registry = f.registry;
  }
  if (f.costTopic && f.hub) {
    if (f.hub === "none") asked.says = "cost ledger: no hub configured, not recorded";
  } else if (f.costTopic) asked.cost = true;
  return asked;
}

/** What a landing of the branch still has that a removal would break or strand, or "". */
export function landingRefusal(f: {
  name: string;
  dir: string;
  branch: string;
  parent: string;
  gone: boolean;
  /** the pid of the landing that runs from this worktree, null for none */
  live: number | null;
  force: boolean;
  keep: boolean;
  /** the landing's branch when it holds commits neither the branch nor its parent has, else "" */
  ahead: () => string;
  prdCmd: string;
}): Line {
  if (f.live)
    return `rm: a landing of ${f.branch || f.name} runs (pid ${f.live}); nothing was removed: wait for it to end`;
  // Kept either way with these, as the topic's own unmerged branch is.
  if (f.force || f.keep) return "";
  const ref = f.ahead();
  if (!ref) return "";
  const first = f.gone ? "" : `run \`${f.prdCmd} sync\` in ${f.dir} to bring them in, or `;
  return `rm: ${ref} holds commits of a landing that neither ${f.branch} nor ${f.parent} has; nothing was removed: ${first}pass --force (${ref} is then kept)`;
}

/** The folders git's removal writes, which rm proves it can write first: none for what is no linked worktree. @param admin the worktree's absolute git dir, "" when git gave none */
export const adminFolders = (admin: string, parent: (path: string) => string): string[] =>
  admin.includes("/worktrees/") ? [admin, parent(admin)] : [];

/** A folder of git's it can't write, so nothing is removed. */
export const cantWriteRefusal = (name: string, folder: string): string =>
  `rm: can't write ${folder} (git's admin folder for ${name}), so git couldn't finish removing it; nothing was removed: run rm from outside this sandbox (the dispatcher's close-out does)`;

/** Whether its session record is marked as being removed: one that is there, readable or not. */
export const marksRemoving = (f: {
  gone: boolean;
  record: string;
  /** the record's file: read, there but unreadable, or not there (or its reading failed) */
  state: () => "read" | "unreadable" | "none";
}): boolean => !f.gone && !!f.record && f.state() !== "none";

/**
 * A config read from inside the worktree goes with it: the steps after the removal take the main checkout's
 * (`set`), or none when it has none (`unset`); null leaves it. With no worktree left (REALDIR ""), any config
 * set counts as inside it: today's answer, kept.
 */
export function configRepoint(f: {
  /** RISA_CONFIG, "" when unset */
  config: string;
  /** its folder's real path, "" when it can't be entered */
  configFolder: string;
  realDir: string;
  /** the main checkout's config, null when it has none or two */
  mainConfig: () => string | null;
}): { set: string } | { unset: true } | null {
  if (!f.config || !f.configFolder) return null;
  if (f.configFolder !== f.realDir && !f.configFolder.startsWith(`${f.realDir}/`)) return null;
  const found = f.mainConfig();
  return found ? { set: found } : { unset: true };
}

/**
 * A cross-repo side's slice worktrees to remove before its topic's: `<topic>-<n>` folders on the branch the side
 * gives slice N, in the order handed in.
 */
export const sideDirs = (f: {
  sideTopic: string;
  /** the folders named `<sideTopic>-*` and the branch each is on ("" for none) */
  folders: { name: string; branch: string }[];
  sliceBranch: (n: string) => string;
}): string[] =>
  f.folders
    .filter(({ name, branch }) => {
      const n = name.startsWith(`${f.sideTopic}-`) ? after(name, `${f.sideTopic}-`) : "";
      return /^[0-9]+$/.test(n) && branch === f.sliceBranch(n);
    })
    .map((s) => s.name);

/** What a finished topic's tail past its last landing gets: dropped with the branch, landed, or nothing. */
export const tailAct = (kind: string): "drop" | "land" | "" =>
  kind === "empty" || kind === "plan" ? "drop" : kind === "docs" ? "land" : "";

/** What becomes of the branch once the worktree is gone, and the line said. */
export type Fate = { act: "keep"; says: string } | { act: "delete"; says: string; origin: boolean };

/** The facts of a branch's fate. */
export type FateFacts = {
  name: string;
  branch: string;
  parent: string;
  gone: boolean;
  detachedPlan: string;
  keep: boolean;
  /** the row rm couldn't mark done */
  rowLeft: boolean;
  /** the parked topic, or "" */
  parked: string;
  /** the tail's kind when it is dropped with the branch ("empty" or "plan"), else "" */
  dropTail: string;
  tailN: string;
  /** the topic's plan, as the line of a dropped tail names it */
  planName: string;
  /** whether the branch is in its parent */
  merged: () => boolean;
};

/** The keep and delete ladder, in rm.sh's order. */
export function branchFate(f: FateFacts): Fate {
  const { branch, parent } = f;
  const what = f.gone ? `Removed ${f.name} (its worktree was already gone)` : `Removed ${f.name}`;
  const keep = (says: string): Fate => ({ act: "keep", says });
  if (f.detachedPlan) return keep(`${what} (a detached plan checkout: no branch to delete)`);
  if (f.keep || !branch) return keep(`${what} (branch ${branch || "?"} kept)`);
  if (f.rowLeft)
    return keep(
      `${what} (branch ${branch} kept: its row isn't marked done, and the branch's landing keeps the dispatcher from starting it again)`,
    );
  if (f.parked)
    return keep(
      `${what} (branch ${branch} kept: it marks ${f.parked} landed, so the dispatcher never starts it again while its parked items wait)`,
    );
  if (f.dropTail) {
    const why = f.dropTail === "plan" ? `they change only ${f.planName}` : "they change nothing";
    return {
      act: "delete",
      says: `${what} and its branch ${branch}, dropping its ${f.tailN} commit(s) past its last landing in ${parent} (${why})`,
      // origin's copy of the dropped tail goes with it (originFate's `same`): left there, the topic's next
      // worktree would be cut from it (RISA-4171).
      origin: true,
    };
  }
  if (f.merged())
    return { act: "delete", says: `${what} and its branch ${branch} (merged into ${parent})`, origin: true };
  return keep(`${what}; kept ${branch}: it isn't merged into ${parent} yet`);
}

/**
 * A deleted branch's leftover on origin: deleted when origin's tip is in the parent too, or is within the tip the
 * local branch was deleted at (SAME: the dispatcher's push of it or of an earlier commit of it, a dropped tail's
 * too); any other tip has work the removed branch lacked, which would be lost, and is kept. Nothing with no tip read (offline, no origin, no such branch).
 */
export function originFate(f: {
  branch: string;
  parent: string;
  /** origin's tip of the branch, "" for none */
  tip: string;
  /** whether that tip is the one the local branch was deleted at, or an ancestor of it */
  same?: boolean;
  tipMerged: () => boolean;
}): { act: "delete"; said: string; failed: string } | { act: "keep"; says: string } | null {
  if (!f.tip) return null;
  if (f.same)
    return {
      act: "delete",
      said: `Deleted origin/${f.branch} (nothing past the branch removed here)`,
      failed: `couldn't delete origin/${f.branch} (git push origin --delete ${f.branch})`,
    };
  if (!f.tipMerged())
    return {
      act: "keep",
      says: `Kept origin/${f.branch}: its tip isn't merged into ${f.parent} (or isn't fetched yet)`,
    };
  return {
    act: "delete",
    said: `Deleted origin/${f.branch} (merged into ${f.parent})`,
    failed: `couldn't delete origin/${f.branch} (git push origin --delete ${f.branch})`,
  };
}

/** Why rm ends non-zero once all is removed: a finished topic's row it couldn't mark done. "" with none left. */
export function rowLeftRefusal(f: {
  name: string;
  main: string;
  rowLeft: boolean;
  markDone: string;
  flags: string;
  /** the session rm would end, called from inside its worktree: its record, "" from anywhere else */
  endsRecord: string;
  prdCmd: string;
  backlogCmd: string;
}): Line {
  if (!f.rowLeft) return "";
  const how = `mark it with \`cd ${f.main} && ${f.prdCmd} rm ${f.markDone}\` (it marks the row and deletes the kept branch; or \`${f.backlogCmd} prd set ${f.markDone} flags=${f.flags}\`)`;
  const gone = `rm: ${f.name}'s worktree is gone but ${f.markDone}'s row isn't marked done (above)`;
  return f.endsRecord
    ? `${gone}, so ${f.endsRecord} isn't ended: ${how}, then \`${f.prdCmd} end\``
    : `${gone}: ${how}`;
}

/** What the first refusals read and do, each read when its rule gets to it and never before. */
export type FirstFacts = {
  name: string;
  dir: string;
  main: string;
  /** BRANCH's parent, by the config's own rule: a slice's is its topic's branch, any other's the trunk */
  parentOf: (branch: string) => string;
  prefixes: Prefixes;
  prdCmd: string;
  backlogCmd: string;
  force: boolean;
  keep: boolean;
  registry: boolean;
  replan: boolean;
  /** the plans live in a store (inbox.planning) */
  planning: boolean;
  /** RISA_RM_HUB, "" when unset */
  hub: string;
  /** the folder the calling shell stands in, "" when it has none */
  here: string;
  dirExists: boolean;
  /** whether the folder has its .git link, now */
  gitLink: () => boolean;
  /** whether git lists the folder as a worktree */
  listed: () => boolean;
  /** git's repair of its worktrees */
  repair: () => void;
  /** the branch the worktree is on, "" detached */
  branchHere: () => string;
  /** whether the topic's prd branch is there */
  prdBranch: () => boolean;
  /** the worktree's changes, as `git status --porcelain` prints them */
  changes: () => string;
  /** whether RECORD is marked as being removed */
  removing: (record: string) => boolean;
  /** the files git lists as deleted, put back from the index */
  restore: () => void;
  say: (line: string) => void;
  /** whether BRANCH is in PARENT */
  merged: (branch: string, parent: string) => boolean;
  /** `plans status` of TOPIC's pulled copy, "" when it gave none */
  planStatus: (topic: string) => string;
  /** the worktree's changes once more, "" when git gave none */
  dirty: () => string;
  siblings: () => { name: string; branch: string }[];
  /** the worktree's real path */
  realDir: () => string;
  caller: () => { name: string; pid: string } | null;
  ancestor: () => boolean;
};

/** What the script goes on with when nothing refused. */
export type FirstFound = ReturnType<typeof namesOf> & {
  gone: boolean;
  branch: string;
  sliceMerged: boolean;
  planStatus: string;
  /** the worktree's real path, "" with none */
  realDir: string;
  /** the pid of the caller's own session, which rm ends last; "" for none */
  endSelf: string;
  checks: ReturnType<typeof checksAsked>;
};

/** A refusal: its line, and whether what a cut-off removal left is released before it is said. */
export type FirstRefusal = { refuse: string; left: boolean };

const no = (refuse: string, left = false): FirstRefusal => ({ refuse, left });

/** Where the name's work is: its worktree's branch, or its topic's branch with the worktree gone. */
function whereOf(f: FirstFacts): FirstRefusal | { gone: boolean; branch: string } {
  if (f.dirExists) {
    if (repairAsked({ gitLink: f.gitLink(), listed: f.listed })) {
      f.repair();
      const why = repairRefusal(f.name, f.gitLink());
      if (why) return no(why);
    }
    return { gone: false, branch: f.branchHere() };
  }
  const refusal = goneRefusal({ ...f, prdBranch: f.prdBranch() });
  return refusal ? no(refusal.line, refusal.left) : { gone: true, branch: `${f.prefixes.prd}${f.name}` };
}

/** The refusals that read the worktree and its plan, in order; "" for none. */
function worktreeRefusal(
  f: FirstFacts,
  at: { gone: boolean; branch: string; planTopic: string; planStatus: string },
): Line {
  const { gone, branch } = at;
  return (
    replanRefusal({ ...f, branch }) ||
    (dirtyAsked({ gone, force: f.force }) ? dirtyRefusal(f.dir, f.dirty()) : "") ||
    unsavedPlanRefusal({ ...f, ...at }) ||
    liveSliceRefusal({ ...f, branch })
  );
}

/**
 * Every refusal rm.sh held in shell, in its order, each read made when it is reached: where the work is (a lost
 * .git link repaired), a removal cut off earlier (its files put back), --replan's combinations, uncommitted
 * changes, an unsaved plan copy, live slice worktrees, and a caller standing inside the worktree. Then which
 * checks follow.
 */
export function rmFirst(f: FirstFacts): FirstRefusal | FirstFound {
  const where = whereOf(f);
  if ("refuse" in where) return where;
  const { gone, branch } = where;
  const names = namesOf({ name: f.name, branch, gone, prefixes: f.prefixes });
  if (cutOffAsked({ gone, force: f.force, record: names.record })) {
    const files = cutOffFiles({ changes: f.changes(), removing: () => f.removing(names.record) });
    if (files) {
      f.restore();
      f.say(cutOffLine(f.name, files));
    }
  }
  const sliceMerged = branch.startsWith(f.prefixes.slice) && f.merged(branch, f.parentOf(branch));
  const planStatus = planStatusAsked({ planning: f.planning, gone, planTopic: names.planTopic, sliceMerged })
    ? f.planStatus(names.planTopic)
    : "";
  const refusal = worktreeRefusal(f, { gone, branch, planTopic: names.planTopic, planStatus });
  if (refusal) return no(refusal);
  const realDir = gone ? "" : f.realDir();
  let endSelf = "";
  if (calledFromInside(f.here, realDir)) {
    const inside = insideAnswer({ ...f, record: names.record, caller: f.caller() });
    if ("refuse" in inside) return no(inside.refuse);
    endSelf = inside.endSelf;
  }
  const checks = checksAsked({ ...f, branch, gone, planStatus, costTopic: names.costTopic });
  return { ...names, gone, branch, sliceMerged, planStatus, realDir, endSelf, checks };
}
