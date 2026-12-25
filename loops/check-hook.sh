#!/usr/bin/env bash
# check-hook.sh [--steps] MODE BASE TOOLING [OWN_TEST_FILE…]: what one check
# runs, in the current directory (the repo's root): the project's check, then
# the tool's own tooling tests. prd.sh check runs it inside the check lease and
# check-run.sh (the load gate, the log, the timings and limits); the check plan
# (check-plan.mjs) has decided MODE, TOOLING and the diff's own test files.
#
# The project's check is the config's `check` hook (hooks.check: a command, run
# through lib.sh's run_hook from the checkout's top). Its contract:
#   in:   MODE (slice, quick or full), BASE (the commit the diff is from) and the
#         OWN test files (the diff's own; some may be deleted), as arguments;
#         RISA_CHECK_STATE, a directory, and RISA_CHECK_COUNTS, a file,
#         in the environment (check-run.sh makes both)
#   out:  the exit code (0 passed; anything else fails the check with that code);
#         in the state directory, `step` (the step running, one line, rewritten
#         as it goes) and `failed` and `flaky` (test files, one per line, added
#         to); in the counts file, "<test files run> <test files in all>"
#         (optional: none leaves the log's two fields empty); optional too, in
#         the state directory, `times` (`<seconds> <step>` lines, each step's
#         seconds) and `slowest` (`<seconds> <file>` lines, its test steps'
#         slowest files): the time gate names them; `timed-out` (the failed
#         files that only passed Vitest's time limit; none: check-run.sh reads
#         them from the step's output, RISA-3217); and `projects` (RISA-1273),
#         the Vitest projects whose tests it ran, all of them, and passed
#         (names split on spaces or lines: Risa's own `pnpm check` runs its
#         tooling tests, core:unit and tooling:unit)
#   It needs no file of the tool's. A tooling project it names in `projects`
#   isn't run again by the tooling step below; a project whose hook runs none
#   writes no `projects`, and its tooling step runs as before.
# With no hook set the check fails (exit 2): a project with no check can't pass one.
#
# The doc budget (RISA-1512, RISA-2657): before any other step, a slice check and
# a quick check on a prd branch run the config's docBudget hook as landing/land.sh does
# (`land BASE --head HEAD --repo TOP`), as the step `budget`, and fail on its
# breach (exit 1), naming what the hook names; below, where it runs.
#
# The load gate (RISA-3445): check-run.sh hands its lane over in RISA_CHECK_GATE
# (testing/check-gate.sh's check_gate), and the check waits for the load after its static step and
# before its tests (with the hook, before the hook), so a typecheck, lint or format
# failure ends the check at once, never after a load wait. The wait beats in the
# state's `load-wait`, which check-run.sh leaves out of its budget, its silence
# limit and its seconds.
#
# The import-load (RISA-1797): a slice or quick check's static step, after the project's
# static check, imports the changed modules in one Node process (load_changed,
# tooling-run.ts --load), so a new import cycle that throws at load fails it, though its
# tests never import the module.
#
# The slice's own check (RISA-1005): on a slice branch, a slice check whose plan
# slice names test files (its `Check:` field, slice-fields.ts) in a config that
# sets commands.testFile runs, in place of the hook, commands.staticCheck (the
# project's check without its tests: typecheck, lint, format; unset, commands.typecheck)
# and then commands.testFile with those files appended (steps `static` and
# `unit`). A Check field that isn't files (RISA-1143: an entry neither a file
# in the checkout nor a test file's path, as `pnpm docs:budget`) is a command:
# the unit step runs it, as written, from the checkout's top in testFile's place,
# and a failure goes into `failed` as the command's text; the tooling step then
# has no Check files to narrow to and runs only the tooling tests the slice's diff
# reaches (RISA-1515: check-tooling.ts --diff; one it can't place, all). A Check
# field of prose, neither files nor a command whose first word runs, counts as
# none, with a line (hotfix check-hook-127). A Check file the unit step's Vitest
# would run no test of (no project includes it, or it holds none; testless below)
# fails the check before the static step, naming it (RISA-3402, RISA-3471). No such
# field or no testFile: the hook, as above. The full check stays at the wave's
# gate. With commands.affectedTests set too (RISA-1404), a Check field of files
# runs, as its `unit` step, affectedTests with the Check files and the changed
# files (and the tests naming changed scripts, below) appended, each once: a
# changed module's own test runs though the Check field names another; a failure
# goes into `failed` as the command's text, and the tooling step narrows to the
# Check files and the changed test files. Past RISA_SCRIPT_TESTS_CAP (12) tests
# running its changed scripts, those wait for the wave's CI run (the guard tests
# stay), with a line, the run marked capped (RISA-1802). A Check file the project's quarantine
# list (paths.quarantine) names runs its quarantined tests only when the slice is
# their fix (RISA-1409, narrowed by RISA-3054): the slice's Build (slice-fields.ts
# --get build) names an entry's id (as written, or with the backlog's id prefix
# or former one), or the slice's own changes against BASE change the entry's test
# file. The check says so and exports RISA_QUARANTINE_RUN, those files
# space-separated, which a project's quarantine setup honours by skipping none of
# their tests (loops/test-support/test-quarantine.mjs; a file runs whole, so an entry beside
# one the slice fixes runs too). Every other quarantined test of a Check file
# stays skipped, with one line naming its entries and why; a quarantined test the
# Check field doesn't name stays skipped. The rule holds on the affected-tests path
# below too (RISA-1856), for the changed test files and the tests naming changed
# scripts it runs; a prd quick check has no Build there, only its changes since its
# last merge. A quarantined test it runs only through an import stays skipped.
#
# The affected tests (RISA-1254): on a slice branch, a slice check whose plan
# slice has no Check field, in a config that sets commands.affectedTests, runs
# the static step as above and then, as its `unit` step, commands.affectedTests
# with the files the slice changed appended (`git diff --name-only BASE...HEAD`,
# deleted files dropped; a slice that merged the trunk, only its own changes, lib.sh's
# slice_own_changes, RISA-1474): Risa's `vitest related --run`, the tests importing them.
# No changed file: no test runs, and it says so. A failure goes into `failed` as
# the command's text. No affectedTests: the hook, as above. vitest related follows
# imports, so a changed file under loops/, ci/ or bin/ that no import reaches (a
# shell script; RISA-1284) adds the test files that run it (check-plan.mjs
# --script-tests, one pass over the tests' text; RISA-1440: named for it, or spawning,
# sourcing or copying it, or importing a fixture module that does, or for bin/risa
# copying it by its parts or faking a risa that calls prd.sh, RISA-1404; a mere
# mention left to CI, but a read of its source runs it, RISA-2486; loops/prd.sh changed
# only in its help lines and case arms, only those of its tests naming the commands they
# touch, RISA-1570, and those reading its source); one that no test runs makes the tooling step's selection the whole tooling tests,
# not just the changed test files: on a slice or quick check, the guard tests here and CI's unit
# tier for the rest (RISA-3664: check-tooling.ts --wide --ci-ref).
#
# A prd branch's quick check (RISA-1577; a review or CI fix) runs as a slice with no
# Check field does, the static step then the affected tests under the same cap, with
# the files changed since the branch's last merge commit (a slice's merge or a sync;
# none, BASE), and says the wave's CI run runs the rest. Its full check: the hook.
#
# A slice check of a docs-only diff that would run the hook or the affected tests
# (no Check field through testFile; RISA-3670) runs neither, nor the tooling step:
# after the doc budget, only Prettier's --check on the changed files (step
# `static`). --files counts 0 for it, so it takes no check lease.
#
# The store's plan copies (RISA-1343): before any step, check-plan-format.ts formats
# each excluded copy Prettier would fail, keeping a saved copy saved, so a project's
# own `prettier --check .` passes a copy it doesn't own.
#
# The tooling tests, when TOOLING isn't 0 and the hook passed: check-tooling.ts, the config's testProjects.tooling (and its browserHarness when
# TOOLING is 2), with the same rerun rules and state files (step `tooling`, its
# seconds and slowest files in `times` and `slowest`). After the slice's own check
# above (RISA-1015), only its Check files (after the affected tests, its changed
# test files; none, no tooling test runs), those among the tooling tests (the
# others run nothing more), never the whole suite; and of those, none the `unit`
# step already ran and passed (RISA-1021: --ran, check-tooling.ts), so a Check
# file that is also a tooling test (Risa's own repo) runs once. After the hook,
# none of the projects it wrote to `projects` (RISA-1273: --hook-ran,
# check-tooling.ts), so a full check of Risa's own repo runs its tooling tests
# once, in the hook, and the tooling step says so in one line.
#
# Its own steps' times (RISA-1073): `check` (the hook, whatever times it writes
# of its own), `static` and `unit` go into the state's `times` as the tooling
# step's do, so the check log tells which steps a run ran and the budget
# (check-budget.ts) learns from runs of the same steps. --steps runs nothing:
# it prints the steps the check would run, comma-separated (`check` or
# `static,unit`, then `,tooling` when TOOLING isn't 0), for prd.sh to hand
# check-run.sh (RISA_CHECK_STEPS).
#
# Past a cap (RISA-1464; over_cap below), the affected tests narrow: a change to a
# widely imported module reaches much of the suite through `vitest related`, so
# when Vitest's list of them passes 40 test files (RISA_AFFECTED_CAP moves it), the
# unit step runs, through affectedTests, only the Check files, the changed test
# files, the tests naming changed scripts and the tests importing a changed module
# directly (each of the last two dropped too when it alone passes the cap,
# RISA-1576, RISA-1689), then, in the places left under the cap, the affected tests
# nearest the change (checks/fill-tests.ts, RISA-3746), says so
# with the counts, and leaves the rest, each named, to the wave's CI run. The guard
# tests (check-plan.mjs --guard-tests: the whole-repo ones on any diff, the others the
# changed files select, RISA-3592, and the tests reading or copying a changed file by its
# path, pinTests, RISA-3241, RISA-3553) always stay, past
# the cap and the bound both, in the unit step and the tooling step (RISA-2131).
# On a loaded machine the picks shrink further, to as many as check-budget.ts says fit the hard
# limit (fit_load, RISA-3535), or the time gate's cutoff for a slice or quick check when lower
# (RISA-3835), the farthest from the change left to CI; the Check files and the changed test
# files run whatever the load, said in one line when they alone don't fit (RISA-3932); past the hard
# limit itself, the changed tests only as far as they fit it (RISA-4640). An affectedTests that
# isn't `vitest related` has no list: as above.
#
# --files runs nothing either (RISA-1462): it prints the count of test files the
# check will run, for prd.sh to hand check-run.sh (RISA_CHECK_FILES), whose budget
# grows with it. A slice's Check files through testFile: those. Its affected
# tests: the files `vitest related` would reach, listed by Vitest from the changes
# since the merge base with BASE (`vitest list --filesOnly --changed`), with the
# Check files and the tests naming changed scripts (past the cap, the narrowed
# count); an affectedTests that doesn't
# run `vitest related`, or a Check field that is a command, gives no count (exit 1).
# The hook, or a changed script no test names: the repo's tracked test files; but a
# slice check's hook on a slice branch picks its own tests, so the project's unit
# tier by ci/test-times.json, else no count (RISA-2799), plus, with a tooling step,
# the files of its testProjects.tooling projects (RISA-3489).
# RISA_CHECK_FILES_LIST (RISA-2688): a file --files writes the counted test files'
# paths to, one per line, for check-run.sh to print after the count.
set -uo pipefail
here=$(dirname "${BASH_SOURCE[0]}")
# shellcheck source=shared/lib.sh
source "$here/shared/lib.sh"
# shellcheck source=testing/check-gate.sh
source "$here/testing/check-gate.sh"

plan_steps=0 plan_files=0 plan_budget=0
[[ ${1:-} != --steps ]] || { plan_steps=1; shift; }
[[ ${1:-} != --files ]] || { plan_files=1; shift; }
[[ ${1:-} != --budget ]] || { plan_budget=1; shift; }
mode=${1:?mode} base=${2:?base} tooling=${3:?tooling}; shift 3
# The check lease `lease.sh run` holds for this check (RISA-3674): only the tooling
# step's CI wait may give it back, so no test this check runs inherits it.
lease_held=${RISA_LEASE_HELD:-}
unset RISA_LEASE_HELD
config_get hooks.check > /dev/null 2>&1 || {
  echo "The project config sets no check hook (hooks.check), so there is no check to run." >&2
  exit 2
}
# A quick check on a slice branch is the slice check, as `risa check --quick` asks for it
# (RISA-4520): run by hand as `check-hook.sh quick`, it fell to the hook, the project's whole
# suite (698 files, two hours). No affectedTests: the hook, as before.
if [[ $mode == quick && $(git branch --show-current 2>/dev/null) == "$slice_prefix"*/* ]] &&
  config_get commands.affectedTests > /dev/null 2>&1; then
  mode=slice
fi
# slice_get FIELD → the slice's FIELD (slice-fields.ts --get: check, build, …)
# as written (empty for none), when this is a slice check on a slice branch whose
# plan reads; false otherwise.
slice_get() {
  local branch rest plans
  [[ $mode == slice ]] || return 1
  branch=$(git branch --show-current 2>/dev/null)
  [[ $branch == "$slice_prefix"*/* ]] || return 1
  rest=${branch#"$slice_prefix"}
  plans=$(config_get paths.plans) || return 1
  node "$here/planning/slice-fields.ts" "${rest##*/}" "$top/$plans/${rest%/*}-plan.md" --get "$1" 2>/dev/null
}
# read_slice_field: the slice's Check field into `check_field` and slice_get's code into
# `check_field_rc`, once for the whole check (RISA-3774): its readers below run in
# subshells, where a value they kept would be lost.
check_field="" check_field_rc=1
read_slice_field() { check_field=$(slice_get check); check_field_rc=$?; }
# slice_field_raw → the slice's Check field as written (empty for none), from
# read_slice_field; false, as slice_get, when this is no slice check or its plan doesn't read.
slice_field_raw() {
  ((check_field_rc == 0)) || return 1
  [[ -z $check_field ]] || printf '%s\n' "$check_field"
}
# slice_field → the Check field, or empty when it is prose: neither files nor a
# command whose first word runs from the checkout's top (a builtin or function,
# a command on PATH, an executable path, or an assignment). A prose Check (`the
# land and check-tooling test files you touch`) was eval'd as a command, and its
# first word failed the unit step with exit 127 (hotfix check-hook-127).
slice_field() {
  local raw
  raw=$(slice_field_raw) || return 1
  if [[ -n $raw ]] && prose_field "$raw"; then echo; else echo "$raw"; fi
}
# names_files ENTRY…: whether every entry is a file in the checkout or a test
# file's path (a deleted or not yet written one): a Check field of files, not a
# command (RISA-1143).
names_files() {
  local f
  for f in "$@"; do
    [[ -e $top/$f || $f == *.test.* || $f == *.spec.* ]] || return 1
  done
}
# prose_field FIELD: whether a Check field is neither files nor a command.
prose_field() {
  local entries first
  IFS=', ' read -r -a entries <<< "$1"
  ! names_files "${entries[@]}" || return 1
  read -r first _ <<< "$1"
  [[ $first != *=* ]] || return 1
  ! (cd "$top" && type -t "$first" > /dev/null 2>&1)
}
# slice_check → the slice's Check files, comma-separated, when this is a slice
# check on a slice branch with commands.testFile set; false otherwise. A file entry
# absent from the checkout that the slice's diff renames is its new path (follow_renames).
slice_check() {
  local files entries
  config_get commands.testFile > /dev/null 2>&1 || return 1
  files=$(slice_field) || return 1
  [[ -n $files ]] || return 1
  IFS=', ' read -r -a entries <<< "$files"
  if names_files "${entries[@]}"; then
    files=$(follow_renames "${entries[@]}" | paste -sd, -)
  fi
  echo "$files"
}
# follow_renames ENTRY…: each entry, one a line; one absent from the checkout that
# `git diff -M BASE...HEAD` shows renamed is its new path, with a line on stderr
# naming both (RISA-3661: a fix that `git mv`s the Check test leaves the plan naming
# the old path, and the check ran a file that is gone). Absent and not renamed (a test
# not yet written): as named. The plan is not edited.
follow_renames() {
  local f to renames="" got=0
  for f in "$@"; do
    if [[ ! -e $top/$f ]]; then
      if ((!got)); then
        renames=$(git -C "$top" diff --name-status -M "$base...HEAD" 2> /dev/null | awk -F'\t' '$1 ~ /^R/ { print $2 "\t" $3 }')
        got=1
      fi
      to=$(awk -F'\t' -v f="$f" '$1 == f { print $2; exit }' <<< "$renames")
      if [[ -n $to ]]; then
        echo "The slice's Check field names $f, which the slice moved to $to: the check runs the new path (RISA-3661)." >&2
        f=$to
      fi
    fi
    echo "$f"
  done
}
# refresh_plan: when the Check field names a file that is nowhere (absent from the checkout, not renamed, not
# deleted by the slice), the slice's plan copy may be older than the store's, which its orchestrator amended
# (RISA-4465): pull it once and read the field again. A pull that fails, or refuses over unsaved edits, says so.
refresh_plan() {
  local f entries gone old=$check_field out topic absent=0
  [[ $check_field_rc == 0 && -n $check_field ]] || return 0
  IFS=', ' read -r -a entries <<< "$check_field"
  names_files "${entries[@]}" || return 0
  gone=$(own_diff) || gone=""
  while IFS= read -r f; do
    [[ -z $f || -e $top/$f ]] || grep -qxF -- "$f" <<< "$gone" || absent=1
  done < <(follow_renames "${entries[@]}" 2> /dev/null)
  ((absent)) || return 0
  topic=$(git branch --show-current) && topic=${topic#"$slice_prefix"} && topic=${topic%/*}
  if ! out=$(backlog_run plans pull "$topic" --dir "$top" 2>&1); then
    echo "The slice's Check field names a file that isn't there, and $topic's plan couldn't be pulled again: ${out##*$'\n'}" >&2
    return 0
  fi
  # The pulled copy is the store's text, formatted again as the first one was.
  format_plans
  read_slice_field
  [[ $check_field == "$old" ]] || echo "$topic's plan was amended since this copy: its Check field is now $check_field (RISA-4465)." >&2
}
# own_diff: the slice's own changes against BASE, one per line, deleted files too.
own_diff() { own_changes "$top" "$base" 2> /dev/null; }
# md_only: whether this is a slice check (one whose Check field names files) whose own changes against BASE (lib.sh's
# slice_own_changes) are some files and all docs (RISA-2949): no test reads those
# (check-plan.mjs's isDocsFile, which leaves a prompt's words out, RISA-2659), so the
# check counts and runs no test file whatever the Check field names, and takes no check lease (lease.sh, RISA-2939). A docs slice
# whose Check named test files still queued for a lease (m2030).
#
# When changed_files follows (picks_follow), the same start answers it too (plan_answers,
# RISA-4617): called in this shell, never a subshell, or the answers are lost.
md_only() {
  local diff answers
  [[ $mode == slice ]] || return 1
  diff=$(own_diff) || return 1
  [[ -n $diff ]] || return 1
  if picks_follow; then
    answers=$(plan_start --not-docs <<< "$diff" 2> /dev/null) || return 1
    [[ $answers != docs ]] || return 0
    # A cut-short answer is none: not docs-only, and changed_files asks again.
    [[ $answers == code$'\n'* ]] || return 1
    plan_answers=${answers#*$'\n'} plan_asked=$script_cap:$diff
    return 1
  fi
  diff=$(node "$here/check-plan.mjs" --not-docs <<< "$diff" 2> /dev/null) || return 1
  [[ -z $diff ]]
}
# plan_start [--not-docs] < FILES: check-plan.mjs's answers on the changed FILES from one
# start (RISA-4617): which tests run the changed scripts, under `script_cap` when set, and
# the guard tests; with --not-docs, whether they are all docs first.
plan_start() {
  node "$here/check-plan.mjs" "$@" --script-tests --guard-tests --repo "$top" --base "$base" \
    ${script_cap:+--script-cap "$script_cap"}
}
# The answers md_only's start gave changed_files, and the cap and files it asked them for:
# changed_files uses them only when its own are the same (a move shortens its list).
plan_answers="" plan_asked=""
# picks_follow: whether a slice check that isn't docs-only goes on to changed_files.
picks_follow() {
  ((!plan_steps)) && config_get commands.affectedTests > /dev/null 2>&1 &&
    { affected_check || slice_check; } > /dev/null 2>&1
}
# docs_alone: whether a slice check of a docs-only diff (md_only) would run the
# hook or the affected tests, having no Check field through testFile (RISA-3670):
# it runs the docs guards (docs_guards) in their place and no test, so --files
# counts 0 and it takes no check lease.
docs_alone() { ! slice_check > /dev/null 2>&1 && md_only; }
# docs_guards: the format guard of a docs-only diff, the checkout's Prettier on its changed
# files still there (no such file: nothing). It fixes them, naming each in `notes` as needing
# a commit, and fails only on one it can't parse (RISA-4057); in CI (CI set), `--check`. None
# installed: one line saying the guard was skipped, into the state's `notes` too, which
# check-run.sh prints though a passing slice check's output is not shown (RISA-3690).
# The Markdown guard is the doc budget, the step before.
docs_guards() {
  local f files=() skipped fixed code
  while IFS= read -r f; do
    [[ -z $f || ! -e $top/$f ]] || files+=("$f")
  done <<< "$(own_diff)"
  ((${#files[@]})) || return 0
  if [[ ! -x $top/node_modules/.bin/prettier ]]; then
    skipped="Format guard skipped: no Prettier installed (node_modules/.bin/prettier), so the changed docs' format is unchecked."
    echo "$skipped"
    [[ -z ${RISA_CHECK_STATE:-} ]] || echo "$skipped" >> "$RISA_CHECK_STATE/notes"
    return 0
  fi
  if [[ -n ${CI:-} ]]; then
    in_top node_modules/.bin/prettier --check --ignore-unknown "${files[@]}"
    return
  fi
  fixed=$(in_top node_modules/.bin/prettier --write --list-different --ignore-unknown "${files[@]}")
  code=$?
  if [[ -n $fixed ]]; then
    fixed="format: fixed these files, which need a commit:"$'\n'$fixed
    echo "$fixed"
    [[ -z ${RISA_CHECK_STATE:-} ]] || echo "$fixed" >> "$RISA_CHECK_STATE/notes"
  fi
  return "$code"
}
# prd_quick: whether this is a quick check on a branch under the prd prefix
# (RISA-1577): a review or CI fix, which the wave's CI tier runs again anyway.
prd_quick() {
  [[ $mode == quick && -n $prd_prefix && $(git branch --show-current 2>/dev/null) == "$prd_prefix"* ]]
}
# affected_check: whether this is a slice check on a slice branch with no Check
# field, or a quick check on a prd branch, with commands.affectedTests set
# (RISA-1254, RISA-1577).
affected_check() {
  local files
  config_get commands.affectedTests > /dev/null 2>&1 || return 1
  ! prd_quick || return 0
  files=$(slice_field) || return 1
  [[ -z $files ]]
}
top=$(git rev-parse --show-toplevel) || exit
# The doc budget's base: the check's own, before a prd quick check moves it (below):
# the budget reads the whole branch, as land does.
budget_base=$base
# On a prd branch a quick check's diff starts at the branch's last merge commit
# (a slice's merge or a sync; RISA-1577): what came after it is the fix being
# checked. No merge since the branch left the trunk: BASE, as for a slice.
if prd_quick && config_get commands.affectedTests > /dev/null 2>&1; then
  stop=$(git -C "$top" rev-parse -q --verify "$trunk^{commit}" 2>/dev/null) ||
    stop=$(git -C "$top" merge-base "$base" HEAD 2>/dev/null) || stop=""
  [[ -z $stop ]] || since_merge=$(git -C "$top" rev-list --first-parent --merges -n 1 HEAD --not "$stop" 2>/dev/null)
  [[ -z ${since_merge:-} ]] || base=$since_merge
fi
# The store's plan copies, formatted where Prettier would fail them: git excludes them
# (info/exclude) and Prettier doesn't, so a project's own `prettier --check .` would
# check them (check-plan-format.ts, RISA-1343). A fault there fails nothing.
format_plans() {
  local plans
  if ((!plan_steps && !plan_files && !plan_budget)) && plans=$(config_get paths.plans 2>/dev/null); then
    node "$here/check-plan-format.ts" "$top" "$plans" || true
  fi
}
format_plans
# After the format, which may rewrite the plan, and before the field's first reader;
# --budget reads none.
((plan_budget)) || { read_slice_field; refresh_plan; }
if ((plan_steps)); then
  if docs_alone; then steps=static tooling=0
  elif slice_check > /dev/null 2>&1 || affected_check; then steps=static,unit
  else steps=check; fi
  [[ $tooling == 0 ]] || steps+=,tooling
  echo "$steps"
  exit 0
fi
# timed NAME CMD…: run CMD, then add its seconds to the state's times as step NAME.
timed() {
  local name=$1 t0=$SECONDS code; shift
  "$@"; code=$?
  [[ -z ${RISA_CHECK_STATE:-} ]] || echo "$((SECONDS - t0)) $name" >> "$RISA_CHECK_STATE/times"
  return "$code"
}
in_top() ( cd "$top" && "$@" )
# RISA_STATIC_CHANGED: the slice's own changed paths, one a line (RISA-4447), so a project's
# static check can run only what they affect (Risa's: static-all.ts); unset, it runs whole.
# RISA_STATIC_BASE: the ref they are against (RISA-4571), to read what changed in one.
static_check() {
  local changed
  changed=$(own_diff) || changed=""
  if config_get commands.staticCheck > /dev/null 2>&1; then
    RISA_STATIC_CHANGED=$changed RISA_STATIC_BASE=$base in_top run_project staticCheck
  else RISA_STATIC_CHANGED=$changed RISA_STATIC_BASE=$base in_top run_project typecheck; fi
}
# static_step: the static step, one time in `times`: the static check, then the import-load.
static_step() { static_check && load_changed; }
# load_changed: the slice's changed modules import-loaded in one Node process, running no
# test (tooling-run.ts --load, RISA-1797), in the static step after the project's static
# check: a new import cycle that throws at load fails a slice or quick check though its
# tests never import the module. Its own fault (not its exit 4) only says so.
load_changed() {
  local f files=() code
  while IFS= read -r f; do [[ -z $f || ! -e $top/$f ]] || files+=("$f"); done <<< "$(own_diff)"
  ((${#files[@]})) || return 0
  in_top node "$here/tooling-run.ts" --load "${files[@]}"
  code=$?
  ((code != 4)) || return 1
  ((code == 0)) || echo "The import-load of the changed modules couldn't run (exit $code), so it judged none."
  return 0
}
# changed_files: the files the slice changed against BASE into `changed`, deleted
# ones too (RISA-1574), and those into `gone`; the tests naming the scripts among
# them, which no import reaches (RISA-1284), and those importing a deleted module,
# which `vitest related` can't follow, and the prompt tests naming a changed prompt file
# (RISA-3617), into `named`; `script_mode` is full when one
# is a script no test names, `unnamed` those scripts. With `script_cap` set
# (script_tests_cap), past it the tests running changed scripts are dropped from
# `named`, the guard tests kept, and `script_capped` says how many (RISA-1802).
# The guard tests (check-plan.mjs --guard-tests, GUARD_TESTS: the whole-repo ones on any
# diff, the others the changed files select, RISA-3592) and the pins (the tests reading or
# copying a live changed file by its path, or still running a gone one, pinTests,
# RISA-3241, RISA-3553, RISA-3330) go
# into `guards` too, which over_cap and narrow_own keep past the cap and the bound (RISA-2131).
# A move's old path and its followers are left out first (importer-tests.ts --moves, RISA-2572).
own_changed=0 moved_code=0 guards=() script_cap="" script_capped=0 moves_err=/dev/null
# moves_why: importer-tests.ts's first error line from `moves_err`, as ": <reason>", or nothing.
moves_why() {
  local why
  [[ -s $moves_err ]] && why=$(head -n 1 "$moves_err") && [[ -n $why ]] || return 0
  echo ": ${why#importer-tests: }"
}
changed_files() {
  local diff own f answers script_tests guard_tests importers prompts
  diff=$(git -C "$top" diff --name-only --no-renames "$base...HEAD") || {
    echo "The slice check can't list the files the slice changed against $base, so it can't run their tests." >&2
    exit 2
  }
  # A slice's own changes, not the trunk's it merged (lib.sh: slice_own_changes,
  # RISA-1474), as prd.sh hands the plan; `own_changed` says they are fewer, for
  # related_tests.
  if [[ $mode == slice ]]; then
    own=$(slice_own_changes "$top" "$base" <<< "$diff") || {
      echo "The slice check can't list the slice's own changes against $base, so it can't run their tests." >&2
      exit 2
    }
    [[ $own == "$diff" ]] || own_changed=1
    diff=$own
  fi
  # A move (importer-tests.ts --moves, RISA-2572): its old path and the files that only follow it
  # leave the list, tests too but those named like a moved file (RISA-3535), so it reaches the
  # moved file's own tests and its importers', bounded as any changed file's (over_cap); the
  # wave's CI run runs the rest. Unreadable: the list as it is, said on stderr.
  # The module's own error line goes into the hook's, so one failure says so once (RISA-2640).
  if [[ -n $diff ]]; then
    moves_err=$(mktemp "${TMPDIR:-/tmp}/risa-moves.XXXXXX") || moves_err=/dev/null
    moved_code=0
    own=$(node "$here/importer-tests.ts" --repo "$top" --moves "$base" <<< "$diff" 2> "$moves_err") || moved_code=$?
    # 3: a follower left to CI has an import naming no file (RISA-3628), which fails the check.
    if ((moved_code == 3 && !plan_files)); then
      cat "$moves_err" >&2
      [[ $moves_err == /dev/null ]] || rm -f "$moves_err"
      exit 1
    fi
    if ((moved_code != 0 && moved_code != 3)); then
      echo "The slice check couldn't read the slice's moves (importer-tests.ts --moves failed$(moves_why)), so it runs the tests of every changed file." >&2
    elif [[ $own != "$diff" ]]; then
      own_changed=1
      ((plan_files)) || echo "The slice moves files: the check leaves out the $(comm -23 <(sort <<< "$diff") <(sort <<< "$own") | awk 'NF { n++ } END { print n + 0 }') file(s) whose changes only move a file or follow a move, and runs the moved files' own tests and their importers', bounded as any changed file's (RISA_IMPORTER_BOUND)."
      diff=$own
    fi
    [[ $moves_err == /dev/null ]] || rm -f "$moves_err"
  fi
  changed=() gone=() named=() guards=() script_mode="" unnamed=""
  while IFS= read -r f; do
    [[ -z $f ]] || changed+=("$f")
    [[ -z $f || -e $top/$f ]] || gone+=("$f")
  done <<< "$diff"
  ((${#changed[@]})) || return 0
  if [[ -n $plan_asked && $plan_asked == "$script_cap:$diff" ]]; then
    answers=$plan_answers
  else
    answers=$(plan_start <<< "$diff") || {
      echo "The slice check can't tell which tests name the scripts the slice changed, or which guard tests its changes select." >&2
      exit 2
    }
  fi
  {
    read -r script_mode; read -r script_tests; read -r unnamed; read -r script_capped; read -r guard_tests
    while IFS= read -r f; do echo "$f" >&2; done
  } <<< "$answers"
  [[ ${script_capped:-} =~ ^[0-9]+$ ]] || script_capped=0
  [[ -z $script_tests ]] || read -r -a named <<< "$script_tests"
  [[ -z $guard_tests ]] || read -r -a guards <<< "$guard_tests"
  # The prompt tests naming a changed prompt file (importer-tests.ts, RISA-3617): the shell
  # renders it, which no import or script cap reaches; bounded per file as importers are.
  prompts=()
  for f in "${changed[@]}"; do
    [[ ! $f =~ ^loops/(prompts|roles/words)/[^/]+\.(sh|md)$ || ! -e $top/$f ]] || prompts+=("$f")
  done
  ((${#gone[@]} + ${#prompts[@]})) || return 0
  importers=$(printf '%s\n' ${gone[@]+"${gone[@]}"} ${prompts[@]+"${prompts[@]}"} | node "$here/importer-tests.ts" --repo "$top") || {
    echo "The slice check can't tell which tests import the modules the slice deleted or name the prompts it changed." >&2
    exit 2
  }
  # shellcheck disable=SC2086 # importers: test paths, one a word
  [[ -z $importers ]] || read -r -a named <<< "$(dedup ${named[@]+"${named[@]}"} $importers | tr '\n' ' ')"
}
# live: the changed files still in the checkout, one per line: the deleted ones
# are no test to run nor a file to give affectedTests.
live() {
  local f
  for f in ${changed[@]+"${changed[@]}"}; do
    [[ ! -e $top/$f ]] || echo "$f"
  done
}
# changed_tests: the changed files that are tests, deleted ones left out.
changed_tests() {
  local f
  while IFS= read -r f; do
    [[ -z $f || ($f != *.test.* && $f != *.spec.*) ]] || echo "$f"
  done <<< "$(live)"
}
# dedup ENTRY…: each entry once, in its first place.
dedup() {
  local f seen=" "
  for f; do
    [[ $seen == *" $f "* ]] || { echo "$f"; seen+="$f "; }
  done
}
# quarantined FILE…: the project's quarantine list's entries (paths.quarantine:
# <file><TAB><test><TAB><id> lines) whose file is one of FILE…, as written, in
# FILE…'s order.
quarantined() {
  local list lines f
  list=$(config_get paths.quarantine 2>/dev/null) || return 0
  [[ -f $top/$list ]] || return 0
  lines=$(grep -Ev '^[[:space:]]*(#|$)' "$top/$list")
  for f; do awk -F'\t' -v f="$f" '$1 == f' <<< "$lines"; done
}
# fixes_id ID TEXT: whether TEXT (a slice's Build) names the backlog id ID, as
# written or with the config's id prefix or former one (RISA-3054).
fixes_id() {
  local id=$1 pat prefix
  [[ -n $id ]] || return 1
  pat=$id
  if [[ $id =~ ^[A-Za-z]*-?([0-9]+)$ ]]; then
    for prefix in "$(config_get backlog.idPrefix 2>/dev/null)" "$(config_get backlog.formerIdPrefix 2>/dev/null)"; do
      [[ -z $prefix ]] || pat+="|$prefix-${BASH_REMATCH[1]}"
    done
  fi
  grep -qiE "(^|[^[:alnum:]-])($pat)([^[:alnum:]]|\$)" <<< "$2"
}
# moved_only FILE: whether the slice only moved the test FILE here (RISA-3206): renamed since BASE, its
# text the same and its relative paths reaching the same files. A failed read is no: the test runs.
moved_only() { node "$here/checks/moved-only.ts" "$top" "$base" "$1"; }
# hold_quarantined FILE…: of the quarantined tests among FILE… (the files the unit
# step runs), those the slice fixes run (RISA-1409, RISA-3054, RISA-1856): its Build
# names the entry's id, or its changes against BASE change the test file, more than a move
# (moved_only). It exports
# RISA_QUARANTINE_RUN, those files, which the projects' quarantine setups
# (loops/test-support/test-quarantine.mjs here) honour by skipping none of their
# tests, and says which stay skipped. A failed read of the Build or the changes
# holds them all: a failed read never skips a test. A prd quick check has no slice:
# its Build is empty and its changes are those since BASE, its last merge.
# q_names: what names FILE… in its lines (the Check field, or the unit step).
q_names="the slice's Check field names"
hold_quarantined() {
  local q_entries q_failed="" q_build="" q_changed f id kept_list
  held=() kept=()
  q_entries=$(quarantined "$@")
  [[ -n $q_entries ]] || return 0
  if ! prd_quick; then
    q_build=$(slice_get build) || q_failed="the slice's Build (slice-fields.ts --get build)"
  fi
  if ! q_changed=$(git -C "$top" diff --name-only --no-renames "$base...HEAD") ||
    { [[ $mode == slice ]] && ! q_changed=$(slice_own_changes "$top" "$base" <<< "$q_changed"); }; then
    q_failed+="${q_failed:+ and }the slice's changes against $base"
  fi
  if [[ -n $q_failed ]]; then
    echo "The check can't read $q_failed, so it can't tell which quarantined tests the slice fixes: every quarantined test of the files it runs runs, and their failure fails the check."
  fi
  while IFS=$'\t' read -r f _ id; do
    [[ -n $f && " ${held[*]} " != *" $f "* ]] || continue
    if [[ -n $q_failed ]] || fixes_id "$id" "$q_build" ||
      { grep -qxF -- "$f" <<< "$q_changed" && ! moved_only "$f"; }; then held+=("$f"); fi
  done <<< "$q_entries"
  while IFS=$'\t' read -r f _ id; do
    [[ -z $f || " ${held[*]} " == *" $f "* ]] || kept+=("$f ($id)")
  done <<< "$q_entries"
  if ((${#held[@]})); then
    export RISA_QUARANTINE_RUN="${held[*]}"
    echo "The quarantine list names ${held[*]}, which $q_names, and the slice is its fix (its Build names the entry's id, or it changes the file): its quarantined tests run, and their failure fails the check."
  fi
  if ((${#kept[@]})); then
    kept_list=$(printf '%s, ' "${kept[@]}")
    echo "Quarantined tests $q_names that the slice doesn't fix (its Build names no entry's id and it changes no such test file) stay skipped: ${kept_list%, }."
  fi
}
# all_tests: the repo's tracked test files, one per line.
all_tests() { git -C "$top" ls-files -- '*.test.*' '*.spec.*'; }
# unit_tier: the project's unit tier, the test files its durations table
# (TABLE_FILE, read by readTableFiles in testing/test-table.ts) times that exist
# here, browser tests left out, one per line (RISA-2799); with no readable table,
# one line on stderr saying why, and false.
unit_tier() {
  local table
  table="$(cd "$here" && pwd)/testing/test-table.ts"
  (cd "$top" && TEST_TABLE=$table node --input-type=module -e '
    import { existsSync } from "node:fs";
    const { TABLE_FILE, readTableFiles } = await import(process.env.TEST_TABLE);
    let files;
    try {
      files = readTableFiles(".");
    } catch (e) {
      console.error(`The durations table (${TABLE_FILE}) could not be read (${e.message}): the hook picks its own tests, so the check has no count of them.`);
      process.exit(1);
    }
    for (const f of Object.keys(files)) if (!/\.browser\./.test(f) && existsSync(f)) console.log(f);
  ')
}
# testless NAME FILE…: the Check files commands.NAME (testFile or affectedTests)
# would run no test of, one per line as `unlisted FILE` (no Vitest project includes
# it, RISA-3402) or `empty FILE` (one does, and it holds no test, RISA-3471): a
# project whose Vitest passes with no tests (passWithNoTests, which `vitest related`
# turns on itself) passes both, the named test never run. Its `vitest run` (its
# project filters kept) or `vitest related` is asked as `vitest list FILE…` from the
# checkout's top: a file with a listed test is settled. The list leaves out skipped
# tests and prints nothing past one bad file, so the rest, if any, go to one run that
# collects them and runs none (-t '(?!)' matches no name), whose JSON report counts
# skipped tests too. A file that fails to collect, a command that runs neither, or a
# run that fails without a report names none: the unit step decides as before. A run
# that exits 0 with no report never started: a config whose import graph never settles
# (an unsettled top-level await) makes Vitest print nothing and exit 0, so each file
# is `silent FILE` (RISA-4280).
testless() {
  local cmd listed f report code=0 rest=()
  cmd=$(config_get "commands.$1" 2>/dev/null) || return 0
  shift
  if [[ $cmd == *"vitest related"* ]]; then
    cmd="${cmd%%vitest related*}vitest run"
  elif [[ $cmd != *"vitest run"* ]]; then
    return 0
  fi
  listed=$(cd "$top" && eval "${cmd/vitest run/vitest list}" '"$@"' 2>/dev/null) || true
  listed=$(sed -E 's/^\[[^]]*\] //; s/ > .*//' <<< "$listed")
  for f; do
    grep -qxF -- "$f" <<< "$listed" || rest+=("$f")
  done
  ((${#rest[@]})) || return 0
  report=$(mktemp "${TMPDIR:-/tmp}/risa-testless.XXXXXX") || return 0
  # Given twice, the flag is an error.
  [[ $cmd == *--passWithNoTests* ]] || cmd=${cmd/vitest run/vitest run --passWithNoTests}
  (cd "$top" && eval "$cmd" '--reporter=json --outputFile.json="$report" -t "(?!)" "${rest[@]}"') > /dev/null 2>&1 || code=$?
  if [[ ! -s $report ]] && ((!code)); then
    printf 'silent %s\n' "${rest[@]}"
  fi
  [[ ! -s $report ]] || (cd "$top" && node -e '
    const [report, ...files] = process.argv.slice(1);
    const results = JSON.parse(require("node:fs").readFileSync(report, "utf8")).testResults;
    for (const f of files) {
      const exact = results.filter((r) => r.name === require("node:path").resolve(f));
      const held = exact.length ? exact : results.filter((r) => r.name.includes(f));
      if (!held.length) console.log(`unlisted ${f}`);
      else if (held.every((r) => r.status !== "failed" && !r.assertionResults.length)) console.log(`empty ${f}`);
    }
  ' "$report" "${rest[@]}" 2>/dev/null) || true
  rm -f "$report"
}
# no_test_run NAME FILE…: fail the check (exit 1) when commands.NAME would run no
# test of a Check file (testless), naming each in a line and in the state's `failed`.
no_test_run() {
  local missing why f
  missing=$(testless "$@")
  [[ -n $missing ]] || return 0
  while read -r why f; do
    if [[ $why == silent ]]; then
      echo "The slice's Check field names $f, but Vitest exited 0 with no report and ran nothing: its config likely never finished loading (a top-level await in its import graph that never settles), so the check would pass with nothing run: fix the config's imports, then check again (RISA-4280)." >&2
    elif [[ $why == empty ]]; then
      echo "The slice's Check field names $f, which holds no test, so the check would pass with nothing of it run: restore its tests or fix the field, then check again (RISA-3471)." >&2
    else
      echo "The slice's Check field names $f, which no Vitest project includes, so its tests would never run: fix the path or the projects' include, then check again (RISA-3402)." >&2
    fi
  done <<< "$missing"
  [[ -z ${RISA_CHECK_STATE:-} ]] || printf '%s\n' "$missing" | cut -d' ' -f2- >> "$RISA_CHECK_STATE/failed"
  exit 1
}
# related_tests FILE…: the test files commands.affectedTests would run, when it
# runs `vitest related`: Vitest's list of those the changes since the merge base
# with BASE reach, and FILE…, each once, one per line. Any other command: false.
# A slice that merged the trunk (own_changed): those its own changes reach, the
# `changed` list, which `vitest list` can't take as files (it has no --related):
# --changed names a file holding it, and changed-list.ts, as Vitest's VCS provider,
# reads it (RISA-1474).
related_tests() {
  local cmd since listed list="" code=0
  cmd=$(config_get commands.affectedTests 2>/dev/null) || return 1
  [[ $cmd == *"vitest related"* ]] || return 1
  if ((own_changed)); then
    list=$(mktemp "${TMPDIR:-/tmp}/risa-changed.XXXXXX") || return 1
    printf '%s\n' ${changed[@]+"${changed[@]}"} > "$list"
    since="$(printf %q "$list") --experimental.vcsProvider $(printf %q "$(cd "$here" && pwd)/changed-list.ts")"
  else
    since=$(git -C "$top" merge-base "$base" HEAD 2>/dev/null) || return 1
  fi
  listed=$(cd "$top" && eval "${cmd%%vitest related*}vitest list --filesOnly --changed $since" 2>/dev/null) || code=$?
  [[ -z $list ]] || rm -f "$list"
  ((!code)) || return 1
  { sed -E 's/^\[[^]]*\] //' <<< "$listed"; printf '%s\n' "$@"; } | { grep -E '\.(test|spec)\.' || true; } | sort -u
}
# cap_tests FILE…: whether the test files related_tests lists for FILE… (the
# Check files) and the tests naming changed scripts (`named`) pass the cap
# (RISA-1464): 40, or RISA_AFFECTED_CAP. A change to a widely imported module
# reaches much of the suite, so past the cap the unit step narrows, into
# `narrowed`, to FILE…, `named`, the changed test files and the tests importing a
# changed module directly (one hop, importer-tests.ts), leaving the rest to the
# wave's CI run. A changed module whose own direct importers alone pass the cap too
# (RISA-1576: a module every test imports, as test-temp.mjs, has hundreds) loses them,
# the other modules keeping theirs (RISA-2416: their sum passing it dropped them all),
# `importer_count` saying how many it dropped (0 when it kept them) and `importers_kept`
# whether any module's importers stayed (RISA-2433); when `named` alone
# passes it (RISA-1689: loops/prd.sh, which most tooling tests run), it drops
# those as well, `named_count` saying how many (0 when it kept them). FILE… and
# the changed tests always stay, whatever the load too (fit_load, RISA-3932). Sets
# `cap`, `affected_count` and, under the cap, `affected_list`. The places the narrowed list leaves under the cap go to the affected
# tests nearest the change, then the cheapest (`filled`, checks/fill-tests.ts, RISA-3746), never
# one the bound or the cap dropped; `left` names the affected tests neither run nor in
# `bounded`. Returns 1 under the cap, 2 with no list to count (an
# affectedTests that isn't `vitest related`). over_cap runs it, then fits its picks to the load.
#
# The bound (RISA-2597): within the cap, a changed file whose direct importers' tests,
# or a changed script whose tests naming it, pass `bound` (12, RISA_IMPORTER_BOUND) keeps
# its own tests and the cheapest of the rest by ci/test-times.json up to it
# (importer-tests.ts --bound), under the cap too: a one-line change to a widely imported module ran
# its 33 importing tests (~590 s), loops/landing/land.sh its 39 (~1140 s). `bounded` names the
# tests it leaves to the wave's CI run, none of them in `narrowed`.
#
# Per file (RISA-2628): within the cap the unit step runs every affected test but those
# past the bound, each test left out named. The bound counts a file's whole reach
# (RISA-3381): its direct importers' tests first, then the cheapest of those reaching it
# through other modules; a 3-line change to loops/commands/fleet-front.ts ran 36 of those (352 s). A selection within the bound starts no node (no file can pass it); a failing
# importer-tests.ts says so and runs the whole list. The guard tests (`guards`) always stay
# in `narrowed`, whatever the cap or the bound drops from `named` (RISA-2131); only the load
# drops one (fit_load).
cap_tests() {
  local importers f kept=() out skipped named_kept named_skipped drop room
  importer_count=0 importers_kept=0 named_count=0 bounded=() filled=() left=()
  cap=${RISA_AFFECTED_CAP:-40}
  [[ $cap =~ ^[0-9]+$ ]] || cap=40
  bound=${RISA_IMPORTER_BOUND:-12}
  [[ $bound =~ ^[0-9]+$ ]] || bound=12
  affected_list=$(related_tests "$@" ${named[@]+"${named[@]}"}) || return 2
  affected_count=$(awk 'NF { n++ } END { print n + 0 }' <<< "$affected_list")
  ((affected_count > cap || affected_count > bound)) || return 1
  if ! out=$(printf '%s\n' ${changed[@]+"${changed[@]}"} |
    node "$here/importer-tests.ts" --repo "$top" --cap "$cap" --bound "$bound" --named "${named[*]-}"); then
    echo "The slice check couldn't narrow the affected tests by the cap or the bound (importer-tests.ts failed), so it runs all $affected_count of them." >&2
    return 2
  fi
  { read -r importers; read -r importer_count; read -r skipped; read -r named_kept; read -r named_skipped; } <<< "$out"
  if ! [[ ${importer_count:-} =~ ^[0-9]+$ ]]; then
    echo "The slice check couldn't narrow the affected tests by the cap or the bound (importer-tests.ts printed no count), so it runs all $affected_count of them." >&2
    return 2
  fi
  ((${#named[@]} <= cap)) || named_skipped=""
  ((affected_count > cap)) || [[ -n $skipped$named_skipped ]] || return 1
  [[ -z $importers ]] || importers_kept=1
  if ((${#named[@]} > cap)); then named_count=${#named[@]}; else read -r -a kept <<< "$named_kept"; fi
  narrowed=()
  if ((affected_count > cap)); then
    # shellcheck disable=SC2046,SC2086 # changed_tests and importers: test paths, one a word
    while IFS= read -r f; do [[ -z $f ]] || narrowed+=("$f"); done <<< "$(dedup "$@" ${kept[@]+"${kept[@]}"} $(changed_tests) $importers)"
  else
    drop=" $skipped $named_skipped "
    # shellcheck disable=SC2046,SC2086 # changed_tests and affected_list: test paths, one a word
    while IFS= read -r f; do [[ -z $f ]] || narrowed+=("$f"); done <<< "$(dedup "$@" ${kept[@]+"${kept[@]}"} $(changed_tests) $(while IFS= read -r f; do [[ -z $f || $drop == *" $f "* ]] || echo "$f"; done <<< "$affected_list"))"
  fi
  for f in ${guards[@]+"${guards[@]}"}; do
    [[ " ${narrowed[*]-} " == *" $f "* ]] || narrowed+=("$f")
  done
  room=$((cap - ${#narrowed[@]}))
  if ((affected_count > cap && room > 0)); then
    drop=$named_skipped
    ((!named_count)) || drop=${named[*]}
    # shellcheck disable=SC2086 # drop: test paths, one a word
    drop=$(without ${narrowed[@]+"${narrowed[@]}"} $drop <<< "$affected_list" | tr '\n' ' ')
    if out=$(printf '%s\n' ${changed[@]+"${changed[@]}"} |
      node "$here/checks/fill-tests.ts" --repo "$top" --cap "$cap" --bound "$bound" --room "$room" --rest "$drop"); then
      [[ -z $out ]] || read -r -a filled <<< "$out"
      narrowed+=(${filled[@]+"${filled[@]}"})
    else
      echo "The slice check couldn't pick the affected tests nearest the change (fill-tests.ts failed), so it leaves the $room places under the cap empty." >&2
    fi
  fi
  for f in $skipped $named_skipped; do
    [[ " ${narrowed[*]-} ${bounded[*]-} " == *" $f "* ]] || bounded+=("$f")
  done
  if ((affected_count > cap)); then
    while IFS= read -r f; do [[ -z $f ]] || left+=("$f"); done <<< "$(without ${narrowed[@]+"${narrowed[@]}"} ${bounded[@]+"${bounded[@]}"} <<< "$affected_list")"
  fi
  return 0
}
# over_cap FILE…: cap_tests, then the picks fitted to the load (fit_load); its codes, 0 too
# when only the load narrowed them. `by_cap` says whether the cap or the bound did, and
# `picked_count` how many test files were picked before the load.
over_cap() {
  local f code=0 picked=()
  cap_tests "$@" || code=$?
  by_cap=$((code == 0)) unfit=() own_left=() own_count=0 changed_over=0 picked_count=""
  ((code < 2)) || return "$code"
  if ((by_cap)); then
    picked=(${narrowed[@]+"${narrowed[@]}"})
  else
    while IFS= read -r f; do [[ -z $f ]] || picked+=("$f"); done <<< "$affected_list"
  fi
  picked_count=${#picked[@]}
  ! fit_load "$@" || return 0
  return "$code"
}
# fit_load FILE…: whether the test files over_cap `picked` would pass the check's hard limit, or
# the time gate's cutoff for the mode when lower (RISA-3835: a change to a shared test-support
# module ran 40 tests in 6m46s against the 6-minute cutoff), at
# each one's own seconds in ci/test-times.json, scaled to this machine by the log's seconds a
# test file, times the load scale (check-budget.ts --fit; RISA-3839: 37 files at 11 s a file,
# fitted by the median 7.3 s, overran the cutoff; RISA-3535: 78 of
# them, most a changed module's direct importers, which the cap keeps, were stopped at the limit
# at a load of 64). Then the unit step runs, into `narrowed`, only as many as fit: FILE… (the
# Check files) and every test file the diff changes or adds, all of them whatever the load
# (RISA-3932: a new test file, absent from ci/test-times.json and so costed at the log's 19.4 s
# a file times 2.64 for the load, ranked third of three changed tests and was left to CI), then
# in order while their seconds fit those nearest the change (checks/fill-tests.ts --nearest
# --ranked), the guard tests and those naming changed scripts ranked as direct importers: that
# check's guards alone were 39, and kept whole they left the changed modules' own tests no
# place. `unfit` names the rest, left to the wave's CI run. `own_count` says how many changed
# tests it kept, and `changed_over` whether the must files, some changed tests, alone pass the
# limit (check-budget.ts --fit's `over`), which say_over says. Past the hard limit, which would stop
# the check with no record (RISA-4640), the Check files still all run, and the changed tests only as far
# as they fit it, the cheapest first: `own_left` names the others, left to the wave's CI run with all the rest.
# False, changing nothing, when they fit, or with too few samples, an unread load or a helper
# that failed.
fit_load() {
  local f load steps=static,unit rest ranked checks must=() all=() near=()
  checks=$(dedup "$@" | awk 'NF { n++ } END { print n + 0 }')
  # shellcheck disable=SC2046 # changed_tests: test paths, one a word
  while IFS= read -r f; do [[ -z $f ]] || must+=("$f"); done <<< "$(dedup "$@" $(changed_tests))"
  # shellcheck disable=SC2046 # changed_tests: test paths, one a word
  own_count=$(dedup $(changed_tests) | awk 'NF { n++ } END { print n + 0 }')
  rest=$(printf '%s\n' ${picked[@]+"${picked[@]}"} | without ${must[@]+"${must[@]}"})
  while IFS= read -r f; do [[ -z $f ]] || all+=("$f"); done <<< "$rest"
  # No rest to fit: only whether the changed tests alone pass the limit is asked.
  ((${#all[@]} || own_count)) || return 1
  load=${RISA_CHECK_BUDGET_LOAD:-$(load_avg | tr -d ',' | awk '$2 ~ /^[0-9.]+$/ { print $2; exit }')}
  [[ $tooling == 0 ]] || steps+=,tooling
  # Whether they all fit doesn't hang on their order: rank them only when some don't.
  fit_count "${all[*]-}" || return 1
  ((!own_count || !fit_over)) || changed_over=1
  if [[ -n $fit_left ]]; then
    read -r -a own_left <<< "$fit_left"
    unfit=(${all[@]+"${all[@]}"}) narrowed=()
    while IFS= read -r f; do [[ -z $f ]] || narrowed+=("$f"); done <<< "$(printf '%s\n' "${must[@]}" | without "${own_left[@]}")"
    return 0
  fi
  ((${#must[@]} + ${#all[@]} > fit)) || return 1
  ((${#all[@]})) || return 1
  # Then the count is the ranked order's, whatever the unranked prefix kept (RISA-3856: an
  # unranked prefix of the must files alone, a 100 s test first, left a 1 s nearer one to CI).
  ranked=$(printf '%s\n' ${changed[@]+"${changed[@]}"} | node "$here/checks/fill-tests.ts" --repo "$top" --nearest --ranked \
    --room "${#all[@]}" --rest "${rest//$'\n'/ }" --named "${named[*]-} ${guards[*]-}") || {
    echo "The slice check couldn't order its changed tests and those nearest the change (fill-tests.ts failed), so it runs all ${#picked[@]} it picked, which may pass its hard limit at this load." >&2
    return 1
  }
  fit_count "$ranked" || return 1
  read -r -a near <<< "$ranked"
  # Must's seconds don't hang on the order: fit is at least its count, all of it kept first.
  if ((fit > ${#must[@]})); then near=(${near[@]+"${near[@]:0:$((fit - ${#must[@]}))}"}); else near=(); fi
  while IFS= read -r f; do [[ -z $f ]] || unfit+=("$f"); done <<< "$(printf '%s\n' "${all[@]}" | without ${near[@]+"${near[@]}"})"
  ((${#unfit[@]})) || return 1
  narrowed=(${must[@]+"${must[@]}"} ${near[@]+"${near[@]}"})
}
# fit_count REST: how many of `must` and then REST (test paths, in the order the check would add
# them) fit, into `fit`, with the rate, the load scale, the limit, which limit it is and the
# changed tests past the hard limit (`fit_left`; check-budget.ts --fit). False with too few samples, an unread load or a failed helper.
fit_count() {
  local out
  out=$(node "$here/check-budget.ts" --fit 1 --mode "$mode" --branch "$(git branch --show-current 2>/dev/null)" \
    --log "${RISA_CHECK_LOG:-$loops/.check-times.log}" --load "$load" --steps "$steps" \
    --repo "$top" --must "${must[*]-}" --checks "$checks" --rest "$(tr '\n' ' ' <<< "$1")") || return 1
  read -r fit fit_rate fit_scale fit_limit fit_by fit_over fit_left <<< "$out"
  [[ ${fit_over:-} == 1 ]] || fit_over=0
  [[ ${fit:-} =~ ^[0-9]+$ ]]
}
# tell_count: the unit step's count into check-run.sh's counts file when the load moved since
# --files counted for it, so the budget and the log's seconds a test file go by what ran.
tell_count() {
  local n=$picked_count
  # The whole tooling tests are counted, not the unit step's.
  ((!wide)) || return 0
  ((!${#unfit[@]} && !${#own_left[@]})) || n=${#narrowed[@]}
  [[ -n ${RISA_CHECK_COUNTS:-} && -n $n && ${RISA_CHECK_FILES:-} =~ ^[0-9]+$ ]] || return 0
  [[ $n == "$RISA_CHECK_FILES" ]] || echo "$n" > "$RISA_CHECK_COUNTS"
}
# bound_triggers CODE FILE…: FILE… (what affectedTests would be given) into `args`. With no
# list to narrow (over_cap's CODE 2: Vitest's list failed, as under load), less the files that
# make `vitest related` run every test (Vitest's forceRerunTriggers: a package.json, a Vitest
# or Vite config; RISA-4520), the guard tests (`guards`) in their place, said in one line and
# marked capped as say_capped does; the wave's CI run runs the rest.
bound_triggers() {
  local code=$1 f kept=() dropped=()
  shift
  args=(${@+"$@"})
  ((code == 2)) && [[ $(config_get commands.affectedTests 2>/dev/null) == *"vitest related"* ]] || return 0
  for f in ${args[@]+"${args[@]}"}; do
    case ${f##*/} in
      package.json | vitest.config.* | vite.config.*) dropped+=("$f") ;;
      *) kept+=("$f") ;;
    esac
  done
  ((${#dropped[@]})) || return 0
  args=()
  while IFS= read -r f; do [[ -z $f ]] || args+=("$f"); done <<< "$(dedup ${kept[@]+"${kept[@]}"} ${guards[@]+"${guards[@]}"})"
  [[ -z ${RISA_CHECK_CAPPED:-} ]] || : > "$RISA_CHECK_CAPPED"
  f="The affected tests can't be listed, and ${dropped[*]} would make Vitest run every test: the unit step runs the other changed files' tests and the guard tests, and leaves the rest to the wave's CI run."
  if [[ -n ${RISA_CHECK_STATE:-} ]]; then echo "$f" | tee -a "$RISA_CHECK_STATE/notes"; else echo "$f"; fi
}
# without FILE…: stdin's lines but the FILEs and the empty ones.
without() { awk -v drop=" $* " 'NF && !index(drop, " " $0 " ")'; }
# narrow_own: past the cap, the tooling step's own files only those the unit step
# kept (`narrowed`): a dropped test naming a changed script waits for CI there too.
# The guard tests (`guards`) stay, added once if missing (RISA-2131), but those the load
# or the hard limit left out (`unfit`, `own_left`).
narrow_own() {
  local f keep=" ${narrowed[*]-} " out=()
  for f in ${own_files[@]+"${own_files[@]}"}; do
    [[ $keep != *" $f "* ]] || out+=("$f")
  done
  for f in ${guards[@]+"${guards[@]}"}; do
    [[ " ${out[*]-} ${unfit[*]-} ${own_left[*]-} " == *" $f "* ]] || out+=("$f")
  done
  own_files=(${out[@]+"${out[@]}"})
}
# say_capped: the lines saying the unit step narrowed (over_cap): what it
# kept, what it dropped for passing the cap alone (say_cap), what the load dropped (say_fit)
# and the tests it leaves out (say_left). It marks the run capped
# (RISA-2174): `check` touches RISA_CHECK_CAPPED's file for it, and records the pass
# as capped, which land's tier-none tooling gate won't take for its tests.
say_capped() {
  [[ -z ${RISA_CHECK_CAPPED:-} ]] || : > "$RISA_CHECK_CAPPED"
  ((!by_cap)) || say_cap
  # Into the state's `notes` too, which check-run.sh prints: a slice check's output isn't shown.
  if [[ -n ${RISA_CHECK_STATE:-} ]]; then { say_fit; say_left; } | tee -a "$RISA_CHECK_STATE/notes"; else say_fit; say_left; fi
}
# say_fit: the one line saying the cap shrank for the load or the time gate's cutoff, to how many
# and why (fit_load); say_over says it when the changed tests pass the hard limit.
say_fit() {
  ((${#unfit[@]} && !${#own_left[@]})) || return 0
  local what="The load shrinks" limit="the hard limit of $fit_limit s"
  [[ ${fit_by:-} != cutoff ]] || what="The time gate's cutoff shrinks" limit="the time gate's cutoff of $fit_limit s for a $mode check (gates in the tier data)"
  echo "$what the cap to $fit test files: the $picked_count picked, at $fit_rate s a test file (×$fit_scale for the load), would pass $limit. The unit step runs ${#narrowed[@]}: the Check files and the changed tests, whatever the load, then those nearest the change."
}
# say_over: the one line saying the Check files and the $own_count changed tests alone pass the
# fit's limit (fit_load's `changed_over`), and run anyway (RISA-3932), or, past the hard limit, which
# of them are left to the wave's CI run (`own_left`, each named; RISA-4640); into the state's `notes` too.
say_over() {
  ((${changed_over:-0})) || return 0
  local line="The Check files and the $own_count test files the slice changed alone pass the limit of $fit_limit s at this load (×$fit_scale), so the unit step runs them all anyway, past it."
  ((!${#own_left[@]})) || line="The Check files and the $own_count test files the slice changed alone pass the hard limit of $fit_limit s at this load (×$fit_scale), which would stop the check: the unit step runs the Check files and the changed tests that fit, ${#narrowed[@]} in all, and leaves to the wave's CI run the ${#own_left[@]} changed tests that don't: ${own_left[*]}."
  if [[ -n ${RISA_CHECK_STATE:-} ]]; then echo "$line" | tee -a "$RISA_CHECK_STATE/notes"; else echo "$line"; fi
}
say_cap() {
  local kept=("the Check files" "the changed tests") gone=() what drop=""
  if ((named_count)); then
    gone+=("the $named_count tests naming changed scripts")
  else
    kept+=("the tests naming changed scripts")
  fi
  if ((importer_count && importers_kept)); then
    kept+=("the tests importing the other changed modules directly")
    gone+=("the $importer_count tests importing a widely imported module directly")
  elif ((importer_count)); then
    gone+=("the $importer_count tests importing a changed module directly")
  else
    kept+=("those importing a changed module directly")
  fi
  what=$(and_list "${kept[@]}")
  if ((${#gone[@]} == 1)); then
    drop="; ${gone[0]} pass the cap too, so it drops them"
  elif ((${#gone[@]})); then
    drop="; $(and_list "${gone[@]}") each pass the cap too, so it drops them"
  fi
  ((!${#filled[@]})) || drop+="; the ${#filled[@]} nearest the change of the rest fill its places left"
  if ((affected_count > cap)); then
    echo "The affected tests reach $affected_count test files, over the cap of $cap (RISA_AFFECTED_CAP): the unit step picks $picked_count of them ($what$drop), and leaves the rest to the wave's CI run."
  else
    echo "The affected tests reach $affected_count test files, within the cap of $cap (RISA_AFFECTED_CAP), but a changed file's own reach passes the bound of $bound (RISA_IMPORTER_BOUND): the unit step picks $picked_count of them, all but those past the bound."
  fi
}
# say_left: the tests left to the wave's CI run, counted (`bounded`, `left`, then `unfit`) and named: all
# of them up to 20, else the first 20, the whole list going one a line to
# .loops/.check-left-out.txt, beside check-run.sh's log (a widely imported module leaves out
# hundreds). A list it can't write is said, and the check goes on.
say_left() {
  local all=(${bounded[@]+"${bounded[@]}"} ${left[@]+"${left[@]}"} ${unfit[@]+"${unfit[@]}"}) shown=20 file=.loops/.check-left-out.txt
  rm -f "$top/$file" 2> /dev/null || true
  ((${#all[@]})) || return 0
  ((!${#bounded[@]})) || echo "It leaves to the wave's CI run the ${#bounded[@]} tests past the bound of $bound for a changed file (RISA_IMPORTER_BOUND: its own tests, its direct importers' and the cheapest by ci/test-times.json run)."
  ((!${#left[@]})) || echo "It leaves to the wave's CI run the ${#left[@]} affected tests past the cap of $cap."
  ((!${#unfit[@]})) || echo "It leaves to the wave's CI run the ${#unfit[@]} picked tests farthest from the change, past what fits its limit at this load."
  if ((${#all[@]} <= shown)); then
    echo "Left out; run those you expect the change to break: ${all[*]}."
  elif { mkdir -p "$top/.loops" && printf '%s\n' "${all[@]}" > "$top/$file"; } 2> /dev/null; then
    echo "Left out, all ${#all[@]} listed one a line in $file; grep it for those you expect the change to break and run them. The first $shown: ${all[*]:0:shown}."
  else
    echo "Left out, ${#all[@]} in all ($file can't be written, so no full list). The first $shown: ${all[*]:0:shown}."
  fi
}
# and_list ITEM…: the items joined with commas, the last with "and".
and_list() {
  local out=$1
  shift
  while (($# > 1)); do out+=", $1"; shift; done
  (($# == 0)) || out+=" and $1"
  echo "$out"
}
# script_tests_cap: for a slice whose Check field names its files (its change's
# test), the cap on the tests running its changed scripts (RISA-1802): 12, or
# RISA_SCRIPT_TESTS_CAP. A change to loops/landing/land.sh named 34, a unit step of 6 to 8
# minutes against a quick check's 6-minute cutoff; past the cap they wait for the
# wave's CI run and the landing's gate, as the affected tests' cap leaves its rest.
script_tests_cap() {
  local n=${RISA_SCRIPT_TESTS_CAP:-12}
  [[ $n =~ ^[0-9]+$ ]] || n=12
  echo "$n"
}
# say_script_capped: the one line saying the script tests passed script_tests_cap,
# marking the run capped as say_capped does, so land's tier-none tooling gate runs them.
say_script_capped() {
  ((script_capped)) || return 0
  [[ -z ${RISA_CHECK_CAPPED:-} ]] || : > "$RISA_CHECK_CAPPED"
  echo "The $script_capped tests running the script(s) the slice changed pass the cap of $script_cap (RISA_SCRIPT_TESTS_CAP), and the Check field names the slice's own tests: the unit step leaves them to the wave's CI run."
}
# tooling_tests: the test files of the config's testProjects.tooling projects,
# by Vitest's list, one per line (none configured: none); false when it fails.
tooling_tests() {
  local p listed args=()
  while IFS= read -r p; do [[ -z $p ]] || args+=(--project "$p"); done <<< "$(config_get testProjects.tooling 2>/dev/null)"
  ((${#args[@]})) || return 0
  listed=$(cd "$top" && node_modules/.bin/vitest list --filesOnly "${args[@]}" 2>/dev/null) || return 1
  sed -E 's/^\[[^]]*\] //' <<< "$listed" | { grep -E '\.(test|spec)\.' || true; }
}
# count_files: the count of test files the check will run (--files); false when
# it can't tell.
count_files() {
  local own list entries code
  if docs_alone; then
    list=""
  elif own=$(slice_check); then
    IFS=', ' read -r -a entries <<< "$own"
    names_files "${entries[@]}" || return 1
    script_cap=$(script_tests_cap)
    if md_only; then
      list=""
    elif config_get commands.affectedTests > /dev/null 2>&1; then
      changed_files
      over_cap "${entries[@]}"
      code=$?
      ((code < 2)) || return 1
      if ((code)); then list=$affected_list; else list=$(printf '%s\n' ${narrowed[@]+"${narrowed[@]}"}); fi
    else
      list=$(printf '%s\n' "${entries[@]}")
    fi
  elif affected_check; then
    changed_files
    ((${#changed[@]})) || { [[ -z ${RISA_CHECK_FILES_LIST:-} ]] || : > "$RISA_CHECK_FILES_LIST"; echo 0; return 0; }
    if [[ $script_mode == full && $tooling != 0 ]]; then
      list=$(all_tests)
    else
      over_cap
      code=$?
      ((code < 2)) || return 1
      if ((code)); then list=$affected_list; else list=$(printf '%s\n' ${narrowed[@]+"${narrowed[@]}"}); fi
    fi
  elif [[ $mode == slice || $mode == quick ]] && [[ $(git branch --show-current 2>/dev/null) == "$slice_prefix"*/* ]]; then
    # A slice or quick check on a slice branch whose check is the hook (a quick one
    # counted every tracked test, its budget doubled: RISA-3693) (no affectedTests,
    # or a Check field with no testFile): the hook picks and runs its own tests
    # (Caretook's runs every unit test), so the diff's test files are no count of
    # them (RISA-2799; RISA-2758 counted those), and every tracked test file
    # (1150, browser tests too) is none either. The count is the project's unit
    # tier, the test files ci/test-times.json times (browser tests left out);
    # with no readable table, unknown. The list file's sibling `.hook` tells
    # check-run.sh to say the hook picks its own tests in the list's place. With
    # a tooling step (TOOLING not 0), its projects' files are counted too.
    [[ -z ${RISA_CHECK_FILES_LIST:-} ]] || : > "$RISA_CHECK_FILES_LIST.hook"
    list=$(unit_tier) || return 1
    if [[ $tooling != 0 ]]; then
      own=$(tooling_tests) || return 1
      list=$({ echo "$list"; echo "$own"; } | sort -u)
    fi
  else
    list=$(all_tests)
  fi
  [[ -z ${RISA_CHECK_FILES_LIST:-} ]] || awk 'NF' <<< "$list" > "$RISA_CHECK_FILES_LIST"
  awk 'NF { n++ } END { print n + 0 }' <<< "$list"
}
if ((plan_files)); then
  count_files
  exit
fi
# The doc budget (RISA-1512): a slice check, and a quick check on a prd branch
# (the wave's merged slices, each within a budget, can merge over it: RISA-2657),
# runs the project's docBudget hook as `risa land` does, through the seam `ci run`
# reads (lib.sh, doc_budget_hook), from BASE to HEAD, so a branch that grows a
# doc past its budget fails here, not at the landing a wave later. It is the
# check's first step, `budget` (cheap: the hook reads sizes). Exit 1 is a breach:
# the step fails with the hook's lines (the doc, its size, its budget). A doc
# already over and not grown passes the hook, its lines a warning. Any other exit
# is a hook that didn't run, and fails the check as it refuses a landing. No hook: none.
# Before the lease (RISA-3445): `risa check` runs it first as `--budget` (this step
# alone, nothing else), outside the check lease, and hands the check
# RISA_CHECK_BUDGET_DONE=1 when it passed, which skips the step here; a breach ran
# the whole check without the lease (commands/arms-checkout.ts), so it fails at once,
# never after a lease queue, and still logs its line.
budget_step() {
  [[ $mode == slice ]] || prd_quick || return 0
  has_hook docBudget || return 0
  [[ -z ${RISA_CHECK_STATE:-} ]] || echo budget > "$RISA_CHECK_STATE/step"
  budget_rc=0
  budget_out=$(doc_budget_hook "$budget_base" "$(git -C "$top" rev-parse HEAD)" "$top" 2>&1) || budget_rc=$?
  if ((budget_rc == 1)); then
    {
      echo "The branch grows a doc past its budget (the config's docBudget hook, as risa land runs it): trim it, then check again."
      [[ -z $budget_out ]] || printf '%s\n' "$budget_out"
    } >&2
    exit 1
  elif ((budget_rc)); then
    {
      echo "The doc budget (the config's docBudget hook) failed to run (exit $budget_rc): fix it, then check again."
      [[ -z $budget_out ]] || printf '%s\n' "$budget_out"
    } >&2
    exit "$budget_rc"
  fi
  [[ -z $budget_out ]] || printf '%s\n' "$budget_out"
}
if ((plan_budget)); then
  budget_step
  exit 0
fi
[[ ${RISA_CHECK_BUDGET_DONE:-} == 1 ]] || budget_step
unset RISA_CHECK_BUDGET_DONE
# A docs-only diff with no Check files through testFile (RISA-3670): the guards, no hook, no test.
if docs_alone; then
  echo "The slice changes only docs, which no test reads: the slice check runs only the format and Markdown guards (RISA-3670)."
  [[ -z ${RISA_CHECK_STATE:-} ]] || echo static > "$RISA_CHECK_STATE/step"
  timed static docs_guards
  exit
fi
# narrow: the tooling step runs only own_files (the Check files, or the changed
# test files after the affected tests), never the whole suite.
narrow=0 by_diff=0 wide=0 own_files=() unit=()
if raw=$(slice_field_raw) && [[ -n $raw ]] && prose_field "$raw"; then
  echo "The slice's Check field, $raw, is neither files nor a command: the slice check runs as for a slice with no Check field."
fi
# unheld_check_files ENTRY…: fail the check (exit 1) when a Check file isn't tracked at
# HEAD (RISA-3170, RISA-3582): untracked, under a gitignored folder or never written,
# it passed, as Vitest lists a file on disk and nothing proved an absent one ran. A
# file the slice's own diff deletes is left out. Whatever runs the tests (testFile, a
# project's own hook), each one is named in a line and in the state's `failed`.
unheld_check_files() {
  local f gone missing=()
  gone=$(own_diff) || gone=""
  for f in "$@"; do
    [[ -n $f ]] || continue
    if git -C "$top" ls-files --error-unmatch -- "$f" > /dev/null 2>&1 &&
      git -C "$top" cat-file -e "HEAD:$f" 2> /dev/null; then continue; fi
    grep -qxF -- "$f" <<< "$gone" && ! git -C "$top" cat-file -e "HEAD:$f" 2> /dev/null && continue
    missing+=("$f")
  done
  ((${#missing[@]})) || return 0
  for f in "${missing[@]}"; do
    echo "The slice's Check field names $f, which the commit doesn't hold (untracked, ignored or never written): commit it or fix the field, then check again (RISA-3170)." >&2
  done
  [[ -z ${RISA_CHECK_STATE:-} ]] || printf '%s\n' "${missing[@]}" >> "$RISA_CHECK_STATE/failed"
  exit 1
}
if [[ -n ${raw:-} ]]; then
  IFS=', ' read -r -a entries <<< "$raw"
  ! names_files "${entries[@]}" || unheld_check_files "${entries[@]}"
fi
if own=$(slice_check); then
  IFS=', ' read -r -a entries <<< "$own"
  # Past script_tests_cap, the tests running its changed scripts wait for CI.
  script_cap=$(script_tests_cap)
  if names_files "${entries[@]}" && md_only; then
    echo "The slice changes only docs, which no test reads: the slice check runs the project's check without its tests, and none of the Check field's ${entries[*]} (RISA-2949)."
    narrow=1 unit=(true) failed=()
  elif names_files "${entries[@]}"; then
    narrow=1 own_files=("${entries[@]}")
    # A quarantined test the Check field names runs only when the slice is its
    # fix (hold_quarantined; RISA-1409, RISA-3054).
    hold_quarantined "${own_files[@]}"
    if config_get commands.affectedTests > /dev/null 2>&1; then
      # The Check files and the affected tests of the changed files (RISA-1404):
      # a changed module's own test runs though the Check field names another.
      changed_files
      while IFS= read -r f; do [[ -z $f ]] || own_files+=("$f"); done <<< "$(changed_tests)"
      own_files+=(${named[@]+"${named[@]}"})
      uniq=$(dedup "${own_files[@]}")
      own_files=()
      while IFS= read -r f; do [[ -z $f ]] || own_files+=("$f"); done <<< "$uniq"
      args=()
      # shellcheck disable=SC2046 # live: repo paths, one a word
      while IFS= read -r f; do [[ -z $f ]] || args+=("$f"); done <<< "$(dedup "${entries[@]}" $(live) ${named[@]+"${named[@]}"})"
      echo "The slice's Check field names ${entries[*]}: the slice check runs the project's check without its tests, then those and the tests its ${#changed[@]} changed file(s) affect (commands.affectedTests)."
      say_script_capped
      ((!${#named[@]})) || echo "It adds the test file(s) naming the script(s) it changed or importing a module it deleted, which no import reaches: ${named[*]}."
      code=0
      over_cap "${entries[@]}" || code=$?
      if ((!code)); then
        say_capped
        args=("${narrowed[@]}")
        narrow_own
      else
        bound_triggers "$code" "${args[@]}"
      fi
      say_over
      tell_count
      no_test_run affectedTests "${entries[@]}"
      unit=(run_project affectedTests "${args[@]}")
      failed=("$(config_get commands.affectedTests)")
    else
      echo "The slice's Check field names ${own_files[*]}: the slice check runs the project's check without its tests, then only those (commands.testFile)."
      no_test_run testFile "${own_files[@]}"
      unit=(run_project testFile "${own_files[@]}")
      failed=("${own_files[@]}")
    fi
  else
    echo "The slice's Check field is a command, $own: the slice check runs the project's check without its tests, then that command."
    unit=(eval "$own")
    failed=("$own")
    by_diff=1
  fi
elif affected_check; then
  changed_files
  narrow=1
  while IFS= read -r f; do [[ -z $f ]] || own_files+=("$f"); done <<< "$(changed_tests)"
  if ((${#changed[@]})) && prd_quick; then
    echo "A quick check on a prd branch runs the project's check without its tests, then the tests its ${#changed[@]} file(s) changed since ${base:0:7} (its last merge, or the trunk) affect (commands.affectedTests); the wave's CI run runs the rest."
  elif ((${#changed[@]})); then
    echo "The slice has no Check field: the slice check runs the project's check without its tests, then the tests its ${#changed[@]} changed file(s) affect (commands.affectedTests)."
  fi
  if ((${#changed[@]})); then
    if ((${#named[@]})); then
      echo "It adds the test file(s) naming the script(s) it changed or importing a module it deleted, which no import reaches: ${named[*]}."
      own_files+=("${named[@]}")
    fi
    # Its quarantined changed or named tests run when the slice is their fix (RISA-1856).
    q_names="the unit step runs"
    hold_quarantined ${own_files[@]+"${own_files[@]}"}
    if [[ $script_mode == full ]]; then
      narrow=0 wide=1
      echo "No test names $unnamed, so the tooling step's selection is the whole tooling tests."
    fi
    live_files=()
    while IFS= read -r f; do [[ -z $f ]] || live_files+=("$f"); done <<< "$(live)"
    code=0
    over_cap || code=$?
    if ((!code)); then
      say_capped
      narrow_own
      args=(${narrowed[@]+"${narrowed[@]}"})
    else
      bound_triggers "$code" ${live_files[@]+"${live_files[@]}"} ${named[@]+"${named[@]}"}
    fi
    # No file to give it: only deletions no test reaches, or every pick dropped.
    if ((${#args[@]})); then unit=(run_project affectedTests "${args[@]}"); else unit=(true); fi
    say_over
    tell_count
  elif prd_quick; then
    echo "A quick check on a prd branch with no file changed since ${base:0:7}: it runs the project's check without its tests, and no test; the wave's CI run runs the rest."
    unit=(true)
  else
    echo "The slice has no Check field and changes no file against $base: the slice check runs the project's check without its tests, and no test."
    unit=(true)
  fi
  failed=("$(config_get commands.affectedTests)")
fi
if ((${#unit[@]})); then
  state=${RISA_CHECK_STATE:-}
  # step NAME: the step running, for check-run.sh's log.
  step() { [[ -z $state ]] || echo "$1" > "$state/step"; }
  step static
  timed static static_step || exit
  check_gate
  step unit
  # The unit step's Vitest records the test files it ran (test-progress.mjs), which the
  # tooling step's --ran skips by, a failing `vitest list` or not (RISA-4471). A unit
  # step that isn't that Vitest writes none, and the tooling step asks Vitest's list.
  unit_ran=""
  [[ -z $state ]] || { unit_ran=$state/unit-ran && rm -f "$unit_ran"; }
  RISA_UNIT_RAN=$unit_ran timed unit in_top "${unit[@]}" || {
    code=$?
    [[ -z $state ]] || printf '%s\n' "${failed[@]}" >> "$state/failed"
    exit "$code"
  }
else
  # The hook's tests can't be told from its typecheck: the gate goes before it.
  check_gate
  # lib.sh's run_hook: from the checkout's top, the arguments after the command.
  timed check run_hook check "$mode" "$base" "$@" || exit
fi
[[ $tooling != 0 ]] || exit 0
harness=()
[[ $tooling != 2 ]] || harness=(--harness)
only=()
if ((narrow)); then
  ((${#own_files[@]})) || {
    echo "The slice changed no test file, so the tooling step runs no tooling test."
    exit 0
  }
  echo "The tooling step runs only the slice's own test file(s) among the tooling tests, those the unit step didn't run: ${own_files[*]}."
  for f in "${own_files[@]}"; do only+=(--file "$f"); done
  only+=(--ran)
  [[ -z ${unit_ran:-} || ! -s $unit_ran ]] || only+=(--unit-ran "$unit_ran")
elif ((by_diff)); then
  only+=(--diff "$base")
  # A slice that merged the trunk: its own changes (RISA-1474), in the state's
  # folder (check-run.sh removes it); with no state, the diff since BASE.
  if [[ -n ${RISA_CHECK_STATE:-} ]] && diff=$(git -C "$top" diff --name-only --no-renames "$base...HEAD") &&
    own=$(slice_own_changes "$top" "$base" <<< "$diff") && [[ $own != "$diff" ]]; then
    printf '%s\n' "$own" > "$RISA_CHECK_STATE/changed"
    only+=(--diff-files "$RISA_CHECK_STATE/changed")
  fi
elif ((wide)); then
  # The unit step ran the changed files' affected tests; the guard tests run here.
  only+=(--wide)
  # A changed one past the hard limit (`own_left`) is left to CI's.
  for f in ${guards[@]+"${guards[@]}"}; do
    [[ " ${own_left[*]-} " == *" $f "* ]] || only+=(--own "$f")
  done
elif ((!${#unit[@]})) && [[ -n ${RISA_CHECK_STATE:-} && -s $RISA_CHECK_STATE/projects ]]; then
  # The hook ran: the projects it ran and passed aren't run again (RISA-1273).
  hook_ran=()
  read -r -d '' -a hook_ran < "$RISA_CHECK_STATE/projects"
  for p in ${hook_ran[@]+"${hook_ran[@]}"}; do only+=(--hook-ran "$p"); done
fi
# A selection that may be the whole tooling tests, on a slice or quick check (RISA-3664):
# check-tooling.ts runs the diff's own and guard tests here and asks CI's unit tier for the
# rest on this branch (no branch, no origin or no verdict: the whole tests here, as before),
# giving the check lease back for CI's wait and taking one again to run here (RISA-3674).
if ((wide || by_diff)) && [[ $mode != full ]]; then
  only+=(--ci-ref "$(git -C "$top" branch --show-current 2>/dev/null)")
  [[ -z $lease_held ]] || only+=(--lease "$lease_held")
fi
exec node "$here/check-tooling.ts" ${harness[@]+"${harness[@]}"} ${only[@]+"${only[@]}"} \
  --state "${RISA_CHECK_STATE:-}" --rerun-max "${RISA_CHECK_RERUN_MAX:-20}"
